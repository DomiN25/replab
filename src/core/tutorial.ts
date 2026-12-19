// Rundgang (Tutorial): reine Ablauf-Logik ohne UI. Welche Schritte gelten (Gerät, Auswahl), wo man steht,
// weiter/zurück/überspringen, Fortschritt, was dauerhaft gemerkt wird – und das Sichern/Wiederherstellen der
// lokalen Einstellungen rund um den Übungsmodus. Die Inhalte stehen in ui/tutorial/chapters.ts.

export type Device = 'phone' | 'desktop';

export interface StepLike {
  id: string;
  /** nur auf diesem Gerät zeigen (z. B. Wischgesten nur am Handy) */
  only?: Device;
}

export interface ChapterLike<S extends StepLike = StepLike> {
  id: string;
  title: string;
  steps: S[];
}

/** Position im Rundgang als Indizes in den geplanten (gefilterten) Kapiteln. done = Rundgang zu Ende. */
export interface TourCursor {
  c: number;
  s: number;
  done: boolean;
}

/** Kapitel für dieses Gerät und diese Auswahl: Schritte des anderen Geräts fallen weg, leere Kapitel auch. */
export function planTour<S extends StepLike>(chapters: ChapterLike<S>[], device: Device, only?: string[]): ChapterLike<S>[] {
  return chapters
    .filter((c) => !only?.length || only.includes(c.id))
    .map((c) => ({ ...c, steps: c.steps.filter((s) => !s.only || s.only === device) }))
    .filter((c) => c.steps.length > 0);
}

export const tourStart = (plan: ChapterLike[]): TourCursor => ({ c: 0, s: 0, done: plan.length === 0 });

export function current<S extends StepLike>(plan: ChapterLike<S>[], cur: TourCursor): { chapter: ChapterLike<S>; step: S } | undefined {
  if (cur.done) return undefined;
  const chapter = plan[cur.c];
  const step = chapter?.steps[cur.s];
  return chapter && step ? { chapter, step } : undefined;
}

/** Nächster Schritt; am Kapitelende ins nächste Kapitel, nach dem letzten Schritt fertig. */
export function tourNext(plan: ChapterLike[], cur: TourCursor): TourCursor {
  if (cur.done) return cur;
  if (cur.s + 1 < (plan[cur.c]?.steps.length ?? 0)) return { c: cur.c, s: cur.s + 1, done: false };
  if (cur.c + 1 < plan.length) return { c: cur.c + 1, s: 0, done: false };
  return { ...cur, done: true };
}

/** Vorheriger Schritt (auch über die Kapitelgrenze); am Anfang bleibt es stehen. */
export function tourPrev(plan: ChapterLike[], cur: TourCursor): TourCursor {
  if (cur.done) return cur;
  if (cur.s > 0) return { c: cur.c, s: cur.s - 1, done: false };
  if (cur.c > 0) return { c: cur.c - 1, s: Math.max(0, plan[cur.c - 1].steps.length - 1), done: false };
  return cur;
}

/** Rest des Kapitels überspringen. */
export function skipChapter(plan: ChapterLike[], cur: TourCursor): TourCursor {
  if (cur.done) return cur;
  if (cur.c + 1 < plan.length) return { c: cur.c + 1, s: 0, done: false };
  return { ...cur, done: true };
}

export interface TourProgress {
  chapterNo: number;
  chapterCount: number;
  stepNo: number;
  stepCount: number;
  /** Schritte vor dem aktuellen, über alle Kapitel */
  doneSteps: number;
  totalSteps: number;
}

export function tourProgress(plan: ChapterLike[], cur: TourCursor): TourProgress {
  const totalSteps = plan.reduce((a, c) => a + c.steps.length, 0);
  const before = plan.slice(0, cur.c).reduce((a, c) => a + c.steps.length, 0);
  return {
    chapterNo: Math.min(cur.c + 1, plan.length),
    chapterCount: plan.length,
    stepNo: cur.s + 1,
    stepCount: plan[cur.c]?.steps.length ?? 0,
    doneSteps: cur.done ? totalSteps : before + cur.s,
    totalSteps,
  };
}

