// Übungsdaten des Rundgangs: ein kleines Weiß-Repertoire mit absichtlichen Lücken, Beispiel-Datenbankzahlen für die
// gezeigten Stellungen (damit es ohne Lichess-Token und offline geht), eine kurze Studie und zwei eigene Partien.
// Die Zahlen sind Beispiele in realistischer Größenordnung, keine echten Lichess-Daten – der Rundgang sagt das auch.
import { START_FEN, playSan, posKeyOf } from '../../core/chess';
import type { ExplorerData } from '../../core/types';
import type { GameRec } from '../../core/opponentStats';

export const DEMO_REP_NAME = 'Übungsrepertoire Weiß';

/** Repertoire: 1.e4 gegen e5 (Spanisch), c5 (offener Sizilianer), e6 (Französisch) – Lücken: 1…c6, 1…d5 und Nebenzüge. */
export const DEMO_REP_PGN = `[Event "Rundgang"]
[Orientation "white"]

1. e4 e5 (1... c5 2. Nf3 d6 (2... Nc6 3. d4) 3. d4) (1... e6 2. d4 d5 3. Nc3) 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 *`;

/** Beispielstudie (für Weiß): Antworten auf die beiden Lücken aus dem Repertoire. */
export const DEMO_STUDY_NAME = 'Beispiel: Caro-Kann und Skandinavisch';
export const DEMO_STUDY_PGN = `[Event "Caro-Kann: Vorstoß"]
[ChapterName "Caro-Kann: Vorstoß"]
[Orientation "white"]

{ Gegen Caro-Kann spielst du den Vorstoß: Raum gewinnen, den Läufer c8 im Blick behalten. }
1. e4 c6 2. d4 d5 3. e5 { Der Vorstoß: Weiß sichert sich Raum am Königsflügel. } Bf5 (3... c5 { Der Gegenstoß. } 4. dxc5 e6 5. Be3) 4. Nf3 e6 5. Be2 { Ruhige Entwicklung, dann kurz rochieren. } c5 6. O-O *

[Event "Skandinavisch"]
[ChapterName "Skandinavisch"]
[Orientation "white"]

{ Gegen Skandinavisch: Bauer nehmen, mit Tempo auf die Dame entwickeln. }
1. e4 d5 2. exd5 Qxd5 (2... Nf6 3. d4 Nxd5 4. Nf3) 3. Nc3 { Tempo auf die Dame. } Qa5 4. d4 Nf6 5. Nf3 *
`;

/** Zahlen je Stellung (Weg in SAN ab der Grundstellung): Zug, Partien, Weiß-Anteil (Remis fest 30 %). */
const EXPLORER: { path: string[]; moves: [string, number, number][] }[] = [
  { path: [], moves: [['e4', 482000, 0.5], ['d4', 321000, 0.51], ['Nf3', 92000, 0.5], ['c4', 78000, 0.5], ['e3', 9000, 0.47]] },
  { path: ['e4'], moves: [['e5', 196000, 0.49], ['c5', 131000, 0.47], ['e6', 58000, 0.49], ['c6', 48000, 0.48], ['d5', 29000, 0.52], ['d6', 9500, 0.53], ['g6', 7200, 0.52]] },
  { path: ['e4', 'e5'], moves: [['Nf3', 151000, 0.5], ['Bc4', 17000, 0.49], ['Nc3', 12000, 0.48], ['f4', 9000, 0.47]] },
  { path: ['e4', 'e5', 'Nf3'], moves: [['Nc6', 118000, 0.5], ['d6', 14500, 0.54], ['Nf6', 13000, 0.5], ['f6', 1200, 0.62]] },
  { path: ['e4', 'e5', 'Nf3', 'Nc6'], moves: [['Bb5', 52000, 0.5], ['Bc4', 41000, 0.5], ['d4', 18000, 0.51], ['Nc3', 6000, 0.49]] },
  { path: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5'], moves: [['a6', 34000, 0.5], ['Nf6', 11000, 0.49], ['d6', 2600, 0.55], ['Bc5', 2400, 0.5]] },
  { path: ['e4', 'c5'], moves: [['Nf3', 98000, 0.5], ['Nc3', 15000, 0.49], ['c3', 9000, 0.49], ['d4', 5000, 0.48]] },
  { path: ['e4', 'c5', 'Nf3'], moves: [['d6', 41000, 0.51], ['Nc6', 30000, 0.5], ['e6', 21000, 0.5], ['g6', 3000, 0.53]] },
  { path: ['e4', 'e6'], moves: [['d4', 47000, 0.5], ['d3', 4200, 0.49], ['Nf3', 3800, 0.49]] },
  { path: ['e4', 'e6', 'd4'], moves: [['d5', 44000, 0.5], ['c5', 1800, 0.55], ['b6', 900, 0.56]] },
  { path: ['e4', 'c6'], moves: [['d4', 35000, 0.5], ['Nc3', 6000, 0.49], ['Nf3', 4100, 0.49], ['c4', 2300, 0.49]] },
  { path: ['e4', 'c6', 'd4'], moves: [['d5', 33000, 0.5], ['g6', 1100, 0.55], ['d6', 700, 0.55]] },
  { path: ['e4', 'c6', 'd4', 'd5'], moves: [['e5', 14500, 0.51], ['Nc3', 9800, 0.5], ['exd5', 6200, 0.49], ['Nd2', 2100, 0.5]] },
  { path: ['e4', 'd5'], moves: [['exd5', 26000, 0.51], ['e5', 1500, 0.48], ['Nc3', 1200, 0.49]] },
  { path: ['e4', 'd5', 'exd5'], moves: [['Qxd5', 17000, 0.51], ['Nf6', 8200, 0.52]] },
];

/** Zwischenspeicher-Einträge im Format des Explorer-Dienstes (Schlüssel = posKey|sig). */
export function demoExplorer(sig: string, now = Date.now()): ExplorerData[] {
  return EXPLORER.map(({ path, moves }) => {
    let fen = START_FEN;
    for (const san of path) fen = playSan(fen, san)!.fen;
    const posKey = posKeyOf(fen);
    const ms = moves.map(([san, n, w]) => {
      const p = playSan(fen, san)!;
      const white = Math.round(n * w);
      const draws = Math.round(n * 0.3);
      return { uci: p.uci, san: p.san, white, draws, black: Math.max(0, n - white - draws), averageRating: 1900 };
    });
    return { key: `${posKey}|${sig}`, sig, posKey, moves: ms, total: ms.reduce((a, m) => a + m.white + m.draws + m.black, 0), fetchedAt: now };
  });
}

/** Zwei eigene Partien als Weiß: eine folgt dem Repertoire und trifft auf eine Lücke, in der anderen weichst du selbst ab. */
export function demoGames(now = Date.now()): GameRec[] {
  return [
    { c: 'w', r: 1, m: 'e4 c6 d4 d5 e5 Bf5 Nf3 e6 Be2 c5 O-O Nc6 c3 Qb6', t: now - 2 * 3600_000, src: 'lichess', id: 'rundgang1', opp: 'Beispielgegner', sp: 'rapid', or: 1912 },
    { c: 'w', r: -1, m: 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Na5 Bb5+ c6', t: now - 26 * 3600_000, src: 'lichess', id: 'rundgang2', opp: 'Übungspartner', sp: 'rapid', or: 1874 },
  ];
}
