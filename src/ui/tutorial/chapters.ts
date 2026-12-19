// Inhalte des Rundgangs – hier wird geändert, wenn sich die App ändert.
// Jeder Schritt zeigt auf ein Element mit data-tour="…" (stabil, unabhängig von CSS-Klassen) und ist entweder
// „Zeigen“ (Text, dann Weiter) oder „Ausprobieren“ (done: erledigt-Bedingung; demo: „Zeig's mir“ macht es vor).
// Selbsterklärendes (Brett drehen, Suchen, Theme, Notizen, Engine-Schalter, Galaxie-Details) bleibt bewusst draußen.
// enter stellt sicher, dass der Schritt auch nach übersprungenen Schritten funktioniert (Seite, Stellung).
import type { StepLike, ChapterLike } from '../../core/tutorial';
import { START_FEN, playSan, posKeyOf } from '../../core/chess';
import { useApp, setLine, setView, playMove } from '../store';
import { startGuide, stopGuide } from '../GuideBar';

export interface TourStep extends StepLike {
  title: string;
  /** Erklärung; **fett** wird hervorgehoben */
  text: string;
  /** data-tour-Ziel; das erste sichtbare Element gewinnt. Ohne Ziel: Karte ohne Hervorhebung. */
  target?: string;
  /** vor dem Schritt: Seite/Stellung herstellen */
  enter?: () => void;
  /** Ausprobieren: Handlungsaufforderung und Bedingung, wann es erledigt ist */
  task?: string;
  done?: () => boolean;
  /** „Zeig's mir“: führt den Handgriff über die echte Oberfläche aus */
  demo?: () => void;
}

// ------------------------------------------------------------ Hilfen

const st = () => useApp.getState();
const fenNow = () => st().line[st().cursor]?.fen ?? START_FEN;
/** Stellung nach einer Zugfolge (SAN, englisch) ab der Grundstellung */
function after(...sans: string[]): { fen: string; key: string; line: { fen: string; uci?: string; san?: string }[] } {
  const line: { fen: string; uci?: string; san?: string }[] = [{ fen: START_FEN }];
  for (const s of sans) {
    const p = playSan(line[line.length - 1].fen, s)!;
    line.push({ fen: p.fen, uci: p.uci, san: p.san });
  }
  const fen = line[line.length - 1].fen;
  return { fen, key: posKeyOf(fen), line };
}
const at = (...sans: string[]) => posKeyOf(fenNow()) === after(...sans).key;
/** Zugfolge herstellen, falls nicht schon genau dort */
function goTo(...sans: string[]) {
  const a = after(...sans);
  if (posKeyOf(fenNow()) !== a.key) setLine(a.line, a.line.length - 1);
}
const visible = (el: Element | null): el is HTMLElement => {
  if (!(el instanceof HTMLElement)) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && !el.closest('[inert]') && el.checkVisibility?.({ visibilityProperty: true }) !== false;
};
/** Erstes sichtbares Element (auf der aktiven Seite oder außerhalb der Seiten-Spur) */
export function findTarget(name: string): HTMLElement | undefined {
  return [...document.querySelectorAll(`[data-tour="${name}"]`)].find(visible) as HTMLElement | undefined;
}
function click(name: string, inner?: (el: HTMLElement) => HTMLElement | null | undefined) {
  const t = findTarget(name);
  const el = t && inner ? inner(t) : t;
  el?.click();
}
/** „Festlegen“ in der Tabellenzeile dieses Zugs (Aktionsspalte – der Zug-Knopf vorn zeigt den Zug nur an) */
const commitButton = (san: string) => (t: HTMLElement) =>
  [...t.querySelectorAll('tbody tr')]
    .find((r) => r.querySelector('td')?.textContent?.trim() === san)
    ?.querySelector<HTMLElement>('td.act button:not([disabled])');

