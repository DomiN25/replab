// KI-/Test-Brücke: window.__replab – nur in der Entwicklung (Dev-Server, Playwright), nie im Live-Build (main.tsx lädt die
// Datei nur bei import.meta.env.DEV). Liefert maschinenlesbaren Zustand, gesammelte Fehler und eine Layout-Prüfung, damit
// ein Agent (scripts/agent-audit.ts) Design- und Logikfehler finden kann, ohne nur auf Screenshots angewiesen zu sein.
// Keine Tokens, keine Notizen-Inhalte im Zustand.
import { repo } from '../data/repo';
import { planImport } from '../core/pgn';
import { isDue, isNew } from '../core/srs';
import type { Color } from '../core/types';
import { activeSession } from './trainingSession';
import { budgetLeft, buildPool, dueItems } from './training';
import { loadRepData, reloadRepertoires, selectRepertoire, setView, useApp, type View } from './store';

export interface LayoutIssue {
  kind: 'overflow-x' | 'offscreen' | 'small-target' | 'clipped-text' | 'overlap' | 'low-contrast';
  el: string;
  detail: string;
}

const errors: { at: number; kind: string; text: string }[] = [];

function describe(el: Element): string {
  const id = el.getAttribute('data-testid');
  const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
  const text = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
  return `${el.tagName.toLowerCase()}${id ? `[${id}]` : ''}${cls ? '.' + cls : ''}${text ? ` „${text}“` : ''}`;
}

function visible(el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return false;
  // zugeklappte <details>, content-visibility, opacity 0 – checkVisibility kennt das alles (Chromium)
  const cv = (el as Element & { checkVisibility?: (o: object) => boolean }).checkVisibility;
  if (cv && !cv.call(el, { contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true })) return false;
  const s = getComputedStyle(el);
  if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) return false;
  const d = el.closest('details');
  if (d && !d.open && !el.closest('summary')) return false;
  // inaktive Nachbarseiten der Seiten-Spur (Handy) zählen nicht
  return !el.closest('[inert]');
}

