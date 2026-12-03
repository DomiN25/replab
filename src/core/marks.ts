// Markierte Linien: Eine als „wichtig“ oder „weniger wichtig“ markierte Stellung gilt für die ganze Linie darunter (Teilbaum im
// Repertoire-Graphen). Wichtige Linien werden im Training öfter und bevorzugt abgefragt, weniger wichtige seltener und zuletzt.
// „Spannend“ (sharp) ist alt und wird nur noch mitgeführt. UI-frei, getestet.
import { subtreeIds, type Graph } from './graph';
import type { PositionMark } from './types';

export interface LineMarks {
  /** posKeys in wichtigen Linien (markierte Stellung und alles darunter) */
  important: Set<string>;
  /** posKeys in spannenden Linien */
  sharp: Set<string>;
  /** posKeys auf dem Weg von der Grundstellung zu einer wichtigen Linie – zählen im Training mit (man muss dort hinkommen) */
  path: Set<string>;
  /** posKeys in weniger wichtigen Linien (ohne Stellungen, die zugleich wichtig sind oder auf dem Weg zu Wichtigem liegen) */
  minor: Set<string>;
}

export const EMPTY_LINE_MARKS: LineMarks = { important: new Set(), sharp: new Set(), path: new Set(), minor: new Set() };

/** Um so viel steigt die Ziel-Erinnerung für Karten in wichtigen Linien (kürzere Abstände = öfter abgefragt). */
export const IMPORTANT_RETENTION_BONUS = 0.05;

export function importantRetention(base: number): number {
  return Math.min(0.97, base + IMPORTANT_RETENTION_BONUS);
}

/** Um so viel sinkt die Ziel-Erinnerung für Karten in weniger wichtigen Linien (längere Abstände = seltener). Schätzung. */
export const MINOR_RETENTION_MALUS = 0.08;

export function minorRetention(base: number): number {
  return Math.max(0.7, base - MINOR_RETENTION_MALUS);
}

export function markedLines(g: Graph | undefined, marks: Iterable<PositionMark>): LineMarks {
  const important = new Set<string>();
  const sharp = new Set<string>();
  const path = new Set<string>();
  const minor = new Set<string>();
  for (const m of marks) {
    if (!m.critical && !m.sharp && !m.minor) continue;
    const id = g?.byPosKey.get(m.posKey);
    const keys = id === undefined ? [m.posKey] : subtreeIds(g!, id).map((i) => g!.nodes[i].posKey);
    for (const k of keys) {
      if (m.critical) important.add(k);
      if (m.sharp) sharp.add(k);
      if (m.minor) minor.add(k);
    }
    // Weg dorthin: Elternkette bis zur Grundstellung
    if (m.critical && id !== undefined) for (let p = g!.nodes[id].parent, guard = 0; p >= 0 && guard < 400; p = g!.nodes[p].parent, guard++) path.add(g!.nodes[p].posKey);
  }
  // Wichtig schlägt weniger wichtig (auch der Weg zu einer wichtigen Linie)
  for (const k of [...minor]) if (important.has(k) || path.has(k)) minor.delete(k);
  return { important, sharp, path, minor };
}

/** Für das Training: wichtige Linien samt Weg dorthin. */
export function trainImportant(lm: LineMarks): Set<string> {
  return new Set([...lm.important, ...lm.path]);
}
