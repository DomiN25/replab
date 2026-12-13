// Auswahl der Karten für eine Sitzung (UI-unabhängig genug, aber braucht Graph + Karten).
import type { Graph } from '../core/graph';
import { lineOrder, pathUcis, subtreeIds } from '../core/graph';
import { theoryLevel } from '../core/guide';
import type { SessionItem } from '../core/session';
import { dayKey, endOfDay, isDue, isNew, Scheduler } from '../core/srs';
import type { Card, RepertoireMove, ReviewLog, Settings } from '../core/types';

export interface Focus {
  nodeId?: number; // nur dieser Ast
  onlyWeak?: boolean; // nur R < 0,7
}

export interface Pool {
  due: Card[];
  fresh: Card[];
  reviewsToday: number;
  newToday: number;
}

export function inFocus(g: Graph | undefined, focus: Focus | undefined): ((posKey: string) => boolean) | undefined {
  if (!g || focus?.nodeId === undefined) return undefined;
  const keys = new Set(subtreeIds(g, focus.nodeId).map((i) => g.nodes[i].posKey));
  return (k) => keys.has(k);
}

export function buildPool(cards: Card[], logs: ReviewLog[], settings: Settings, now: number, g?: Graph, focus?: Focus): Pool {
  const today = dayKey(now);
  const dueBy = endOfDay(now) - 1;
  // Studien-Abfragen zählen nicht gegen die Tageslimits des Repertoire-Trainings
  const todays = logs.filter((l) => dayKey(l.at) === today && l.mode !== 'study');
  const newToday = new Set(todays.filter((l) => l.mode === 'new').map((l) => l.cardId)).size;
  const sch = new Scheduler(settings.srs.desiredRetention);
  const filt = inFocus(g, focus);
  let pool = cards.filter((c) => !c.suspended && (!filt || filt(c.posKey)));
  if (focus?.onlyWeak) pool = pool.filter((c) => !isNew(c.srs) && (sch.retrievability(c.srs, now) ?? 1) < 0.7);
  return {
    // Heute schon abgefragte Karten zählen erst morgen wieder als fällig: Nach einem Fehler setzt FSRS einen Lernschritt von
    // Minuten – die Karte wurde in der Sitzung aber schon nachgeübt (sonst steht nach „fertig“ sofort wieder „2 fällig“).
    // Fällig = im Lauf des heutigen Lerntags fällig (wie Anki), nicht erst zur Uhrzeit der letzten Abfrage – sonst tröpfeln
    // nach dem Training abends noch einzelne Karten nach (Langzeit-Simulation)
    due: pool.filter((c) => (isDue(c.srs, dueBy) && (c.srs.last_review === undefined || dayKey(c.srs.last_review) !== today)) || (focus?.onlyWeak && !isNew(c.srs))),
    fresh: pool.filter((c) => isNew(c.srs)),
    reviewsToday: todays.filter((l) => l.mode !== 'new').length,
    newToday,
  };
}

export function pathOf(g: Graph | undefined, posKey: string): string[] | undefined {
  const id = g?.byPosKey.get(posKey);
  return id !== undefined ? pathUcis(g!, id) : undefined;
}

/** Vorsprung für fällige Karten aus wichtigen Linien (Rückstand für weniger wichtige) – größer als jede Grundpriorität. */
export const IMPORTANT_PRIORITY = 100;

/** Noch freie Abfragen im Tagespensum (Infinity = unbegrenzt). Zählt heutige Wiederholungen und neue Karten. */
export function budgetLeft(pool: Pool, settings: Settings): number {
  const b = settings.srs.dailyBudget ?? 0;
  return b > 0 ? Math.max(0, b - pool.reviewsToday - pool.newToday) : Infinity;
}

/**
 * Grundpriorität einer fälligen Karte = Wert × Dringlichkeit.
 * Wert: wie oft die Stellung aufs Brett kommt (Wurzel der Erreichbarkeit, damit tiefe Linien nicht verschwinden).
 * Dringlichkeit: Überfälligkeit relativ zum letzten Abstand (eine Woche über einem 2-Tage-Abstand ist dringender als über
 * einem 3-Monats-Abstand), gedeckelt.
 */
export function duePriority(c: Card, reach: number, now: number): number {
  const over = Math.max(0, now - c.srs.due) / 86400_000;
  const urgency = 1 + Math.min(9, over / Math.max(1, c.srs.scheduled_days));
  return (0.35 + 0.65 * Math.sqrt(Math.max(0, reach))) * urgency;
}

