// Lückentour (geführter Aufbau): welche Lücke kommt als Nächstes?
import { gapList, pathUcis, type GapInfo, type Graph } from './graph';
import { commonPrefix } from './session';

export type GuideStrategy = 'branch' | 'shallow' | 'line' | 'games' | 'main';

// „Haupttheorie“: Hauptvariante = in jeder Gegnerstellung der häufigste Zug (sofern nicht schlecht). Kritische Nebenvariante =
// häufiger, guter Gegnerzug oder Engine-Bestzug. Jede Abweichung von der Hauptvariante erhöht die Theorie-Stufe um 1.
// Schwellen = begründete Schätzung, nicht gemessen.
export const THEORY = {
  /** Gegnerzug gilt als kritisch ab diesem Anteil … */
  minShare: 0.1,
  /** … wenn er höchstens so viel verliert (cp, falls Engine-Daten da sind) */
  maxLossCp: 50,
  /** Engine-Bestzug (Verlust ≤ bestLossCp) zählt schon ab bestMinShare */
  bestLossCp: 20,
  bestMinShare: 0.03,
  /** Häufigster Zug ist Hauptvariante, außer er verliert mehr als das (Club-Fehler) */
  mainMaxLossCp: 100,
  /** Bis zu dieser Halbzugtiefe gehört eine Lücke zur vollen Stufe; Index = Stufe (0 = Hauptvariante, 12 Züge) */
  depth: [24, 16, 12],
  /** Je so viele Halbzüge über der Tiefe rutscht die Lücke eine Stufe nach hinten */
  overStep: 8,
};

/**
 * Theorie-Stufe einer Lücke: 0 = Hauptvariante, +1 je Abweichung in eine kritische Nebenvariante.
 * undefined = unterwegs ein seltener oder schlechter Gegnerzug → keine Theorie.
 */
export function theoryLevel(g: Graph, id: number): number | undefined {
  let level = 0;
  for (let c = id, guard = 0; c > 0 && guard < 400; c = g.nodes[c].parent, guard++) {
    const n = g.nodes[c];
    if (n.by !== 'opp') continue;
    const share = n.share ?? 0;
    let top = 0;
    for (const s of g.nodes[n.parent].children) top = Math.max(top, g.nodes[s].share ?? 0);
    const loss = n.lossCp;
    if (share > 0 && share >= top && (loss === undefined || loss <= THEORY.mainMaxLossCp)) continue;
    const good = share >= THEORY.minShare && (loss === undefined || loss <= THEORY.maxLossCp);
    const best = loss !== undefined && loss <= THEORY.bestLossCp && share >= THEORY.bestMinShare;
    if (!good && !best) return undefined;
    level++;
  }
  return level;
}

/** Reihenfolge-Stufe: Theorie-Stufe; tiefe Lücken jenseits der Stufen-Tiefe rutschen nach hinten. */
export function theoryTier(level: number, ply: number): number {
  const limit = THEORY.depth[Math.min(level, THEORY.depth.length - 1)];
  return level + (ply > limit ? Math.ceil((ply - limit) / THEORY.overStep) : 0);
}

export interface GuideOptions {
  strategy: GuideStrategy;
  minReach: number; // 0..1
  skipped: Set<string>; // posKeys, die in dieser Runde übersprungen wurden
  /** Weg (UCI) der zuletzt bearbeiteten Stellung – für „Ast für Ast“ und „Linie zu Ende“. */
  lastPath?: string[];
  /** Ast der zuletzt bearbeiteten Lücke – „Ast für Ast“ bleibt dort, bis er leer ist. */
  lastFamily?: string;
  /** Nur Lücken dieses Asts oder dieser (feineren) Familie, leer = alle. */
  family?: string;
  /** Zufallsquelle (0..1): nur beim Start einer Tour (ohne lastPath) – variiert die erste Lücke statt immer dieselbe zu nehmen. */
  rng?: () => number;
  /** Nur Lücken unterhalb dieses Knotens (inkl. ihm selbst) – „ab hier weiterbauen“. */
  under?: number;
  /** „Aus meinen Partien“: in wie vielen meiner Partien kam die Stellung vor? */
  seen?: (posKey: string) => number;
}

