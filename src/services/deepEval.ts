// Gründliche Bewertungen für das Training: Lichess-Cloud (meist Tiefe 30–70, kostet das Handy nichts), gespeichert im
// eigenen Tabelle deepEvals (tiefere gewinnt; nicht der Engine-Cache, der die Lücken-Logik steuert). Eine Anfrage gleichzeitig, Hintergrund mit Abstand, 429 → 60 s Pause.
// Stellungen, die die Cloud nicht kennt, werden 30 Tage nicht erneut angefragt (dann rechnet das Training lokal).
import { DEEP_DEPTH, parseCloudEval, type CloudEvalResponse } from '../core/cloudEval';
import { posKeyOf } from '../core/chess';
import type { DeepEval } from '../core/types';
import { repo } from '../data/repo';

const URL_BASE = 'https://lichess.org/api/cloud-eval';
const MISS_KEY = 'replab.cloudMiss';
const MISS_DAYS = 30;
const PACE_MS = 1200;

type Job = { fen: string; urgent: boolean; resolve: (d: DeepEval | undefined) => void };

let queue: Job[] = [];
let running = false;
let pauseUntil = 0;

/** Unter Playwright aus (kein echtes Netz, kein Stockfish nebenbei) – außer ein Test schaltet es gezielt ein. */
export function deepEvalEnabled(): boolean {
  try {
    return !navigator.webdriver || localStorage.getItem('replab.e2eEvals') === '1';
  } catch {
    return true;
  }
}

function misses(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(MISS_KEY) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
}
function noteMiss(posKey: string) {
  try {
    const m = misses();
    const cutoff = Date.now() - MISS_DAYS * 864e5;
    for (const k of Object.keys(m)) if (m[k] < cutoff) delete m[k];
    m[posKey] = Date.now();
    localStorage.setItem(MISS_KEY, JSON.stringify(m));
  } catch {
    /* privat/blockiert – dann eben erneut fragen */
  }
}
function recentMiss(posKey: string): boolean {
  const t = misses()[posKey];
  return t !== undefined && Date.now() - t < MISS_DAYS * 864e5;
}

/** Gespeicherte Bewertung, wenn sie gründlich genug ist. */
export async function cachedDeep(fen: string): Promise<DeepEval | undefined> {
  const d = await repo.getDeepEval(posKeyOf(fen));
  return d && d.depth >= DEEP_DEPTH && d.lines.length ? d : undefined;
}

async function fetchCloud(fen: string): Promise<DeepEval | undefined | 'retry'> {
  let res: Response;
  try {
    res = await fetch(`${URL_BASE}?fen=${encodeURIComponent(fen)}&multiPv=1`);
  } catch {
    return 'retry'; // offline o. Ä.
  }
  if (res.status === 429) {
    pauseUntil = Date.now() + 60_000;
    return 'retry';
  }
  if (res.status === 404) {
    noteMiss(posKeyOf(fen));
    return undefined;
  }
  if (!res.ok) return undefined;
  const p = parseCloudEval(fen, (await res.json()) as CloudEvalResponse);
  if (!p) noteMiss(posKeyOf(fen));
  return p && { ...p, source: 'cloud' };
}

async function pump() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      queue.sort((a, b) => Number(b.urgent) - Number(a.urgent));
      const job = queue.shift()!;
      const wait = pauseUntil - Date.now();
      if (wait > 0) {
        // Pause nach 429: dringende Anfragen nicht warten lassen (Training rechnet dann lokal)
        if (job.urgent) {
          job.resolve(undefined);
          continue;
        }
        await new Promise((r) => setTimeout(r, wait));
      }
      const have = await cachedDeep(job.fen);
      if (have || recentMiss(posKeyOf(job.fen))) {
        job.resolve(have);
        continue;
      }
      const r = await fetchCloud(job.fen);
      if (r === 'retry') {
        job.resolve(undefined);
        if (!job.urgent && pauseUntil <= Date.now()) {
          queue = queue.filter((j) => j.urgent); // offline: Hintergrund-Vorrat abbrechen, später neu
          for (const j of queue.filter((x) => !x.urgent)) j.resolve(undefined);
        }
      } else {
        if (r) await repo.putDeepEval(r);
        job.resolve(r);
      }
      // Abstand nur zwischen Hintergrund-Anfragen; wartet etwas Dringendes, sofort weiter
      for (let t = 0; t < PACE_MS && queue.length && !queue.some((j) => j.urgent); t += 100) await new Promise((res) => setTimeout(res, 100));
    }
  } finally {
    running = false;
  }
}

/** Cloud-Bewertung holen (aus dem Cache, sonst von Lichess). `urgent` = jemand wartet gerade darauf (Training). */
export function cloudEval(fen: string, urgent = false): Promise<DeepEval | undefined> {
  if (!deepEvalEnabled()) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    queue.push({ fen, urgent, resolve });
    void pump();
  });
}

/**
 * Vorrat anlegen: für alle übergebenen Stellungen (z. B. nach jedem eigenen Repertoirezug) im Hintergrund eine
 * gründliche Bewertung holen, falls noch keine da ist. Bereits wartende Hintergrund-Aufträge werden ersetzt.
 */
export async function prefetchDeep(fens: string[]): Promise<void> {
  if (!deepEvalEnabled()) return;
  const todo: string[] = [];
  for (const f of fens) if (!(await cachedDeep(f)) && !recentMiss(posKeyOf(f))) todo.push(f);
  for (const j of queue.filter((x) => !x.urgent)) j.resolve(undefined);
  queue = queue.filter((j) => j.urgent);
  for (const f of todo) queue.push({ fen: f, urgent: false, resolve: () => {} });
  void pump();
}