// Zähler, die ein Schritt beim Betreten merkt (z. B. Züge vor dem Schließen einer Lücke)
let movesAtEnter = 0;
let crumbsAtEnter = 0;
const crumbCount = () => document.querySelectorAll('main.active .crumbs button').length;
const trainerPhase = () => (document.querySelector('main.active .trainer') as HTMLElement | null)?.dataset.phase;

// ------------------------------------------------------------ Kapitel

export const CHAPTERS: ChapterLike<TourStep>[] = [
  {
    id: 'basics',
    title: 'Grundidee',
    steps: [
      {
        id: 'welcome',
        title: 'Willkommen bei RepLab',
        text: 'In ein paar Minuten siehst du alles Wichtige – an einem **Übungsrepertoire**. Deine eigenen Daten bleiben dabei unberührt. Jeden Schritt, jedes Kapitel und den ganzen Rundgang kannst du überspringen.',
        enter: () => setView('train'),
      },
      {
        id: 'nav',
        target: 'nav',
        title: 'Vier Bereiche',
        text: '**Heute**: trainieren. **Repertoire**: Züge festlegen und Lücken schließen. **Studien**: Material lesen und übernehmen. **Partien**: eigene Partien gegen dein Repertoire prüfen.',
      },
      {
        id: 'go-build',
        target: 'nav-build',
        title: 'Los geht’s',
        text: 'Das Herzstück ist dein Repertoire.',
        task: 'Tippe auf **Repertoire**.',
        done: () => st().view === 'build',
        demo: () => setView('build'),
      },
      {
        id: 'swipe',
        only: 'phone',
        title: 'Wischen',
        text: 'Zwischen den Bereichen kannst du auch **seitlich wischen** – auf der Seite, nicht auf der Steuerleiste.',
      },
    ],
  },
  {
    id: 'build',
    title: 'Repertoire bauen',
    steps: [
      {
        id: 'board',
        target: 'build-board',
        title: 'Ein Zug pro Stellung',
        text: 'Im Übungsrepertoire spielst du **Weiß**. Die Grundregel: In jeder Stellung, in der du am Zug bist, legst du **genau einen Zug** fest. Auf jeden Gegnerzug brauchst du eine Antwort.',
        enter: () => {
          setView('build');
          stopGuide();
          setLine([{ fen: START_FEN }], 0);
        },
      },
      {
        id: 'table',
        target: 'candidates',
        title: 'Die Zugtabelle',
        text: '**Anteil**: wie oft Spieler deiner Stärke diesen Zug wählen (im Rundgang Beispieldaten). **Eval**: Stockfish-Bewertung. Ein **Haken** zeigt deinen festgelegten Zug.',
        enter: () => {
          setView('build');
          goTo();
        },
      },
      {
        id: 'play-e4',
        target: 'build-board',
        title: 'Am Brett ziehen',
        text: '1.e4 ist hier schon dein Zug.',
        task: 'Spiel **1.e4** am Brett – oder tippe den Zug in der Tabelle an.',
        enter: () => {
          setView('build');
          goTo();
        },
        done: () => at('e4'),
        demo: () => playMove(after('e4').line[1].uci!),
      },
      {
        id: 'opp',
        target: 'candidates',
        title: 'Gegnerzüge',
        text: 'Jetzt ist der **Gegner** am Zug – jeder Zug ist ein eigener Ast. **Haken**: Du hast eine Antwort. **Lücke**: Es fehlt noch eine – und der Zug kommt oft genug vor, um sie vorzubereiten.',
        enter: () => {
          setView('build');
          goTo('e4');
        },
      },
      {
        id: 'go-c6',
        target: 'candidates',
        title: 'Eine Lücke ansehen',
        text: 'Caro-Kann (1…c6) spielt jeder zehnte Gegner – dein Repertoire hat darauf noch keine Antwort.',
        task: 'Tippe in der Tabelle auf **c6**.',
        enter: () => {
          setView('build');
          goTo('e4');
        },
        done: () => at('e4', 'c6'),
        demo: () => playMove(after('e4', 'c6').line[2].uci!),
      },
      {
        id: 'commit',
        target: 'build-board',
        title: 'Zug festlegen',
        text: 'Ein Zug am Brett in **deiner** Stellung legt ihn fest: Er gehört dann zum Repertoire und kommt ins Training. Alternativ: **Festlegen** in der Tabelle.',
        task: 'Spiel **2.d4** am Brett.',
        enter: () => {
          setView('build');
          goTo('e4', 'c6');
        },
        done: () => st().moves.has(after('e4', 'c6').key),
        demo: () => click('candidates', commitButton('d4')),
      },
      {
        id: 'explore',
        target: 'explore',
        title: 'Nur schauen',
        text: 'Willst du Linien nur ansehen, ohne etwas festzulegen, schalte **Erkunden** (Auge) ein. Beim Ausschalten geht es zurück zur Ausgangsstellung.',
        enter: () => setView('build'),
      },
      {
        id: 'nav-buttons',
        target: 'build-nav',
        title: 'Blättern',
        text: 'Mit **‹ ›** gehst du in der Zugfolge zurück und vor, die Zugleiste über dem Brett springt direkt zu einem Zug.',
        enter: () => setView('build'),
      },
      {
        id: 'swipe-board',
        only: 'phone',
        target: 'build-nav',
        title: 'Wischen auf der Leiste',
        text: 'Auf dieser Leiste blättert **Wischen** durch die Züge – nach links vor, nach rechts zurück.',
        enter: () => setView('build'),
      },
      {
        id: 'marks',
        target: 'marks',
        title: 'Wichtig markieren',
        text: 'Mit dem **Stern** markierst du eine Linie als wichtig – sie kommt im Training zuerst. Der **Pfeil** steht für „weniger wichtig“.',
        enter: () => setView('build'),
      },
      {
        id: 'tabs',
        only: 'phone',
        target: 'build-tabs',
        title: 'Überblick',
        text: 'Unter **Übersicht** siehst du dein ganzes Repertoire als Baum oder Liste. Scrollst du nach unten, bleibt die Steuerleiste oben stehen.',
        enter: () => setView('build'),
      },
    ],
  },
  {
    id: 'gaps',
    title: 'Lücken schließen',
    steps: [
      {
        id: 'badge',
        target: 'nav-build',
        title: 'Lücken zählen',
        text: 'Die Zahl am Reiter zählt deine **wichtigen Lücken**: Gegnerzüge, die oft genug vorkommen, aber noch keine Antwort haben.',
        enter: () => {
          setView('build');
          stopGuide();
        },
      },
      {
        id: 'start-tour',
        target: 'guide-start',
        title: 'Die Lückentour',
        text: 'Statt selbst zu suchen, führt dich die Tour von Lücke zu Lücke – die häufigsten zuerst.',
        task: 'Starte die **Lückentour**.',
        enter: () => setView('build'),
        done: () => st().guide.active,
        demo: () => startGuide(),
      },
      {
        id: 'guidebar',
        target: 'guide',
        title: 'Wo es fehlt',
        text: 'Hier steht, welche Lücke gerade dran ist und wie oft sie vorkommt. Das Brett steht schon in der richtigen Stellung.',
        enter: () => {
          setView('build');
          if (!st().guide.active) startGuide();
        },
      },
      {
        id: 'close-gap',
        target: 'candidates',
        title: 'Lücke schließen',
        text: 'Wähl einen Zug: Häufig gespielt und gut bewertet ist meist eine sichere Wahl.',
        task: 'Leg einen Zug fest – am Brett oder mit **Festlegen** in der Tabelle.',
        enter: () => {
          setView('build');
          if (!st().guide.active) startGuide();
          movesAtEnter = st().moves.size;
        },
        done: () => st().moves.size > movesAtEnter,
        demo: () => click('candidates', (t) => t.querySelector<HTMLElement>('td.act button:not([disabled])')),
      },
      {
        id: 'next-gap',
        target: 'guide',
        title: 'Weiter zur nächsten',
        text: 'Nach dem Festlegen springt die Tour zur nächsten Lücke. So arbeitest du dein Repertoire Stück für Stück ab – **Beenden** stoppt sie jederzeit.',
        enter: () => setView('build'),
      },
      {
        id: 'gap-list',
        target: 'to-gaps',
        title: 'Alle Lücken',
        text: 'Die **Lückenliste** zeigt alle offenen Stellen auf einen Blick, sortiert nach Wichtigkeit.',
        enter: () => setView('build'),
      },
    ],
  },
  {
    id: 'train',
    title: 'Trainieren',
    steps: [
      {
        id: 'go-today',
        target: 'nav-train',
        title: 'Heute',
        text: 'Was du festlegst, lernst du hier – mit verteilter Wiederholung: Gekonntes kommt seltener, Wackliges öfter.',
        task: 'Tippe auf **Heute**.',
        enter: () => stopGuide(),
        done: () => st().view === 'train',
        demo: () => setView('train'),
      },
      {
        id: 'budget',
        target: 'budget',
        title: 'Tagespensum',
        text: 'Jeden Tag ein machbares **Pensum**: zuerst das Fällige, dann Neues – die wichtigsten Stellungen zuerst.',
        enter: () => setView('train'),
      },
      {
        id: 'start-new',
        target: 'learn-new',
        title: 'Neues lernen',
        text: 'Neue Stellungen lernst du, sobald im Pensum Platz ist.',
        task: 'Tippe auf **neu lernen**.',
        enter: () => setView('train'),
        done: () => !!st().inSession,
        demo: () => click('learn-new'),
      },
      {
        id: 'answer',
        target: 'train-board',
        title: 'Dein Zug',
        text: 'Die letzten Züge werden **vorgespielt**, dann bist du dran. Bei neuen Stellungen zeigt ein Pfeil den Zug.',
        task: 'Spiel deinen Zug am Brett.',
        done: () => ['right', 'wrong', 'fixed'].includes(trainerPhase() ?? ''),
      },
      {
        id: 'feedback',
        target: 'train-board',
        title: 'Und bei Fehlern?',
        text: 'Ein falscher Zug? Dann zeigt RepLab den richtigen, du spielst ihn nach, und die Stellung kommt später noch einmal. **Bewerten musst du nichts** – das rechnet RepLab selbst aus.',
      },
      {
        id: 'pause',
        target: 'train-pause',
        title: 'Unterbrechen',
        text: 'Mit **Pause** hörst du jederzeit auf. Auf „Heute“ steht dann **Angefangene Sitzung** – dort geht es später an derselben Stelle weiter.',
        task: 'Tippe auf **Pause**.',
        done: () => !st().inSession,
        demo: () => click('train-pause'),
      },
    ],
  },
  {
    id: 'studies',
    title: 'Studien',
    steps: [
      {
        id: 'go-studies',
        target: 'nav-studies',
        title: 'Studien',
        text: 'Lichess-Studien oder PGN-Dateien liest du hier, schneidest sie zu und übernimmst sie ins Repertoire.',
        task: 'Tippe auf **Studien**.',
        enter: () => useApp.setState({ studyId: undefined }),
        done: () => st().view === 'studies',
        demo: () => setView('studies'),
      },
      {
        id: 'open',
        target: 'study-card',
        title: 'Eine Studie öffnen',
        text: 'Hier liegt eine Beispielstudie mit Antworten auf zwei Lücken aus dem Übungsrepertoire.',
        task: 'Öffne die **Beispielstudie**.',
        enter: () => setView('studies'),
        done: () => !!st().studyId,
        demo: () => click('study-card'),
      },
      {
        id: 'modes',
        target: 'study-mode',
        title: 'Lesen oder Lernen',
        text: '**Lernen**: RepLab führt dich Linie für Linie durch und fragt zwischendurch ab. **Lesen**: frei durchklicken und Kommentare lesen.',
        enter: () => setView('studies'),
      },
      {
        id: 'read',
        target: 'study-mode',
        title: 'Frei lesen',
        text: 'Zum Durchstöbern ist Lesen am bequemsten.',
        task: 'Wechsle zu **Lesen**.',
        enter: () => setView('studies'),
        done: () => /Lesen/.test(findTarget('study-mode')?.querySelector('[aria-pressed="true"]')?.textContent ?? ''),
        demo: () => click('study-mode', (t) => [...t.querySelectorAll<HTMLElement>('button')].find((b) => /Lesen/.test(b.textContent ?? ''))),
      },
      {
        id: 'follow',
        target: 'study-controls',
        title: 'Der Studie folgen',
        text: 'Unter dem Brett stehen die Züge, die die Studie hier kennt – der erste ist die Hauptlinie.',
        task: 'Tippe auf einen **Zug** in der Leiste.',
        enter: () => {
          setView('studies');
          crumbsAtEnter = crumbCount();
        },
        done: () => crumbCount() > crumbsAtEnter,
        demo: () => click('study-controls', (t) => t.querySelector<HTMLElement>('.var-chip')),
      },
      {
        id: 'branch',
        target: 'branch-acts',
        title: 'Zuschneiden',
        text: '**Stern**: Dieser Ast ist wichtig – er wird zuerst gelernt. **Schere**: Ast nicht übernehmen. Das Original bleibt unverändert.',
        enter: () => setView('studies'),
      },
      {
        id: 'adopt',
        target: 'study-add',
        title: 'Übernehmen',
        text: 'Mit **+** übernimmst du die Studie ins Repertoire – ganz oder nur Teile. Vorher siehst du, was neu dazukommt und was ersetzt würde.',
        enter: () => setView('studies'),
      },
      {
        id: 'add-own',
        target: 'study-new',
        title: 'Eigene Studien',
        text: 'Eigene Studien fügst du per **Lichess-Link** oder **PGN** hinzu.',
        enter: () => {
          useApp.setState({ studyId: undefined });
          setView('studies');
        },
      },
    ],
  },
  {
    id: 'games',
    title: 'Partien',
    steps: [
      {
        id: 'go-games',
        target: 'nav-games',
        title: 'Deine Partien',
        text: 'RepLab lädt deine Partien von Lichess und Chess.com und prüft sie gegen dein Repertoire.',
        task: 'Tippe auf **Partien**.',
        done: () => st().view === 'games',
        demo: () => setView('games'),
      },
      {
        id: 'list',
        target: 'games-list',
        title: 'Gegen dein Repertoire geprüft',
        text: 'Bei jeder Partie steht, wo sie dein Repertoire verlassen hat: **du** bist abgewichen, der Gegner spielte etwas **Neues** oder er traf eine **Lücke**. Antippen öffnet die Partie am Brett. Standest du danach schlechter, landet sie oben unter **Zu prüfen**. Hier siehst du zwei Beispielpartien.',
        enter: () => setView('games'),
      },
      {
        id: 'sources',
        target: 'games-tools',
        title: 'Konten',
        text: 'Trägst du einmal deinen **Lichess- oder Chess.com-Namen** ein, lädt RepLab neue Partien beim Start von selbst.',
        enter: () => setView('games'),
      },
    ],
  },
  {
    id: 'finish',
    title: 'Abschluss',
    steps: [
      {
        id: 'settings',
        target: 'settings',
        title: 'Einstellungen',
        text: 'Wichtig für den Start: Ein kostenloser **Lichess-Token** schaltet die Datenbank-Zahlen frei. Außerdem: Tagespensum, Sync mit Google Drive, Sicherung – und dieser Rundgang zum Wiederholen.',
        enter: () => setView('train'),
      },
      {
        id: 'done',
        title: 'Geschafft',
        text: 'Das war alles Wichtige. Das Übungsrepertoire wird gleich entfernt – deine eigenen Daten sind genau wie vorher.',
      },
    ],
  },
];
