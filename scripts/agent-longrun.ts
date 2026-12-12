// Langzeit-Simulation: bedient die echte App über viele simulierte Tage (Zeitreise per Playwright-Uhr) wie ein Nutzer, der
// nur ab und zu Zeit hat – trainiert, macht Fehler, baut gelegentlich über die Lückentour weiter, übt Linien.
// Aufruf (Dev-Server muss laufen): npx vite-node scripts/agent-longrun.ts [--days 40] [--train 0.6] [--acc 0.85] [--device mobile|desktop] [--seed 1]
// Ausgabe: test-results/agent-longrun/report.md (+ report.json, Screenshots bei Auffälligkeiten)
// Prüft je Tag: Fehler in der Konsole, hängende Zustände, Pensum eingehalten, Sitzungsende erreicht, Antwortzeiten,
// Layout-Funde, Wachstum der Daten. Grenzen: Emulation (Edge), Lichess gemockt (Explorer aus den PGN-Zügen), reduzierte
// Bewegung (Kontext wird nicht vorgespielt, spart Zeit), Nutzer-Trefferquote fest statt aus echtem Gedächtnis.
import fs from 'node:fs';
import { chromium, devices, type Page } from '@playwright/test';
import { parsePgn, startingPosition, type PgnNodeData, type ChildNode } from 'chessops/pgn';
import { parseSan } from 'chessops/san';
import { makeFen, parseFen } from 'chessops/fen';
import { makeUci, parseUci as parseUciRaw } from 'chessops/util';
import { makeSan } from 'chessops/san';
import type { NormalMove } from 'chessops/types';
const parseUciMove = (u: string) => parseUciRaw(u) as NormalMove;
const makeSanMove = (pos: Position, mv: NormalMove) => makeSan(pos, mv);
import { Chess, type Position } from 'chessops/chess';

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = process.argv.find((a) => a.startsWith('http')) ?? 'http://localhost:5173';
const DAYS = Number(arg('days', '40'));
const P_TRAIN = Number(arg('train', '0.6'));
const ACC = Number(arg('acc', '0.85'));
const DEVICE = arg('device', 'mobile') as 'mobile' | 'desktop';
/** Großes erzeugtes Repertoire (Weiß) zusätzlich laden: Anzahl Linien (0 = aus) */
const BIG = Number(arg('big', '0'));
let seed = Number(arg('seed', '1'));
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const OUT = 'test-results/agent-longrun';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const DAY = 86400_000;
const T0 = Date.UTC(2027, 0, 4, 18, 0); // Montag, 19 Uhr MEZ

