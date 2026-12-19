// Training (F5): Kontext vorspielen → eigener Zug → automatische FSRS-Bewertung.
// Reihenfolge aus core/session (keine Linie zweimal am Stück, Relearning genau einmal).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import { Board, uciSquares } from './Board';
import { currentRep, gotoPosKey, loadRepData, setView, toast, useApp } from './store';
import { repo } from '../data/repo';
import { answer, createSession, currentStep, isFinished, type Session, type SessionItem } from '../core/session';
import { isDue, isNew, ratingFor, Scheduler } from '../core/srs';
import { displaySan, playUci, START_FEN, formatLine, moveNumberPrefix, plyOfFen, posKeyOf } from '../core/chess';
import { budgetLeft, buildPool, dueItems, eligibleNew, groupByLine, lineItems, newItems, pathOf, type Focus } from './training';
import { pathSans, subtreeIds } from '../core/graph';
import { prefersReducedMotion } from './hooks';
import type { Card, ReviewLog, TrainingMode } from '../core/types';
import { Icon } from './Icon';
import { useInert } from './inert';
import { MarkToggles, useLineMarks } from './lineMarks';
import { importantRetention, minorRetention, trainImportant } from '../core/marks';
import { useStudySuggestions } from './studySuggest';
import { TodayRows } from './TodayRows';
import { buzz } from './theme';
import { burst } from './burst';
import { useDeepEval } from './useDeepEval';
import { whiteScore } from '../core/cloudEval';
import { formatEval } from '../core/relevance';
import { activeSession, beginSession, clearSession, pauseSession, persistSession, resumeSession, storedSession, type SavedSession } from './trainingSession';

type Phase = 'context' | 'ask' | 'right' | 'wrong' | 'fixed';