function parseColor(c: string): [number, number, number, number] | undefined {
  const m = c.match(/rgba?\(([^)]+)\)/);
  if (!m) return undefined;
  const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
  return [p[0], p[1], p[2], p[3] ?? 1];
}
function lum([r, g, b]: number[]): number {
  const f = (v: number) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function bgOf(el: Element | null): [number, number, number, number] | undefined {
  for (let e = el; e; e = e.parentElement) {
    const c = parseColor(getComputedStyle(e).backgroundColor);
    if (c && c[3] > 0.9) return c;
    if (getComputedStyle(e).backgroundImage !== 'none') return undefined; // Verlauf/Bild: nicht beurteilbar
  }
  return parseColor(getComputedStyle(document.body).backgroundColor);
}

/** Layout-Prüfung der sichtbaren Seite: Überlauf, zu kleine Touch-Ziele, abgeschnittene Texte, Überlappungen, Kontrast. */
export function layoutIssues(): LayoutIssue[] {
  const out: LayoutIssue[] = [];
  const vw = document.documentElement.clientWidth;
  const coarse = matchMedia('(pointer: coarse)').matches;
  if (document.scrollingElement && document.scrollingElement.scrollWidth > vw + 1) {
    out.push({ kind: 'overflow-x', el: 'document', detail: `Seite ${document.scrollingElement.scrollWidth}px breit bei ${vw}px` });
  }
  const all = [...document.querySelectorAll('body *')].filter(visible);
  for (const el of all) {
    const r = el.getBoundingClientRect();
    // rechts aus dem Bild, ohne dass ein Vorfahr horizontal scrollt
    if (r.right > vw + 2 && r.left < vw) {
      let scrolls = false;
      for (let p = el.parentElement; p; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox === 'auto' || ox === 'scroll' || ox === 'hidden') {
          scrolls = true;
          break;
        }
      }
      if (!scrolls) out.push({ kind: 'offscreen', el: describe(el), detail: `rechts bis ${Math.round(r.right)}px (Breite ${vw}px)` });
    }
  }
  // Kontrollkästchen in einem <label> sind über das ganze Label bedienbar
  const targets = all.filter((el) => el.matches('button, a[href], input, select, textarea, [role=button], [role=switch]') && !el.closest('cg-board') && !(el.matches('input[type=checkbox], input[type=radio]') && el.closest('label')));
  for (const el of targets) {
    // Links mitten im Fließtext sind ausgenommen (WCAG 2.5.8)
    if (el.matches('a') && getComputedStyle(el).display === 'inline' && (el.parentElement?.textContent ?? '').trim().length > (el.textContent ?? '').trim().length + 10) continue;
    const r = el.getBoundingClientRect();
    // Trefferfläche, die per ::after (position: absolute, negative Abstände) vergrößert ist, zählt mit
    const after = getComputedStyle(el, '::after');
    let w = r.width;
    let h = r.height;
    if (after.content !== 'none' && after.position === 'absolute') {
      const px = (v: string) => (v.endsWith('px') ? Math.max(0, -parseFloat(v)) : 0);
      w += px(after.left) + px(after.right);
      h += px(after.top) + px(after.bottom);
    }
    const min = coarse ? 32 : 24; // Handy: 32 px als Untergrenze (Empfehlung 44–48 px), Desktop 24 px
    if (w < min || h < min) out.push({ kind: 'small-target', el: describe(el), detail: `${Math.round(w)}×${Math.round(h)}px (< ${min}px)` });
  }
  for (const el of all) {
    if (!el.childNodes.length || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) continue;
    const s = getComputedStyle(el);
    if (el.scrollWidth > el.clientWidth + 1 && (s.overflowX === 'hidden' || s.overflow === 'hidden') && s.textOverflow !== 'ellipsis') {
      out.push({ kind: 'clipped-text', el: describe(el), detail: `Text ${el.scrollWidth}px in ${el.clientWidth}px` });
    }
    // Brett und Bewertungsbalken: Text liegt auf Feldern/Balken, deren Farbe hier nicht ermittelbar ist
    if (el.closest('.cg-wrap, cg-container, .evalbar')) continue;
    const fg = parseColor(s.color);
    const bg = bgOf(el);
    if (fg && bg && fg[3] > 0.5) {
      const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
      const ratio = (a + 0.05) / (b + 0.05);
      const large = parseFloat(s.fontSize) >= 18.5 || (parseFloat(s.fontSize) >= 14 && Number(s.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) out.push({ kind: 'low-contrast', el: describe(el), detail: `Kontrast ${ratio.toFixed(2)}:1` });
    }
  }
  // Überlappung nur zwischen Elementen derselben Ebene: feste/klebende Leisten (Navigation, Bottom-Sheet) überdecken
  // gescrollten Inhalt absichtlich
  const pinned = (el: Element) => {
    for (let e: Element | null = el; e; e = e.parentElement) {
      const p = getComputedStyle(e).position;
      if (p === 'fixed' || p === 'sticky') return true;
    }
    return false;
  };
  // nächster senkrecht scrollender Vorfahr: Inhalt in verschiedenen Scroll-Ebenen überlappt beim Scrollen absichtlich
  const scroller = (el: Element) => {
    for (let e = el.parentElement; e; e = e.parentElement) {
      const oy = getComputedStyle(e).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && e.scrollHeight > e.clientHeight) return e;
    }
    return document.scrollingElement;
  };
  for (let i = 0; i < targets.length; i++) {
    const a = targets[i].getBoundingClientRect();
    for (let j = i + 1; j < targets.length; j++) {
      if (targets[i].contains(targets[j]) || targets[j].contains(targets[i]) || pinned(targets[i]) !== pinned(targets[j]) || scroller(targets[i]) !== scroller(targets[j])) continue;
      const b = targets[j].getBoundingClientRect();
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 4 && h > 4 && w * h > 0.3 * Math.min(a.width * a.height, b.width * b.height)) {
        out.push({ kind: 'overlap', el: describe(targets[i]), detail: `überdeckt ${describe(targets[j])}` });
      }
    }
  }
  return out;
}

