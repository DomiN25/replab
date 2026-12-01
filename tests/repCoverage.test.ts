import { describe, it, expect } from 'vitest';
import { coverSummary, pathCoverage, type CoverStep } from '../src/core/repCoverage';
import { playSan, posKeyOf, START_FEN } from '../src/core/chess';
import type { ExistingEntry } from '../src/core/pgn';

/** Weg aus SAN-Zügen ab der Grundstellung */
function steps(sans: string[]): CoverStep[] {
  let fen = START_FEN;
  return sans.map((san) => {
    const p = playSan(fen, san)!;
    const s = { key: posKeyOf(fen), uci: p.uci, child: posKeyOf(p.fen) };
    fen = p.fen;
    return s;
  });
}

/** Repertoire (Weiß) aus Linien: eigene Züge an geraden Indizes */
function rep(lines: string[][]): Map<string, ExistingEntry> {
  const m = new Map<string, ExistingEntry>();
  for (const l of lines) {
    let fen = START_FEN;
    l.forEach((san, i) => {
      const p = playSan(fen, san)!;
      if (i % 2 === 0) m.set(posKeyOf(fen), { uci: p.uci, san: p.san });
      fen = p.fen;
    });
  }
  return m;
}

const R = rep([['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4']]);
const states = (sans: string[]) => pathCoverage(steps(sans), 'white', R).map((c) => c.state);

describe('Abgleich Studie ↔ Repertoire', () => {
  it('ganz im Repertoire', () => {
    expect(states(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4'])).toEqual(['in', 'in', 'in', 'in', 'in', 'in', 'in']);
    expect(coverSummary(pathCoverage(steps(['e4', 'e5', 'Nf3']), 'white', R))).toEqual({ kind: 'in', viaTransposition: false });
  });

  it('Gegnerzug ohne Antwort im Repertoire → ab hier neu', () => {
    const s = ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'Nf6', 'O-O'];
    expect(states(s)).toEqual(['in', 'in', 'in', 'in', 'in', 'new', 'new']);
    expect(coverSummary(pathCoverage(steps(s), 'white', R))).toEqual({ kind: 'new', from: 5 });
  });

  it('anderer eigener Zug → außerhalb, mit Repertoirezug', () => {
    const s = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5'];
    const cov = pathCoverage(steps(s), 'white', R);
    expect(cov.map((c) => c.state)).toEqual(['in', 'in', 'in', 'in', 'out', 'out']);
    expect(coverSummary(cov)).toEqual({ kind: 'out', at: 4, repSan: 'Bb5' });
  });

  it('außerhalb bleibt außerhalb, auch wenn danach Stellungen ohne Eintrag folgen', () => {
    expect(states(['d4', 'd5', 'c4'])).toEqual(['out', 'out', 'out']);
  });

  it('Zugumstellung zurück in eine Repertoire-Stellung zählt als drin', () => {
    // Repertoire: 1.e4 e5 2.Nf3 Nc6 3.Bb5 – Studie: 1.Nf3 Nc6 2.e4 e5 → gleiche Stellung wie nach 2…Nc6
    const cov = pathCoverage(steps(['Nf3', 'Nc6', 'e4', 'e5']), 'white', R);
    expect(cov.map((c) => c.state)).toEqual(['out', 'out', 'out', 'in']);
    expect(coverSummary(cov)).toEqual({ kind: 'in', viaTransposition: true });
  });

  it('leerer Weg = Grundstellung gilt als drin', () => {
    expect(coverSummary([])).toEqual({ kind: 'in', viaTransposition: false });
  });
});