export function Trainer() {
  const rep = currentRep();
  const graph = useApp((s) => s.graph);
  const cards = useApp((s) => s.cards);
  const settings = useApp((s) => s.settings);
  const [logs, setLogs] = useState<ReviewLog[]>([]);
  const [focus, setFocus] = useState<Focus>({});
  /** Reihenfolge der Karten: gemischt (Standard) oder „Linien zusammen“ (pro Gerät gemerkt) */
  const [grouped, setGrouped_] = useState(() => readFlag(ORDER_KEY, false));
  const setGrouped = (on: boolean) => {
    setGrouped_(on);
    writeFlag(ORDER_KEY, on);
  };
  // Laufende Sitzung überlebt Reiterwechsel (Speicher) und Neuladen (localStorage → „Fortsetzen“)
  const [saved, setSaved] = useState<SavedSession | undefined>(() => activeSession(rep?.id));
  // „Heute“ blendet den Überblick während einer Sitzung aus
  useEffect(() => {
    useApp.setState({ inSession: !!saved });
    return () => useApp.setState({ inSession: false });
  }, [saved]);
  const [stored, setStored] = useState<SavedSession | undefined>(() => (activeSession(rep?.id) ? undefined : storedSession(rep?.id)));
  const [version, setVersion] = useState(0);
  const inert = useInert();

  const [logsLoaded, setLogsLoaded] = useState(false);
  useEffect(() => {
    void repo.reviewsSince(Date.now() - 2 * 86400_000).then((l) => {
      setLogs(l);
      setLogsLoaded(true);
    });
  }, [saved, version]);

  const now = Date.now();
  const cardList = useMemo(() => [...cards.values()], [cards]);
  const pool = useMemo(() => buildPool(cardList, logs, settings, now, graph, focus), [cardList, logs, settings, graph, focus, now]);
  const lm = useLineMarks();
  // wichtige Linien samt Weg dorthin
  const imp = useMemo(() => trainImportant(lm), [lm]);
  const due = useMemo(() => dueItems(pool, settings, now, graph, imp, lm.minor), [pool, settings, now, graph, imp, lm.minor]);
  const fresh = useMemo(() => newItems(pool, settings, graph, 0, imp, lm.minor, due.length), [pool, settings, graph, imp, lm.minor, due.length]);
  // Tagespensum: was heute noch frei ist, und fällige Karten, die warten (kommen an den nächsten Tagen dran)
  const left = budgetLeft(pool, settings);
  const waiting = pool.due.length - due.length;
  const extraDue = useMemo(() => (due.length === 0 && waiting > 0 ? dueItems(pool, settings, now, graph, imp, lm.minor, 20) : []), [due.length, waiting, pool, settings, now, graph, imp, lm.minor]);
  const eligibleCount = useMemo(() => eligibleNew(pool, settings, graph).length, [pool, settings, graph]);
  const deferredCount = pool.fresh.length - eligibleCount; // unter der Mindest-Erreichbarkeit zurückgestellt
  // Über das Tageslimit hinaus: 10 weitere neue Karten (falls noch welche da sind)
  const extraNew = useMemo(() => (fresh.length === 0 && eligibleCount > 0 ? newItems(pool, settings, graph, 10, imp, lm.minor) : []), [fresh.length, eligibleCount, pool, settings, graph, imp, lm.minor]);

  // Fokus-Äste mit Anzahl fälliger Karten
  const families = useMemo(() => {
    if (!graph) return [];
    const dueKeys = new Set(cardList.filter((c) => !c.suspended && isDue(c.srs, now)).map((c) => c.posKey));
    const out: { id: number; label: string }[] = [];
    for (const n of graph.nodes) {
      if (n.ply === 2 && n.status !== 'transposition' && n.children.length) {
        const dueHere = subtreeIds(graph, n.id).filter((i) => dueKeys.has(graph.nodes[i].posKey)).length;
        out.push({ id: n.id, label: `${n.topFamily} (${formatLine(pathSans(graph, n.id), settings.ui.notation)})${dueHere ? ` · ${dueHere} fällig` : ''}` });
      }
    }
    return out;
  }, [graph, settings.ui.notation, cardList]); // eslint-disable-line react-hooks/exhaustive-deps

  // Vorschau: wie viele Wiederholungen in den nächsten Tagen kommen
  const forecast = useMemo(() => {
    const endOf = (days: number) => {
      const d = new Date();
      d.setHours(23, 59, 59, 999);
      return d.getTime() + days * 86400_000;
    };
    const learned = cardList.filter((c) => !c.suspended && !isNew(c.srs));
    const count = (to: number) => learned.filter((c) => c.srs.due > now && c.srs.due <= to).length;
    return { tomorrow: count(endOf(1)), week: count(endOf(7)), learned: learned.length };
  }, [cardList]); // eslint-disable-line react-hooks/exhaustive-deps

  // „Training starten“ auf der Startseite: direkt loslegen (fällige zuerst, sonst neue), sobald die Zahlen stehen
  const drill = useApp((s) => s.trainDrill);
  const autoReq = useApp((s) => !!s.trainAuto); // „Auch heute fällig“ auf Heute: Start auch ohne Seitenwechsel
  useEffect(() => {
    if (inert || !logsLoaded || !rep) return;
    if (drill?.length) {
      useApp.setState({ trainDrill: undefined, trainAuto: false });
      // angefangene Sitzung nicht stillschweigend ersetzen
      if (saved || stored) return toast('Es gibt noch eine angefangene Sitzung – erst beenden oder verwerfen, dann erneut starten.', 'info');
      start('due', drill);
      return;
    }
    if (saved || !useApp.getState().trainAuto) return;
    useApp.setState({ trainAuto: false });
    if (stored) return; // angefangene Sitzung hat Vorrang – Nutzer entscheidet
    if (due.length) start('due', due);
    else if (fresh.length) start('new', fresh);
  }, [logsLoaded, inert, drill, autoReq]); // eslint-disable-line react-hooks/exhaustive-deps

  // Noch kein Repertoire: Einstieg (Willkommen) statt leerer Trainingsseite
  if (!rep) return null; // ohne Repertoire zeigt „Heute“ den Einstieg (Home)

  function start(mode: TrainingMode, items: SessionItem[]) {
    if (!items.length) return;
    if (!rep) return;
    setStored(undefined);
    const group = grouped && mode !== 'line';
    setSaved(beginSession(rep.id, createSession(mode, group ? groupByLine(items, graph) : items, { grouped: group })));
  }

  const startLine = () => {
    if (!graph) return;
    const startId = focus.nodeId ?? 0;
    const recent = readRecentLines();
    const picked = lineItems(cardList, graph, startId, { important: imp, minor: lm.minor, recent });
    if (!picked.items.length) return toast('Keine gelernte Linie in diesem Ast.', 'info');
    writeRecentLines([picked.endKey, ...recent.filter((k) => k !== picked.endKey)].slice(0, 8));
    start('line', picked.items);
  };

  if (saved) {
    return (
      <Runner
        key={saved.startedAt}
        saved={saved}
        onChange={() => setVersion((v) => v + 1)}
        onPause={() => {
          pauseSession();
          setStored(storedSession(rep.id));
          setSaved(undefined);
          void loadRepData();
        }}
        onExit={() => {
          clearSession();
          setSaved(undefined);
          void loadRepData();
        }}
        more={[
          ...(due.length ? [{ label: `Weiter wiederholen (${due.length})`, run: () => start('due', due) }] : []),
          ...(!due.length && extraDue.length ? [{ label: `${extraDue.length} weitere wiederholen`, run: () => start('due', extraDue) }] : []),
          ...(fresh.length
            ? [{ label: `Neue lernen (${fresh.length})`, run: () => start('new', fresh) }]
            : extraNew.length
              ? [{ label: `${extraNew.length} weitere neue`, run: () => start('new', extraNew) }]
              : []),
        ]}
      />
    );
  }

  return (
    <div className="page trainer-setup">
      <header className="page-head">
        <h1>Heute</h1>
      </header>
      {stored && (
        <div className="resume card">
          <div>
            <b>Angefangene Sitzung</b>
            <small>
              {stored.session.mode === 'line' ? 'Linie' : stored.session.mode === 'new' ? 'Neu lernen' : 'Wiederholen'} · {stored.session.index} von{' '}
              {stored.session.steps.length} erledigt · {stored.stats.right} richtig, {stored.stats.wrong} falsch
            </small>
          </div>
          <div className="row-actions">
            <button
              className="btn primary"
              onClick={() => {
                setSaved(resumeSession(stored));
                setStored(undefined);
              }}
            >
              Fortsetzen
            </button>
            <button
              className="btn ghost"
              onClick={() => {
                clearSession();
                setStored(undefined);
              }}
            >
              Verwerfen
            </button>
          </div>
        </div>
      )}
      {cardList.length === 0 && (
        <div className="empty card empty-cta">
          <Icon name="train" />
          <p>Noch nichts zu lernen: Lernkarten entstehen aus deinen eigenen Zügen. Lege Züge im Repertoire fest oder übernimm eine Studie.</p>
          <div className="row-actions center">
            <button className="btn primary" onClick={() => setView('build')}>Zum Repertoire</button>
            <button
              className="btn"
              onClick={() => {
                useApp.setState({ studyId: undefined, studyAdd: true });
                setView('studies');
              }}
            >
              Studie hinzufügen
            </button>
          </div>
        </div>
      )}
      <div className="train-cards">
        {/* Nichts fällig: ruhige Kachel statt einer ausgegrauten Hauptkachel; dann ist „neu lernen“ der Hauptweg */}
        {due.length || !extraDue.length ? (
          <button className={`tile ${due.length ? 'primary' : 'calm'}`} disabled={!due.length} onClick={() => start('due', due)} data-testid="tile-due">
            {due.length ? <b>{due.length}</b> : <b><Icon name="check" /></b>}
            <span>{due.length ? 'heute wiederholen' : 'Nichts fällig'}</span>
            {waiting > 0 ? (
              <small>die wichtigsten zuerst · {waiting} weitere warten auf die nächsten Tage</small>
            ) : pool.reviewsToday > 0 ? (
              <small>heute schon {pool.reviewsToday} wiederholt</small>
            ) : !due.length && forecast.tomorrow > 0 ? (
              <small>morgen wieder {forecast.tomorrow}</small>
            ) : null}
          </button>
        ) : (
          <button className="tile calm" onClick={() => start('due', extraDue)} data-testid="tile-due">
            <b><Icon name="check" /></b>
            <span>Tagespensum geschafft</span>
            <small>freiwillig: {extraDue.length} weitere wiederholen · {waiting} warten</small>
          </button>
        )}
        {fresh.length > 0 || !extraNew.length ? (
          <button className={`tile ${!due.length && fresh.length ? 'primary' : ''}`} disabled={!fresh.length} onClick={() => start('new', fresh)} data-tour="learn-new">
            <b>{fresh.length}</b>
            <span>neu lernen</span>
            <small>
              {pool.fresh.length} neue insgesamt · max. {settings.srs.newPerDay}/Tag{Number.isFinite(left) && !fresh.length && pool.fresh.length > 0 ? ' · erst wenn im Tagespensum Platz ist' : ''}
              {deferredCount > 0 && ` · ${deferredCount} selten, zurückgestellt`}
            </small>
          </button>
        ) : (
          <button className="tile" onClick={() => start('new', extraNew)} data-tour="learn-new">
            <b>+{extraNew.length}</b>
            <span>Extra-Runde neu lernen</span>
            <small>
              Tageslimit ({settings.srs.newPerDay}) erreicht · noch {eligibleCount} neue
              {deferredCount > 0 && ` · ${deferredCount} selten, zurückgestellt`}
            </small>
          </button>
        )}
        <button className="tile" disabled={!graph} onClick={startLine}>
          <b><Icon name="tree" /></b>
          <span>Linie üben</span>
          <small>eine lange, wichtige Linie am Stück durchspielen</small>
        </button>
      </div>
      {Number.isFinite(left) && settings.srs.dailyBudget > 0 && (
        <p className="hint pensum-line" data-testid="pensum-line" data-tour="budget">
          {left > 0
            ? `Tagespensum ${settings.srs.dailyBudget}: heute noch ${left} – ${due.length} fällig + ${fresh.length} neu${waiting > 0 ? ` (${waiting} fällige warten auf die nächsten Tage)` : ''}`
            : `Tagespensum ${settings.srs.dailyBudget} für heute geschafft${waiting > 0 ? ` – ${waiting} fällige warten, freiwillig geht mehr` : ''}.`}
        </p>
      )}
      <TodayRows autoStart />
      {forecast.learned > 0 && (
        <p className="forecast">
          Insgesamt gelernt: <b>{forecast.learned}</b> Stellungen · kommen wieder: morgen <b>{forecast.tomorrow}</b> · in 7 Tagen <b>{forecast.week}</b>
        </p>
      )}
      {/* eingeklappt: selten gebraucht, soll den Trainingsstart nicht überladen (Nutzertest) – offen, wenn etwas gesetzt ist */}
      <details className="card fold focus" open={focus.nodeId !== undefined || !!focus.onlyWeak || grouped}>
        <summary>
          <h2>Fokus &amp; Reihenfolge</h2>
          <small>{focus.nodeId !== undefined ? 'ein Ast' : 'ganzes Repertoire'} · {grouped ? 'Linien zusammen' : 'gemischt'}{focus.onlyWeak ? ' · nur schwache' : ''}</small>
          <Icon name="next" className="fold-ico" />
        </summary>
        <label className="field">
          <span>Ast</span>
          <select value={focus.nodeId ?? ''} onChange={(e) => setFocus({ ...focus, nodeId: e.target.value === '' ? undefined : Number(e.target.value) })}>
            <option value="">ganzes Repertoire</option>
            {families.map((f) => (
              <option key={f.id} value={f.id}>{f.label}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Reihenfolge</span>
          <select value={grouped ? 'lines' : 'mixed'} onChange={(e) => setGrouped(e.target.value === 'lines')} data-testid="train-order">
            <option value="mixed">gemischt (abwechselnd verschiedene Linien)</option>
            <option value="lines">Linien zusammen (ähnliche Stellungen hintereinander)</option>
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={!!focus.onlyWeak} onChange={(e) => setFocus({ ...focus, onlyWeak: e.target.checked })} /> nur schwache Stellungen (Erinnerung unter 70 %)
        </label>
      </details>
      <details className="explain">
        <summary>
          <Icon name="info" /> So funktioniert das Training
        </summary>
        <ul className="explain-list">
          <li><b>Jede deiner Stellungen ist eine Karte.</b> Weißt du den Zug, kommt sie in immer größeren Abständen wieder (Tage, Wochen, Monate) – vergisst du ihn, bald wieder.</li>
          <li><b>Tagespensum:</b> höchstens {settings.srs.dailyBudget || 'beliebig viele'} Abfragen pro Tag, die wichtigsten zuerst. Neues kommt nur dazu, wenn noch Platz ist; der Rest wartet ohne Schaden.</li>
          <li><b>Ablauf:</b> Die letzten Züge werden vorgespielt, dann ziehst du. Falsch? Der richtige Zug wird gezeigt, du spielst ihn nach und die Karte kommt in der Sitzung noch einmal.</li>
          <li><b>Bewertung automatisch:</b> schnell und richtig = längere Pause, langsam = kürzere. Es zählt nur die erste Antwort.</li>
          <li>Funktioniert offline. Feineinstellungen unter Einstellungen → Training.</li>
        </ul>
      </details>
    </div>
  );
}

// ------------------------------------------------------------ Sitzung

function Runner({
  saved,
  onExit,
  onPause,
  onChange,
  more,
}: {
  saved: SavedSession;
  onExit: () => void;
  onPause: () => void;
  onChange: () => void;
  /** Angebote nach dem Ende („Weiter wiederholen“, „10 weitere neue“) */
  more: { label: string; run: () => void }[];
}) {
  const session: Session = saved.session;
  const startedAt = saved.startedAt;
  const rep = currentRep()!;
  const graph = useApp((s) => s.graph);
  const cards = useApp((s) => s.cards);
  const moves = useApp((s) => s.moves);
  const settings = useApp((s) => s.settings);
  const notation = settings.ui.notation;
  const [, force] = useState(0);
  const [phase, setPhase] = useState<Phase>('context');
  const [ctxIdx, setCtxIdx] = useState(0);
  const [wrongUci, setWrongUci] = useState<string | undefined>();
  const [boardFen, setBoardFen] = useState(START_FEN);
  const [lastUci, setLastUci] = useState<string | undefined>();
  const askAt = useRef(0);
  const [nextDue, setNextDue] = useState<number | undefined>();
  /** Zurückgehen: Index in den Stellungen dieser Karte (undefined = aktuelle Stellung, Brett spielbar) */
  const [view, setView_] = useState<number | undefined>();
  /** Nach dem Zurückgehen kein automatisches Weiter mehr – stattdessen Knopf */
  const [browsed, setBrowsed] = useState(false);
  const autoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Schalter „Automatisch weiter“ (pro Gerät). Aus = nach jeder Antwort stehen bleiben (Karte in Ruhe ansehen). */
  const [auto, setAuto_] = useState(loadAuto);
  const autoRef = useRef(auto);
  autoRef.current = auto;
  /** Läuft gerade der Auto-Weiter-Timer? Sonst zeigt die Karte „Weiter“. */
  const [autoPending, setAutoPending] = useState(false);
  const stopAuto = () => {
    clearTimeout(autoTimer.current);
    setAutoPending(false);
  };
  const startAuto = (ms: number) => {
    clearTimeout(autoTimer.current);
    setAutoPending(true);
    autoTimer.current = setTimeout(() => next(), ms);
  };
  const toggleAuto = () => {
    const on = !auto;
    setAuto_(on);
    saveAuto(on);
    if (!on) stopAuto();
  };
  const navRef = useRef<{ back: () => void; fwd: () => void }>({ back: () => {}, fwd: () => {} });
  const lastReview = useRef<{ prev: Card; uid: string } | undefined>(undefined);
  const answered = useRef(false);
  const stats = useRef(saved.stats); // dasselbe Objekt wie in der gespeicherten Sitzung
  const scheduler = useMemo(() => new Scheduler(settings.srs.desiredRetention), [settings.srs.desiredRetention]);
  // Wichtige Linien: höhere Ziel-Erinnerung → kürzere Abstände, also öfter abgefragt
  const schedulerImp = useMemo(() => new Scheduler(importantRetention(settings.srs.desiredRetention)), [settings.srs.desiredRetention]);
  // Weniger wichtige Linien: niedrigere Ziel-Erinnerung → längere Abstände, also seltener abgefragt
  const schedulerMinor = useMemo(() => new Scheduler(minorRetention(settings.srs.desiredRetention)), [settings.srs.desiredRetention]);
  const lm = useLineMarks();
  /** Stellung nach meinem letzten richtigen Zug – schließt die nächste Karte daran an, wird nur der Gegnerzug gespielt */
  const prevEnd = useRef<string | undefined>(undefined);
  const impRun = useMemo(() => trainImportant(lm), [lm]);
  // Fokus-Modus am Handy: Brett ganz oben. Block-Körper nötig – scrollTo gibt in neuem Chromium ein Promise zurück,
  // das React sonst als Aufräumfunktion aufrufen würde (Absturz).
  const inertRun = useInert();
  useEffect(() => {
    if (!inertRun) {
      window.scrollTo(0, 0); // Vorschau-Seite (Wischen) darf die echte nicht verschieben
      document.querySelector('.pages > .active')?.scrollTo(0, 0);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => clearTimeout(autoTimer.current), []);

  const step = currentStep(session);
  const card = step ? [...cards.values()].find((c) => c.id === step.cardId) : undefined;
  const move = card ? moves.get(card.posKey) : undefined;
  const item = step ? session.items[step.cardId] : undefined;

  // Kontext: Stellungen entlang des Pfads, letzte contextPlies Halbzüge.
  // Nur an stabile Werte gekoppelt – sonst würde das Speichern der Bewertung (neues Kartenobjekt
  // im Store) den Schritt zurücksetzen und die Stellung erneut vorspielen.
  const cardId = card?.id;
  const moveFen = move?.fen;
  const hasMove = !!move;
  const rootFen = graph?.nodes[0].fen ?? START_FEN;
  // Weg zur Stellung: aus der Sitzung, sonst aus dem aktuellen Graphen (Sitzung vor dem ersten Graphen gestartet).
  // Als Text gekoppelt – ein neu gerechneter Graph mit gleichem Weg darf die laufende Karte nicht zurücksetzen.
  const pathKey = (item?.path ?? (card ? pathOf(graph, card.posKey) : undefined))?.join(' ') ?? '';
  const context = useMemo(() => {
    if (!cardId || !hasMove || !moveFen) return [] as { fen: string; uci?: string }[];
    const path = pathKey ? pathKey.split(' ') : undefined;
    if (!path) return [{ fen: moveFen }];
    const fens: { fen: string; uci?: string }[] = [{ fen: rootFen }];
    try {
      for (const u of path) {
        const p = playUci(fens[fens.length - 1].fen, u);
        fens.push({ fen: p.fen, uci: p.uci });
      }
    } catch {
      return [{ fen: moveFen }];
    }
    return fens.slice(Math.max(0, fens.length - 1 - settings.srs.contextPlies));
  }, [cardId, hasMove, moveFen, pathKey, rootFen, settings.srs.contextPlies]);

  // Neuer Schritt → Kontext abspielen
  useEffect(() => {
    if (!step || !context.length) return;
    answered.current = false;
    stopAuto();
    setView_(undefined);
    setBrowsed(false);
    setNextDue(undefined);
    setWrongUci(undefined);
    setPhase('context');
    const instant = prefersReducedMotion() || context.length === 1;
    // Schließt die Karte an meinen letzten Zug an (Linie, „Linien zusammen“)? Dann nur noch den Gegnerzug zeigen.
    const cont = prevEnd.current;
    prevEnd.current = undefined;
    const contIdx = cont ? context.findIndex((c) => posKeyOf(c.fen) === cont) : -1;
    const startIdx = instant ? context.length - 1 : contIdx >= 0 ? contIdx : 0;
    setCtxIdx(startIdx);
    setBoardFen(context[startIdx].fen);
    setLastUci(context[startIdx].uci);
    if (instant) {
      setPhase('ask');
      askAt.current = performance.now();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.index, step?.cardId, context]);

  useEffect(() => {
    if (phase !== 'context' || ctxIdx >= context.length - 1) return;
    const t = setTimeout(() => {
      const i = ctxIdx + 1;
      setCtxIdx(i);
      setBoardFen(context[i].fen);
      setLastUci(context[i].uci);
      if (i >= context.length - 1) {
        setPhase('ask');
        askAt.current = performance.now();
      }
    }, ctxIdx === 0 ? 650 : 450);
    return () => clearTimeout(t);
  }, [phase, ctxIdx, context]);

  // Karten ohne Eintrag (gelöscht) überspringen
  useEffect(() => {
    if (step && (!card || !move)) {
      answer(session, true);
      force((x) => x + 1);
    }
  }, [step, card, move, session]);

  // Antwort wird erst beim Weitergehen an die Sitzung gemeldet (sonst springt die Anzeige sofort zur nächsten Karte)
  const pendingAnswer = useRef<boolean | undefined>(undefined);
  const next = useCallback(() => {
    clearTimeout(autoTimer.current);
    setAutoPending(false);
    if (pendingAnswer.current === undefined) return;
    answer(session, pendingAnswer.current);
    pendingAnswer.current = undefined;
    persistSession(saved);
    force((x) => x + 1);
    onChange();
  }, [onChange, session]);

  const record = async (correct: boolean, ms: number, wrong?: string) => {
    if (!card || !step) return;
    // Wiederholung in derselben Sitzung (2. Versuch) übt nur: Der Langzeitstand hängt allein an der Erstantwort,
    // sonst zählte ein Fehler doppelt bzw. ein „gewusst“ direkt nach dem Vorsagen als echtes Wissen.
    if (step.attempt === 2) return;
    const rating = ratingFor(correct, ms, settings.srs);
    const mode = session.mode;
    // Linien-Modus: nur Fehler fließen in FSRS ein (bewusst dieselbe Linie am Stück)
    if (mode === 'line' && correct) return;
    const fresh = await repo.db.cards.get(card.id);
    if (!fresh) return;
    // Allererste Antwort höchstens „gut“: ein schneller Zufallstreffer bei einer neuen Karte soll nicht gleich 10 Tage Pause bringen
    const rated = isNew(fresh.srs) && rating === 4 ? 3 : rating;
    const srs = (impRun.has(fresh.posKey) ? schedulerImp : lm.minor.has(fresh.posKey) ? schedulerMinor : scheduler).review(fresh.srs, mode === 'line' ? 1 : rated, Date.now());
    if (correct) setNextDue(srs.due);
    const uid = await repo.saveReview(fresh, srs, {
      cardId: card.id,
      repertoireId: rep.id,
      posKey: card.posKey,
      at: Date.now(),
      rating: mode === 'line' ? 1 : rated,
      correct,
      msToAnswer: Math.round(ms),
      wrongMoveUci: wrong,
      mode,
    });
    lastReview.current = { prev: fresh, uid };
    useApp.setState((s) => {
      const m = new Map(s.cards);
      m.set(card.posKey, { ...fresh, srs });
      return { cards: m };
    });
  };

  // „Verklickt“: falsche Bewertung zurücknehmen und als richtig werten (ohne Relearning in dieser Sitzung)
  const misclick = async () => {
    const lr = lastReview.current;
    if (!lr || !move || phase !== 'wrong' || step?.attempt === 2) return;
    lastReview.current = undefined;
    await repo.undoReview(lr.prev, lr.prev.srs, lr.uid);
    stats.current.wrong = Math.max(0, stats.current.wrong - 1);
    stats.current.right++;
    // Als „gut“ werten (Zeit nicht mehr aussagekräftig)
    await record(true, (settings.srs.easyMs + settings.srs.hardMs) / 2);
    pendingAnswer.current = true;
    setWrongUci(undefined);
    setPhase('fixed');
    if (autoRef.current && !browsed) startAuto(session.mode === 'line' ? AUTO_MS_LINE : AUTO_MS);
  };

  const onMove = (uci: string) => {
    if (!move || !step) return;
    const questionFen = context[context.length - 1].fen;
    let played;
    try {
      played = playUci(questionFen, uci);
    } catch {
      return;
    }
    const correct = played.uci === move.uci;

    if (step.kind === 'show' || phase === 'wrong') {
      // Nachspielen des richtigen Zugs
      if (correct) {
        setBoardFen(played.fen);
        setLastUci(played.uci);
        setPhase('fixed');
        prevEnd.current = posKeyOf(played.fen);
        if (step.kind === 'show') {
          pendingAnswer.current = true;
          if (autoRef.current) startAuto(500);
        } else if (autoRef.current && !browsed) startAuto(session.mode === 'line' ? AUTO_MS_LINE : AUTO_MS); // nach Fehler nachgespielt
      } else {
        setBoardFen(questionFen);
      }
      return;
    }
    if (phase !== 'ask' || answered.current) return;
    answered.current = true;
    const ms = performance.now() - askAt.current;
    void record(correct, ms, correct ? undefined : played.uci);
    pendingAnswer.current = correct;
    buzz(correct ? 12 : [35, 60, 35]);
    if (correct) {
      if (step.attempt === 1) stats.current.right++; // Trefferquote: nur die erste Antwort zählt
      burst();
      setBoardFen(played.fen);
      setLastUci(played.uci);
      setPhase('right');
      prevEnd.current = posKeyOf(played.fen);
      // automatisch weiter – nicht, wenn man gerade blättert
      if (!browsed && autoRef.current) startAuto(session.mode === 'line' ? AUTO_MS_LINE : AUTO_MS);
    } else {
      if (step.attempt === 1) stats.current.wrong++;
      setWrongUci(played.uci);
      setBoardFen(questionFen);
      setLastUci(context[context.length - 1].uci);
      setPhase('wrong');
    }
  };

  useEffect(
    () => () => {
      if (pendingAnswer.current !== undefined) {
        answer(session, pendingAnswer.current);
        pendingAnswer.current = undefined;
      }
      persistSession(saved);
    },
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // Enter = weiter, ← → = in den Stellungen dieser Karte blättern
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (inertRun) return;
      if (e.key === 'Enter' && (phase === 'right' || phase === 'fixed')) next();
      if (e.key === 'ArrowLeft') navRef.current.back();
      if (e.key === 'ArrowRight') navRef.current.fwd();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, next, inertRun]);

  if (isFinished(session)) {
    const dur = Math.round((Date.now() - startedAt) / 1000);
    const total = stats.current.right + stats.current.wrong;
    return (
      <div className="page trainer-done">
        <DoneMoment rate={total ? stats.current.right / total : 0} total={total} />
        <h1>Sitzung beendet</h1>
        <div className="train-cards">
          <div className="tile"><b>{stats.current.right}</b><span>richtig</span></div>
          <div className="tile"><b>{stats.current.wrong}</b><span>falsch</span></div>
          <div className="tile"><b>{total ? Math.round((100 * stats.current.right) / total) : 0} %</b><span>Trefferquote</span></div>
          <div className="tile"><b>{Math.floor(dur / 60)}:{String(dur % 60).padStart(2, '0')}</b><span>Dauer</span></div>
        </div>
        <div className="row-actions center">
          {more.map((m) => (
            <button key={m.label} className="btn big" onClick={m.run}>
              {m.label}
            </button>
          ))}
          <button className="btn primary big" onClick={onExit}>Fertig</button>
        </div>
      </div>
    );
  }

  if (!step || !card || !move) return <p className="hint pad">…</p>;

  const isShow = step.kind === 'show';
  const questionFen = context[context.length - 1]?.fen ?? move.fen;
  const ply = plyOfFenSafe(questionFen);
  const relearns = session.steps.filter((st) => st.attempt === 2).length;
  const nodeId = graph?.byPosKey.get(card.posKey);
  const openingName = nodeId !== undefined ? graph!.nodes[nodeId].name : undefined;
  const shapes: DrawShape[] = [];
  const correctSq = uciSquares(move.uci);
  if ((isShow && phase !== 'context') || phase === 'wrong') {
    if (correctSq) shapes.push({ orig: correctSq[0], dest: correctSq[1], brush: 'mine' });
    const w = uciSquares(wrongUci);
    if (w && phase === 'wrong') shapes.push({ orig: w[0], dest: w[1], brush: 'wrong' });
  }
  const askable = phase === 'ask' || phase === 'wrong' || (isShow && phase !== 'context' && phase !== 'fixed');
  const progress = session.index / session.steps.length;
  const highlights = phase === 'right' && correctSq ? new Map<Key, string>([[correctSq[1], 'flash-ok']]) : undefined;

  // Zurückgehen: vorgespielte Stellungen dieser Karte, nach der Antwort samt Stellung nach dem eigenen Zug
  const answeredNow = phase === 'right' || phase === 'fixed';
  const navList = answeredNow ? [...context, { fen: boardFen, uci: lastUci }] : context;
  const viewing = view !== undefined && view < navList.length - 1 ? navList[view] : undefined;
  const at = viewing ? view! : navList.length - 1;
  const canBack = phase !== 'context' && at > 0;
  const canFwd = !!viewing;
  const goBack = () => {
    if (!canBack) return;
    stopAuto();
    setBrowsed(true);
    setView_(at - 1);
  };
  const goFwd = () => {
    if (canFwd) setView_(at + 1 >= navList.length - 1 ? undefined : at + 1);
  };
  navRef.current = { back: goBack, fwd: goFwd };
  // Bewertung nach dem richtigen Zug (Lichess-Cloud bzw. lokal) – nach der Antwort
  let evalFen: string | undefined;
  if (phase === 'right' || phase === 'wrong' || phase === 'fixed') {
    try {
      evalFen = playUci(questionFen, move.uci).fen;
    } catch {
      evalFen = undefined;
    }
  }

  return (
    <div
      className="trainer"
      data-step-kind={step.kind}
      data-attempt={step.attempt}
      data-card={card.id}
      data-phase={phase}
      data-answer={import.meta.env.DEV ? move.uci : undefined}
      data-fen={import.meta.env.DEV ? questionFen : undefined}
      data-orientation={rep.color}
    >
      <div className="train-top">
        <button className="btn ghost small" data-tour="train-pause" onClick={onPause} title="Sitzung unterbrechen – später an derselben Stelle fortsetzen">Pause</button>
        <div className="progress" aria-label={`Fortschritt ${session.index} von ${session.steps.length}`}>
          <i style={{ width: `${progress * 100}%` }} />
        </div>
        <span className="count" title={relearns ? `${session.steps.length - relearns} Karten + ${relearns} Wiederholung${relearns === 1 ? '' : 'en'} nach Fehlern` : undefined}>
          {Math.min(session.index + 1, session.steps.length)}/{session.steps.length}
          {relearns > 0 && <small className="count-sub"> · {relearns}× nochmal</small>}
        </span>
      </div>
      <div className="train-board" data-tour="train-board">
        <Board
          fen={viewing ? viewing.fen : boardFen}
          orientation={rep.color}
          lastMove={uciSquares(viewing ? viewing.uci : lastUci)}
          movable={askable && !viewing ? rep.color : 'none'}
          shapes={viewing ? undefined : shapes}
          onMove={onMove}
          highlights={viewing ? undefined : highlights}
          animationMs={180}
        />
      </div>
      <div className="train-nav">
        {phase !== 'context' && navList.length > 1 && (
          <>
          <button className="btn icon" onClick={goBack} disabled={!canBack} aria-label="Stellung zurück (←)" title="Stellung zurück (←)" data-testid="train-back">
            <Icon name="prev" />
          </button>
          <button className="btn icon" onClick={goFwd} disabled={!canFwd} aria-label="Stellung vor (→)" title="Stellung vor (→)" data-testid="train-fwd">
            <Icon name="next" />
          </button>
          {viewing && <span className="hint small">Ansicht – {phase === 'ask' || phase === 'wrong' ? 'zum Ziehen ganz nach vorn' : 'nur ansehen'}</span>}
          </>
        )}
        <button
          type="button"
          role="switch"
          aria-checked={auto}
          className={`auto-switch ${auto ? 'on' : ''}`}
          onClick={toggleAuto}
          title={auto ? 'Nach richtigem Zug automatisch weiter – antippen, um nach jeder Karte anzuhalten' : 'Nach jeder Karte anhalten – antippen für automatisch weiter'}
          data-testid="train-auto"
        >
          <span className="auto-label">Auto-Weiter</span>
          <span className="auto-track" aria-hidden="true">
            <i />
          </span>
          <span className="auto-state">{auto ? 'an' : 'aus'}</span>
        </button>
      </div>
      <div className={`train-feedback ${phase} ${viewing ? 'viewing' : ''}`} aria-live="polite">
        {phase === 'context' && <p className="hint">Stellung entsteht …</p>}
        {phase === 'ask' && !isShow && (
          <p className="q">
            {step.attempt === 2 ? 'Nochmal: ' : ''}Dein Zug? <span className="hint">{session.mode === 'line' ? 'Linie' : session.mode === 'new' ? 'Neu' : 'Wiederholung'}</span>
            <span className="q-context" data-testid="train-context">
              {rep.color === 'white' ? 'Du spielst Weiß' : 'Du spielst Schwarz'}
              {openingName ? ` · ${openingName}` : ''}
            </span>
          </p>
        )}
        {isShow && phase !== 'context' && phase !== 'fixed' && (
          <div>
            <p className="q">
              Neu: Hier spielst du <b className="me">{moveNumberPrefix(ply) + displaySan(move.san, notation)}</b> – spiel ihn nach.
            </p>
            {move.note && <p className="note">{move.note}</p>}
          </div>
        )}
        {phase === 'right' && (
          <div>
            <p className="ok big"><Icon name="check" />Richtig</p>
            {nextDue !== undefined && <p className="hint next-due">Kommt wieder {dueLabel(nextDue)}.</p>}
            {move.note && <p className="note">{move.note}</p>}
            {!autoPending && <button className="btn primary big" onClick={next}>Weiter</button>}
          </div>
        )}
        {phase === 'wrong' && (
          <div>
            <p className="bad big"><Icon name="x" />Richtig ist {moveNumberPrefix(ply) + displaySan(move.san, notation)}</p>
            <p className="hint">
              {step.attempt === 2 || session.mode === 'line' ? 'Spiel den richtigen Zug nach.' : 'Spiel den richtigen Zug nach. Die Stellung kommt in dieser Sitzung noch einmal.'}
            </p>
            {session.mode !== 'line' && step.attempt === 1 && (
              <button className="link-btn" onClick={() => void misclick()} title="Bewertung zurücknehmen und als richtig werten">
                Verklickt – ich wusste den Zug
              </button>
            )}
            {move.note && <p className="note">{move.note}</p>}
          </div>
        )}
        {phase === 'fixed' && isShow && !autoPending && (
          <div>
            <p className="ok">Gemerkt.</p>
            <button className="btn primary big" onClick={next}>Weiter</button>
          </div>
        )}
        {phase === 'fixed' && !isShow && (
          <div>
            <p className="ok">Gut – gemerkt.</p>
            {!autoPending && <button className="btn primary big" onClick={next}>Weiter</button>}
          </div>
        )}
        {evalFen && <TrainEval fen={evalFen} san={moveNumberPrefix(ply) + displaySan(move.san, notation)} />}
        {(phase === 'right' || phase === 'wrong' || phase === 'fixed') && <StudyOrigin posKey={card.posKey} uci={move.uci} color={rep.color} ply={ply} />}
        <div className="train-marks" data-testid="train-marks">
          <MarkToggles posKey={card.posKey} compact />
        </div>
        <button className="link-btn small" onClick={() => { gotoPosKey(card.posKey, move.fen); setView('build'); }}>
          Stellung im Repertoire öffnen
        </button>
      </div>
    </div>
  );
}

const AUTO_KEY = 'replab.trainAuto';
/** Wartezeit bis Auto-Weiter: 1,4 s (Erfolg kurz sichtbar), auch mit Notiz – wer lesen will, schaltet Auto-Weiter aus. */
const AUTO_MS = 1400;
/** Linie üben: gleich weiter mit dem Gegnerzug */
const AUTO_MS_LINE = 500;

const ORDER_KEY = 'replab.trainGrouped';
const RECENT_KEY = 'replab.lineRecent';
function readFlag(key: string, def: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? def : v === '1';
  } catch {
    return def;
  }
}
function writeFlag(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    /* privat/blockiert */
  }
}
/** Endstellungen der zuletzt geübten Linien (Linie üben wählt sie seltener) */
function readRecentLines(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function writeRecentLines(keys: string[]) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(keys));
  } catch {
    /* privat/blockiert */
  }
}
function loadAuto(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) !== '0';
  } catch {
    return true;
  }
}
function saveAuto(on: boolean) {
  try {
    localStorage.setItem(AUTO_KEY, on ? '1' : '0');
  } catch {
    /* privat/blockiert */
  }
}

