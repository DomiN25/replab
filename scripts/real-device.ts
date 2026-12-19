// Echtes Android-Handy (adb + Chrome): bedient RepLab mit echten Touch-Gesten über das DevTools-Protokoll.
// Voraussetzungen: adb verbunden (USB oder WLAN), Handy entsperrt, Chrome offen, Mess-Build läuft auf dem PC:
//   VITE_AGENT=1 npx vite build --outDir dist-agent --minify false
//   npx vite preview --outDir dist-agent --port 4173
//   adb forward tcp:9333 localabstract:chrome_devtools_remote
//   adb reverse tcp:4173 tcp:4173            (Handy: http://localhost:4173 = PC, eigener Ursprung, sicherer Kontext)
// Aufruf: npx vite-node scripts/real-device.ts [--big 1500] [--keep] [--tour]
// Schutz: Bricht ab, wenn unter http://localhost:4173 auf dem Handy schon Daten liegen. Die echten App-Daten
// (domin25.github.io) werden nie berührt. Am Ende werden die Testdaten dieses Ursprungs gelöscht (außer --keep).
// Ausgabe: test-results/real-device/report.md + Screenshots.
import fs from 'node:fs';
import { bigRepertoire, seedSources, tableFrom } from './agentlib';

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i >= 0 ? process.argv[i + 1] : d;
};
const BIG = Number(arg('big', '1500'));
const KEEP = process.argv.includes('--keep');
/** --tour: statt der Messungen den Rundgang mit echten Touch-Gesten durchlaufen (Bild je Schritt) */
const TOUR = process.argv.includes('--tour');
const ORIGIN = 'http://localhost:4173';
const OUT = 'test-results/real-device';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const STUDY = fs.existsSync('docs/studien/spanisch-the-big-greek.pgn')
  ? fs.readFileSync('docs/studien/spanisch-the-big-greek.pgn', 'utf8')
  : `[Event "Kapitel 1"]\n\n1. e4 c5 2. Nf3 (2. c3 e5) 2... Nc6 3. Bb5 e5 4. O-O d6 *`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const report: string[] = [];
const log = (s: string) => {
  console.log(s);
  report.push(s);
};

// ---------------------------------------------------------------- minimaler CDP-Client
type Msg = { id?: number; method?: string; params?: any; result?: any; error?: any; sessionId?: string };
const ver = await (await fetch('http://localhost:9333/json/version')).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl);
await new Promise((r, j) => {
  ws.onopen = r;
  ws.onerror = j;
});
let nextId = 0;
const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void; m: string }>();
const handlers: ((m: Msg) => void)[] = [];
ws.onmessage = (ev) => {
  const d: Msg = JSON.parse(String(ev.data));
  if (d.id && pending.has(d.id)) {
    const p = pending.get(d.id)!;
    pending.delete(d.id);
    if (d.error) p.rej(new Error(`${p.m}: ${JSON.stringify(d.error)}`));
    else p.res(d.result);
  } else handlers.forEach((h) => h(d));
};
const send = (method: string, params: any = {}, sessionId?: string): Promise<any> =>
  new Promise((res, rej) => {
    const id = ++nextId;
    pending.set(id, { res, rej, m: method });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    setTimeout(() => pending.has(id) && (pending.delete(id), rej(new Error('Timeout ' + method))), 120000);
  });