/** Liegt der Knoten `id` im Teilbaum von `ancestor` (oder ist er es selbst)? Läuft über die Elternkette. */
export function isUnder(g: Graph, id: number, ancestor: number): boolean {
  for (let c = id, guard = 0; c >= 0 && guard < 400; c = g.nodes[c].parent, guard++) if (c === ancestor) return true;
  return false;
}

/** Zufallswahl unter den ersten `top` Einträgen (Start der Tour). */
function pickTop<T>(list: T[], rng: (() => number) | undefined, top: number): T {
  if (!rng || list.length < 2) return list[0];
  return list[Math.floor(rng() * Math.min(list.length, top))];
}

/** Offene Lücken unter den Filtern, Grundsortierung: flach vor tief, dann häufiger. */
type Filter = Pick<GuideOptions, 'minReach' | 'skipped' | 'family' | 'under'> & { strategy?: GuideStrategy };

function candidates(g: Graph, o: Filter): GapInfo[] {
  const main = o.strategy === 'main';
  return gapList(g, 'depth').filter(
    (x) =>
      !o.skipped.has(x.posKey) &&
      (main ? theoryLevel(g, x.id) !== undefined : o.minReach <= 0 || x.reach >= o.minReach) &&
      (!o.family || x.branch === o.family || x.family === o.family) &&
      (o.under === undefined || isUnder(g, x.id, o.under)),
  );
}

/**
 * Nächste Lücke:
 * - branch („Ast für Ast“): bleibt im Ast der letzten Lücke, bis er leer ist; danach der Ast mit der größten Summe
 *   an Erreichbarkeit. Ast = Linie nach der ersten Gegnerantwort (topFamily, strukturell) – Eröffnungsnamen wären
 *   zu fein (2…Sc6 „Königsspringerspiel“ und 2…Sf6 „Russisch“ sind Geschwister). Innerhalb des Asts flach vor tief, bei gleicher Tiefe die Linie mit dem
 *   längsten gemeinsamen Weg zur letzten Lücke (ähnliche Linien direkt hintereinander), dann häufiger.
 * - shallow: am nächsten an der Grundstellung über alle Äste, bei Gleichstand häufigere zuerst.
 * - line („Linie zu Ende“): möglichst tief in der zuletzt bearbeiteten Linie (längster gemeinsamer Weg), dann wie shallow.
 * - main („Haupttheorie“): nur kritische Lücken (siehe theoryLevel), Mindest-Erreichbarkeit egal. Erst die Hauptvariante bis
 *   12 Züge tief, dann Linien mit einer Abweichung (bis 8 Züge), dann zwei … Innerhalb einer Stufe in der zuletzt bearbeiteten
 *   Linie weiter (Tiefe zuerst), dann häufigere.
 * - games („Aus meinen Partien“): Lücken, die in meinen Partien am häufigsten vorkamen, zuerst; bei Gleichstand in der zuletzt
 *   bearbeiteten Linie weiter (so werden häufig gespielte Linien auch in die Tiefe gelernt). Ohne Treffer wie shallow.
 */
