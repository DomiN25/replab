// Übungsmodus des Rundgangs: läuft mit eigener Datenbank, damit echte Daten nie verändert werden.
// Ob der Modus aktiv ist, steht im sessionStorage dieses Tabs (überlebt Neuladen, nicht das Schließen des Tabs).
// Bewusst ohne weitere Abhängigkeiten: wird von data/db.ts sehr früh gelesen – auch im Worker (dort ohne sessionStorage).

export const TUTORIAL_DB = 'replab-tutorial';
/** sessionStorage: läuft gerade der Rundgang in diesem Tab? (JSON: RunInfo) */
export const RUN_KEY = 'replab.tutorial.run';
/** localStorage: Sicherung der lokalen Einstellungen während des Rundgangs (JSON: Record<string,string>) */
export const BACKUP_KEY = 'replab.tutorial.backup';

export interface RunInfo {
  startedAt: number;
  /** nur diese Kapitel (aus den Einstellungen gestartet) */
  only?: string[];
  /** Übungsdaten angelegt (beim ersten Laden des Übungsmodus) */
  prepared?: boolean;
  /** gemerkte Position (Kapitel-/Schritt-ID) für Neuladen mitten im Rundgang */
  mark?: { chapterId: string; stepId: string };
  /** Seite, zu der es nach dem Rundgang zurückgeht */
  returnTo?: string;
}

export function runInfo(): RunInfo | undefined {
  try {
    if (typeof sessionStorage === 'undefined') return undefined;
    const raw = sessionStorage.getItem(RUN_KEY);
    return raw ? (JSON.parse(raw) as RunInfo) : undefined;
  } catch {
    return undefined;
  }
}

export function saveRunInfo(info: RunInfo) {
  try {
    sessionStorage.setItem(RUN_KEY, JSON.stringify(info));
  } catch {
    /* privat/blockiert */
  }
}

export const isTutorialRun = (): boolean => !!runInfo();

/** Name der Datenbank, mit der dieser Tab arbeitet. */
export const activeDbName = (): string => (isTutorialRun() ? TUTORIAL_DB : 'replab');