// ---------- Testdaten + Explorer-Mock (wie agent-audit)
const sources: { text: string; color: 'white' | 'black'; name?: string }[] = [];
for (const [file, color] of [['public/seed/repertoire_weiss.pgn', 'white'], ['public/seed/repertoire_schwarz.pgn', 'black']] as const) {
  if (fs.existsSync(file)) sources.push({ text: fs.readFileSync(file, 'utf8'), color });
}
if (!sources.length) sources.push({ text: fs.readFileSync('e2e/fixtures/audit-white.pgn', 'utf8'), color: 'white' });
const table = new Map<string, Map<string, { san: string; n: number }>>();
function walk(pos: Position, node: { children: ChildNode<PgnNodeData>[] }) {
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
}
// Großes Repertoire erzeugen: eigene Stellung → genau ein (fester, legaler) Zug; Gegner verzweigt (3 Züge bis Halbzug 6,
// dann 2) bis Halbzug 18 – jede Linie als eigene Partie, planImport führt sie zusammen.
function bigRepertoire(maxLines: number): string {
  const games: string[] = [];
  const own = new Map<string, string>();
  const pick = (pos: Position, salt: number) => {
    const all: { uci: string; san: string }[] = [];
    for (const [from, dests] of pos.allDests()) for (const to of dests) all.push({ uci: makeUci({ from, to }), san: '' });
    all.sort((a, b) => a.uci.localeCompare(b.uci));
    return all.length ? all[(salt * 7919) % all.length].uci : undefined;
  };
  const rec = (pos: Position, sans: string[], ply: number) => {
    if (games.length >= maxLines) return;
    const key = makeFen(pos.toSetup()).split(' ').slice(0, 4).join(' ');
    if (ply >= 18 || pos.isEnd()) {
      games.push(sans.map((x, i) => (i % 2 === 0 ? `${i / 2 + 1}. ${x}` : x)).join(' '));
      return;
    }
    const play = (uci: string) => {
      const mv = parseUciMove(uci);
      const next = pos.clone();
      const san = makeSanMove(pos, mv);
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
for (const s of sources) for (const g of parsePgn(s.text)) {
  const p = startingPosition(g.headers);
  if (p.isOk) walk(p.value, g.moves);
}
if (BIG > 0) sources.push({ text: bigRepertoire(BIG), color: 'white', name: 'Groß Weiß' });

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
  await page.route('https://lichess.org/**', (r) => r.fulfill({ status: 404, body: '{}' }));
  await page.route('https://api.chess.com/**', (r) => r.fulfill({ status: 404, body: '{}' }));
}

/** Ein legaler Zug ungleich `answer` (Nutzerfehler) */
function wrongMove(fen: string, answer: string): string | undefined {
  const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
  const all: string[] = [];
  for (const [from, dests] of pos.allDests()) for (const to of dests) all.push(makeUci({ from, to }));
  const c = all.filter((u) => u !== answer && u.slice(0, 4) !== answer.slice(0, 4));
  return c.length ? c[Math.floor(rand() * c.length)] : undefined;
}

// ---------- Bericht
interface DayLog {
  day: number;
  date: string;
  trained: boolean;
  plan?: { due: number; fresh: number; waiting?: string };
  answered: number;
  wrong: number;
  sessions: number;
  secPerCard?: number;
  built?: number;
  line?: string;
  state?: unknown;
  errors: string[];
  findings: string[];
  longMax?: number;
}
const days: DayLog[] = [];

const B = `window.__replab`; // läuft als JavaScript im Browser
async function snap(page: Page): Promise<Record<string, any>> {
  return page.evaluate(`${B}.snapshot()`) as Promise<Record<string, any>>;
}
async function shot(page: Page, name: string): Promise<string> {
  const f = `${OUT}/${name}.png`;
  await page.screenshot({ path: f });
  return f;
}

async function play(page: Page, uci: string) {
  const trainer = page.locator('.trainer');
  const board = page.locator('.train-board cg-board');
  const box = (await board.boundingBox())!;
  const flip = (await trainer.getAttribute('data-orientation')) === 'black';
  const sq = (s: string) => {
    const f = s.charCodeAt(0) - 97;
    const r = Number(s[1]) - 1;
    return { x: box.x + ((flip ? 7 - f : f) + 0.5) * (box.width / 8), y: box.y + ((flip ? r : 7 - r) + 0.5) * (box.height / 8) };
  };
  const a = sq(uci.slice(0, 2));
  const b = sq(uci.slice(2, 4));
  await page.mouse.click(a.x, a.y);
  await page.mouse.click(b.x, b.y);
}

const phaseOf = (page: Page) => page.locator('.trainer').getAttribute('data-phase', { timeout: 2000 }).catch(() => null);
async function waitPhase(page: Page, re: RegExp, ms = 12000): Promise<string | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await page.getByText('Sitzung beendet').isVisible().catch(() => false)) return 'done';
    const p = await phaseOf(page);
    if (p && re.test(p)) return p;
    await page.waitForTimeout(120);
  }
  return null;
}

