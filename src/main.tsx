// Zuerst: Übungsmodus des Rundgangs bzw. Aufräumen danach (liest/schreibt localStorage vor allen anderen Modulen)
import './ui/tutorial/boot';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/sora/latin-600.css';
import '@fontsource/sora/latin-700.css';
import '@fontsource/sora/latin-800.css';
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.cburnett.css';
import './styles/app.css';
import { App } from './ui/App';
import { init } from './ui/store';
import { initSync } from './ui/sync';
import { registerSW } from 'virtual:pwa-register';
import { initTheme } from './ui/theme';
import { isTutorialRun } from './data/tutorialMode';
import { cleanupTutorialDb, prepareTutorialDb } from './ui/tutorial/sandbox';

initTheme(); // vor dem ersten Rendern, sonst blitzt das falsche Schema auf

// KI-/Test-Brücke window.__replab (Zustand, Fehler, Layout-Prüfung) – nur in der Entwicklung, nie im Live-Build
// Messungen am Produktions-Build: VITE_AGENT=1 npm run build -- --outDir dist-agent (nie für den Live-Build)
if (import.meta.env.DEV || import.meta.env.VITE_AGENT === '1') void import('./ui/debugBridge').then((m) => m.installDebugBridge());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Übungsmodus: erst Übungsdaten anlegen, Sync bleibt aus (sonst landete das Übungsrepertoire in Google Drive).
// Normal: Übungs-Datenbank eines früheren Rundgangs aufräumen.
if (isTutorialRun()) void prepareTutorialDb().then(init);
else {
  void cleanupTutorialDb();
  void init().then(initSync);
}

// Service Worker (Offline-Training). Nur in sicheren Kontexten (https/localhost) verfügbar.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  registerSW({ immediate: true });
}