/**
 * Fällige Karten für heute: wichtigste zuerst (wichtige Linien vor allem anderen, weniger wichtige zuletzt), höchstens bis
 * zum Tagespensum (+ `extra` freiwillige). Der Rest bleibt fällig und kommt an den nächsten Tagen dran.
 */
export function dueItems(pool: Pool, settings: Settings, now: number, g?: Graph, important?: Set<string>, minor?: Set<string>, extra = 0): SessionItem[] {
  const limit = Math.max(0, Math.min(settings.srs.maxReviewsPerDay - pool.reviewsToday, budgetLeft(pool, settings))) + extra;
  const items = pool.due.map((c) => {
    const id = g?.byPosKey.get(c.posKey);
    const reach = id !== undefined ? g!.nodes[id].reach : 0;
    const tier = important?.has(c.posKey) ? IMPORTANT_PRIORITY : minor?.has(c.posKey) ? -IMPORTANT_PRIORITY : 0;
    return { cardId: c.id, posKey: c.posKey, path: pathOf(g, c.posKey), priority: tier + duePriority(c, reach, now) };
  });
  items.sort((a, b) => b.priority - a.priority);
  return items.slice(0, limit);
}

/** Neue Karten, die nach der Mindest-Erreichbarkeit überhaupt in Frage kommen (Rest bleibt zurückgestellt). */
export function eligibleNew(pool: Pool, settings: Settings, g?: Graph): Card[] {
  const min = settings.srs.newMinReach ?? 0;
  if (!g || min <= 0) return pool.fresh;
  return pool.fresh.filter((c) => {
    const id = g.byPosKey.get(c.posKey);
    return id !== undefined && g.nodes[id].reach >= min;
  });
}

/**
 * Neue Karten für heute: Tageslimit (+ freiwillige Extra-Karten), nur ab Mindest-Erreichbarkeit.
 * Reihenfolge „reach“: wahrscheinlichste Stellungen zuerst (Eltern vor Kindern, da Erreichbarkeit entlang der Linie
 * nur sinkt) – sinnvoll nach großen Importen. „line“: Linie für Linie (Tiefensuche, häufige Gegnerzüge zuerst).
 */
export function newItems(pool: Pool, settings: Settings, g?: Graph, extra = 0, important?: Set<string>, minor?: Set<string>, dueTaken = 0): SessionItem[] {
  // Lernbremse: neue Karten nur, solange nach den fälligen noch Platz im Tagespensum ist
  const limit = Math.max(0, Math.min(settings.srs.newPerDay - pool.newToday, budgetLeft(pool, settings) - dueTaken)) + extra;
  // wichtige Linien zuerst, weniger wichtige zuletzt (stabil: innerhalb der Gruppen bleibt die gewählte Reihenfolge)
  const imp = (c: Card) => (important?.has(c.posKey) ? 1 : minor?.has(c.posKey) ? -1 : 0);
  const eligible = eligibleNew(pool, settings, g);
  if ((settings.srs.newOrder ?? 'reach') === 'reach' && g) {
    const info = (c: Card) => {
      const id = g.byPosKey.get(c.posKey);
      return id !== undefined ? { reach: g.nodes[id].reach, ply: g.nodes[id].ply } : { reach: -1, ply: 999 };
    };
    const sorted = eligible.map((c) => ({ c, ...info(c) })).sort((a, b) => imp(b.c) - imp(a.c) || b.reach - a.reach || a.ply - b.ply);
    return sorted.slice(0, limit).map(({ c }, i) => ({ cardId: c.id, posKey: c.posKey, path: pathOf(g, c.posKey), priority: -i }));
  }
  const byKey = new Map(eligible.map((c) => [c.posKey, c]));
  const ordered: Card[] = [];
  if (g) {
    for (const id of lineOrder(g)) {
      const c = byKey.get(g.nodes[id].posKey);
      if (c) {
        ordered.push(c);
        byKey.delete(c.posKey);
      }
    }
  }
  ordered.push(...byKey.values()); // nicht erreichbare zuletzt
  ordered.sort((a, b) => imp(b) - imp(a));
  return ordered.slice(0, limit).map((c, i) => ({ cardId: c.id, posKey: c.posKey, path: pathOf(g, c.posKey), priority: -i }));
}

