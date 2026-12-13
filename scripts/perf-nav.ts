// Messung Seitenwechsel: Wie lange dauert ein Reiterwechsel am (emulierten) Handy, und was blockiert dabei?
// Aufruf: VITE_AGENT=1 npx vite build --outDir dist-agent && npx vite preview --outDir dist-agent --port 4173 (oder Dev-Server)
//         npx vite-node scripts/perf-nav.ts [url] [--cpu 4] [--big 1500] [--rounds 3] [--profile]
// Ausgabe je Wechsel: Zeit bis die Zielseite aktiv ist (Klick → .active), längster blockierender Task, Summe blockierender Tasks.
// --profile schreibt ein CPU-Profil je Wechsel-Art und listet die teuersten Funktionen (Eigenzeit).
// Grenzen: Emulation (CPU-Drosselung ≈ Mittelklasse-Handy bei 4×), kein echtes Gerät.
import fs from 'node:fs';
import { chromium, devices } from '@playwright/test';
import { bigRepertoire, mockLichess, seedSources, tableFrom } from './agentlib';

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = process.argv.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:4173/';
const CPU = Number(arg('cpu', '4'));
const BIG = Number(arg('big', '1500'));
const ROUNDS = Number(arg('rounds', '3'));
const PROFILE = process.argv.includes('--profile');
const OUT = 'test-results/perf-nav';
fs.rmSync(OUT, { recursive: true, force: true }); // alte Profile nicht mitzählen
fs.mkdirSync(OUT, { recursive: true });

const sources = seedSources();
const table = tableFrom(sources);
if (BIG > 0) sources.push({ text: bigRepertoire(BIG, table), color: 'white', name: 'Groß Weiß' });

const browser = await chromium.launch({ channel: 'msedge' });
const ctx = await browser.newContext({ ...devices['Pixel 7'] });
const page = await ctx.newPage();
await mockLichess(page, table);
await page.addInitScript(() => {
  const w = window as unknown as { __long: { t: number; d: number }[] };
  w.__long = [];
  try {
    new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push({ t: e.startTime, d: Math.round(e.duration) }))).observe({ type: 'longtask', buffered: true });
  } catch {
    /* nicht unterstützt */
  }
});
await page.goto(BASE);
await page.waitForFunction(() => !!(window as unknown as { __replab?: unknown }).__replab, null, { timeout: 20000 });
for (const s of sources) await page.evaluate(([text, color, name]) => (window as any).__replab.seedPgn(text, color, name || undefined), [s.text, s.color, s.name ?? ''] as const);
await page.waitForTimeout(3000);
const cdp = await ctx.newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
await page.waitForTimeout(3000); // Vorladen/Hintergrund zur Ruhe kommen lassen

const TABS = ['Heute', 'Repertoire', 'Studien', 'Partien'];
const VIEW: Record<string, string> = { Heute: 'train', Repertoire: 'build', Studien: 'studies', Partien: 'games' };
const rows: { from: string; to: string; ms: number; longMax: number; longSum: number }[] = [];
let cur = 'Heute';
await page.locator('.nav-bottom').getByRole('button', { name: cur }).click();
await page.waitForTimeout(2500);
const plan: string[] = [];
for (let r = 0; r < ROUNDS; r++) plan.push('Repertoire', 'Heute', 'Studien', 'Partien', 'Heute', 'Repertoire', 'Studien', 'Heute');
const profiled = new Set<string>();
for (const to of plan) {
  if (to === cur) continue;
  await page.evaluate(() => ((window as any).__long = []));
  const key = `${cur}→${to}`;
  const prof = PROFILE && !profiled.has(key);
  if (prof) {
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
    await cdp.send('Profiler.start');
  }
  const t0 = Date.now();
  await page.locator('.nav-bottom').getByRole('button', { name: to }).click();
  await page.waitForSelector(`.pages > .active[data-view="${VIEW[to]}"]`, { timeout: 15000 });
  const ms = Date.now() - t0;
  await page.waitForTimeout(1500); // Nacharbeit (Effekte, Vorladen der Nachbarn) mitzählen
  if (prof) {
    const { profile } = (await cdp.send('Profiler.stop')) as { profile: any };
    fs.writeFileSync(`${OUT}/${key.replace('→', '-')}.cpuprofile`, JSON.stringify(profile));
    profiled.add(key);
  }
  const longs = (await page.evaluate(() => (window as any).__long)) as { d: number }[];
  rows.push({ from: cur, to, ms, longMax: Math.max(0, ...longs.map((l) => l.d)), longSum: longs.reduce((s, l) => s + l.d, 0) });
  cur = to;
}
await browser.close();

// Auswertung: Median je Wechsel-Art
const by = new Map<string, typeof rows>();
for (const r of rows) by.set(`${r.from}→${r.to}`, [...(by.get(`${r.from}→${r.to}`) ?? []), r]);
const med = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const lines = [`Seitenwechsel (Pixel 7, CPU ${CPU}× gedrosselt, ${BIG ? `+ ${BIG} Linien` : 'Seed'}) – Median je Wechsel`, '', 'Wechsel                bis aktiv   längster Task   Summe blockierend'];
for (const [k, rs] of by) lines.push(`${k.padEnd(22)} ${String(med(rs.map((r) => r.ms))).padStart(6)} ms ${String(med(rs.map((r) => r.longMax))).padStart(10)} ms ${String(med(rs.map((r) => r.longSum))).padStart(12)} ms`);

// CPU-Profile: teuerste Funktionen (Eigenzeit) über alle Profile
if (PROFILE) {
  const self = new Map<string, number>();
  for (const f of fs.readdirSync(OUT).filter((x) => x.endsWith('.cpuprofile'))) {
    const p = JSON.parse(fs.readFileSync(`${OUT}/${f}`, 'utf8'));
    const byId = new Map<number, any>(p.nodes.map((n: any) => [n.id, n]));
    const dt: number[] = p.timeDeltas;
    p.samples.forEach((id: number, i: number) => {
      const n = byId.get(id);
      const cf = n.callFrame;
      if (cf.functionName === '(idle)' || cf.functionName === '(program)') return;
      const k = `${cf.functionName || '(anonym)'} ${cf.url.split('/').pop()}:${cf.lineNumber + 1}`;
      self.set(k, (self.get(k) ?? 0) + (dt[i] ?? 0) / 1000);
    });
  }
  lines.push('', 'Teuerste Funktionen (Eigenzeit, alle profilierten Wechsel):');
  for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25)) lines.push(`${String(Math.round(v)).padStart(7)} ms  ${k}`);
}
fs.writeFileSync(`${OUT}/report.txt`, lines.join('\n'));
console.log(lines.join('\n'));
