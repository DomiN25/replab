// Gemeinsame Bausteine für Agenten-Skripte (Messungen, Simulationen): Testdaten, großes Repertoire, Lichess-Mock.
import fs from 'node:fs';
import type { Page } from '@playwright/test';
import { parsePgn, startingPosition, type PgnNodeData, type ChildNode } from 'chessops/pgn';
import { parseSan, makeSan } from 'chessops/san';
import { makeFen } from 'chessops/fen';
import { makeUci, parseUci } from 'chessops/util';
import { Chess, type Position } from 'chessops/chess';
import type { NormalMove } from 'chessops/types';

export type ExplorerTable = Map<string, Map<string, { san: string; n: number }>>;
export interface Source {
  text: string;
  color: 'white' | 'black';
  name?: string;
}

/** Lokale Seed-Repertoires (privat) oder die Fixture. */
export function seedSources(): Source[] {
  const out: Source[] = [];
  for (const [file, color] of [['public/seed/repertoire_weiss.pgn', 'white'], ['public/seed/repertoire_schwarz.pgn', 'black']] as const) {
    if (fs.existsSync(file)) out.push({ text: fs.readFileSync(file, 'utf8'), color });
  }
  if (!out.length) out.push({ text: fs.readFileSync('e2e/fixtures/audit-white.pgn', 'utf8'), color: 'white' });
  return out;
}

/** Explorer-Tabelle aus den Zügen der PGNs (Hauptvariante häufiger). */
export function tableFrom(sources: Source[], table: ExplorerTable = new Map()): ExplorerTable {
  const walk = (pos: Position, node: { children: ChildNode<PgnNodeData>[] }) => {
    node.children.forEach((child, i) => {
      const mv = parseSan(pos, child.data.san);
      if (!mv) return;
      const key = makeFen(pos.toSetup()).split(' ').slice(0, 2).join(' ');
      const m = table.get(key) ?? new Map();
      const e = m.get(makeUci(mv)) ?? { san: child.data.san, n: 0 };
      e.n += i === 0 ? 4000 : Math.max(300, 1500 - i * 300);
      m.set(makeUci(mv), e);
      table.set(key, m);
      const next = pos.clone();
      next.play(mv);
      walk(next, child);
    });
  };
  for (const s of sources)
    for (const g of parsePgn(s.text)) {
      const p = startingPosition(g.headers);
      if (p.isOk) walk(p.value, g.moves);
    }
  return table;
}

/**
 * Großes, legales Repertoire (Weiß): eigene Stellung → genau ein fester Zug, Gegner verzweigt (3 bis Halbzug 6, dann 2) bis
 * Halbzug 18; jede Linie als eigene Partie. Trägt die Gegnerzüge in die Explorer-Tabelle ein.
 */
export function bigRepertoire(maxLines: number, table: ExplorerTable): string {
  const games: string[] = [];
  const own = new Map<string, string>();
  const pick = (pos: Position, salt: number) => {
    const all: string[] = [];
    for (const [from, dests] of pos.allDests()) for (const to of dests) all.push(makeUci({ from, to }));
    all.sort();
    return all.length ? all[(salt * 7919) % all.length] : undefined;
  };
  const rec = (pos: Position, sans: string[], ply: number) => {
    if (games.length >= maxLines) return;
    const key = makeFen(pos.toSetup()).split(' ').slice(0, 4).join(' ');
    if (ply >= 18 || pos.isEnd()) {
      games.push(sans.map((x, i) => (i % 2 === 0 ? `${i / 2 + 1}. ${x}` : x)).join(' '));
      return;
    }
    const play = (uci: string) => {
      const mv = parseUci(uci) as NormalMove;
      const next = pos.clone();
      const san = makeSan(pos, mv);
      next.play(mv);
      return { next, san };
    };
    if (pos.turn === 'white') {
      const uci = own.get(key) ?? pick(pos, key.length + ply * 31);
      if (!uci) return;
      own.set(key, uci);
      const { next, san } = play(uci);
      rec(next, [...sans, san], ply + 1);
    } else {
      const kids = new Set<string>();
      for (let k = 0; kids.size < (ply < 6 ? 3 : 2) && k < 10; k++) {
        const u = pick(pos, key.length * (k + 3) + k * 101);
        if (u) kids.add(u);
      }
      let i = 0;
      for (const uci of kids) {
        const { next, san } = play(uci);
        const tk = makeFen(pos.toSetup()).split(' ').slice(0, 2).join(' ');
        const m = table.get(tk) ?? new Map();
        m.set(uci, { san, n: i === 0 ? 4000 : 1200 / i });
        table.set(tk, m);
        rec(next, [...sans, san], ply + 1);
        i++;
      }
    }
  };
  rec(Chess.default(), [], 0);
  return games.map((g) => `[Event "Gross"]\n[Orientation "white"]\n\n${g} *`).join('\n\n');
}

/** Lichess/Chess.com abfangen: Explorer aus der Tabelle, Rest 404. */
export async function mockLichess(page: Page, table: ExplorerTable) {
  await page.route('https://explorer.lichess.org/**', async (route) => {
    const fen = new URL(route.request().url()).searchParams.get('fen') ?? '';
    const moves = [...(table.get(fen.split(' ').slice(0, 2).join(' '))?.entries() ?? [])];
    const split = (n: number) => ({ white: Math.floor(n * 0.4), draws: Math.floor(n * 0.3), black: n - Math.floor(n * 0.4) - Math.floor(n * 0.3) });
    const total = moves.reduce((s, [, m]) => s + m.n, 0);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ ...split(total), moves: moves.map(([uci, m]) => ({ uci, san: m.san, ...split(m.n) })), opening: null }),
    });
  });
  await page.route('https://lichess.org/**', (r) => r.fulfill({ status: 404, body: '{}' }));
  await page.route('https://api.chess.com/**', (r) => r.fulfill({ status: 404, body: '{}' }));
}
