// Agenten-Audit: spielt realistische Abläufe in der App durch und schreibt einen maschinenlesbaren Bericht.
// Aufruf (Dev-Server muss laufen): npx vite-node scripts/agent-audit.ts [baseUrl] [--quick]
// Ausgabe: test-results/agent-audit/report.md (+ report.json, Screenshots je Schritt)
// Pro Gerät/Schema: Zustand (window.__replab.snapshot), Layout-Funde (layoutIssues), Konsolenfehler, lange Tasks (> 50 ms).
// Testdaten: lokale Seed-Repertoires (public/seed, privat) – sonst e2e/fixtures/audit-white.pgn. Lichess wird gemockt:
// Explorer-Daten aus den Gegnerzügen der PGN (Hauptvariante häufiger), Cloud-Bewertung 404.
// Grenzen: Emulation (Edge), kein echtes Handy; Stockfish läuft echt mit.
import fs from 'node:fs';
import { chromium, devices, type Page } from '@playwright/test';
import { parsePgn, startingPosition, type PgnNodeData, type ChildNode } from 'chessops/pgn';
import { parseSan } from 'chessops/san';
import { makeFen } from 'chessops/fen';
import { makeUci } from 'chessops/util';
import type { Position } from 'chessops/chess';

const BASE = process.argv.find((a) => a.startsWith('http')) ?? 'http://localhost:5173';
const QUICK = process.argv.includes('--quick');
const OUT = 'test-results/agent-audit';
fs.mkdirSync(OUT, { recursive: true });

// ---------- Testdaten
const sources: { text: string; color: 'white' | 'black' }[] = [];
for (const [file, color] of [['public/seed/repertoire_weiss.pgn', 'white'], ['public/seed/repertoire_schwarz.pgn', 'black']] as const) {
  if (fs.existsSync(file)) sources.push({ text: fs.readFileSync(file, 'utf8'), color });
}
if (!sources.length) sources.push({ text: fs.readFileSync('e2e/fixtures/audit-white.pgn', 'utf8'), color: 'white' });

// Explorer-Tabelle: Gegnerzüge (und eigene) aus allen PGNs, Hauptvariante bekommt mehr Partien
const table = new Map<string, Map<string, { san: string; n: number }>>();
function walk(pos: Position, node: { children: ChildNode<PgnNodeData>[] }, depth: number) {
  node.children.forEach((child, i) => {
    const mv = parseSan(pos, child.data.san);
    if (!mv) return;
    const key = makeFen(pos.toSetup()).split(' ').slice(0, 2).join(' ');
    const m = table.get(key) ?? new Map();
    const uci = makeUci(mv);
    const e = m.get(uci) ?? { san: child.data.san, n: 0 };
    e.n += i === 0 ? 4000 : Math.max(300, 1500 - i * 300);
    m.set(uci, e);
    table.set(key, m);
    const next = pos.clone();
    next.play(mv);
    walk(next, child, depth + 1);
  });
}
for (const s of sources) for (const g of parsePgn(s.text)) {
  const p = startingPosition(g.headers);
  if (p.isOk) walk(p.value, g.moves, 0);
}

async function mock(page: Page) {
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
  await page.route('https://lichess.org/api/cloud-eval**', (r) => r.fulfill({ status: 404, body: '{}' }));
  await page.route('https://lichess.org/api/games/**', (r) => r.fulfill({ status: 200, body: '' }));
  await page.route('https://api.chess.com/**', (r) => r.fulfill({ status: 404, body: '{}' }));
}

// ---------- Ablauf
interface StepReport {
  device: string;
  step: string;
  shot: string;
  ms: number;
  state: unknown;
  issues: { kind: string; el: string; detail: string }[];
  errors: { kind: string; text: string }[];
  longTasks: number[];
}
const report: StepReport[] = [];

