// Abgleich Studie ↔ Repertoire: Wie weit deckt das Ziel-Repertoire einen Weg durch die Studie ab?
//  in  = die Stellung ist im Repertoire (alle eigenen Züge bis hier stimmen, oder Zugumstellung in eine Repertoire-Stellung)
//  new = noch nicht drin (das Repertoire hat in einer eigenen Stellung unterwegs noch keinen Zug) – würde ergänzt
//  out = außerhalb: das Repertoire spielt unterwegs einen anderen eigenen Zug – so kommt man nie hierher
// UI-frei, getestet. Stellungen über posKey; „turn“ steckt im posKey (2. Feld).
import { turnOf } from './chess';
import type { Color } from './types';
import type { ExistingEntry } from './pgn';

export type RepState = 'in' | 'new' | 'out';

export interface CoverStep {
  /** Stellung vor dem Zug */
  key: string;
  uci: string;
  /** Stellung nach dem Zug (für Zugumstellungen); optional */
  child?: string;
}

export interface StepCover {
  /** Zustand der Stellung NACH diesem Zug */
  state: RepState;
  /** bei „out“ an der Abzweigung: der Repertoirezug in dieser Stellung */
  repSan?: string;
}

/** Ein Schritt weiter: Zustand nach dem Zug `uci` in der Stellung `key`, ausgehend vom Zustand davor. */
export function stepState(prev: RepState, key: string, uci: string, color: Color, existing: Map<string, ExistingEntry>, child?: string): StepCover {
  if (turnOf(key) === color) {
    const ex = existing.get(key);
    if (ex) return ex.uci === uci ? { state: 'in' } : { state: 'out', repSan: ex.san };
    // Zugumstellung: hier fehlt der Eintrag, aber die Folgestellung ist schon im Repertoire? Dann zählt sie als „in“ erst
    // an der nächsten eigenen Stellung – hier bleibt es bei neu (bzw. außerhalb).
    return { state: prev === 'out' ? 'out' : 'new' };
  }
  // Gegnerzug: Kommt man in eine eigene Stellung, für die das Repertoire schon einen Zug hat, ist man (wieder) drin –
  // auch über Zugumstellung. Sonst bleibt der Zustand; aus „in“ wird „new“ (das Repertoire hat hier noch keine Antwort).
  if (child && existing.has(child)) return { state: 'in' };
  return { state: prev === 'in' ? (child ? 'new' : 'in') : prev };
}

/** Zustand nach jedem Schritt eines Weges ab der Grundstellung der Studie (Start = „in“). */
export function pathCoverage(steps: CoverStep[], color: Color, existing: Map<string, ExistingEntry>): StepCover[] {
  const out: StepCover[] = [];
  let prev: RepState = 'in';
  for (const s of steps) {
    const c = stepState(prev, s.key, s.uci, color, existing, s.child);
    out.push(c);
    prev = c.state;
  }
  return out;
}

export type CoverSummary =
  | { kind: 'in'; viaTransposition: boolean }
  | { kind: 'new'; from: number }
  | { kind: 'out'; at: number; repSan: string };

/**
 * Kurzfassung für die Anzeige: ganz im Repertoire, ab Schritt `from` neu, oder außerhalb (Abzweigung bei Schritt `at`,
 * dort spielt das Repertoire `repSan`).
 */
export function coverSummary(cov: StepCover[]): CoverSummary {
  const last = cov[cov.length - 1]?.state ?? 'in';
  if (last === 'in') return { kind: 'in', viaTransposition: cov.some((c) => c.state !== 'in') };
  if (last === 'out') {
    let at = cov.length - 1;
    while (at > 0 && cov[at - 1].state === 'out') at--;
    // Abzweigung = erster Schritt des letzten „out“-Abschnitts; der Repertoirezug steht dort
    return { kind: 'out', at, repSan: cov[at].repSan ?? '' };
  }
  let from = cov.length - 1;
  while (from > 0 && cov[from - 1].state === 'new') from--;
  return { kind: 'new', from };
}