export interface LineOptions {
  rand?: () => number;
  /** Stellungen in wichtigen Linien (samt Weg dorthin) – solche Linien kommen öfter dran */
  important?: Set<string>;
  /** Stellungen in weniger wichtigen Linien – kommen selten dran */
  minor?: Set<string>;
  /** Endstellungen (posKey) zuletzt geübter Linien – kommen selten dran */
  recent?: string[];
}

export interface PickedLine {
  items: SessionItem[];
  /** posKey der letzten Stellung der Linie (für „zuletzt geübt“) */
  endKey: string;
}

/**
 * Linien-Modus: eine lange, kritische Linie im Fokus-Ast, alle eigenen Züge darauf.
 * Kandidaten = alle Linienenden im Ast. Gewicht = (Zahl eigener Züge)² ÷ (1 + Theorie-Stufe) – lange Hauptvarianten
 * gewinnen, Linien über seltene/schlechte Gegnerzüge (keine Theorie) zählen nur, wenn es nichts anderes gibt.
 * Wichtig ×3, weniger wichtig ×0,15, zuletzt geübt ×0,2. Zufall gewichtet, damit es nicht immer dieselbe Linie ist.
 */
export function lineItems(cards: Card[], g: Graph, startId: number, opts: LineOptions = {}): PickedLine {
  const rand = opts.rand ?? Math.random;
  const byKey = new Map(cards.map((c) => [c.posKey, c]));
  const recent = new Set(opts.recent ?? []);
  // Linienenden im Ast sammeln (Zugumstellungen enden hier – ihre Fortsetzung steht an anderer Stelle im Baum)
  const ends: number[] = [];
  const stack = [startId];
  while (stack.length) {
    const id = stack.pop()!;
    const n = g.nodes[id];
    if (n.status === 'transposition' || !n.children.length) ends.push(id);
    else stack.push(...n.children);
  }
  const lineOf = (end: number): number[] => {
    const ids: number[] = [];
    for (let c = end, guard = 0; c >= 0 && guard < 400; c = g.nodes[c].parent, guard++) {
      ids.unshift(c);
      if (c === startId) break;
    }
    return ids;
  };
  const cardIds = (ids: number[]) =>
    ids.filter((i) => {
      const n = g.nodes[i];
      return n.toMove === 'me' && n.status === 'answered' && byKey.has(n.posKey);
    });
  const cands = ends
    .map((end) => {
      const own = cardIds(lineOf(end));
      if (!own.length) return undefined;
      const level = theoryLevel(g, end);
      const endKey = g.nodes[end].posKey;
      const keys = own.map((i) => g.nodes[i].posKey);
      let w = (own.length * own.length) / (1 + (level ?? 6));
      if (keys.some((k) => opts.important?.has(k))) w *= 3;
      else if (keys.some((k) => opts.minor?.has(k))) w *= 0.15;
      if (recent.has(endKey)) w *= 0.2;
      return { own, endKey, w };
    })
    .filter((x): x is { own: number[]; endKey: string; w: number } => !!x);
  if (!cands.length) return { items: [], endKey: '' };
  const total = cands.reduce((s, c) => s + c.w, 0);
  let r = rand() * total;
  let pick = cands[cands.length - 1];
  for (const c of cands) {
    r -= c.w;
    if (r <= 0) {
      pick = c;
      break;
    }
  }
  return {
    endKey: pick.endKey,
    items: pick.own.map((i) => {
      const c = byKey.get(g.nodes[i].posKey)!;
      return { cardId: c.id, posKey: c.posKey, path: pathUcis(g, i), priority: 0 };
    }),
  };
}

/** „Linien zusammen“: Karten in Linien-Reihenfolge (Tiefensuche, häufige Gegnerzüge zuerst) statt gemischt. */
export function groupByLine(items: SessionItem[], g: Graph | undefined): SessionItem[] {
  if (!g) return items;
  const idx = new Map<string, number>();
  lineOrder(g).forEach((id, i) => idx.set(g.nodes[id].posKey, i));
  return [...items].sort((a, b) => (idx.get(a.posKey) ?? Infinity) - (idx.get(b.posKey) ?? Infinity));
}

export interface Prepared {
  cardId: string;
  card: Card;
  move?: RepertoireMove;
  /** FENs des Kontexts (ältester zuerst) inkl. Zielstellung als letztes Element */
  context: { fen: string; uci?: string }[];
}