/** Bewertung nach dem richtigen Zug – dezent, aus Sicht von Weiß, mit Tiefe und Quelle. */
function TrainEval({ fen, san }: { fen: string; san: string }) {
  const { data, running } = useDeepEval(fen, true);
  const s = whiteScore(fen, data);
  return (
    <p className="train-eval" data-testid="train-eval" title="Bewertung aus Sicht von Weiß">
      <span className="hint">Bewertung nach {san}:</span> <b className="ev">{s ? formatEval(s.cp, s.mate) : running ? '…' : '–'}</b>
      {data && (
        <span className="hint small">
          {' '}
          Tiefe {data.depth} · {data.source === 'cloud' ? 'Lichess-Cloud' : 'Stockfish'}
          {running ? ' …' : ''}
        </span>
      )}
    </p>
  );
}

/** Abschluss: Häkchen zeichnet sich; bei guter Quote (≥ 80 %, mind. 3 Karten) einmal Konfetti. */
/** Nach der Antwort: Steht die Stellung in einer meiner Studien – mit demselben Zug (Herkunft) oder einem anderen? */
function StudyOrigin({ posKey, uci, color, ply }: { posKey: string; uci: string; color: 'white' | 'black'; ply: number }) {
  const sugg = useStudySuggestions(posKey, color);
  const notation = useApp((s) => s.settings.ui.notation);
  if (!sugg.length) return null;
  return (
    <div className="study-origin" data-testid="study-origin">
      {sugg.map((s) => {
        const same = s.moves.find((m) => m.uci === uci);
        const other = s.moves.filter((m) => m.uci !== uci);
        return (
          <p key={s.studyId}>
            <Icon name="book" />{' '}
            {same ? (
              <>
                Aus deiner Studie <b>„{s.studyName}“</b>
                {same.comment && <span className="hint"> – {same.comment}</span>}
              </>
            ) : (
              <>
                In deiner Studie <b>„{s.studyName}“</b> steht hier {other.map((m) => moveNumberPrefix(ply) + displaySan(m.san, notation)).join(', ')}
              </>
            )}
          </p>
        );
      })}
    </div>
  );
}