async function run(device: 'desktop' | 'mobile', scheme: 'light' | 'dark') {
  const browser = await chromium.launch({ channel: 'msedge' });
  const ctx = await browser.newContext({
    ...(device === 'mobile' ? devices['Pixel 7'] : { viewport: { width: 1280, height: 800 } }),
    colorScheme: scheme,
  });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    const w = window as unknown as { __long: number[] };
    w.__long = [];
    try {
      new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push(Math.round(e.duration)))).observe({ type: 'longtask', buffered: true });
    } catch {
      /* nicht unterstützt */
    }
    localStorage.setItem('replab.e2eEvals', '0');
  });
  await mock(page);
  const name = `${device}-${scheme}`;
  let n = 0;
  let t = Date.now();
  const step = async (label: string, full = false) => {
    await page.waitForTimeout(350);
    const file = `${OUT}/${name}-${String(++n).padStart(2, '0')}-${label}.png`;
    await page.screenshot({ path: file, fullPage: full });
    const data = await page.evaluate(async () => {
      const b = (window as unknown as { __replab: { snapshot(): Promise<unknown>; layoutIssues(): unknown[]; errors(): unknown[]; clearErrors(): void } }).__replab;
      const w = window as unknown as { __long: number[] };
      const out = { state: await b.snapshot(), issues: b.layoutIssues(), errors: b.errors(), longTasks: w.__long.splice(0) };
      b.clearErrors();
      return out;
    });
    report.push({ device: name, step: label, shot: file, ms: Date.now() - t, ...(data as Omit<StepReport, 'device' | 'step' | 'shot' | 'ms'>) });
    t = Date.now();
  };
  const nav = async (label: RegExp) => {
    const bar = device === 'mobile' ? page.locator('.nav-bottom') : page.locator('.nav-top');
    await bar.getByRole('button', { name: label }).first().click();
  };

  await page.goto(BASE + '/');
  await page.waitForFunction(() => !!(window as unknown as { __replab?: unknown }).__replab);
  await step('start-leer');
  for (const s of sources) await page.evaluate(([text, color]) => (window as unknown as { __replab: { seedPgn(t: string, c: string): Promise<number> } }).__replab.seedPgn(text, color), [s.text, s.color] as const);
  await page.waitForTimeout(1500);
  await nav(/Heute/);
  await step('start', true);
  await nav(/Repertoire/);
  await page.waitForTimeout(1500);
  await step('repertoire');
  await nav(/Repertoire/);
  await page.getByTestId('to-gaps').click();
  await step('luecken', true);
  if (!QUICK) {
    await page.getByRole('button', { name: 'Lückentour starten' }).first().click().catch(() => undefined);
    await page.waitForTimeout(1200);
    await step('lueckentour');
  }
  await page.getByRole('button', { name: 'Beenden' }).first().click().catch(() => undefined);
  await nav(/Heute/);
  await step('training-start', true);
  const tile = page.getByRole('button', { name: /neu lernen|heute wiederholen/ }).first();
  if (await tile.isEnabled().catch(() => false)) {
    await tile.click();
    const trainer = page.locator('.trainer');
    for (let i = 0; i < (QUICK ? 3 : 6); i++) {
      if (!(await trainer.count())) break;
      await page.waitForFunction(() => /ask|wrong/.test(document.querySelector('.trainer')?.getAttribute('data-phase') ?? ''), null, { timeout: 15000 }).catch(() => undefined);
      const ans = await trainer.getAttribute('data-answer');
      if (!ans) break;
      if (i === 0) await step('training-frage');
      const board = page.locator('.train-board cg-board');
      const box = (await board.boundingBox())!;
      const flip = (await trainer.getAttribute('data-orientation')) === 'black';
      const sq = (s: string) => {
        const f = s.charCodeAt(0) - 97;
        const r = Number(s[1]) - 1;
        const col = flip ? 7 - f : f;
        const row = flip ? r : 7 - r;
        return { x: box.x + (col + 0.5) * (box.width / 8), y: box.y + (row + 0.5) * (box.height / 8) };
      };
      const play = async (uci: string) => {
        const a = sq(uci.slice(0, 2));
        const b = sq(uci.slice(2, 4));
        await page.mouse.click(a.x, a.y);
        await page.mouse.click(b.x, b.y);
      };
      await play(ans);
      await page.waitForTimeout(250);
      if (i === 0) await step('training-richtig');
      await page.waitForTimeout(1600);
    }
    await step('training-weiter');
    await page.getByRole('button', { name: 'Pause' }).click().catch(() => undefined);
  }
  if (!QUICK) {
    await page.getByRole('button', { name: /Linie üben/ }).click().catch(() => undefined);
    await page.waitForTimeout(2500);
    await step('linie-ueben');
    await page.getByRole('button', { name: 'Pause' }).click().catch(() => undefined);
    await nav(/Studien/);
    await step('studien', true);
    await nav(/Partien/);
    await step('partien', true);
    await page.goto(BASE + '/#/settings');
    await page.waitForTimeout(800);
    await step('einstellungen', true);
  }
  await browser.close();
}

