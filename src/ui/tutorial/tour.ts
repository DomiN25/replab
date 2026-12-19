// Zustand des laufenden Rundgangs (nur im Übungsmodus): Plan, Position, Aktionen. Die Ablauf-Logik selbst steckt
// in core/tutorial.ts; hier wird sie mit Inhalten, Gerät, Merken (über Neuladen hinweg) und Beenden verbunden.
import { create } from 'zustand';
import {
  current,
  cursorOf,
  markChapter,
  markOf,
  planTour,
  skipChapter as coreSkipChapter,
  tourNext,
  tourPrev,
  type ChapterLike,
  type Device,
  type TourCursor,
} from '../../core/tutorial';
import { runInfo, saveRunInfo } from '../../data/tutorialMode';
import { CHAPTERS, type TourStep } from './chapters';
import { exitTutorial, readRecord, writeRecord } from './sandbox';

interface TourState {
  plan: ChapterLike<TourStep>[];
  cur: TourCursor;
  /** Karte eingeklappt: frei im Übungsmodus umsehen */
  minimized: boolean;
  /** Abbrechen bestätigen */
  confirmExit: boolean;
  /** wird gerade beendet (Neuladen läuft) */
  leaving: boolean;
}

export const useTour = create<TourState>(() => ({ plan: [], cur: { c: 0, s: 0, done: true }, minimized: false, confirmExit: false, leaving: false }));
const set = useTour.setState;
const get = useTour.getState;

export const deviceNow = (): Device => (typeof matchMedia !== 'undefined' && matchMedia('(max-width: 899px)').matches ? 'phone' : 'desktop');

/** Beim Laden im Übungsmodus: Plan für dieses Gerät, gemerkte Position übernehmen. */
export function initTour() {
  const run = runInfo();
  const plan = planTour(CHAPTERS, deviceNow(), run?.only);
  set({ plan, cur: cursorOf(plan, run?.mark), minimized: false, confirmExit: false });
}

function moveTo(cur: TourCursor, chapterHow?: 'done' | 'skipped') {
  const { plan, cur: was } = get();
  if (chapterHow && plan[was.c]) writeRecord(markChapter(readRecord(), plan[was.c].id, chapterHow));
  if (cur.done) return finish();
  const run = runInfo();
  if (run) saveRunInfo({ ...run, mark: markOf(plan, cur) });
  set({ cur, confirmExit: false });
}

export function tourStep(): { chapter: ChapterLike<TourStep>; step: TourStep } | undefined {
  return current(get().plan, get().cur);
}

export function next() {
  const { plan, cur } = get();
  const n = tourNext(plan, cur);
  moveTo(n, n.done || n.c !== cur.c ? 'done' : undefined);
}

export function prev() {
  moveTo(tourPrev(get().plan, get().cur));
}

export function skipChapter() {
  moveTo(coreSkipChapter(get().plan, get().cur), 'skipped');
}

export function finish() {
  const rec = readRecord();
  writeRecord({ ...rec, finished: Date.now() });
  leave();
}

/** Abbrechen: bisherige Kapitel bleiben gemerkt, der Rest gilt nicht als gesehen. */
export function abort() {
  leave();
}

function leave() {
  if (get().leaving) return;
  set({ leaving: true });
  exitTutorial();
}

export const setMinimized = (minimized: boolean) => set({ minimized, confirmExit: false });
export const setConfirmExit = (confirmExit: boolean) => set({ confirmExit });
