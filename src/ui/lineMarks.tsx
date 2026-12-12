// Markierungen „Wichtig“ (Stern) und „Weniger wichtig“ (Pfeil nach unten): umschalten (Repertoire und Training) und für die
// ganze Linie darunter anzeigen. Wichtige Linien fragt das Training öfter und zuerst ab, weniger wichtige seltener und zuletzt
// (core/marks.ts, ui/training.ts). Beide schließen sich aus. „Spannend“ gibt es nicht mehr (alte Daten bleiben unangetastet).
import { useMemo } from 'react';
import { markedLines, type LineMarks } from '../core/marks';
import { Icon } from './Icon';
import { updateMark, useApp } from './store';

/** Markierte Linien des aktiven Repertoires (Stellung + Teilbaum). */
export function useLineMarks(): LineMarks {
  const graph = useApp((s) => s.graph);
  const marks = useApp((s) => s.marks);
  return useMemo(() => markedLines(graph, marks.values()), [graph, marks]);
}

/** Kleine Plaketten: diese Stellung liegt in einer wichtigen / weniger wichtigen Linie (auch geerbt von weiter oben). */
export function LineBadges({ posKey, lm, inheritedOnly }: { posKey: string; lm: LineMarks; inheritedOnly?: boolean }) {
  const own = useApp((s) => s.marks.get(posKey));
  const imp = lm.important.has(posKey) && !(inheritedOnly && own?.critical);
  const minor = lm.minor.has(posKey) && !(inheritedOnly && own?.minor);
  if (!imp && !minor) return null;
  return (
    <span className="line-badges" data-testid="line-badges">
      {imp && (
        <span className="lb imp" title="Wichtige Linie – wird öfter abgefragt">
          <Icon name="star" /> Wichtig
        </span>
      )}
      {minor && (
        <span className="lb minor" title="Weniger wichtige Linie – wird seltener abgefragt">
          <Icon name="lower" /> Weniger wichtig
        </span>
      )}
    </span>
  );
}

/** Wichtig und weniger wichtig schließen sich aus: Einschalten des einen schaltet das andere ab. */
const setImportant = (posKey: string, on: boolean) => updateMark(posKey, on ? { critical: true, minor: false } : { critical: false });
const setMinor = (posKey: string, on: boolean) => updateMark(posKey, on ? { minor: true, critical: false } : { minor: false });

/** Kompakt oben im Repertoire: Stern = wichtig, Pfeil = weniger wichtig (gilt ab hier für die Linie darunter). */
export function MarkIcons({ posKey }: { posKey: string }) {
  const mark = useApp((s) => s.marks.get(posKey));
  return (
    <span className="mark-icons">
      <button
        className={`mark-ico ${mark?.critical ? 'on imp' : ''}`}
        aria-pressed={!!mark?.critical}
        aria-label="Wichtig"
        title={mark?.critical ? 'Wichtige Linie ab hier (antippen zum Entfernen)' : 'Als wichtig markieren – Linie ab hier und der Weg dorthin werden öfter abgefragt'}
        onClick={() => void setImportant(posKey, !mark?.critical)}
        data-testid="crit-toggle"
      >
        <Icon name="star" />
      </button>
      <button
        className={`mark-ico ${mark?.minor ? 'on minor' : ''}`}
        aria-pressed={!!mark?.minor}
        aria-label="Weniger wichtig"
        title={mark?.minor ? 'Weniger wichtige Linie ab hier (antippen zum Entfernen)' : 'Als weniger wichtig markieren – Linie ab hier wird seltener und zuletzt abgefragt'}
        onClick={() => void setMinor(posKey, !mark?.minor)}
        data-testid="minor-toggle"
      >
        <Icon name="lower" />
      </button>
    </span>
  );
}

/** Umschalter für die eigene Markierung dieser Stellung (gilt ab hier für die Linie darunter). */
export function MarkToggles({ posKey, compact }: { posKey: string; compact?: boolean }) {
  const mark = useApp((s) => s.marks.get(posKey));
  return (
    <>
      <button
        className={`btn small mark-btn ${mark?.critical ? 'on imp' : 'ghost'}`}
        aria-pressed={!!mark?.critical}
        onClick={() => void setImportant(posKey, !mark?.critical)}
        title={mark?.critical ? 'Als wichtig markiert (antippen zum Entfernen)' : 'Wichtige Linie ab hier – wird im Training öfter und zuerst abgefragt'}
        data-testid="crit-toggle"
      >
        <Icon name="star" /> {compact ? 'Wichtig' : mark?.critical ? 'Wichtig' : 'Als wichtig markieren'}
      </button>
      <button
        className={`btn small mark-btn ${mark?.minor ? 'on minor' : 'ghost'}`}
        aria-pressed={!!mark?.minor}
        onClick={() => void setMinor(posKey, !mark?.minor)}
        title={mark?.minor ? 'Als weniger wichtig markiert (antippen zum Entfernen)' : 'Weniger wichtige Linie ab hier – wird seltener und zuletzt abgefragt'}
        data-testid="minor-toggle"
      >
        <Icon name="lower" /> Weniger wichtig
      </button>
    </>
  );
}
