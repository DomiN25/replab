// Lichess-Cloud-Bewertung (lichess.org/api/cloud-eval) → EngineData wie vom lokalen Stockfish. Dazu die Anzeige-Hilfen
// für die Bewertung nach einem Zug im Training. UI-frei, getestet.
import { playUci, posKeyOf, turnOf, uciLineToSan } from './chess';
import type { EngineData, EngineLine } from './types';

/** Antwort von /api/cloud-eval (nur die genutzten Felder). */
export interface CloudEvalResponse {
  fen?: string;
  depth?: number;
  pvs?: { moves?: string; cp?: number; mate?: number }[];
}

/** Ab dieser Tiefe gilt eine Bewertung als „gründlich“ – flachere werden nachgeholt (Cloud oder lokal). */
export const DEEP_DEPTH = 20;

export function parseCloudEval(fen: string, r: CloudEvalResponse, now = Date.now()): EngineData | undefined {
  if (!r.depth || !r.pvs?.length) return undefined;
  // Lichess bewertet aus Sicht von Weiß – intern gilt wie bei UCI die Sicht der Seite am Zug
  const s = turnOf(fen) === 'white' ? 1 : -1;
  const lines: EngineLine[] = [];
  for (const pv of r.pvs) {
    const ucis = (pv.moves ?? '').split(' ').filter(Boolean);
    if (!ucis.length) continue;
    let first;
    try {
      first = playUci(fen, ucis[0]); // normalisiert z. B. Rochade-Schreibweisen
    } catch {
      continue; // passt nicht zur Stellung
    }
    lines.push({ uci: first.uci, san: first.san, cp: pv.mate === undefined && pv.cp !== undefined ? pv.cp * s : undefined, mate: pv.mate !== undefined ? pv.mate * s : undefined, pv: uciLineToSan(fen, ucis, 12) });
  }
  if (!lines.length) return undefined;
  return { posKey: posKeyOf(fen), depth: r.depth, lines, analysedAt: now };
}

/** Bewertung der besten Linie aus Sicht von Weiß (Engine/Cloud bewerten aus Sicht der Seite am Zug). */
export function whiteScore(fen: string, d: Pick<EngineData, 'lines'> | undefined): { cp?: number; mate?: number } | undefined {
  const top = d?.lines[0];
  if (!top || (top.cp === undefined && top.mate === undefined)) return undefined;
  const s = turnOf(fen) === 'white' ? 1 : -1;
  return { cp: top.cp !== undefined ? top.cp * s : undefined, mate: top.mate !== undefined ? top.mate * s : undefined };
}
