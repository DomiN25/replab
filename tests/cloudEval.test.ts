import { describe, it, expect } from 'vitest';
import { parseCloudEval, whiteScore } from '../src/core/cloudEval';
import { posKeyOf, START_FEN } from '../src/core/chess';
import { fenAfter } from './helpers';

describe('Cloud-Bewertung', () => {
  it('wandelt die Lichess-Antwort in EngineData', () => {
    const d = parseCloudEval(START_FEN, { depth: 46, pvs: [{ moves: 'e2e4 e7e5 g1f3', cp: 18 }, { moves: 'd2d4 d7d5', cp: 15 }] }, 1);
    expect(d).toEqual({
      posKey: posKeyOf(START_FEN),
      depth: 46,
      analysedAt: 1,
      lines: [
        { uci: 'e2e4', san: 'e4', cp: 18, mate: undefined, pv: ['e4', 'e5', 'Nf3'] },
        { uci: 'd2d4', san: 'd4', cp: 15, mate: undefined, pv: ['d4', 'd5'] },
      ],
    });
  });

  it('Lichess bewertet aus Sicht von Weiß → intern Sicht der Seite am Zug', () => {
    // echte Antwort für 1.e4 (Schwarz am Zug): cp 18 = Weiß besser
    const fen = fenAfter(['e4']);
    const d = parseCloudEval(fen, { depth: 70, pvs: [{ moves: 'e7e5 g1f3', cp: 18 }] });
    expect(d?.lines[0].cp).toBe(-18);
    expect(whiteScore(fen, d)).toEqual({ cp: 18, mate: undefined });
    const m = parseCloudEval(fen, { depth: 30, pvs: [{ moves: 'e7e5', mate: -4 }] });
    expect(whiteScore(fen, m)).toEqual({ cp: undefined, mate: -4 });
  });

  it('Rochade in König-auf-Turm-Schreibweise wird normalisiert', () => {
    const fen = fenAfter(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5']);
    const d = parseCloudEval(fen, { depth: 30, pvs: [{ moves: 'e1h1 g8f6', cp: 20 }] });
    expect(d?.lines[0].uci).toBe('e1g1');
    expect(d?.lines[0].san).toBe('O-O');
  });

  it('leere oder unpassende Antworten ergeben nichts', () => {
    expect(parseCloudEval(START_FEN, {})).toBeUndefined();
    expect(parseCloudEval(START_FEN, { depth: 20, pvs: [{ moves: 'e7e5', cp: 0 }] })).toBeUndefined();
  });

  it('Bewertung aus Sicht von Weiß', () => {
    const afterE4 = fenAfter(['e4']); // Schwarz am Zug
    expect(whiteScore(afterE4, { lines: [{ uci: 'e7e5', san: 'e5', cp: -25, pv: [] }] })).toEqual({ cp: 25, mate: undefined });
    expect(whiteScore(START_FEN, { lines: [{ uci: 'e2e4', san: 'e4', mate: 3, pv: [] }] })).toEqual({ cp: undefined, mate: 3 });
    expect(whiteScore(START_FEN, undefined)).toBeUndefined();
  });
});