/** Maschinenlesbarer Zustand (ohne Token und Notiz-Texte). */
export async function snapshot() {
  const s = useApp.getState();
  const rep = s.repertoires.find((r) => r.id === s.repId);
  const now = Date.now();
  const cards = [...s.cards.values()];
  // heutige Antworten einrechnen – sonst hält der Schnappschuss das Tagespensum für unverbraucht
  const logs = await repo.reviewsSince(now - 2 * 86400_000);
  const pool = buildPool(cards, logs, s.settings, now, s.graph);
  const sess = activeSession(s.repId);
  const trainer = document.querySelector('.trainer');
  return {
    view: s.view,
    loaded: s.loaded,
    repertoire: rep ? { name: rep.name, color: rep.color } : undefined,
    repertoires: s.repertoires.length,
    moves: s.moves.size,
    marks: s.marks.size,
    cards: { total: cards.length, new: cards.filter((c) => isNew(c.srs)).length, due: cards.filter((c) => isDue(c.srs, now)).length },
    todayPlan: { due: dueItems(pool, s.settings, now, s.graph).length, budgetLeft: budgetLeft(pool, s.settings) },
    graph: s.graph
      ? { nodes: s.graph.nodes.length, gaps: s.graph.gaps.length, pending: s.graph.pending.length, orphans: s.graph.orphans.length, truncated: s.graph.truncated, ms: s.graphMs }
      : undefined,
    graphError: s.graphError,
    board: { fen: s.line[s.cursor]?.fen, cursor: s.cursor, lineLength: s.line.length },
    guide: s.guide.active ? { strategy: s.guide.strategy, currentKey: !!s.guide.currentKey } : undefined,
    training: sess
      ? {
          mode: sess.session.mode,
          index: sess.session.index,
          steps: sess.session.steps.length,
          phase: trainer?.getAttribute('data-phase'),
          stepKind: trainer?.getAttribute('data-step-kind'),
        }
      : undefined,
    toast: s.toast ? { kind: s.toast.kind, text: s.toast.text } : undefined,
    settings: { srs: s.settings.srs, theme: document.documentElement.dataset.theme },
    errors: errors.length,
  };
}

/** PGN als Repertoire laden (Testdaten); legt das Repertoire bei Bedarf an und wählt es aus. */
async function seedPgn(text: string, color: Color, name = color === 'white' ? 'Audit Weiß' : 'Audit Schwarz'): Promise<number> {
  const reps = await repo.listRepertoires();
  const rep = reps.find((r) => r.name === name) ?? (await repo.createRepertoire(name, color));
  const existing = new Map((await repo.getMoves(rep.id)).map((m) => [m.posKey, { uci: m.uci, san: m.san }]));
  const plan = planImport(text, color, existing);
  await repo.applyImport(rep.id, plan, 'pgn');
  await reloadRepertoires();
  await selectRepertoire(rep.id);
  await loadRepData();
  return plan.stats.newEntries;
}

export function installDebugBridge() {
  const origError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    errors.push({ at: Date.now(), kind: 'console', text: args.map(String).join(' ').slice(0, 500) });
    origError(...args);
  };
  window.addEventListener('error', (e) => errors.push({ at: Date.now(), kind: 'error', text: String(e.message).slice(0, 500) }));
  window.addEventListener('unhandledrejection', (e) => errors.push({ at: Date.now(), kind: 'rejection', text: String(e.reason).slice(0, 500) }));
  (window as unknown as { __replab: unknown }).__replab = {
    snapshot,
    layoutIssues,
    errors: () => errors.slice(),
    clearErrors: () => (errors.length = 0),
    seedPgn,
    setView: (v: View) => setView(v),
  };
}
