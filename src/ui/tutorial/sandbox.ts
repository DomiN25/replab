// Übungsmodus des Rundgangs: Start, Übungsdaten, Beenden.
// Ablauf: startTutorial() sichert die lokalen Einstellungen und lädt die App im Übungsmodus neu (eigene Datenbank,
// leerer localStorage, Sync aus). exitTutorial() stellt die Sicherung exakt wieder her und lädt normal neu; die
// Übungs-Datenbank wird beim nächsten normalen Start gelöscht (ein offener Worker würde das Löschen sonst blockieren).
// Bricht der Rundgang ab (Tab geschlossen), räumt der nächste normale Start ebenfalls auf.
import Dexie from 'dexie';
import { db, RepDB } from '../../data/db';
import { Repo, repo } from '../../data/repo';
import { BACKUP_KEY, RUN_KEY, TUTORIAL_DB, runInfo, saveRunInfo, isTutorialRun } from '../../data/tutorialMode';
import { TUTORIAL_KEY, backupOf, parseRecord, restoreOps, type TutorialRecord } from '../../core/tutorial';
import { planImport } from '../../core/pgn';
import { explorerSig } from '../../services/explorer';
import { DEMO_REP_NAME, DEMO_REP_PGN, DEMO_STUDY_NAME, DEMO_STUDY_PGN, demoExplorer, demoGames } from './demoData';

function lsAll(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k !== null) out[k] = localStorage.getItem(k) ?? '';
    }
  } catch {
    /* blockiert */
  }
  return out;
}

export function readRecord(): TutorialRecord {
  try {
    return parseRecord(localStorage.getItem(TUTORIAL_KEY));
  } catch {
    return parseRecord(null);
  }
}

export function writeRecord(r: TutorialRecord) {
  try {
    localStorage.setItem(TUTORIAL_KEY, JSON.stringify(r));
  } catch {
    /* blockiert */
  }
}

/** Sicherung zurückspielen: Nutzer-Schlüssel entsprechen danach exakt dem Stand vor dem Rundgang. */
function restoreBackup(raw: string) {
  let backup: Record<string, string>;
  try {
    backup = JSON.parse(raw) as Record<string, string>;
  } catch {
    localStorage.removeItem(BACKUP_KEY);
    return;
  }
  const ops = restoreOps(lsAll(), backup);
  for (const k of ops.remove) localStorage.removeItem(k);
  for (const [k, v] of Object.entries(ops.set)) localStorage.setItem(k, v);
  localStorage.removeItem(BACKUP_KEY);
}

/** Synchron beim Laden, bevor andere App-Module localStorage lesen (main.tsx importiert tutorial/boot zuerst). */
export function prepareStorageOnBoot() {
  try {
    const run = runInfo();
    if (run) {
      if (run.prepared) return; // Neuladen mitten im Rundgang: Übungsstand behalten
      for (const k of restoreOps(lsAll(), {}).remove) localStorage.removeItem(k); // frischer Nutzer (gesichert in BACKUP_KEY)
      localStorage.setItem('replab.games', JSON.stringify({ sources: { lichess: { user: 'Beispiel', fetchedAt: Date.now() } }, games: demoGames() }));
      localStorage.setItem('replab.gamesAuto', String(Date.now())); // Beispielpartien nicht automatisch nachladen
      return;
    }
    // normaler Start: Reste eines abgebrochenen Rundgangs zurückspielen
    const raw = localStorage.getItem(BACKUP_KEY);
    if (raw) restoreBackup(raw);
  } catch {
    /* localStorage blockiert: dann gibt es auch nichts zurückzuspielen */
  }
}

/** Normaler Start: Übungs-Datenbank eines früheren Rundgangs entfernen (falls vorhanden). */
export async function cleanupTutorialDb() {
  try {
    if (await Dexie.exists(TUTORIAL_DB)) await Dexie.delete(TUTORIAL_DB);
  } catch {
    /* nicht kritisch: wird beim nächsten Start erneut versucht */
  }
}

/** Übungsmodus, erstes Laden: Datenbank frisch anlegen und mit Übungsdaten füllen. */
export async function prepareTutorialDb() {
  const run = runInfo();
  if (!run || run.prepared) return;
  await db.delete();
  await db.open();
  // Einstellungen vom Gerät übernehmen (Notation, Pensum, Datenbank-Parameter, Token), ohne Partien-Konten:
  // so sieht der Rundgang aus wie die eigene App, lädt aber keine echten Partien nach.
  const real = new RepDB('replab');
  let settings;
  try {
    settings = await new Repo(real).getSettings();
  } finally {
    real.close();
  }
  settings = { ...settings, ui: { ...settings.ui, lichessUser: undefined, chesscomUser: undefined } };
  await repo.saveSettings(settings);
  const rep = await repo.createRepertoire(DEMO_REP_NAME, 'white');
  await repo.applyImport(rep.id, planImport(DEMO_REP_PGN, 'white', new Map()), 'pgn');
  const sig = explorerSig({ source: 'lichess', speeds: settings.explorer.speeds, ratings: settings.explorer.ratings });
  await db.explorer.bulkPut(demoExplorer(sig));
  await repo.createStudy({ name: DEMO_STUDY_NAME, color: 'white', pgn: DEMO_STUDY_PGN });
  localStorage.setItem('replab.rep', rep.id);
  saveRunInfo({ ...run, prepared: true });
}

/** Rundgang starten (ganz oder nur bestimmte Kapitel): Einstellungen sichern, im Übungsmodus neu laden. */
export function startTutorial(opts: { only?: string[]; returnTo?: string } = {}) {
  if (isTutorialRun()) return;
  const rec = readRecord();
  writeRecord({ ...rec, offered: rec.offered ?? Date.now() });
  if (!localStorage.getItem(BACKUP_KEY)) localStorage.setItem(BACKUP_KEY, JSON.stringify(backupOf(lsAll())));
  saveRunInfo({ startedAt: Date.now(), only: opts.only, returnTo: opts.returnTo });
  location.hash = '#/train';
  location.reload();
}

/** Rundgang beenden: Sicherung zurück, normal neu laden. */
export function exitTutorial() {
  const run = runInfo();
  try {
    sessionStorage.removeItem(RUN_KEY);
  } catch {
    /* blockiert */
  }
  const raw = localStorage.getItem(BACKUP_KEY);
  if (raw) restoreBackup(raw);
  location.hash = `#/${run?.returnTo ?? 'train'}`;
  location.reload();
}