/** Eine Trainingssitzung bis zum Ende spielen. */
async function runSession(page: Page, log: DayLog, label: string, maxCards = 80) {
  log.sessions++;
  const t0 = Date.now();
  let n = 0;
  let lastCard = '';
  let sameCard = 0;
  while (n < maxCards) {
    const p = await waitPhase(page, /ask|wrong|right|fixed/);
    if (p === 'done') break;
    if (!p) {
      log.findings.push(`${label}: hängt – kein Fortschritt nach 12 s (Phase ${await phaseOf(page)}) → ${await shot(page, `d${log.day}-${label}-haengt`)}`);
      break;
    }
    if (p === 'right' || p === 'fixed') {
      // Auto-Weiter sollte gleich weiterschalten; sonst „Weiter“
      const moved = await waitPhase(page, /ask|wrong|context/, 4000);
      if (!moved) {
        const w = page.getByRole('button', { name: 'Weiter', exact: true });
        if (await w.isVisible().catch(() => false)) await w.click();
        else {
          log.findings.push(`${label}: nach „${p}“ weder Auto-Weiter noch Weiter-Knopf → ${await shot(page, `d${log.day}-${label}-stand`)}`);
          break;
        }
      }
      continue;
    }
    const tr = page.locator('.trainer');
    const card = (await tr.getAttribute('data-card')) ?? '';
    const answer = (await tr.getAttribute('data-answer')) ?? '';
    const fen = (await tr.getAttribute('data-fen')) ?? '';
    if (card === lastCard && p === 'ask') sameCard++;
    else sameCard = 0;
    lastCard = card;
    if (sameCard > 3) {
      log.findings.push(`${label}: dieselbe Karte ${sameCard}× hintereinander gefragt → ${await shot(page, `d${log.day}-${label}-schleife`)}`);
      break;
    }
    if (!answer || answer.length > 4) {
      log.findings.push(`${label}: Karte ohne spielbare Antwort (${answer || 'leer'}) – übersprungen per Pause`);
      break;
    }
    if (p === 'ask' && rand() > ACC) {
      const w = wrongMove(fen, answer);
      if (w) {
        await play(page, w);
        log.wrong++;
        const ph = await waitPhase(page, /wrong/, 4000);
        if (ph !== 'wrong') log.findings.push(`${label}: falscher Zug ${w} nicht als falsch erkannt (Phase ${ph})`);
        await page.waitForTimeout(300);
      }
    }
    await play(page, answer);
    if (p === 'ask') {
      n++;
      log.answered++;
    }
    await page.waitForTimeout(200);
  }
  if (n) log.secPerCard = Math.round(((Date.now() - t0) / 1000 / n) * 10) / 10;
  // Abschluss: „Fertig“, sonst pausieren
  const fertig = page.getByRole('button', { name: 'Fertig' });
  if (await fertig.isVisible().catch(() => false)) await fertig.click();
  else await page.getByRole('button', { name: 'Pause' }).click().catch(() => undefined);
}