// Eigener Tab im normalen Kontext (Android-Chrome erlaubt in getrennten Kontexten kein IndexedDB)
const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const s = (m: string, p: any = {}) => send(m, p, sessionId);
const evaluate = async <T = any>(expression: string): Promise<T> => {
  const r = await s('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('evaluate: ' + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
  return r.result.value as T;
};

const COUNT = `(async()=>{const out=[];for(const d of await indexedDB.databases()){const db=await new Promise((r,j)=>{const q=indexedDB.open(d.name);q.onsuccess=()=>r(q.result);q.onerror=()=>j(q.error)});for(const st of db.objectStoreNames){const n=await new Promise(r=>{const q=db.transaction(st).objectStore(st).count();q.onsuccess=()=>r(q.result);q.onerror=()=>r(-1)});if(n)out.push(d.name+'.'+st+'='+n)}db.close()}return out})()`;
/** Testdaten des Ursprungs löschen: erst auf eine statische Seite (App beendet, DB nicht mehr offen), dann löschen. */
async function wipe(): Promise<boolean> {
  await s('Page.navigate', { url: ORIGIN + '/manifest.webmanifest' });
  await sleep(1500);
  await evaluate(`(async()=>{for(const d of await indexedDB.databases())await new Promise(r=>{const q=indexedDB.deleteDatabase(d.name);q.onsuccess=q.onerror=q.onblocked=()=>r()});localStorage.clear();for(const k of await caches.keys())await caches.delete(k);for(const r of await navigator.serviceWorker.getRegistrations())await r.unregister()})()`);
  const left = await evaluate<string[]>(COUNT);
  return left.length === 0;
}
let ownData = false; // erst nach der Leer-Prüfung gehören die Daten unter ORIGIN diesem Lauf
async function cleanup() {
  await send('Target.closeTarget', { targetId }).catch(() => undefined);
  ws.close();
}

try {
  await s('Page.enable');
  await s('Runtime.enable');

  // ---------------------------------------------------------- Lichess/Chess.com abfangen (wie agentlib.mockLichess)
  const sources = seedSources();
  const table = tableFrom(sources);
  if (BIG > 0) sources.push({ text: bigRepertoire(BIG, table), color: 'white', name: 'Groß Weiß' });
  await s('Fetch.enable', { patterns: [{ urlPattern: 'https://explorer.lichess.org/*' }, { urlPattern: 'https://lichess.org/*' }, { urlPattern: 'https://api.chess.com/*' }] });
  handlers.push((m) => {
    if (m.method !== 'Fetch.requestPaused' || m.sessionId !== sessionId) return;
    const url = new URL(m.params.request.url);
    let status = 404;
    let body = '{}';
    if (url.host === 'explorer.lichess.org') {
      const fen = url.searchParams.get('fen') ?? '';
      const moves = [...(table.get(fen.split(' ').slice(0, 2).join(' '))?.entries() ?? [])];
      const split = (n: number) => ({ white: Math.floor(n * 0.4), draws: Math.floor(n * 0.3), black: n - Math.floor(n * 0.4) - Math.floor(n * 0.3) });
      const total = moves.reduce((a, [, mv]) => a + mv.n, 0);
      status = 200;
      body = JSON.stringify({ ...split(total), moves: moves.map(([uci, mv]) => ({ uci, san: mv.san, ...split(mv.n) })), opening: null });
    }
    void s('Fetch.fulfillRequest', {
      requestId: m.params.requestId,
      responseCode: status,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }],
      body: Buffer.from(body).toString('base64'),
    }).catch(() => undefined);
  });
  // Lange Tasks mitschreiben
  await s('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__long=[];try{new PerformanceObserver(l=>l.getEntries().forEach(e=>window.__long.push(Math.round(e.duration)))).observe({type:'longtask',buffered:true})}catch{}`,
  });

  // ---------------------------------------------------------- Schutz: Ursprung muss leer sein
  // statische Datei (kein HTML: der Vorschau-Server liefert sonst für jeden Pfad die App aus, die dann selbst eine DB anlegt)
  await s('Page.navigate', { url: ORIGIN + '/manifest.webmanifest' });
  await sleep(1500);
  // Zählt Einträge in allen Tabellen aller Datenbanken – leere Datenbanken (App nur gestartet) gelten als leer
  let filled = await evaluate<string[]>(COUNT);
  // Reste eines früheren Laufs dieses Skripts (nur Test-Repertoires + Teststudie) dürfen weg, alles andere nicht
  if (filled.length) {
    const names = await evaluate<{ reps: string[]; studies: string[] }>(`(async()=>{const db=await new Promise((r,j)=>{const q=indexedDB.open('replab');q.onsuccess=()=>r(q.result);q.onerror=()=>j(q.error)});const all=st=>new Promise(r=>{if(!db.objectStoreNames.contains(st))return r([]);const q=db.transaction(st).objectStore(st).getAll();q.onsuccess=()=>r(q.result);q.onerror=()=>r([])});const reps=(await all('repertoires')).map(x=>x.name);const studies=(await all('studies')).map(x=>x.name);db.close();return {reps,studies}})()`);
    const own = names.reps.every((n) => ['Audit Weiß', 'Audit Schwarz', 'Groß Weiß'].includes(n)) && names.studies.every((n) => n === 'Testlauf Handy');
    if (own) {
      log(`Reste eines früheren Testlaufs gefunden (${names.reps.join(', ')}; ${names.studies.join(', ') || 'keine Studie'}) – werden gelöscht.`);
      await wipe();
      filled = await evaluate<string[]>(COUNT);
    }
  }
  if (filled.length) throw new Error(`Abbruch: auf dem Handy liegen unter ${ORIGIN} schon Daten (${filled.join(', ')}) – nichts überschreiben.`);

  ownData = true;
  // kein automatisches Rundgang-Angebot (CDP-gesteuertes Chrome gilt nicht als automatisiert)
  await evaluate(`localStorage.setItem('replab.tutorial', JSON.stringify({ v: 1, offered: Date.now(), chapters: {} }))`);
  let dev: any = {};
  const header = () => {
  log(`# Echtes Handy – ${new Date().toISOString().slice(0, 16)}`);
  log('');
  log(`Gerät: ${dev.ua.match(/Android [^;)]*/)?.[0]} · Chrome ${dev.ua.match(/Chrome\/([\d.]+)/)?.[1]} · Viewport ${dev.vw}×${dev.vh} @${dev.dpr} · ${dev.cores} Kerne · ${dev.mem ?? '?'} GB`);
  log(`Daten: Seed-Repertoires${BIG ? ` + ${BIG} Linien („Groß Weiß“)` : ''}, Lichess gemockt. Keine CPU-Drosselung (echtes Gerät).`);
  log('');
  };

  // ---------------------------------------------------------- Gesten
  const center = (sel: string) =>
    evaluate<{ x: number; y: number } | null>(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  async function tapAt(x: number, y: number) {
    await s('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await sleep(40);
    await s('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  async function tap(sel: string) {
    const c = await center(sel);
    if (!c) throw new Error('nicht gefunden: ' + sel);
    await tapAt(c.x, c.y);
  }
  /** Touch-Ziehen in Schritten (~16 ms je Schritt) – so wie ein Finger, kein Programm-Scroll. */
  async function drag(x0: number, y0: number, x1: number, y1: number, ms = 250) {
    const steps = Math.max(4, Math.round(ms / 16));
    await s('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
    for (let i = 1; i <= steps; i++) {
      await s('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps }] });
      await sleep(16);
    }
    await s('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  let shotN = 0;
  async function shot(name: string) {
    await sleep(500);
    const { data } = await s('Page.captureScreenshot', { format: 'png' });
    const f = `${String(++shotN).padStart(2, '0')}-${name}.png`;
    fs.writeFileSync(`${OUT}/${f}`, Buffer.from(data, 'base64'));
    return f;
  }
  /** Bildraten-Messung: rAF-Abstände während einer Aktion. */
  const framesStart = () => evaluate(`(()=>{window.__fr=[];let l=performance.now();const f=t=>{window.__fr.push(t-l);l=t;if(window.__frOn)requestAnimationFrame(f)};window.__frOn=true;requestAnimationFrame(f)})()`);
  const framesStop = async () => {
    const fr = await evaluate<number[]>(`(window.__frOn=false, window.__fr.slice(1))`);
    const sorted = [...fr].sort((a, b) => a - b);
    const p = (q: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0);
    return { n: fr.length, p50: p(0.5), p95: p(0.95), max: Math.round(sorted.at(-1) ?? 0), jank: fr.filter((d) => d > 34).length };
  };
  const frameLine = (label: string, f: Awaited<ReturnType<typeof framesStop>>) =>
    log(`- ${label}: ${f.n} Bilder, Abstand Median ${f.p50} ms / p95 ${f.p95} ms / max ${f.max} ms, ${f.jank}× > 34 ms (≈ verlorene Bilder)`);
  const view = () => evaluate<string>(`document.querySelector('.pages > .active')?.dataset.view ?? location.hash`);
  const mainState = () =>
    evaluate<{ top: number; stickyGap: number | null }>(
      `(()=>{const m=document.querySelector('main.active');const b=m?.querySelector('.m-sticky');return {top:Math.round(m?.scrollTop??-1), stickyGap: b? Math.round(b.getBoundingClientRect().top-m.getBoundingClientRect().top):null}})()`,
    );

  // ---------------------------------------------------------- App laden + Daten
  await s('Page.navigate', { url: ORIGIN + '/' });
  for (let i = 0; i < 60 && !(await evaluate<boolean>(`!!window.__replab`).catch(() => false)); i++) await sleep(500);
  dev = await evaluate<any>(`({ua:navigator.userAgent, vw:innerWidth, vh:innerHeight, dpr:devicePixelRatio, cores:navigator.hardwareConcurrency, mem:navigator.deviceMemory})`);
  header();
  let t = Date.now();
  for (const src of sources) await evaluate(`window.__replab.seedPgn(${JSON.stringify(src.text)}, ${JSON.stringify(src.color)}${src.name ? ', ' + JSON.stringify(src.name) : ''})`);
  log(`Testdaten geladen in ${((Date.now() - t) / 1000).toFixed(1)} s.`);
  t = Date.now();
  await s('Page.reload');
  for (let i = 0; i < 60 && !(await evaluate<boolean>(`!!document.querySelector('.nav-bottom')`).catch(() => false)); i++) await sleep(250);
  log(`Kaltstart bis Navigation sichtbar: ${Date.now() - t} ms (inkl. WLAN-Rundweg der Messung).`);
  await sleep(5000); // Graph, Vorladen, Hintergrund zur Ruhe kommen lassen
  const box = await evaluate<any>(`(()=>{const n=document.querySelector('.nav-bottom').getBoundingClientRect();const a=document.querySelector('.app').getBoundingClientRect();return {ih:innerHeight, vv:Math.round(visualViewport.height), ch:document.documentElement.clientHeight, appBottom:Math.round(a.bottom), navBottom:Math.round(n.bottom)}})()`);
  log(`Höhen: innerHeight ${box.ih}, visualViewport ${box.vv}, clientHeight ${box.ch}, App-Unterkante ${box.appBottom}, Navigation-Unterkante ${box.navBottom} px.`);

  // ---------------------------------------------------------- Rundgang (--tour)
  /** Feld des sichtbaren Bretts antippen (Weiß unten) */
  async function tapSquare(boardSel: string, sq: string) {
    const b = await evaluate<{ x: number; y: number; w: number; h: number } | null>(`(()=>{const e=document.querySelector(${JSON.stringify(boardSel)});if(!e)return null;const r=e.getBoundingClientRect();return {x:r.left,y:r.top,w:r.width,h:r.height}})()`);
    if (!b) throw new Error('Brett fehlt: ' + boardSel);
    const col = sq.charCodeAt(0) - 97;
    const row = 8 - Number(sq[1]);
    await tapAt(b.x + ((col + 0.5) * b.w) / 8, b.y + ((row + 0.5) * b.h) / 8);
  }
  const tourInfo = () =>
    evaluate<{ step: string; target: string; found: string; kind: string; next: boolean } | null>(
      `(()=>{const t=document.querySelector('[data-testid="tour"]');if(!t)return null;return {step:t.dataset.step,target:t.dataset.target,found:t.dataset.found,kind:t.dataset.kind,next:!!document.querySelector('[data-testid="tour-next"]')}})()`,
    ).catch(() => null);
  async function waitStepChange(step: string, ms: number): Promise<boolean> {
    for (let i = 0; i < ms / 250; i++) {
      await sleep(250);
      const x = await tourInfo();
      if (x && x.step !== step) return true;
    }
    return false;
  }
  async function runTour() {
    log('');
    log('## Rundgang (echte Touch-Gesten)');
    await s('Runtime.evaluate', { expression: `location.hash = '#/settings'` });
    await sleep(1500);
    await s('Runtime.evaluate', { expression: `document.querySelector('[data-testid="tour-start"]').scrollIntoView({block:'center'})` });
    await sleep(700);
    await tap('[data-testid="tour-start"]');
    let info = null;
    for (let i = 0; i < 80 && !(info = await tourInfo()); i++) await sleep(250);
    if (!info) throw new Error('Rundgang startet nicht');
    const rows: string[] = [];
    let missing = 0;
    let failed = 0;
    for (let guard = 0; guard < 80; guard++) {
      info = await tourInfo();
      if (!info) break;
      await sleep(900); // Ziel suchen, ins Bild holen
      const found = (await tourInfo())?.found ?? '0';
      const file = await shot('tour-' + info.step.replace('/', '-'));
      if (info.target && found !== '1') missing++;
      let how = 'Weiter';
      if (info.kind === 'do' && !info.next) {
        if (info.step === 'train/answer') {
          const ans = await evaluate<string>(`document.querySelector('main.active .trainer')?.dataset.answer ?? ''`);
          await tapSquare('main.active .train-board cg-board', ans.slice(0, 2));
          await sleep(200);
          await tapSquare('main.active .train-board cg-board', ans.slice(2, 4));
          how = 'am Brett (Touch)';
        } else {
          await tap('[data-testid="tour-demo"]');
          how = 'Zeig’s mir (Touch)';
        }
        if (!(await waitStepChange(info.step, 10000))) {
          failed++;
          how += ' – NICHT erledigt, übersprungen';
          await tap('[data-testid="tour-skip"]');
          await waitStepChange(info.step, 3000);
        }
      } else {
        await tap('[data-testid="tour-next"]');
        if (info.step === 'finish/done') {
          rows.push(`| ${info.step} | ${info.target || '–'} | ${info.target ? (found === '1' ? '✓' : '✗') : ''} | Fertig | ${file} |`);
          break;
        }
        await waitStepChange(info.step, 4000);
      }
      rows.push(`| ${info.step} | ${info.target || '–'} | ${info.target ? (found === '1' ? '✓' : '✗') : ''} | ${how} | ${file} |`);
    }
    log('');
    log('| Schritt | Ziel | gefunden | Handgriff | Bild |');
    log('|---|---|---|---|---|');
    rows.forEach((x) => log(x));
    log('');
    log(`- ${rows.length} Schritte, Ziel nicht gefunden: ${missing}, Handgriff nicht erledigt: ${failed}`);
    // zurück in der normalen App: Übungs-Datenbank weg, Test-Repertoires wieder da
    let back = false;
    for (let i = 0; i < 80 && !back; i++) {
      await sleep(250);
      back = await evaluate<boolean>(`!document.querySelector('[data-testid="tour"]') && !!document.querySelector('.rep-select') && !document.querySelector('.rep-select').textContent.includes('Übungs')`).catch(() => false);
    }
    await sleep(2000);
    const dbsAfter = await evaluate<string[]>(`indexedDB.databases().then(d=>d.map(x=>x.name))`);
    log(`- Nach „Fertig“: normale App ${back ? '✓' : '✗'}, Datenbanken: ${dbsAfter.join(', ')} → Übungs-Datenbank ${dbsAfter.includes('replab-tutorial') ? 'NOCH DA ✗' : 'gelöscht ✓'}`);
  }

  if (TOUR) await runTour();
  else {
  // ---------------------------------------------------------- 1. Seitenwechsel (Zeit im Gerät gemessen: Tippen → Seite aktiv)
  log('');
  log('## Seitenwechsel (im Gerät gemessen: Finger → Seite aktiv)');
  const TABS: Record<string, string> = { Heute: 'train', Repertoire: 'build', Studien: 'studies', Partien: 'games' };
  const navBtn = async (label: string) =>
    evaluate<{ x: number; y: number } | null>(
      `(()=>{const b=[...document.querySelectorAll('.nav-bottom button')].find(b=>b.textContent.trim().startsWith(${JSON.stringify(label)}));if(!b)return null;const r=b.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`,
    );
  const rows: { k: string; ms: number; longMax: number; longSum: number }[] = [];
  let cur = await view();
  const plan = ['Repertoire', 'Heute', 'Studien', 'Partien', 'Heute', 'Repertoire', 'Studien', 'Heute'];
  for (let round = 0; round < 2; round++)
    for (const to of plan) {
      const target = TABS[to];
      if (target === cur) continue;
      await evaluate(
        `(()=>{window.__long=[];window.__nav={t0:0,t1:0};addEventListener('pointerdown',e=>{if(!__nav.t0)__nav.t0=e.timeStamp},{capture:true,once:true});const f=()=>{if(document.querySelector('.pages > .active[data-view="${target}"]')){__nav.t1=performance.now()}else requestAnimationFrame(f)};requestAnimationFrame(f)})()`,
      );
      const c = await navBtn(to);
      if (!c) throw new Error('Reiter fehlt: ' + to);
      await tapAt(c.x, c.y);
      await sleep(1600);
      const r = await evaluate<{ t0: number; t1: number; long: number[] }>(`({...window.__nav, long: window.__long})`);
      const fromLabel = Object.keys(TABS).find((k) => TABS[k] === cur) ?? cur;
      rows.push({ k: `${fromLabel}→${to}`, ms: Math.round(r.t1 - r.t0), longMax: Math.max(0, ...r.long), longSum: r.long.reduce((a, b) => a + b, 0) });
      cur = target;
    }
  const by = new Map<string, typeof rows>();
  for (const r of rows) by.set(r.k, [...(by.get(r.k) ?? []), r]);
  const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  log('');
  log('| Wechsel | bis aktiv | längster Task | Summe blockierend |');
  log('|---|---|---|---|');
  for (const [k, rs] of by) log(`| ${k} | ${med(rs.map((r) => r.ms))} ms | ${med(rs.map((r) => r.longMax))} ms | ${med(rs.map((r) => r.longSum))} ms |`);

  // ---------------------------------------------------------- 2. Repertoire: Scrollen, klebende Leiste, zurück nach oben
  log('');
  log('## Repertoire');
  let c0 = await navBtn('Repertoire');
  await tapAt(c0!.x, c0!.y);
  await sleep(2500);
  log(`- Start: ${await shot('repertoire-oben')}`);
  const vh = dev.vh as number;
  await framesStart();
  await drag(dev.vw * 0.85, vh * 0.8, dev.vw * 0.85, vh * 0.25, 300); // rechter Rand: nicht aufs Brett
  await sleep(1200);
  frameLine('Scrollen nach unten (Finger, 300 ms)', await framesStop());
  let st = await mainState();
  log(`- Nach dem Scrollen: scrollTop ${st.top} px, Leiste ${st.stickyGap === 0 ? 'klebt bündig oben' : `Abstand zur Oberkante ${st.stickyGap} px`} · ${await shot('repertoire-gescrollt')}`);
  await framesStart();
  await drag(dev.vw * 0.85, vh * 0.75, dev.vw * 0.85, vh * 0.35, 120); // schneller Wisch (Schwung)
  await sleep(1800);
  frameLine('Schwung-Scrollen (schneller Wisch)', await framesStop());
  st = await mainState();
  log(`- Nach dem Schwung: scrollTop ${st.top} px, Leiste ${st.stickyGap !== null && Math.abs(st.stickyGap) <= 1 ? 'klebt bündig oben ✓' : `Abstand zur Oberkante ${st.stickyGap} px`} · ${await shot('repertoire-klebt')}`);
  // Zug in der Tabelle antippen → neue Stellung → zurück nach oben
  const row = await evaluate<{ x: number; y: number } | null>(
    `(()=>{const m=document.querySelector('main.active');const vis=[...m.querySelectorAll('.ctable tbody tr')].map(r=>r.querySelector('td')).filter(Boolean).find(td=>{const r=td.getBoundingClientRect();return r.top>140&&r.bottom<innerHeight-90});if(!vis)return null;const r=vis.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`,
  );
  if (row) {
    const before = (await mainState()).top;
    await tapAt(row.x, row.y);
    await sleep(1200);
    st = await mainState();
    log(`- Zug in der Tabelle angetippt (scrollTop vorher ${before} px): danach ${st.top} px → ${st.top === 0 ? 'Brett wieder oben ✓' : 'NICHT oben ✗'} · ${await shot('repertoire-neue-stellung')}`);
  } else log('- Kein Tabellenzug sichtbar zum Antippen (übersprungen)');
  await tap('main.active .m-tabs [role="tab"]:nth-child(2)');
  await sleep(1200);
  log(`- Reiter Übersicht: ${await shot('repertoire-uebersicht')}`);
  await tap('main.active .m-tabs [role="tab"]:nth-child(1)');
  await sleep(600);
  const issuesBuild = await evaluate<any[]>(`window.__replab.layoutIssues()`);
  log(`- Layout-Funde Repertoire: ${issuesBuild.length ? JSON.stringify(issuesBuild).slice(0, 400) : 'keine'}`);

  // ---------------------------------------------------------- 3. Wischen zwischen Seiten (auf freien Brettfeldern, Reihe 5)
  log('');
  log('## Wischen');
  await s('Runtime.evaluate', { expression: `document.querySelector('main.active').scrollTo({top:0})` });
  await sleep(500);
  const cg = await evaluate<{ x: number; y: number; w: number; h: number }>(`(()=>{const r=document.querySelector('main.active .cg-wrap').getBoundingClientRect();return {x:r.left,y:r.top,w:r.width,h:r.height}})()`);
  await framesStart();
  await drag(cg.x + cg.w * 0.85, cg.y + cg.h * 0.44, cg.x + cg.w * 0.1, cg.y + cg.h * 0.44, 220);
  await sleep(900);
  frameLine('Wischen Repertoire → Studien', await framesStop());
  log(`- Ergebnis: ${await view()} (erwartet studies)`);
  await framesStart();
  await drag(dev.vw * 0.1, vh * 0.5, dev.vw * 0.9, vh * 0.5, 220);
  await sleep(900);
  frameLine('Wischen Studien → Repertoire', await framesStop());
  log(`- Ergebnis: ${await view()} (erwartet build)`);

  // ---------------------------------------------------------- 4. Studien: anlegen, Lernen, Plan, Lesen, Scrollen
  log('');
  log('## Studien');
  c0 = await navBtn('Studien');
  await tapAt(c0!.x, c0!.y);
  await sleep(1500);
  const addBtn = await evaluate<{ x: number; y: number } | null>(
    `(()=>{const b=[...document.querySelectorAll('main.active button')].find(b=>b.textContent.includes('Studie hinzufügen'));if(!b)return null;const r=b.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`,
  );
  if (!addBtn) throw new Error('Knopf „Studie hinzufügen“ fehlt');
  await tapAt(addBtn.x, addBtn.y);
  await sleep(800);
  await tap('[role="dialog"] textarea');
  await s('Input.insertText', { text: STUDY });
  await tap('[role="dialog"] input[placeholder^="z. B."]');
  await s('Input.insertText', { text: 'Testlauf Handy' });
  // Bildschirmtastatur schließen (verschiebt sonst das Layout), dann Knopf messen und tippen – bei Bedarf ein zweites Mal
  await evaluate(`document.activeElement?.blur()`);
  await sleep(900);
  for (let i = 0; i < 2 && (await evaluate<boolean>(`!!document.querySelector('[role="dialog"]')`)); i++) {
    const saveBtn = await evaluate<{ x: number; y: number } | null>(
      `(()=>{const b=[...document.querySelectorAll('[role="dialog"] button')].find(b=>b.textContent.includes('Als Studie speichern'));if(!b)return null;b.scrollIntoView({block:'nearest'});const r=b.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`,
    );
    if (!saveBtn) throw new Error('Knopf „Als Studie speichern“ fehlt');
    await sleep(300);
    await tapAt(saveBtn.x, saveBtn.y);
    await sleep(1200);
  }
  for (let i = 0; i < 40 && !(await evaluate<boolean>(`!!document.querySelector('main.active .study-m')`)); i++) await sleep(250);
  await sleep(1500);
  log(`- Lernmodus (Standard): ${await shot('studie-lernen')}`);
  await tap('main.active button.study-progress');
  await sleep(1200);
  st = await mainState();
  const tabsTop = await evaluate<number>(`Math.round(document.querySelector('main.active .m-tabs').getBoundingClientRect().top - document.querySelector('main.active').getBoundingClientRect().top)`);
  log(`- Fortschrittsknopf → Plan: scrollTop ${st.top} px, Reiter ${tabsTop} px unter der Oberkante · ${await shot('studie-plan')}`);
  // Lesen-Modus
  const lesen = await evaluate<{ x: number; y: number }>(`(()=>{const m=document.querySelector('main.active');m.scrollTo({top:0});const b=[...m.querySelectorAll('.study-mode button')].find(b=>b.textContent.includes('Lesen'));const r=b.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  await sleep(500);
  await tapAt(lesen.x, lesen.y);
  await sleep(1000);
  for (let i = 0; i < 4; i++) {
    const chip = await center('main.active .var-chip');
    if (!chip) break;
    await tapAt(chip.x, chip.y);
    await sleep(500);
  }
  log(`- Lesen, 4 Züge per Variantenknopf: ${await shot('studie-lesen')}`);
  await framesStart();
  await drag(dev.vw * 0.9, vh * 0.85, dev.vw * 0.9, vh * 0.2, 300);
  await sleep(600);
  await drag(dev.vw * 0.9, vh * 0.85, dev.vw * 0.9, vh * 0.2, 300);
  await sleep(1200);
  frameLine('Scrollen in der Studie (2 Wische)', await framesStop());
  st = await mainState();
  log(`- Gescrollt: scrollTop ${st.top} px, Leiste ${st.stickyGap !== null && Math.abs(st.stickyGap) <= 1 ? 'klebt bündig oben ✓' : st.stickyGap === null ? 'fehlt' : `Abstand ${st.stickyGap} px`} · ${await shot('studie-gescrollt')}`);
  if (st.top > 0) {
    const chip = await center('main.active .m-sticky .var-chip');
    if (chip) {
      await tapAt(chip.x, chip.y);
      await sleep(1200);
      const after = (await mainState()).top;
      log(`- Variantenknopf in der klebenden Leiste → scrollTop ${after} px → ${after === 0 ? 'Brett wieder oben ✓' : 'NICHT oben ✗'}`);
    }
  } else log('- Seite zu kurz zum Scrollen (Zurück-nach-oben nicht prüfbar)');
  const issuesStudy = await evaluate<any[]>(`window.__replab.layoutIssues()`);
  log(`- Layout-Funde Studien: ${issuesStudy.length ? JSON.stringify(issuesStudy).slice(0, 400) : 'keine'}`);

  }

  // ---------------------------------------------------------- Fehler
  const errs = await evaluate<any[]>(`window.__replab.errors()`);
  log('');
  log(`## Fehler (Konsole/Ausnahmen): ${errs.length ? '' : 'keine'}`);
  for (const e of errs.slice(0, 10)) log(`- ${e.kind}: ${e.text}`);
} catch (e) {
  log(`ABBRUCH: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  if (!KEEP && ownData) {
    const ok = await wipe().catch(() => false);
    log('');
    log(ok ? `Testdaten unter ${ORIGIN} auf dem Handy gelöscht (nachgeprüft: 0 Einträge).` : `ACHTUNG: Testdaten unter ${ORIGIN} konnten nicht vollständig gelöscht werden.`);
  }
  fs.writeFileSync(`${OUT}/report.md`, report.join('\n') + '\n');
  await cleanup();
}
