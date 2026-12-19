// Rundgang auf der echten Oberfläche: Spotlight auf das Ziel-Element, Erklär-Karte daneben.
// „Zeigen“-Schritte sperren die Seite (nur lesen, Weiter), „Ausprobieren“-Schritte lassen sie bedienbar und gehen
// weiter, sobald der Handgriff erledigt ist. Offene Dialoge der App haben Vorrang (Spotlight weg, Karte klein oben).
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { current, tourProgress } from '../../core/tutorial';
import { dismissToast, useApp } from '../store';
import { Icon } from '../Icon';
import { prefersReducedMotion } from '../hooks';
import { findTarget, type TourStep } from './chapters';
import { abort, initTour, next, prev, setConfirmExit, setMinimized, skipChapter, useTour } from './tour';

/** **fett** im Text */
function rich(text: string): ReactNode {
  return text.split('**').map((part, i) => (i % 2 ? <b key={i}>{part}</b> : <Fragment key={i}>{part}</Fragment>));
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const PAD = 6;
const same = (a?: Box, b?: Box) => !!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/** Ziel ins Bild scrollen (Handy: Seite ist der Scroller, PC: Fenster). Etwas Luft oben für die klebende Leiste. */
function reveal(el: HTMLElement, phone: boolean) {
  const r = el.getBoundingClientRect();
  const sc = el.closest('main');
  const scroller = sc && sc.scrollHeight > sc.clientHeight + 1 ? sc : undefined;
  const top = scroller ? scroller.getBoundingClientRect().top : 0;
  const bottom = scroller ? scroller.getBoundingClientRect().bottom : innerHeight;
  const room = phone ? 0.55 : 0.85; // am Handy braucht die Karte Platz
  if (r.top >= top + 8 && r.bottom <= top + (bottom - top) * room) return;
  const dy = r.top - top - (phone ? 70 : 90);
  const behavior = prefersReducedMotion() ? 'auto' : 'smooth';
  if (scroller) scroller.scrollBy({ top: dy, behavior });
  else window.scrollBy({ top: dy, behavior });
}

type DoneState = 'open' | 'already' | 'done';

export function TourOverlay() {
  const loaded = useApp((s) => s.loaded);
  const { plan, cur, minimized, confirmExit, leaving } = useTour();
  const x = current(plan, cur);
  const step: TourStep | undefined = x?.step;
  const stepKey = x ? `${x.chapter.id}/${x.step.id}` : '';
  const [box, setBox] = useState<Box | undefined>();
  const [dialog, setDialog] = useState(false);
  const [doneState, setDoneState] = useState<DoneState>('open');
  const [phone, setPhone] = useState(() => matchMedia('(max-width: 899px)').matches);
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardPos, setCardPos] = useState<React.CSSProperties>({});

  useEffect(() => {
    if (loaded) initTour();
  }, [loaded]);
  useEffect(() => {
    const q = matchMedia('(max-width: 899px)');
    const on = () => setPhone(q.matches);
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);

  // Schritt betreten: Zustand herstellen, Ziel ins Bild holen, „erledigt“ beobachten
  useEffect(() => {
    if (!step || minimized) return;
    setDoneState('open');
    setBox(undefined);
    dismissToast(); // Meldungen des vorigen Schritts sollen nichts Hervorgehobenes verdecken
    step.enter?.();
    let revealed = false;
    let state: DoneState = 'open';
    let advance: ReturnType<typeof setTimeout> | undefined;
    const t0 = performance.now();
    const iv = setInterval(() => {
      const el = step.target ? findTarget(step.target) : undefined;
      if (el && !revealed) {
        revealed = true;
        reveal(el, phone);
      }
      if (!step.done || state === 'done') return;
      const ok = step.done();
      // in den ersten 400 ms schon erfüllt (z. B. nach Zurück): nicht automatisch weiter, nur abhaken
      if (performance.now() - t0 < 400) {
        if (ok && state === 'open') setDoneState((state = 'already'));
        return;
      }
      if (ok && state === 'open') {
        setDoneState((state = 'done'));
        advance = setTimeout(next, 900);
      }
    }, 200);
    return () => {
      clearInterval(iv);
      if (advance) clearTimeout(advance);
    };
    // phone absichtlich nicht als Abhängigkeit: Drehen des Geräts soll den Schritt nicht neu betreten
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepKey, minimized]);

  // Ziel verfolgen (Scrollen, Layout, Seitenwechsel) – nur bei Änderung neu zeichnen
  useEffect(() => {
    if (!step || minimized) return;
    let raf = 0;
    let last: Box | undefined;
    let lastDialog = false;
    const tick = () => {
      const d = !!document.querySelector('.modal-backdrop');
      if (d !== lastDialog) setDialog((lastDialog = d));
      const el = step.target ? findTarget(step.target) : undefined;
      const r = el?.getBoundingClientRect();
      const b = r ? { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } : undefined;
      if (!same(b, last) && (b || last)) setBox((last = b));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [stepKey, minimized, step]);

  // Karte platzieren: Handy oben oder unten (gegenüber dem Ziel), PC neben dem Ziel
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const vh = innerHeight;
    const vw = innerWidth;
    const ch = card.offsetHeight;
    if (dialog) return setCardPos({ top: 8, left: phone ? 8 : vw / 2 - card.offsetWidth / 2, right: phone ? 8 : undefined });
    if (phone) {
      // Ziel in der oberen Hälfte → Karte unten (über der Navigation), sonst oben; passt sie dort nicht, auf die Seite mit mehr Platz
      const nav = document.querySelector<HTMLElement>('.nav-bottom');
      const navH = nav && getComputedStyle(nav).display !== 'none' ? nav.getBoundingClientRect().height : 0;
      const bottomPos = { left: 8, right: 8, bottom: navH + 10 };
      const topPos = { left: 8, right: 8, top: 'calc(8px + env(safe-area-inset-top))' };
      if (!box) return setCardPos(bottomPos);
      const spaceAbove = box.y - PAD - 16;
      const spaceBelow = vh - navH - 16 - (box.y + box.h + PAD);
      const preferBelow = box.y + box.h / 2 < vh * 0.5;
      if (preferBelow && spaceBelow >= ch) return setCardPos(bottomPos);
      if (spaceAbove >= ch) return setCardPos(topPos);
      if (spaceBelow >= ch) return setCardPos(bottomPos);
      return setCardPos(spaceBelow >= spaceAbove ? bottomPos : topPos);
    }
    const w = card.offsetWidth;
    if (!box) return setCardPos({ left: vw / 2 - w / 2, top: vh / 2 - ch / 2 });
    const clampX = (v: number) => Math.max(12, Math.min(vw - w - 12, v));
    if (box.y + box.h + PAD + ch + 16 < vh) return setCardPos({ left: clampX(box.x), top: box.y + box.h + PAD + 12 });
    if (box.y - PAD - ch - 16 > 0) return setCardPos({ left: clampX(box.x), top: box.y - PAD - ch - 12 });
    if (box.x + box.w + PAD + w + 16 < vw) return setCardPos({ left: box.x + box.w + PAD + 12, top: Math.max(12, Math.min(vh - ch - 12, box.y)) });
    return setCardPos({ left: clampX(box.x - w - PAD - 12), top: Math.max(12, Math.min(vh - ch - 12, box.y)) });
  }, [box, phone, dialog, stepKey, confirmExit, doneState]);

  // Tastatur: Enter = Weiter (bei Zeigen-Schritten), Esc = einklappen
  useEffect(() => {
    if (!step || minimized) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.key === 'Enter' && (!step.done || doneState !== 'open') && !confirmExit && !document.querySelector('.modal-backdrop')) {
        e.preventDefault();
        next();
      } else if (e.key === 'Escape' && !document.querySelector('.modal-backdrop')) setMinimized(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step, minimized, doneState, confirmExit]);

  if (leaving) {
    return (
      <div className="tour-leaving" role="status">
        Rundgang wird beendet …
      </div>
    );
  }
  if (!x || !step) return null;

  if (minimized) {
    return (
      <div className="tour-pill" role="region" aria-label="Rundgang (eingeklappt)">
        <span className="tour-pill-label">Rundgang · Übungsmodus</span>
        <button className="btn small primary" onClick={() => setMinimized(false)}>
          Fortsetzen
        </button>
        <button className="btn small ghost" onClick={abort}>
          Beenden
        </button>
      </div>
    );
  }

  const p = tourProgress(plan, cur);
  const isDo = !!step.done;
  const solved = doneState !== 'open';
  const last = cur.c === plan.length - 1 && cur.s === plan[cur.c].steps.length - 1;
  const first = cur.c === 0 && cur.s === 0;
  const hole = box && !dialog ? { left: box.x - PAD, top: box.y - PAD, width: box.w + 2 * PAD, height: box.h + 2 * PAD } : undefined;
  // Zeigen-Schritte sperren die Seite (nur lesen), Ausprobieren lässt alles bedienbar
  const lock = !isDo && !dialog;

  return (
    <div className="tour" data-testid="tour" data-step={stepKey} data-target={step.target ?? ''} data-found={box ? '1' : '0'} data-kind={isDo ? 'do' : 'show'}>
      {lock && <div className="tour-lock" aria-hidden onClick={(e) => e.stopPropagation()} />}
      {hole ? (
        <>
          {/* Abdunkeln aus vier Flächen um das Ziel (ein riesiger box-shadow wird in Chromium teils nicht gezeichnet) */}
          <div className="tour-shade" aria-hidden style={{ left: 0, top: 0, right: 0, height: Math.max(0, hole.top) }} />
          <div className="tour-shade" aria-hidden style={{ left: 0, top: hole.top + hole.height, right: 0, bottom: 0 }} />
          <div className="tour-shade" aria-hidden style={{ left: 0, top: hole.top, width: Math.max(0, hole.left), height: hole.height }} />
          <div className="tour-shade" aria-hidden style={{ left: hole.left + hole.width, top: hole.top, right: 0, height: hole.height }} />
          <div className="tour-hole" aria-hidden style={hole} />
        </>
      ) : (
        !dialog && <div className="tour-dim" aria-hidden />
      )}
      <div
        ref={cardRef}
        className={`tour-card ${phone ? 'phone' : ''} ${dialog ? 'small' : ''}`}
        style={cardPos}
        role="dialog"
        aria-modal="false"
        aria-labelledby="tour-title"
        data-testid="tour-card"
      >
        <div className="tour-top">
          <span className="tour-chap">
            {x.chapter.title} · {p.stepNo}/{p.stepCount}
          </span>
          <span className="tour-top-actions">
            <button className="tour-ico" onClick={() => setMinimized(true)} aria-label="Rundgang einklappen – selbst umsehen" title="Einklappen – selbst umsehen">
              <Icon name="down" />
            </button>
            <button className="tour-ico" onClick={() => setConfirmExit(true)} aria-label="Rundgang beenden" title="Rundgang beenden">
              <Icon name="x" />
            </button>
          </span>
        </div>
        {confirmExit ? (
          <div className="tour-body" aria-live="polite">
            <h2 id="tour-title">Rundgang beenden?</h2>
            <p>Das Übungsrepertoire wird entfernt, deine Daten sind wie vorher. Starten kannst du ihn jederzeit wieder in den Einstellungen.</p>
            <div className="tour-actions">
              <button className="btn small ghost" onClick={() => setConfirmExit(false)}>
                Weitermachen
              </button>
              <span className="tour-spacer" />
              <button className="btn small primary" onClick={abort} data-testid="tour-exit">
                Beenden
              </button>
            </div>
          </div>
        ) : (
          <div className="tour-body" aria-live="polite">
            <h2 id="tour-title">{step.title}</h2>
            <p>{rich(step.text)}</p>
            {dialog && <p className="tour-note">Ein Dialog ist offen – schließ ihn, dann geht es hier weiter.</p>}
            {step.task && (
              <p className={`tour-task ${solved ? 'ok' : ''}`} data-testid="tour-task">
                {solved ? <Icon name="check" /> : <i className="tour-pulse" aria-hidden />}
                <span>{solved ? (doneState === 'already' ? 'Schon erledigt' : 'Erledigt') : rich(step.task)}</span>
              </p>
            )}
            <div className="tour-progress" aria-hidden>
              <i style={{ width: `${(100 * (p.doneSteps + (solved ? 1 : 0))) / Math.max(1, p.totalSteps)}%` }} />
            </div>
            <div className="tour-actions">
              <button className="btn small ghost tour-back" onClick={prev} disabled={first} aria-label="Zurück">
                <Icon name="prev" />
              </button>
              {p.chapterNo < p.chapterCount && (
                <button className="link-btn tour-skip-ch" onClick={skipChapter} data-testid="tour-skip-chapter">
                  Kapitel überspringen
                </button>
              )}
              <span className="tour-spacer" />
              {isDo && !solved ? (
                <>
                  {step.demo && (
                    <button className="btn small" onClick={step.demo} data-testid="tour-demo">
                      Zeig’s mir
                    </button>
                  )}
                  <button className="btn small ghost" onClick={next} data-testid="tour-skip">
                    Überspringen
                  </button>
                </>
              ) : (
                <button className="btn small primary" onClick={next} data-testid="tour-next">
                  {last ? 'Fertig' : 'Weiter'}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
