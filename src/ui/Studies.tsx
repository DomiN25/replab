// Studien-Reiter: Studien ablegen, ansehen, zuschneiden (Äste entfernen, Züge wählen, Kapitel abwählen)
// und erst dann ins Repertoire übernehmen. Das Original-PGN bleibt unverändert; Bearbeitungen liegen daneben.
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { DrawShape } from 'chessground/draw';
import { Board, uciSquares } from './Board';
import { scrollPageTo, useRevealBoard } from './revealBoard';
import { Icon } from './Icon';
import { useInert } from './inert';
import { Modal, trapFocus } from './Modal';
import { useBackClose } from './backClose';
import { useEngine, useMediaQuery } from './hooks';
import { EvalBar } from './EvalBar';
import { CheckPanel, LearnCard, LearnControls, LearnPlan, lineLabel, useLearn } from './StudyLearn';
import { adoptable } from '../core/studyCards';
import { lichessToken, lineFromUcis, loadRepData, reloadRepertoires, selectRepertoire, setLine, setView, toast, useApp } from './store';
import { repo } from '../data/repo';
import { buildStudyTree, cutKey, guessColor, pgnOrientation, planImport, studyStart, type ExistingEntry } from '../core/pgn';
import { coverSummary, pathCoverage, stepState, type RepState, type StepCover } from '../core/repCoverage';
import { activeChapters, chapterEntry, firstExcluded, keysFrom, nextUnseen, nodeView, readingOrder, skipNotChosen, studyFilter, subtreeSize, type PathStep } from '../core/study';
import type { ImportPlan } from '../core/pgn';
import { displaySan, moveNumberPrefix, plyOfFen } from '../core/chess';
import { fetchStudyPgn, parseStudyUrl, studyName } from '../services/lichessStudy';
import type { Color, Study } from '../core/types';

/** PGN als Studie ablegen und im Studien-Reiter öffnen (auch aus dem Import-Dialog). */
export async function saveAsStudy(pgn: string, name: string, source?: string, color?: Color): Promise<void> {
  const c = color ?? pgnOrientation(pgn) ?? guessColor(pgn) ?? 'white';
  const st = await repo.createStudy({ name: name || studyName(pgn) || 'Studie', color: c, pgn, source });
  useApp.setState({ studyId: st.id });
  setView('studies');
  toast(`Studie „${st.name}“ gespeichert`, 'ok');
}

export function Studies() {
  const studyId = useApp((s) => s.studyId);
  return studyId ? <StudyEditor key={studyId} id={studyId} /> : <StudyList />;
}

// ------------------------------------------------------------ Liste