const configs: ['desktop' | 'mobile', 'light' | 'dark'][] = QUICK ? [['mobile', 'light']] : [['desktop', 'light'], ['mobile', 'light'], ['mobile', 'dark'], ['desktop', 'dark']];
for (const [d, s] of configs) {
  try {
    await run(d, s);
  } catch (e) {
    report.push({ device: `${d}-${s}`, step: 'ABBRUCH', shot: '', ms: 0, state: undefined, issues: [], errors: [{ kind: 'audit', text: String(e).slice(0, 800) }], longTasks: [] });
  }
}

// ---------- Bericht
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 1));
const lines: string[] = [`# Agenten-Audit ${new Date().toISOString().slice(0, 16)}`, '', `Basis: ${BASE} · Daten: ${sources.length > 1 || fs.existsSync('public/seed/repertoire_weiss.pgn') ? 'Seed-Repertoires' : 'Fixture'}`, ''];
const agg = new Map<string, { n: number; where: Set<string> }>();
for (const r of report) for (const i of r.issues) {
  // kleine Touch-Ziele nach Element-Art bündeln (ohne Beschriftung), sonst nach Element und Befund
  const k = i.kind === 'small-target' ? `${i.kind} · ${i.el.replace(/ „.*$/, '')}` : `${i.kind} · ${i.el} · ${i.detail}`;
  const a = agg.get(k) ?? { n: 0, where: new Set() };
  a.n++;
  a.where.add(`${r.device}/${r.step}`);
  agg.set(k, a);
}
lines.push('## Fehler (Konsole, Ausnahmen)', '');
const errs = report.flatMap((r) => r.errors.map((e) => `- ${r.device}/${r.step}: [${e.kind}] ${e.text}`));
lines.push(...(errs.length ? errs : ['- keine']), '');
lines.push('## Lange Tasks (> 200 ms)', '');
const slow = report.filter((r) => r.longTasks.some((x) => x > 200)).map((r) => `- ${r.device}/${r.step}: ${r.longTasks.filter((x) => x > 200).join(', ')} ms`);
lines.push(...(slow.length ? slow : ['- keine']), '');
lines.push('## Layout-Funde (zusammengefasst)', '');
const order = ['overflow-x', 'offscreen', 'overlap', 'clipped-text', 'low-contrast', 'small-target'];
const sorted = [...agg].sort((a, b) => order.indexOf(a[0].split(' · ')[0]) - order.indexOf(b[0].split(' · ')[0]) || b[1].n - a[1].n);
lines.push(...(sorted.length ? sorted.map(([k, a]) => `- ${k} — ${a.n}× (${[...a.where].slice(0, 4).join(', ')}${a.where.size > 4 ? ', …' : ''})`) : ['- keine']), '');
lines.push('## Zustand je Schritt', '');
for (const r of report) lines.push(`- ${r.device}/${r.step} (${r.ms} ms): \`${(JSON.stringify(r.state) ?? "–").slice(0, 400)}\``);
fs.writeFileSync(`${OUT}/report.md`, lines.join('\n'));
console.log(`Bericht: ${OUT}/report.md · ${report.length} Schritte · ${errs.length} Fehler · ${agg.size} Layout-Fundarten`);