function DoneMoment({ rate, total }: { rate: number; total: number }) {
  useEffect(() => {
    if (total < 3 || rate < 0.8) return;
    const t = setTimeout(confetti, 450); // nach dem Häkchen; Abbruch verhindert doppeltes Konfetti (StrictMode)
    return () => clearTimeout(t);
  }, [rate, total]);
  return (
    <svg className="done-check" viewBox="0 0 92 92" aria-hidden>
      <circle cx="46" cy="46" r="40" pathLength={1} />
      <path d="M28 47l12 12 24-26" pathLength={1} />
    </svg>
  );
}

/** Konfetti-Schnipsel per Web Animations (räumt sich selbst auf, respektiert „weniger Bewegung“). */
function confetti() {
  if (prefersReducedMotion() || typeof document.body.animate !== 'function') return;
  const box = document.createElement('div');
  box.className = 'confetti';
  document.body.appendChild(box);
  const css = getComputedStyle(document.documentElement);
  const colors = ['--acc', '--me', '--opp', '--gap'].map((v) => css.getPropertyValue(v).trim() || '#1b75b7');
  const w = window.innerWidth;
  for (let i = 0; i < 70; i++) {
    const el = document.createElement('i');
    el.style.left = `${w / 2 + (Math.random() - 0.5) * 80}px`;
    el.style.top = '38%';
    el.style.background = colors[i % colors.length];
    box.appendChild(el);
    const dx = (Math.random() - 0.5) * w * 0.9;
    const dy = -(160 + Math.random() * 260);
    el.animate(
      [
        { transform: 'translate(0,0) rotate(0deg)', opacity: 1 },
        { transform: `translate(${dx * 0.6}px, ${dy}px) rotate(${Math.random() * 360}deg)`, opacity: 1, offset: 0.45 },
        { transform: `translate(${dx}px, ${dy + 520}px) rotate(${Math.random() * 720}deg)`, opacity: 0 },
      ],
      { duration: 1400 + Math.random() * 900, easing: 'cubic-bezier(.2,.7,.4,1)', fill: 'forwards' },
    );
  }
  setTimeout(() => box.remove(), 2600);
}

/** „in 3 Tagen“, „morgen“, „in 10 Minuten“ – für die Anzeige nach einer Antwort. */
function dueLabel(due: number): string {
  const ms = due - Date.now();
  const min = Math.round(ms / 60000);
  if (min < 60) return min <= 1 ? 'in einer Minute' : `in ${min} Minuten`;
  const h = Math.round(ms / 3600000);
  if (h < 20) return h === 1 ? 'in einer Stunde' : `in ${h} Stunden`;
  const d = Math.round(ms / 86400000);
  if (d <= 1) return 'morgen';
  if (d < 45) return `in ${d} Tagen`;
  const mo = Math.round(d / 30);
  return mo < 12 ? `in ${mo} Monaten` : 'in über einem Jahr';
}

function plyOfFenSafe(fen: string) {
  try {
    return plyOfFen(fen);
  } catch {
    return 0;
  }
}