export function nextGap(g: Graph, o: GuideOptions): GapInfo | undefined {
  let list = candidates(g, o);
  if (!list.length) return undefined;
  const cpOf = (gp: GapInfo) => (o.lastPath?.length ? commonPrefix(pathUcis(g, gp.id), o.lastPath) : 0);

  if (o.strategy === 'branch') {
    const inLast = o.lastFamily ? list.filter((x) => x.branch === o.lastFamily) : [];
    if (inLast.length) list = inLast;
    else {
      const weight = new Map<string, number>();
      for (const x of list) weight.set(x.branch, (weight.get(x.branch) ?? 0) + x.reach);
      let best = list[0].branch;
      for (const [f, w] of weight) if (w > (weight.get(best) ?? 0)) best = f;
      // Start der Tour: Ast zufällig, gewichtet nach Erreichbarkeit (große Äste öfter, aber nicht immer derselbe)
      if (o.rng && !o.lastPath?.length) {
        let r = o.rng() * [...weight.values()].reduce((a, b) => a + b, 0);
        for (const [f, w] of weight) {
          r -= w;
          if (r <= 0) {
            best = f;
            break;
          }
        }
      }
      list = list.filter((x) => x.branch === best);
    }
    const cp = new Map(list.map((x) => [x.id, cpOf(x)]));
    const sorted = [...list].sort((a, b) => a.ply - b.ply || cp.get(b.id)! - cp.get(a.id)! || b.reach - a.reach);
    return o.lastPath?.length ? sorted[0] : pickTop(sorted, o.rng, 4);
  }

  if (o.strategy === 'main') {
    const key = new Map(list.map((x) => [x.id, { tier: theoryTier(theoryLevel(g, x.id)!, x.ply), cp: cpOf(x) }]));
    const sorted = [...list].sort((a, b) => {
      const ka = key.get(a.id)!;
      const kb = key.get(b.id)!;
      return ka.tier - kb.tier || kb.cp - ka.cp || b.reach - a.reach || a.ply - b.ply;
    });
    return sorted[0];
  }

  if (o.strategy === 'games' && o.seen) {
    const seen = o.seen;
    const hits = list.filter((x) => seen(x.posKey) > 0);
    if (hits.length) {
      const cp = new Map(hits.map((x) => [x.id, cpOf(x)]));
      return [...hits].sort((a, b) => seen(b.posKey) - seen(a.posKey) || cp.get(b.id)! - cp.get(a.id)! || a.ply - b.ply || b.reach - a.reach)[0];
    }
  }

  if (o.strategy === 'line' && o.lastPath?.length) {
    let best = list[0];
    let bestCp = -1;
    for (const gp of list) {
      const cp = cpOf(gp);
      if (cp > bestCp || (cp === bestCp && (gp.ply < best.ply || (gp.ply === best.ply && gp.reach > best.reach)))) {
        best = gp;
        bestCp = cp;
      }
    }
    return best;
  }
  return o.lastPath?.length ? list[0] : pickTop(list, o.rng, 5); // gapList('depth') ist schon nach Tiefe, dann Erreichbarkeit sortiert
}

/** Äste mit offenen Lücken, nach Anzahl absteigend – für die Ast-Auswahl. */
export function gapFamilies(g: Graph, o: Omit<Filter, 'family'>): { family: string; count: number }[] {
  const m = new Map<string, number>();
  for (const x of candidates(g, o)) m.set(x.branch, (m.get(x.branch) ?? 0) + 1);
  return [...m].map(([family, count]) => ({ family, count })).sort((a, b) => b.count - a.count || a.family.localeCompare(b.family, 'de'));
}

/** Anzahl offener Lücken unter den aktuellen Filtern. */
export function openGapCount(g: Graph, o: Filter): number {
  return g.gaps.filter((id) => {
    const n = g.nodes[id];
    return (
      !o.skipped.has(n.posKey) &&
      (o.strategy === 'main' ? theoryLevel(g, id) !== undefined : o.minReach <= 0 || n.reach >= o.minReach) &&
      (!o.family || n.topFamily === o.family || n.family === o.family) &&
      (o.under === undefined || isUnder(g, id, o.under))
    );
  }).length;
}

export interface Sibling {
  id: number;
  uci: string;
  san: string;
  share?: number;
  status: 'gap' | 'answered' | 'end' | 'other';
}

/** Andere Gegnerzüge in derselben Stellung (für „zu einem anderen Zug wechseln“). */
export function oppSiblings(g: Graph, gapId: number): Sibling[] {
  const n = g.nodes[gapId];
  if (n.parent < 0) return [];
  const parent = g.nodes[n.parent];
  if (parent.toMove !== 'opp') return [];
  return parent.children.map((cid) => {
    const c = g.nodes[cid];
    const canon = c.status === 'transposition' ? g.nodes[c.transposeOf!] : c;
    const status = canon.status === 'gap' ? 'gap' : canon.status === 'answered' ? 'answered' : canon.status === 'end' ? 'end' : 'other';
    return { id: cid, uci: c.uci!, san: c.san!, share: c.share, status };
  });
}