async function nav(page: Page, label: RegExp) {
  const bar = DEVICE === 'mobile' ? page.locator('.nav-bottom') : page.locator('.nav-top');
  await bar.getByRole('button', { name: label }).first().click();
  await page.waitForTimeout(500);
}

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
async function main() {
  browser = await chromium.launch({ channel: 'msedge' });
  const ctx = await browser.newContext({ ...(DEVICE === 'mobile' ? devices['Pixel 7'] : { viewport: { width: 1280, height: 800 } }), reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    const w = window as unknown as { __long: number[] };
    w.__long = [];
    try {
      new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push(Math.round(e.duration)))).observe({ type: 'longtask', buffered: true });
    } catch {
      /* nicht unterstützt */
    }
  });
  await mock(page);
  await page.clock.setSystemTime(new Date(T0 - DAY));
  await page.goto(BASE + '/');
  await page.waitForFunction(() => !!(window as unknown as { __replab?: unknown }).__replab);
  for (const s of sources) await page.evaluate(([text, color, name]) => (window as any).__replab.seedPgn(text, color, name || undefined), [s.text, s.color, s.name ?? ''] as const);
  await page.waitForTimeout(1500);

  for (let d = 0; d < DAYS; d++) {
    const now = T0 + d * DAY + Math.floor(rand() * 3) * 3600_000;
    const log: DayLog = { day: d, date: new Date(now).toISOString().slice(0, 10), trained: false, answered: 0, wrong: 0, sessions: 0, errors: [], findings: [] };
    days.push(log);
    if (rand() > P_TRAIN && d > 0) continue;
    log.trained = true;
    await page.clock.setSystemTime(new Date(now));
    await page.reload();
    await page.waitForFunction(() => !!(window as unknown as { __replab?: unknown }).__replab);
    await page.evaluate(`${B}.clearErrors()`);
    await page.waitForTimeout(1200);

    // Training: was bietet die Startseite an?
    await nav(page, /Training/);
    const dueTile = page.getByTestId('tile-due');
    const dueTxt = (await dueTile.innerText().catch(() => '')).replace(/\s+/g, ' ');
    const freshTxt = (await page.getByRole('button', { name: /neu lernen|Extra-Runde/ }).first().innerText().catch(() => '')).replace(/\s+/g, ' ');
    const num = (t: string) => Number(t.match(/^\s*(\d+)/)?.[1] ?? 0);
    log.plan = { due: num(dueTxt), fresh: num(freshTxt), waiting: dueTxt.match(/(\d+) weitere warten/)?.[1] };
    const st0 = await snap(page);
    const budget = st0.settings?.srs?.dailyBudget ?? 0;
    if (budget && log.plan.due + log.plan.fresh > budget) log.findings.push(`Pensum überschritten: ${log.plan.due} fällig + ${log.plan.fresh} neu > ${budget}`);

    if (log.plan.due > 0) {
      await dueTile.click();
      await runSession(page, log, 'wiederholen');
      await nav(page, /Training/);
    }
    const freshBtn = page.getByRole('button', { name: /neu lernen/ }).first();
    if (await freshBtn.isEnabled().catch(() => false)) {
      await freshBtn.click();
      await runSession(page, log, 'neu');
      await nav(page, /Training/);
    }
    // Nach dem Training: sollte nichts mehr fällig im Pensum sein
    const after = await snap(page);
    if (after.todayPlan?.due > 0 && budget) log.findings.push(`nach dem Training noch ${after.todayPlan.due} im heutigen Pensum fällig`);

    // jeden 3. Trainingstag eine Linie üben
    if (days.filter((x) => x.trained).length % 3 === 0) {
      const lineBtn = page.getByRole('button', { name: /Linie üben/ });
      if (await lineBtn.isEnabled().catch(() => false)) {
        await lineBtn.click();
        const before = log.answered;
        await runSession(page, log, 'linie', 40);
        log.line = `${log.answered - before} Züge`;
        await nav(page, /Training/);
      }
    }
    // jeden 5. Trainingstag: über die Lückentour 2 Züge ergänzen (erster Kandidat)
    if (days.filter((x) => x.trained).length % 5 === 0) {
      await nav(page, /Repertoire/);
      const m0 = (await snap(page)).moves;
      const tour = page.getByRole('button', { name: 'Lückentour', exact: true }).first();
      await tour.click().catch(() => undefined);
      await page.waitForTimeout(1500);
      for (let k = 0; k < 2; k++) {
        const fest = page.getByRole('button', { name: 'Festlegen', exact: true }).first();
        if (!(await fest.isVisible({ timeout: 6000 }).catch(() => false))) {
          // keine offene Lücke ist korrekt (z. B. vollständiges Repertoire) – nur sonst ein Fund
          const none = await page.getByText(/Keine offene/).first().isVisible().catch(() => false);
          if (k === 0 && !none) log.findings.push(`Lückentour: kein „Festlegen“ sichtbar → ${await shot(page, `d${d}-tour`)}`);
          break;
        }
        await fest.click();
        await page.waitForTimeout(2500);
      }
      log.built = (await snap(page)).moves - m0;
      await page.getByRole('button', { name: 'Beenden' }).first().click().catch(() => undefined);
    }

    // Tagesabschluss: Zustand, Fehler, Layout auf der Trainingsseite
    await nav(page, /Training/);
    log.state = await snap(page);
    const errs = (await page.evaluate(`${B}.errors()`)) as { kind: string; text: string }[];
    log.errors = errs.map((e) => `[${e.kind}] ${e.text.slice(0, 200)}`);
    const issues = (await page.evaluate(`${B}.layoutIssues()`)) as { kind: string; el: string; detail: string }[];
    for (const i of issues) log.findings.push(`Layout: ${i.kind} ${i.el} ${i.detail}`);
    const longs = (await page.evaluate('window.__long.splice(0)')) as number[];
    log.longMax = longs.length ? Math.max(...longs) : 0;
    if (log.longMax > 300) log.findings.push(`Ruckler: längster Task ${log.longMax} ms (${longs.filter((x) => x > 200).length}× > 200 ms)`);
    process.stdout.write(`Tag ${d}: ${log.answered} beantwortet, ${log.wrong} falsch, ${log.findings.length} Funde\n`);
  }
  await shot(page, 'ende');
}