function StudyList() {
  const repertoires = useApp((s) => s.repertoires);
  const [list, setList] = useState<Study[] | undefined>();
  const [adding, setAdding] = useState(() => {
    const want = !!useApp.getState().studyAdd;
    if (want) useApp.setState({ studyAdd: false });
    return want;
  });
  const [del, setDel] = useState<Study | undefined>();
  const today = useApp((s) => s.today);
  const reload = () => void repo.listStudies().then(setList);
  useEffect(reload, []);

  return (
    <div className="page studies">
      <header className="page-head">
        <h1>Studien</h1>
        {!!list?.length && (
          <div className="tools">
            <button className="btn primary" data-tour="study-new" onClick={() => setAdding(true)}>
              <Icon name="plus" /> Studie hinzufügen
            </button>
          </div>
        )}
      </header>
      <p className="page-lead">Studien ansehen, zuschneiden und erst dann ins Repertoire übernehmen.</p>
      <details className="explain">
        <summary>
          <Icon name="info" /> Wie funktionieren Studien?
        </summary>
        <p>
          Hier liegen Studien, bevor sie ins Repertoire kommen: ansehen, nicht gewünschte Äste entfernen, bei mehreren eigenen Zügen einen wählen – und erst dann
          übernehmen. Nur die übernommenen Stellungen werden Lernkarten. Studien samt Bearbeitung und Fortschritt sind in der JSON-Sicherung und – wenn verbunden – im
          Google-Drive-Sync.
        </p>
      </details>
      {list === undefined ? null : list.length === 0 ? (
        <div className="empty card empty-cta">
          <Icon name="book" />
          <p>Noch keine Studie. Füge eine per Lichess-Link, Datei oder eingefügtem PGN hinzu – du kannst sie erst ansehen und zuschneiden.</p>
          <button className="btn primary big" onClick={() => setAdding(true)}>
            <Icon name="plus" /> Studie hinzufügen
          </button>
        </div>
      ) : (
        <ul className="study-list">
          {list.map((st) => {
            const chapters = (st.pgn.match(/^\[Event /gm) ?? []).length;
            const last = st.added?.[st.added.length - 1];
            const repName = last && repertoires.find((r) => r.id === last.repertoireId)?.name;
            return (
              <li key={st.id} className="card study-item">
                <button className="study-open" data-tour="study-card" onClick={() => useApp.setState({ studyId: st.id })}>
                  <span className={`kdot ${st.color}`} aria-hidden />
                  <span className="study-meta">
                    <b>{st.name}</b>
                    <small>
                      {st.color === 'white' ? 'Weiß' : 'Schwarz'} · {chapters} Kapitel
                      {!!st.linesDone?.length && ` · ${st.linesDone.length} ${st.linesDone.length === 1 ? 'Linie' : 'Linien'} verstanden`}
                      {st.cuts.length > 0 && ` · ${st.cuts.length} ${st.cuts.length === 1 ? 'Ast' : 'Äste'} entfernt`}
                      {last && ` · übernommen in „${repName ?? 'Repertoire'}“ (+${last.entries})`}
                    </small>
                  </span>
                  {(() => {
                    const due = today?.studies.find((x) => x.id === st.id)?.due ?? 0;
                    return due > 0 ? <span className="tag due" title="fällige Abfragen in dieser Studie">{due} fällig</span> : null;
                  })()}
                  <Icon name="next" />
                </button>
                <button className="btn small ghost danger" aria-label={`${st.name} löschen`} onClick={() => setDel(st)}>
                  <Icon name="trash" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {adding && <StudyAddDialog onClose={() => setAdding(false)} />}
      {del && (
        <Modal
          title={`Studie „${del.name}“ löschen?`}
          onClose={() => setDel(undefined)}
          actions={[
            {
              label: 'Löschen',
              kind: 'danger',
              onClick: () => {
                void repo.deleteStudy(del.id).then(reload);
                setDel(undefined);
              },
            },
            { label: 'Abbrechen', kind: 'ghost', onClick: () => setDel(undefined) },
          ]}
        >
          <p>Die Studie und deine Bearbeitungen werden gelöscht. Was du schon ins Repertoire übernommen hast, bleibt dort.</p>
        </Modal>
      )}
    </div>
  );
}

function StudyAddDialog({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [source, setSource] = useState<string | undefined>();
  const [color, setColor] = useState<Color | ''>('');
  const [busy, setBusy] = useState(false);
  const ref = parseStudyUrl(url);
  useBackClose(true, onClose);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab') trapFocus(e, box.current);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const detected = useMemo(() => (text.trim() ? pgnOrientation(text) ?? guessColor(text) : undefined), [text]);

  const load = async () => {
    if (!ref) return;
    setBusy(true);
    try {
      const pgn = await fetchStudyPgn(ref, lichessToken() || undefined);
      setText(pgn);
      setName(studyName(pgn) ?? 'Lichess-Studie');
      setSource(url.trim());
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal wide" role="dialog" aria-modal="true" aria-label="Studie hinzufügen" ref={box} onClick={(e) => e.stopPropagation()}>
        <h2>Studie hinzufügen</h2>
        <div className="field">
          <span>Lichess-Studie (Link)</span>
          <div className="row-actions" style={{ margin: 0 }}>
            <input type="url" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://lichess.org/study/…" aria-label="Lichess-Studienlink" />
            <button className="btn" disabled={!ref || busy} onClick={() => void load()}>
              {busy ? 'Lädt …' : 'Laden'}
            </button>
          </div>
        </div>
        <label className="field">
          <span>oder Datei</span>
          <input
            type="file"
            accept=".pgn,.txt,application/x-chess-pgn,text/plain"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              setText(await f.text());
              setName(f.name.replace(/\.pgn$/i, ''));
              setSource(undefined);
            }}
          />
        </label>
        <label className="field">
          <span>oder PGN einfügen</span>
          <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="[Event &quot;…&quot;] 1. e4 c5 …" />
        </label>
        <div className="grid2">
          <label className="field">
            <span>Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. Anti-Sizilianer" />
          </label>
          <label className="field">
            <span>
              Für {detected && !color && <small>(erkannt: {detected === 'white' ? 'Weiß' : 'Schwarz'})</small>}
              {!detected && !color && text.trim() && <small className="warn"> (nicht erkannt – bitte prüfen)</small>}
            </span>
            <select value={color || detected || 'white'} onChange={(e) => setColor(e.target.value as Color)}>
              <option value="white">Weiß</option>
              <option value="black">Schwarz</option>
            </select>
          </label>
        </div>
        <div className="modal-actions">
          <button
            className="btn primary"
            disabled={!text.trim()}
            onClick={() => {
              void saveAsStudy(text, name, source, (color || detected || 'white') as Color);
              onClose();
            }}
          >
            Als Studie speichern
          </button>
          <button className="btn ghost" onClick={onClose}>Abbrechen</button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ Editor

function StudyEditor({ id }: { id: string }) {
  const repertoires = useApp((s) => s.repertoires);
  const notation = useApp((s) => s.settings.ui.notation);
  const mobile = useMediaQuery('(max-width: 899px)');
  const [st, setSt] = useState<Study | undefined>();
  const [path, setPath] = useState<PathStep[]>([]);
  const [tab, setTab] = useState<'moves' | 'chapters'>('moves');
  const [targetId, setTargetId] = useState<string | undefined>();
  const [existing, setExisting] = useState<Map<string, ExistingEntry>>(new Map());
  const [renaming, setRenaming] = useState(false);
  const boardRef = useRef<HTMLElement>(null);
  const crumbsRef = useRef<HTMLElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void repo.getStudy(id).then((s) => {
      if (!s) useApp.setState({ studyId: undefined });
      else {
        setSt(s);
        setPath(s.lastPath ?? []);
      }
    });
  }, [id]);

  // Speichern gebündelt (die Studie enthält das ganze PGN): kurz nach der letzten Änderung, beim Verlassen sofort
  const latest = useRef<Study | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const persist = (n: Study) => {
    latest.current = n;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      void repo.saveStudy(n);
    }, 500);
  };
  useEffect(() => {
    const flush = () => {
      if (timer.current && latest.current) {
        clearTimeout(timer.current);
        timer.current = undefined;
        void repo.saveStudy(latest.current);
      }
    };
    const onHide = () => document.visibilityState === 'hidden' && flush();
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      flush();
    };
  }, []);

  // Ziel-Repertoire: Hauptrepertoire der Studienfarbe, sonst irgendeins dieser Farbe
  useEffect(() => {
    if (!st || targetId) return;
    const r = repertoires.find((x) => x.color === st.color && x.isMain) ?? repertoires.find((x) => x.color === st.color);
    if (r) setTargetId(r.id);
  }, [st, repertoires, targetId]);
  useEffect(() => {
    if (!targetId) return setExisting(new Map());
    void repo.getMoves(targetId).then((ms) => setExisting(new Map(ms.map((m) => [m.posKey, { uci: m.uci, san: m.san, note: m.note, tags: m.tags }]))));
  }, [targetId]);

  const tree = useMemo(() => (st ? buildStudyTree(st.pgn) : undefined), [st?.pgn]); // eslint-disable-line react-hooks/exhaustive-deps
  // Nur an die Felder koppeln, die wirklich zählen: Jeder Lernschritt/„gesehen“ erzeugt ein neues Studien-Objekt – hinge
  // das hier am ganzen Objekt, würden Linienplan, Lesereihenfolge und Übernahme-Plan bei jedem Zug neu gerechnet (Ruckeln).
  const active = useMemo(
    () => (tree && st ? activeChapters(tree, st) : new Set<number>()),
    [tree, st?.color, st?.skipChapters], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // Übernahme-Plan im Hintergrund (am Handy einige 100 ms bei großen Studien)
  const planInput = useMemo(
    () => (st ? { pgn: st.pgn, color: st.color, choices: st.choices, cuts: st.cuts, skipChapters: st.skipChapters } : undefined),
    [st?.pgn, st?.color, st?.choices, st?.cuts, st?.skipChapters], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const deferredIn = useDeferredValue(planInput);
  const fullPlan = useMemo(() => {
    if (!deferredIn) return undefined;
    return planImport(deferredIn.pgn, deferredIn.color, existing, new Map(Object.entries(deferredIn.choices)), undefined, studyFilter(deferredIn));
  }, [deferredIn, existing]);
  // Übernahme-Dialog: Umfang wählbar (ganze Studie, bis hierher, ab hier, diese Linie, verstandene Linien)
  const [addScope, setAddScope] = useState<AddScope | undefined>();
  const plan = fullPlan; // Gesamtbilanz (Leiste im Plan/Panel)

  const update = (patch: Partial<Study>) =>
    setSt((prev) => {
      if (!prev) return prev;
      const next = { ...prev, ...patch };
      persist(next);
      return next;
    });

  // aktuelle Stellung = Ende des Pfads (ungültige Reste einer gespeicherten Position werden abgeschnitten)
  const { currentKey, validLen } = useMemo(() => {
    if (!tree) return { currentKey: undefined, validLen: 0 };
    let key = tree.root;
    let n = 0;
    for (const step of path) {
      const m = step.key === key ? tree.nodes.get(step.key)?.moves.find((x) => x.uci === step.uci) : undefined;
      if (!m) break;
      key = m.child;
      n++;
    }
    return { currentKey: key, validLen: n };
  }, [tree, path]);
  useEffect(() => {
    if (tree && validLen < path.length) setPath((p) => p.slice(0, validLen));
  }, [tree, validLen, path.length]);

  // Fortschritt: angesehene Stellungen + letzte Position merken
  const order = useMemo(
    () => (tree && st ? readingOrder(tree, st, active, { skip: skipNotChosen(tree, st, active, existing) }) : []),
    [tree, st?.cuts, st?.choices, active, existing], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Fortschritt je Kapitel (für den Kapitel-Reiter)
  const chapterProgress = useMemo(() => {
    const out = new Map<number, { seen: number; total: number }>();
    if (!tree || !st || tab !== 'chapters') return out; // nur berechnen, wenn der Kapitel-Reiter offen ist
    const seen = new Set(st.seen ?? []);
    for (const c of tree.chapters) {
      if (!active.has(c.index)) continue;
      const one = new Set([c.index]);
      const o = readingOrder(tree, st, one, { skip: skipNotChosen(tree, st, one, existing) });
      out.set(c.index, { seen: o.filter((x) => seen.has(x.key)).length, total: o.length });
    }
    return out;
  }, [tree, st?.seen, st?.cuts, st?.choices, active, existing, tab]); // eslint-disable-line react-hooks/exhaustive-deps
  const seenSet = useMemo(() => new Set(st?.seen ?? []), [st?.seen]);
  const seenCount = useMemo(() => order.filter((x) => seenSet.has(x.key)).length, [order, seenSet]);
  useEffect(() => {
    if (!st || !tree || !currentKey || validLen < path.length) return;
    const seen = st.seen ?? [];
    const lastSame = JSON.stringify(st.lastPath ?? []) === JSON.stringify(path);
    if (seen.includes(currentKey) && lastSame) return;
    update({ seen: seen.includes(currentKey) ? seen : [...seen, currentKey], lastPath: path });
  }, [currentKey, path, tree]); // eslint-disable-line react-hooks/exhaustive-deps
  const node = currentKey ? tree?.nodes.get(currentKey) : undefined;
  const evalOn = useApp((s) => s.settings.ui.evalBar !== false);
  const engineSt = useEngine(node?.fen ?? '', evalOn && !!node);
  const view = node && st ? nodeView(node, st, active, existing) : undefined;
  const learn = useLearn({ tree, st, active, existing, update, setPath });
  // Von „Auch heute fällig“ geöffnet: gleich die fälligen Karten abfragen (nur im Lernmodus)
  const learnReady = !!learn?.on && learn.checkAvailable > 0;
  const inert = useInert();
  useEffect(() => {
    if (inert || !learnReady || !useApp.getState().studyCheck) return;
    useApp.setState({ studyCheck: false });
    learn?.startCheck();
  }, [learnReady]); // eslint-disable-line react-hooks/exhaustive-deps
  const learning = !!learn?.on;
  const checking = learning && !!learn?.check;
  const lastStep = path[path.length - 1];
  const lastMove = lastStep && tree ? tree.nodes.get(lastStep.key)?.moves.find((m) => m.uci === lastStep.uci) : undefined;
  const excluded = tree && st ? firstExcluded(tree, path, st, active, existing) : undefined;
  // Abgleich mit dem Ziel-Repertoire: bis wohin ist der Weg schon drin, was wäre neu, was liegt außerhalb?
  const cover = useMemo<StepCover[]>(
    () =>
      tree && st && existing.size
        ? pathCoverage(path.map((p) => ({ key: p.key, uci: p.uci, child: tree.nodes.get(p.key)?.moves.find((m) => m.uci === p.uci)?.child })), st.color, existing)
        : [],
    [tree, path, st?.color, existing], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // Zugleiste: aktuelle Stellung rechts im Blick halten – nur waagerecht (scrollIntoView würde die Seite mitziehen)
  useEffect(() => {
    const nav = crumbsRef.current;
    const cur = nav?.querySelector<HTMLElement>('.cur');
    if (!nav || !cur) return;
    const left = cur.offsetLeft - nav.clientWidth + cur.offsetWidth + 40;
    nav.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
  }, [currentKey, path.length]);

  // Handy: neue Stellung → zurück nach oben, falls das Brett aus dem Bild gescrollt ist
  useRevealBoard(currentKey, boardRef, mobile);

  const go = (uci: string) => {
    if (checking && learn) return learn.checkMove(uci);
    if (learning && learn) {
      if (!learn.play(uci)) toast('Dieser Zug gehört zu keiner Linie, die du lernst (nicht gewählt oder entfernt).', 'info');
      return;
    }
    if (!currentKey || !view?.moves.some((m) => m.uci === uci)) return toast('Dieser Zug kommt in der Studie hier nicht vor.', 'info');
    setPath((p) => [...p, { key: currentKey, uci }]);
  };
  const back = () => (checking ? undefined : learning && learn ? learn.prev() : setPath((p) => p.slice(0, -1)));
  const forward = () => {
    if (checking && learn) return learn.check?.phase === 'wrong' ? learn.checkNext() : undefined;
    if (learning && learn) return learn.atEnd ? undefined : learn.next();
    const next = view?.moves.find((m) => m.status === 'chosen') ?? view?.moves.find((m) => m.status === 'opp') ?? view?.moves[0];
    if (next) go(next.uci);
  };
  const nextOpen = () => {
    if (!currentKey) return;
    const p = nextUnseen(order, seenSet, currentKey);
    if (!p) return toast('Alle Stellungen dieser Studie angesehen.', 'ok');
    setPath(p);
  };
  // Wischen über Brettsteuerung: links = vor, rechts = zurück (nicht in der Variantenleiste, die scrollt selbst)
  const touch = useRef<{ x: number; y: number } | undefined>(undefined);
  const onTouchStart = (e: React.TouchEvent) => {
    touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const t0 = touch.current;
    touch.current = undefined;
    if (!t0 || (e.target as HTMLElement).closest('.var-chips')) return;
    const dx = e.changedTouches[0].clientX - t0.x;
    const dy = e.changedTouches[0].clientY - t0.y;
    if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) (dx < 0 ? forward : back)();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (inert || (e.target as HTMLElement)?.closest('input, textarea, select')) return;
      if (e.key === 'ArrowLeft') back();
      if (e.key === 'ArrowRight') forward();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!st || !tree || !node || !view) return <p className="hint pad">Studie wird geladen …</p>;

  const sanLabel = (fen: string, san: string) => moveNumberPrefix(plyOfFen(fen)) + displaySan(san, notation);
  const curCover: RepState = cover[cover.length - 1]?.state ?? 'in';
  const toggleCut = (uci: string) => {
    const k = cutKey(node.key, uci);
    const has = st.cuts.includes(k);
    const choices = { ...st.choices };
    if (!has && choices[node.key] === uci) delete choices[node.key]; // Wahl auf einen entfernten Zug wäre wirkungslos
    update({ cuts: has ? st.cuts.filter((x) => x !== k) : [...st.cuts, k], choices });
  };
  const choose = (uci: string) => update({ choices: { ...st.choices, [node.key]: uci } });
  const impSet = new Set(st.important ?? []);
  /** Ast (Zug `uci` in Stellung `key`) als wichtig markieren/aufheben – wird zuerst gelernt, bei der Übernahme „Wichtig“ */
  const toggleImpAt = (key: string, uci: string) => {
    const k = cutKey(key, uci);
    const cur = st.important ?? [];
    update({ important: cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k] });
  };
  /** Den gerade gespielten Zug (Ast ab hier) abschneiden: zurück zur Stellung davor */
  const cutCurrent = () => {
    if (!lastStep) return;
    const k = cutKey(lastStep.key, lastStep.uci);
    const choices = { ...st.choices };
    if (choices[lastStep.key] === lastStep.uci) delete choices[lastStep.key];
    update({ cuts: [...st.cuts, k], choices, important: (st.important ?? []).filter((x) => x !== k) });
    setPath(path.slice(0, -1));
    toast('Ast abgeschnitten – er wird weder gelernt noch übernommen.', 'info', { label: 'Rückgängig', run: () => update({ cuts: st.cuts.filter((x) => x !== k) }) });
  };
  const target = repertoires.find((r) => r.id === targetId);
  // Nicht alle Fortsetzungen zeichnen (bei 12 Gegnerzügen unlesbar): gewählter Zug + die häufigsten (meiste Kapitel)
  const learnShape = (): DrawShape[] => {
    const c = learn?.check;
    if (c) {
      const it = c.items[c.i];
      if (c.finished || !it || c.phase === 'ask') return [];
      const sq = uciSquares(it.uci)!;
      return [{ orig: sq[0], dest: sq[1], brush: c.phase === 'wrong' ? 'wrong' : 'mine' }];
    }
    const e = learn?.expected;
    if (!e || (learn.quiz && !learn.hint)) return [];
    const sq = uciSquares(e.uci)!;
    return [{ orig: sq[0], dest: sq[1], brush: view.mine ? 'mine' : 'opp' }];
  };
  const shapes: DrawShape[] = learning ? learnShape() : view.moves
    .filter((m) => m.status !== 'cut')
    .sort((a, b) => Number(b.status === 'chosen') - Number(a.status === 'chosen') || b.chapters.length - a.chapters.length)
    .slice(0, 4)
    .map((m) => {
      const sq = uciSquares(m.uci)!;
      return { orig: sq[0], dest: sq[1], brush: m.status === 'chosen' ? 'mine' : m.status === 'alt' ? 'eng' : 'opp' };
    });

  const commit = async (plan: ImportPlan, whole: boolean) => {
    if (!target) return;
    await repo.applyImport(target.id, plan, 'pgn');
    // Lernstand aus den Studien-Abfragen in die neuen Repertoire-Karten übernehmen (vorhandener bleibt unangetastet)
    const adopt = adoptable(st.cards, plan.entries.map((e) => ({ posKey: e.posKey, uci: e.uci })));
    const adopted = adopt.length ? await repo.adoptStudySrs(target.id, adopt) : 0;
    // Wichtige Äste der Studie → im Repertoire „Wichtig“ (Stellung nach dem Zug; gilt dort für die Linie darunter)
    for (const k of st.important ?? []) {
      if (st.cuts.includes(k)) continue;
      const sp = k.lastIndexOf(' ');
      const child = tree.nodes.get(k.slice(0, sp))?.moves.find((m) => m.uci === k.slice(sp + 1))?.child;
      if (child && plan.entries.some((e) => e.posKey === child || e.posKey === k.slice(0, sp))) await repo.updateMark(target.id, child, { critical: true });
    }
    const entries = plan.stats.newEntries + plan.stats.replaced;
    update({ added: [...(st.added ?? []), { repertoireId: target.id, at: Date.now(), entries }] });
    await reloadRepertoires();
    if (useApp.getState().repId !== target.id) await selectRepertoire(target.id);
    else await loadRepData();
    toast(
      `Übernommen in „${target.name}“: +${plan.stats.newEntries} Einträge${plan.stats.replaced ? `, ${plan.stats.replaced} ersetzt` : ''}${adopted ? ` · Lernstand von ${adopted} Stellungen mitgenommen` : ''}`,
      'ok',
    );
    if (whole) {
      setLine(lineFromUcis(studyStart(st.pgn, st.color)));
      setView('build');
    }
  };
  // Stellungen je Umfang (Schlüssel = Stellung vor dem eigenen Zug)
  const pathKeys = (ps: PathStep[]) => new Set(ps.map((x) => x.key));
  const scopeKeys = (k: AddScope): Set<string> | undefined => {
    if (k === 'all') return undefined;
    if (k === 'upto') return pathKeys(path);
    if (k === 'from') return keysFrom(tree, st, active, path);
    if (!learn) return new Set();
    if (k === 'line') return pathKeys([...learn.line.start, ...learn.line.steps]);
    const keys = new Set<string>();
    for (const l of learn.plan.lines) if (learn.done.has(l.id)) for (const x of [...l.start, ...l.steps]) keys.add(x.key);
    return keys;
  };
  const planFor = (k: AddScope) => {
    if (!fullPlan) return undefined;
    const keys = scopeKeys(k);
    return keys ? restrictPlan(fullPlan, keys) : fullPlan;
  };
  // Vorwahl: im Lernmodus die aktuelle Linie – direkt nach „Verstanden“ (man steht schon am Anfang der nächsten,
  // noch nicht gelernten Linie) aber die verstandenen Linien
  const freshLine = !!learn && learn.step === 0 && !learn.done.has(learn.line.id) && learn.done.size > 0;
  const openAdd = (k?: AddScope) => setAddScope(k ?? (learning ? (freshLine ? 'done' : 'line') : 'all'));

  const crumbs = (
    <nav className="crumbs" aria-label="Zugfolge in der Studie" ref={crumbsRef}>
      <button className={path.length === 0 ? 'cur' : ''} onClick={() => (learning && learn ? learn.again() : setPath([]))} disabled={learning && !!learn?.line.start.length}>
        Start
      </button>
      {path.map((p, i) => {
        const n = tree.nodes.get(p.key)!;
        const m = n.moves.find((x) => x.uci === p.uci)!;
        const off = excluded && i >= excluded.index;
        const ctx = learning && learn && i < learn.line.start.length; // Weg bis zum Abzweig
        return (
          <button
            key={i}
            className={`${i === path.length - 1 ? 'cur' : ''} ${off ? 'off' : ''} ${ctx ? 'ctx' : ''} ${cover[i] ? 'rep-' + cover[i].state : ''}`}
            disabled={!!ctx}
            onClick={() => (learning && learn ? learn.goto(learn.idx, i + 1 - learn.line.start.length) : setPath(path.slice(0, i + 1)))}
          >
            {sanLabel(n.fen, m.san)}
          </button>
        );
      })}
    </nav>
  );

  // Abgleich mit dem Ziel-Repertoire als eine Zeile unter der Zugleiste
  const coverBar = (() => {
    const tgt = repertoires.find((r) => r.id === targetId);
    if (!existing.size || !tgt || !path.length) return undefined;
    const sum = coverSummary(cover);
    const at = (i: number, san?: string) => {
      const n = tree.nodes.get(path[i].key)!;
      return sanLabel(n.fen, san ?? n.moves.find((x) => x.uci === path[i].uci)!.san);
    };
    return (
      <p className={`cover-bar ${sum.kind}`} role="status" data-testid="cover-bar">
        <i aria-hidden />
        {sum.kind === 'in' && (
          <span>
            Im Repertoire „{tgt.name}“{sum.viaTransposition ? ' – über Zugumstellung' : ''}
          </span>
        )}
        {sum.kind === 'new' && (
          <span>
            {sum.from > 0 ? <>Im Repertoire bis {at(sum.from - 1)} · </> : null}
            <b>{sum.from > 0 ? <>ab {at(sum.from)} neu</> : 'Noch nicht im Repertoire'}</b>
          </span>
        )}
        {sum.kind === 'out' && (
          <span>
            <b>Außerhalb</b> – dein Repertoire spielt {at(sum.at, sum.repSan)} statt {at(sum.at)}
          </span>
        )}
        {sum.kind === 'out' && !learn?.on && (
          <button className="link-btn" onClick={() => setPath(path.slice(0, sum.at))}>
            Zur Abzweigung
          </button>
        )}
      </p>
    );
  })();

  const board = (
    <div className="board-row">
      {evalOn && <EvalBar fen={engineSt.fen} lines={engineSt.lines} depth={engineSt.depth} orientation={st.color} />}
      <Board fen={node.fen} orientation={st.color} lastMove={uciSquares(lastStep?.uci)} shapes={shapes} onMove={go} movable="turn" />
    </div>
  );
  const nextMoves = view.moves.filter((m) => m.status !== 'cut');
  const controls = (
    <div className="board-controls study-controls" data-tour="study-controls" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <button className="btn icon" onClick={back} aria-label="Zug zurück" disabled={!path.length}><Icon name="prev" /></button>
      <button className="btn icon" onClick={forward} aria-label="Zug vor" disabled={!nextMoves.length}><Icon name="next" /></button>
      <div className="var-chips" role="group" aria-label="Nächste Züge">
        {nextMoves.length === 0 && <span className="hint">Ende der Linie</span>}
        {nextMoves.map((m, i) => (
          <button
            key={m.uci}
            className={`var-chip ${m.status} ${i === 0 ? 'main' : ''} ${seenSet.has(m.child) ? 'seen' : ''} ${impSet.has(cutKey(node.key, m.uci)) ? 'imp' : ''}`}
            onClick={() => go(m.uci)}
            title={m.comment}
          >
            {sanLabel(node.fen, m.san)}
            {m.comment && <i aria-label="mit Kommentar" />}
          </button>
        ))}
      </div>
    </div>
  );
  const curImp = !!lastStep && impSet.has(cutKey(lastStep.key, lastStep.uci));
  const branchActs = lastStep && lastMove && (
    <div className="branch-acts" data-testid="branch-acts" data-tour="branch-acts">
      <span className="hint">Ast ab {sanLabel(tree.nodes.get(lastStep.key)!.fen, lastMove.san)}:</span>
      <button
        className={`mark-ico ${curImp ? 'on imp' : ''}`}
        aria-pressed={curImp}
        aria-label="Ast wichtig"
        title={curImp ? 'Wichtiger Ast (antippen zum Entfernen)' : 'Als wichtig markieren – wird zuerst gelernt und bei der Übernahme als „Wichtig“ markiert'}
        onClick={() => toggleImpAt(lastStep.key, lastStep.uci)}
        data-testid="branch-imp"
      >
        <Icon name="star" />
      </button>
      <button className="mark-ico" aria-label="Ast abschneiden" title="Ast ab diesem Zug abschneiden (nicht lernen, nicht übernehmen)" onClick={cutCurrent} data-testid="branch-cut">
        <Icon name="scissors" />
      </button>
    </div>
  );

  const head = (
    <div className="study-head">
      <button className="btn small ghost" onClick={() => useApp.setState({ studyId: undefined })}>
        <Icon name="prev" /> <span className="back-label">Studien</span>
      </button>
      {renaming ? (
        <input
          autoFocus
          defaultValue={st.name}
          aria-label="Name der Studie"
          onBlur={(e) => {
            if (e.target.value.trim()) update({ name: e.target.value.trim() });
            setRenaming(false);
          }}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      ) : (
        <button className="study-title" onClick={() => setRenaming(true)} title="Umbenennen">
          <span className={`kdot ${st.color}`} aria-hidden /> {st.name}
        </button>
      )}
      {learning && learn ? (
        <button
          className="study-progress"
          onClick={() => {
            setTab('moves');
            scrollPageTo(tabsRef.current); // Plan steht am Handy unter dem Lernblock, am PC rechts
          }}
          aria-label={`Lernplan öffnen: ${learn.plan.lines.filter((l) => learn.done.has(l.id)).length} von ${learn.plan.lines.length} Linien verstanden`}
        >
          <i style={{ width: `${(100 * learn.plan.lines.filter((l) => learn.done.has(l.id)).length) / learn.plan.lines.length}%` }} />
          <b>
            {learn.plan.lines.filter((l) => learn.done.has(l.id)).length}/{learn.plan.lines.length}
          </b>
          <small className="hide-s">Linien</small>
          <Icon name="down" />
        </button>
      ) : (
        <button className="study-progress" onClick={nextOpen} aria-label={`Offen: zur nächsten nicht angesehenen Stellung (${seenCount} von ${order.length} angesehen)`}>
          <i style={{ width: `${order.length ? (100 * seenCount) / order.length : 0}%` }} />
          <b>
            {seenCount}/{order.length}
          </b>
          <small className="hide-s">gesehen</small>
          <Icon name="next" />
        </button>
      )}
      <button className="btn icon study-add" data-tour="study-add" onClick={() => openAdd()} aria-label="Ins Repertoire übernehmen" title="Ins Repertoire übernehmen (ganz oder teilweise)">
        <Icon name="plus" />
      </button>
      <div className="seg small study-mode" role="group" aria-label="Modus" data-tour="study-mode">
        <button aria-pressed={!learning} onClick={() => learn?.setOn(false)}>Lesen</button>
        <button aria-pressed={learning} onClick={() => learn?.setOn(true, currentKey)} title="Geführt Linie für Linie durch die Studie">
          Lernen
        </button>
      </div>
    </div>
  );

  // Text der Studie: Kommentar zum gerade gespielten Zug, auf der Startstellung die Einleitung
  const intro = path.length === 0 ? tree.chapters.find((c) => active.has(c.index) && c.intro)?.intro : undefined;
  const commentBlock = lastMove?.comment ? (
    <div className="note study-comment">
      <small>Kommentar zu {sanLabel(tree.nodes.get(lastStep.key)!.fen, lastMove.san)}</small>
      {lastMove.comment}
    </div>
  ) : intro ? (
    <div className="note study-comment">
      <small>Einleitung</small>
      {intro}
    </div>
  ) : undefined;

  const movesPanel = (
    <>
      {excluded && (
        <div className="outside" role="status">
          <span>
            {excluded.reason === 'cut' ? 'Dieser Ast ist entfernt' : 'Auf dem Weg hierher spielst du (bzw. dein Repertoire) einen anderen Zug'} – diese Stellung wird nicht übernommen.
          </span>
          <button className="btn small" onClick={() => setPath(path.slice(0, excluded.index))}>Zur Abzweigung</button>
        </div>
      )}
      {!mobile && commentBlock}
      <div className="study-turn">
        <b>{view.mine ? 'Du bist am Zug' : 'Gegner am Zug'}</b>
        {view.mine && view.repMove && !view.moves.some((m) => m.inRep) && (
          <span className="hint warn">
            Dein Repertoire spielt hier {displaySan(view.repMove.san, notation)} – Studienzüge werden nur übernommen, wenn du einen wählst.
          </span>
        )}
        {view.mine && view.moves.filter((m) => m.status !== 'cut').length > 1 && (
          <span className="hint">Mehrere eigene Züge in der Studie – ins Repertoire kommt nur der gewählte.</span>
        )}
      </div>
      {view.moves.length === 0 ? (
        <p className="hint">Ende der Studie in dieser Linie.</p>
      ) : (
        <ul className="study-moves">
          {view.moves.map((m) => {
            const size = m.status !== 'cut' ? subtreeSize(tree, m.child, active) : 0;
            return (
              <li key={m.uci} className={`smove ${m.status}`}>
                <button className="smove-go" onClick={() => go(m.uci)}>
                  <b className={view.mine ? 'me' : 'warn'}>{sanLabel(node.fen, m.san)}</b>
                  <span className="smove-tags">
                    <MoveTag status={m.status} cur={curCover} c={stepState(curCover, node.key, m.uci, st.color, existing, m.child)} on={existing.size > 0} notation={notation} />
                    {impSet.has(cutKey(node.key, m.uci)) && m.status !== 'cut' && <span className="lb imp"><Icon name="star" /> wichtig</span>}
                    <small>
                      {m.chapters.length > 1 ? `${m.chapters.length} Kapitel` : tree.chapters[m.chapters[0]]?.name}
                      {size > 1 && ` · ${size} Stellungen`}
                    </small>
                  </span>
                  {m.comment && <span className="smove-comment" title={m.comment}>{m.comment}</span>}
                </button>
                <span className="smove-acts">
                  {view.mine && m.status === 'alt' && (
                    <button className="btn small" onClick={() => choose(m.uci)}>Wählen</button>
                  )}
                  {m.status !== 'cut' && (
                    <button
                      className={`mark-ico small ${impSet.has(cutKey(node.key, m.uci)) ? 'on imp' : ''}`}
                      aria-pressed={impSet.has(cutKey(node.key, m.uci))}
                      onClick={() => toggleImpAt(node.key, m.uci)}
                      title="Ast als wichtig markieren – wird zuerst gelernt"
                      aria-label={`${m.san} wichtig`}
                    >
                      <Icon name="star" />
                    </button>
                  )}
                  <button
                    className="btn small ghost"
                    onClick={() => toggleCut(m.uci)}
                    title={m.status === 'cut' ? 'Ast wiederherstellen' : 'Ast entfernen (nicht übernehmen)'}
                    aria-label={m.status === 'cut' ? `${m.san} wiederherstellen` : `${m.san} entfernen`}
                  >
                    <Icon name={m.status === 'cut' ? 'undo' : 'scissors'} />
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );

  const chaptersPanel = (
    <ul className="study-chapters">
      {tree.chapters.map((c) => {
        const other = !!c.color && c.color !== st.color;
        const on = !st.skipChapters.includes(c.index) && !other;
        return (
          <li key={c.index} className={on ? '' : 'off'}>
            <label className="check">
              <input
                type="checkbox"
                checked={on}
                disabled={other}
                onChange={(e) =>
                  update({ skipChapters: e.target.checked ? st.skipChapters.filter((x) => x !== c.index) : [...st.skipChapters, c.index] })
                }
              />
              <span>
                <b>{c.name}</b>
                {other && <small> · für {c.color === 'white' ? 'Weiß' : 'Schwarz'}</small>}
                {chapterProgress.get(c.index) && (
                  <small className="ch-progress">
                    {' '}
                    · {chapterProgress.get(c.index)!.seen}/{chapterProgress.get(c.index)!.total} angesehen
                  </small>
                )}
              </span>
            </label>
            {!other && (
              <button
                className="btn small"
                onClick={() => {
                  setPath(chapterEntry(tree, c.index));
                  setTab('moves');
                }}
              >
                Ansehen
              </button>
            )}
            {c.intro && <p className="hint">{c.intro.length > 220 ? c.intro.slice(0, 220) + ' …' : c.intro}</p>}
          </li>
        );
      })}
    </ul>
  );

  const commitBar = (
    <div className={mobile ? 'study-commit inline' : 'study-commit'}>
      <div className="study-stats">
        {plan ? (
          <>
            Ganze Studie: <b className="me">+{plan.stats.newEntries}</b> neu
            {plan.stats.replaced > 0 && (
              <>
                {' '}
                · <b className="warn">{plan.stats.replaced}</b> ersetzt
              </>
            )}
            {' '}· {plan.stats.existing} schon vorhanden · {st.cuts.length} entfernt
          </>
        ) : (
          '…'
        )}
      </div>
      <div className="row-actions">
        <button className="btn primary" disabled={!plan} onClick={() => openAdd(learning ? undefined : 'all')}>
          <Icon name="plus" /> Zum Repertoire hinzufügen …
        </button>
      </div>
    </div>
  );

  // Gesamtfortschritt als Balken unter der Kopfzeile (Lernen: Linien, Lesen: angesehene Stellungen)
  const overallPct = learning && learn ? (100 * learn.plan.lines.filter((l) => learn.done.has(l.id)).length) / Math.max(1, learn.plan.lines.length) : order.length ? (100 * seenCount) / order.length : 0;
  const overall = (
    <div className="study-overall" role="progressbar" aria-label="Fortschritt in der Studie" aria-valuenow={Math.round(overallPct)} aria-valuemin={0} aria-valuemax={100}>
      <i style={{ width: `${overallPct}%` }} />
    </div>
  );

  const tabs = (
    <div className={mobile ? 'seg small pane-tabs m-tabs' : 'seg small pane-tabs'} role="tablist" aria-label="Bereich" ref={tabsRef}>
      <button role="tab" aria-selected={tab === 'moves'} aria-pressed={tab === 'moves'} onClick={() => setTab('moves')}>{learning ? 'Plan' : 'Züge'}</button>
      <button role="tab" aria-selected={tab === 'chapters'} aria-pressed={tab === 'chapters'} onClick={() => setTab('chapters')}>
        Kapitel ({tree.chapters.filter((c) => active.has(c.index)).length}/{tree.chapters.length})
      </button>
    </div>
  );

  return (
    <div className={mobile ? 'study study-m' : 'study'}>
      {mobile ? (
        <>
          <section className={learning ? 'col-board learn-fixed' : 'col-board'} ref={boardRef}>
            {head}
            {overall}
            {crumbs}
            {coverBar}
            {board}
            {checking && learn ? (
              <div className="learn-pane">
                <CheckPanel learn={learn} tree={tree} notation={notation} />
              </div>
            ) : learning && learn ? (
              <>
                <LearnControls learn={learn} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd} />
                <div className="learn-pane">
                  <LearnCard learn={learn} tree={tree} view={view} fen={node.fen} notation={notation} st={st} onChoose={choose} comment={commentBlock} onAdd={() => openAdd('line')} />
                </div>
              </>
            ) : null}
          </section>
          {/* Lesen: Seite scrollt normal, Zurück/Vor + Variantenchips kleben oben (Steuerleiste außerhalb der Brettspalte,
              sonst klebte sie nur innerhalb der Spalte) */}
          {!learning && (
            <>
              <div className="m-sticky">{controls}</div>
              {branchActs}
              {commentBlock ?? <p className="hint study-nocomment">Kein Kommentar zu diesem Zug.</p>}
            </>
          )}
          {tabs}
          <section className="m-panel" aria-label="Details zur Studie">
            {tab === 'moves' ? (learning && learn ? <LearnPlan learn={learn} tree={tree} notation={notation} /> : movesPanel) : chaptersPanel}
            {commitBar}
          </section>
        </>
      ) : (
        <>
          <section className="col-board">
            {head}
            {overall}
            {crumbs}
            {coverBar}
            {board}
            {checking && learn ? (
              <CheckPanel learn={learn} tree={tree} notation={notation} />
            ) : learning && learn ? (
              <LearnControls learn={learn} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd} />
            ) : (
              <>
                {controls}
                {branchActs}
              </>
            )}
          </section>
          <section className="col-panel">
            {tabs}
            <div className="study-panel">
              {tab === 'moves' ? (
                learning && learn ? (
                  <>
                    {!checking && <LearnCard learn={learn} tree={tree} view={view} fen={node.fen} notation={notation} st={st} onChoose={choose} comment={commentBlock} onAdd={() => openAdd('line')} />}
                    <LearnPlan learn={learn} tree={tree} notation={notation} />
                  </>
                ) : (
                  movesPanel
                )
              ) : (
                chaptersPanel
              )}
            </div>
            {commitBar}
          </section>
        </>
      )}
      {addScope && (
        <AddDialog
          scope={addScope}
          onScope={setAddScope}
          options={
            learning && learn
              ? [
                  { k: 'line', label: 'Diese Linie', sub: `Linie ${learn.idx + 1}: ${lineLabel(tree, learn.line, notation, 4)}` },
                  { k: 'upto', label: 'Bis hierher', sub: 'Weg bis zur aktuellen Stellung' },
                  { k: 'done', label: 'Alle verstandenen Linien', sub: `${learn.done.size} ${learn.done.size === 1 ? 'Linie' : 'Linien'}` },
                  { k: 'from', label: 'Ab hier alles', sub: 'aktuelle Stellung und alles darunter' },
                  { k: 'all', label: 'Ganze Studie', sub: 'alle aktiven Kapitel' },
                ]
              : [
                  { k: 'all', label: 'Ganze Studie', sub: 'alle aktiven Kapitel' },
                  { k: 'upto', label: 'Bis hierher', sub: 'Weg bis zur aktuellen Stellung' },
                  { k: 'from', label: 'Ab hier alles', sub: 'aktuelle Stellung und alles darunter' },
                ]
          }
          planFor={planFor}
          existing={existing}
          notation={notation}
          repertoires={repertoires.filter((r) => r.color === st.color)}
          color={st.color}
          targetId={targetId}
          onTarget={setTargetId}
          onClose={() => setAddScope(undefined)}
          onConfirm={(pl, k) => {
            setAddScope(undefined);
            void commit(pl, k === 'all').catch((e) => toast(String(e), 'err'));
          }}
        />
      )}
    </div>
  );
}

type AddScope = 'all' | 'upto' | 'from' | 'line' | 'done';

/** Übernahme ins Repertoire: Umfang wählen, Bilanz je Umfang sehen, Ziel-Repertoire wählen. */
function AddDialog(p: {
  scope: AddScope;
  onScope: (k: AddScope) => void;
  options: { k: AddScope; label: string; sub: string }[];
  planFor: (k: AddScope) => ImportPlan | undefined;
  /** Züge des Ziel-Repertoires (für „dein Zug → Studienzug“) */
  existing: Map<string, ExistingEntry>;
  notation: 'de' | 'en';
  repertoires: { id: string; name: string }[];
  color: 'white' | 'black';
  targetId?: string;
  onTarget: (id: string) => void;
  onClose: () => void;
  onConfirm: (plan: ImportPlan, k: AddScope) => void;
}) {
  const chosen = p.planFor(p.scope);
  const n = chosen ? chosen.stats.newEntries + chosen.stats.replaced : 0;
  const notes = chosen ? chosen.entries.filter((e) => e.note && e.status !== 'unchanged').length + chosen.marks.filter((m) => m.note).length : 0;
  return (
    <Modal
      title="Ins Repertoire übernehmen"
      onClose={p.onClose}
      actions={[
        {
          label: 'Übernehmen',
          kind: 'primary',
          onClick: () => {
            if (!chosen || !n) return toast('In diesem Umfang ist nichts Neues zu übernehmen.', 'info');
            if (!p.targetId) return toast(`Erst ein ${p.color === 'white' ? 'Weiß' : 'Schwarz'}-Repertoire anlegen.`, 'info');
            p.onConfirm(chosen, p.scope);
          },
        },
        { label: 'Abbrechen', kind: 'ghost', onClick: p.onClose },
      ]}
    >
      <div className="add-scopes" role="radiogroup" aria-label="Umfang">
        {p.options.map((o) => {
          const pl = p.planFor(o.k);
          return (
            <button key={o.k} role="radio" aria-checked={p.scope === o.k} className={`add-scope ${p.scope === o.k ? 'on' : ''}`} onClick={() => p.onScope(o.k)}>
              <span className="add-dot" aria-hidden />
              <span className="add-txt">
                <b>{o.label}</b>
                <small>{o.sub}</small>
              </span>
              <span className="add-n">
                {pl ? (
                  <>
                    <b className="me">+{pl.stats.newEntries}</b>
                    {pl.stats.replaced > 0 && <small className="warn"> {pl.stats.replaced} ersetzt</small>}
                  </>
                ) : (
                  '…'
                )}
              </span>
            </button>
          );
        })}
      </div>
      <label className="field">
        <span>Ziel-Repertoire</span>
        <select value={p.targetId ?? ''} onChange={(e) => p.onTarget(e.target.value)} aria-label="Ziel-Repertoire">
          {p.repertoires.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
          {!p.repertoires.length && <option value="">kein {p.color === 'white' ? 'Weiß' : 'Schwarz'}-Repertoire</option>}
        </select>
      </label>
      {chosen && chosen.stats.replaced > 0 && (
        <div className="hint warn replace-list" data-testid="replace-list">
          <p>
            {chosen.stats.replaced === 1 ? '1 Zug deines Repertoires wird ersetzt' : `${chosen.stats.replaced} Züge deines Repertoires werden ersetzt`} – der Lernstand dazu verfällt, der alte Ast
            bleibt als „verwaister Eintrag“ unter Lücken (löschen oder behalten):
          </p>
          <ul>
            {chosen.entries
              .filter((e) => e.status === 'replace')
              .slice(0, 6)
              .map((e) => {
                const ply = plyOfFen(e.fen);
                const old = p.existing.get(e.posKey);
                return (
                  <li key={e.posKey}>
                    {moveNumberPrefix(ply)}
                    <s>{old ? displaySan(old.san, p.notation) : '?'}</s> → <b>{displaySan(e.san, p.notation)}</b>
                  </li>
                );
              })}
            {chosen.stats.replaced > 6 && <li>… und {chosen.stats.replaced - 6} weitere</li>}
          </ul>
        </div>
      )}
      {chosen && chosen.stats.newEntries > 100 && (
        <p className="hint">Viele neue Karten: Im Training kommen zuerst die häufigsten Stellungen (Einstellungen → Training: „Neue Karten erst ab Erreichbarkeit“).</p>
      )}
      <p className="hint">Neue Einträge werden Lernkarten; Lernstand aus den Studien-Abfragen geht mit.</p>
      {chosen && (
        <ul className="hint add-rules">
          <li>
            <b>Kommentare</b> der Studie werden als Notiz zum Zug übernommen{notes > 0 ? ` (${notes} ${notes === 1 ? 'Notiz' : 'Notizen'} neu oder ergänzt)` : ''}; vorhandene Notizen bleiben, nichts wird doppelt angehängt.
          </li>
          <li>
            <b>Konflikte</b>: Hat dein Repertoire in einer Stellung schon einen anderen Zug, bleibt <b>dein Zug</b> – der Ast der Studie dazu wird nicht übernommen
            {chosen.stats.conflicts > 0 ? ` (${chosen.stats.conflicts} solche Stellungen)` : ''}. Ersetzt wird nur, wenn du in der Studie ausdrücklich einen anderen Zug gewählt hast.
          </li>
        </ul>
      )}
    </Modal>
  );
}

/** Plan auf bestimmte Stellungen beschränken (Teilübernahme) – Zahlen neu zählen. */
function restrictPlan(plan: ImportPlan, keys: Set<string>): ImportPlan {
  const entries = plan.entries.filter((e) => keys.has(e.posKey));
  return {
    ...plan,
    entries,
    marks: plan.marks.filter((m) => keys.has(m.posKey)),
    stats: {
      ...plan.stats,
      newEntries: entries.filter((e) => e.status === 'new').length,
      existing: entries.filter((e) => e.status === 'unchanged' || e.status === 'update').length,
      replaced: entries.filter((e) => e.status === 'replace').length,
    },
  };
}

/** Zug-Plakette: im Repertoire / neu (würde ergänzt) / außerhalb (das Repertoire spielt hier etwas anderes). */
/**
 * Genau eine Plakette je Zug (vorher zwei: „nicht gewählt“ + „außerhalb“, „wird übernommen“ + „im Repertoire“).
 * Reihenfolge: entfernt → schon im Repertoire → wird übernommen → anderer Repertoirezug → nicht gewählt → Abgleich (Gegnerzüge).
 */
function MoveTag({ status, cur, c, on, notation }: { status: string; cur: RepState; c: StepCover; on: boolean; notation: 'de' | 'en' }) {
  if (status === 'cut') return <span className="tag gap">entfernt</span>;
  if (on && c.state === 'in') return <span className="tag rep">im Repertoire</span>;
  if (status === 'chosen') return <span className="tag ok">wird übernommen</span>;
  if (status === 'alt')
    return on && c.state === 'out' && c.repSan ? (
      <span className="tag out" title="Dieser Studienzug wird nicht übernommen – „Wählen“ ersetzt deinen Zug">
        dein Repertoire: {displaySan(c.repSan, notation)}
      </span>
    ) : (
      <span className="tag">nicht gewählt</span>
    );
  return <CoverTag cur={cur} c={c} on={on} notation={notation} />;
}

function CoverTag({ cur, c, on, notation }: { cur: RepState; c: StepCover; on: boolean; notation: 'de' | 'en' }) {
  if (!on) return null;
  if (c.state === 'in') return <span className="tag rep">im Repertoire</span>;
  if (c.state === 'new' && cur === 'in')
    return (
      <span className="tag new" title="Fehlt im Repertoire – würde bei der Übernahme ergänzt">
        neu
      </span>
    );
  if (c.state === 'out' && cur !== 'out')
    return (
      <span className="tag out" title={`Dein Repertoire spielt hier ${displaySan(c.repSan ?? '', notation)}`}>
        außerhalb
      </span>
    );
  return null;
}
