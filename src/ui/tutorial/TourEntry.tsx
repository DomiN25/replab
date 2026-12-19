// Einstiege in den Rundgang: einmaliges Angebot beim ersten Start und der Bereich in den Einstellungen
// (ganzer Rundgang oder einzelne Kapitel, mit Stand je Kapitel).
import { useState } from 'react';
import { shouldOffer, planTour } from '../../core/tutorial';
import { isTutorialRun } from '../../data/tutorialMode';
import { Modal } from '../Modal';
import { useApp, type View } from '../store';
import { CHAPTERS } from './chapters';
import { deviceNow } from './tour';
import { readRecord, startTutorial, writeRecord } from './sandbox';

/** Automatisierte Läufe (Playwright, Agenten-Audits) bekommen das Angebot nie. */
const automated = () => typeof navigator !== 'undefined' && navigator.webdriver === true;

const STEP_COUNT = () => planTour(CHAPTERS, deviceNow()).reduce((a, c) => a + c.steps.length, 0);

export function TourOffer() {
  const loaded = useApp((s) => s.loaded);
  const inSession = useApp((s) => !!s.inSession);
  const [open, setOpen] = useState(() => !isTutorialRun() && shouldOffer(readRecord(), automated()));
  if (!open || !loaded || inSession) return null;
  const later = () => {
    const r = readRecord();
    writeRecord({ ...r, offered: r.offered ?? Date.now() });
    setOpen(false);
  };
  return (
    <Modal
      title="Kurzer Rundgang?"
      onClose={later}
      actions={[
        { label: 'Rundgang starten', kind: 'primary', onClick: () => startTutorial() },
        { label: 'Später', kind: 'ghost', onClick: later },
      ]}
    >
      <div className="tour-offer" data-testid="tour-offer">
        <p>
          In etwa fünf Minuten zeigt dir RepLab alles Wichtige: Repertoire bauen, Lücken schließen, trainieren, Studien und Partien – du probierst es
          direkt selbst aus.
        </p>
        <p className="hint">
          Der Rundgang nutzt ein <b>Übungsrepertoire</b>, deine eigenen Daten bleiben unberührt. Jeden Schritt kannst du überspringen; wiederholen
          geht jederzeit in den Einstellungen.
        </p>
      </div>
    </Modal>
  );
}

export function TourSettings() {
  const [rec] = useState(readRecord);
  const view = useApp((s) => s.view);
  const device = deviceNow();
  const chapters = planTour(CHAPTERS, device);
  const running = isTutorialRun();
  const returnTo: View = view === 'settings' ? 'settings' : 'train';
  return (
    <section className="card tour-settings" data-testid="tour-settings">
      <h2>Rundgang</h2>
      <p className="hint">
        Zeigt alle Funktionen an einem Übungsrepertoire ({STEP_COUNT()} kurze Schritte) – deine Daten bleiben unberührt.
        {rec.finished ? ` Zuletzt vollständig gesehen am ${new Date(rec.finished).toLocaleDateString('de-DE')}.` : ''}
      </p>
      <div className="row-actions">
        <button className="btn primary" disabled={running} onClick={() => startTutorial({ returnTo })} data-testid="tour-start">
          {running ? 'Rundgang läuft' : 'Rundgang starten'}
        </button>
      </div>
      <ul className="tour-chapters">
        {chapters.map((c) => (
          <li key={c.id}>
            <span>
              <b>{c.title}</b>
              <small>
                {' '}
                · {c.steps.length} {c.steps.length === 1 ? 'Schritt' : 'Schritte'}
                {rec.chapters[c.id] === 'done' ? ' · gesehen' : rec.chapters[c.id] === 'skipped' ? ' · übersprungen' : ''}
              </small>
            </span>
            <button className="btn small ghost" disabled={running} onClick={() => startTutorial({ only: [c.id], returnTo })}>
              Ansehen
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