/** Gemerkte Position (über Neuladen hinweg) läuft über IDs, nicht Indizes: ändern sich die Inhalte, landet man
 *  am Anfang des Kapitels bzw. des Rundgangs statt an einer falschen Stelle. */
export interface TourMark {
  chapterId: string;
  stepId: string;
}

export const markOf = (plan: ChapterLike[], cur: TourCursor): TourMark | undefined => {
  const x = current(plan, cur);
  return x ? { chapterId: x.chapter.id, stepId: x.step.id } : undefined;
};

export function cursorOf(plan: ChapterLike[], mark: TourMark | undefined): TourCursor {
  if (!mark) return tourStart(plan);
  const c = plan.findIndex((ch) => ch.id === mark.chapterId);
  if (c < 0) return tourStart(plan);
  const s = plan[c].steps.findIndex((st) => st.id === mark.stepId);
  return { c, s: Math.max(0, s), done: false };
}

// ------------------------------------------------------------ dauerhaft gemerkt (dieses Gerät)

export interface TutorialRecord {
  v: 1;
  /** Zeitpunkt, an dem der Rundgang angeboten wurde (danach nicht mehr von selbst) */
  offered?: number;
  /** Zeitpunkt, an dem der Rundgang zuletzt ganz durchlaufen wurde */
  finished?: number;
  /** je Kapitel: gesehen oder übersprungen */
  chapters: Record<string, 'done' | 'skipped'>;
}

export const emptyRecord = (): TutorialRecord => ({ v: 1, chapters: {} });

export function parseRecord(raw: string | null | undefined): TutorialRecord {
  if (!raw) return emptyRecord();
  try {
    const p = JSON.parse(raw) as Partial<TutorialRecord>;
    return { v: 1, offered: p.offered, finished: p.finished, chapters: p.chapters && typeof p.chapters === 'object' ? p.chapters : {} };
  } catch {
    return emptyRecord();
  }
}

/** Von selbst nur beim allerersten Start anbieten – nie in automatisierten Läufen (Playwright, Agenten-Audits). */
export const shouldOffer = (rec: TutorialRecord, automated: boolean): boolean => !automated && !rec.offered;

/** Kapitel als gesehen/übersprungen merken; „gesehen“ wird nicht wieder zu „übersprungen“. */
export function markChapter(rec: TutorialRecord, id: string, how: 'done' | 'skipped'): TutorialRecord {
  if (how === 'skipped' && rec.chapters[id] === 'done') return rec;
  return { ...rec, chapters: { ...rec.chapters, [id]: how } };
}

// ------------------------------------------------------------ lokale Einstellungen sichern/wiederherstellen
// Der Übungsmodus läuft mit leerem localStorage (frischer Nutzer, eigene Beispielpartien). Vorher werden alle
// RepLab-Schlüssel gesichert und beim Beenden exakt wiederhergestellt. Geräte-Vorlieben bleiben stehen, der
// Rundgang selbst merkt sich seine Schlüssel getrennt. Fremde Schlüssel (andere Apps) werden nie angefasst.

export const TUTORIAL_KEY = 'replab.tutorial';
const DEVICE_PREFS = new Set(['replab.theme', 'replab.board', 'replab.haptics']);

/** Gehört dieser Schlüssel zum gesicherten Zustand (also nicht zum Rundgang und keine Geräte-Vorliebe)? */
export const isUserKey = (k: string): boolean =>
  k.startsWith('replab.') && k !== TUTORIAL_KEY && !k.startsWith(TUTORIAL_KEY + '.') && !DEVICE_PREFS.has(k);

export function backupOf(store: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(store)) if (isUserKey(k)) out[k] = v;
  return out;
}

/** Was zu tun ist, damit die Nutzer-Schlüssel wieder genau der Sicherung entsprechen. */
export function restoreOps(current: Record<string, string>, backup: Record<string, string>): { remove: string[]; set: Record<string, string> } {
  const remove = Object.keys(current).filter((k) => isUserKey(k) && !(k in backup));
  const set: Record<string, string> = {};
  for (const [k, v] of Object.entries(backup)) if (isUserKey(k) && current[k] !== v) set[k] = v;
  return { remove, set };
}