const t0 = Date.now();
await main().catch((e) => days.push({ day: -1, date: 'ABBRUCH', trained: false, answered: 0, wrong: 0, sessions: 0, errors: [String(e).slice(0, 1000)], findings: [] }));
await browser?.close().catch(() => undefined);
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(days, null, 1));
const tr = days.filter((d) => d.trained);
const L: string[] = [
  `# Langzeit-Simulation (${DEVICE}, ${DAYS} Tage, Training an ~${Math.round(P_TRAIN * 100)} % der Tage, Trefferquote ${Math.round(ACC * 100)} %)`,
  '',
  `Laufzeit ${Math.round((Date.now() - t0) / 60000)} min · ${tr.length} Trainingstage · ${tr.reduce((s, d) => s + d.answered, 0)} Antworten · ${tr.reduce((s, d) => s + d.wrong, 0)} Fehler absichtlich`,
  '',
  '## Funde',
  '',
];
const allF = days.flatMap((d) => [...d.errors.map((e) => `Tag ${d.day}: Fehler ${e}`), ...d.findings.map((f) => `Tag ${d.day}: ${f}`)]);
L.push(...(allF.length ? allF.map((f) => `- ${f}`) : ['- keine']), '');
L.push('## Tage', '', '| Tag | Datum | Angebot fällig/neu (wartend) | beantwortet | falsch | s/Karte | Linie | gebaut | Karten (neu/fällig) | Graph ms | max. Task ms |', '|---|---|---|---|---|---|---|---|---|---|---|');
for (const d of days) {
  const s = d.state as Record<string, any> | undefined;
  L.push(
    d.trained
      ? `| ${d.day} | ${d.date} | ${d.plan?.due ?? '–'}/${d.plan?.fresh ?? '–'}${d.plan?.waiting ? ` (${d.plan.waiting})` : ''} | ${d.answered} | ${d.wrong} | ${d.secPerCard ?? '–'} | ${d.line ?? ''} | ${d.built ?? ''} | ${s ? `${s.cards?.total} (${s.cards?.new}/${s.cards?.due})` : ''} | ${s?.graph?.ms ?? ''} | ${d.longMax ?? ''} |`
      : `| ${d.day} | ${d.date} | – nicht trainiert – | | | | | | |`,
  );
}
fs.writeFileSync(`${OUT}/report.md`, L.join('\n'));
console.log(`Bericht: ${OUT}/report.md · ${allF.length} Funde`);
