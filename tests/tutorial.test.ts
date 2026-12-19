import { describe, it, expect } from 'vitest';
import {
  backupOf,
  current,
  cursorOf,
  emptyRecord,
  isUserKey,
  markChapter,
  markOf,
  parseRecord,
  planTour,
  restoreOps,
  shouldOffer,
  skipChapter,
  tourNext,
  tourPrev,
  tourProgress,
  tourStart,
  type ChapterLike,
} from '../src/core/tutorial';

const CHAPTERS: ChapterLike[] = [
  { id: 'a', title: 'A', steps: [{ id: 'a1' }, { id: 'a2', only: 'phone' }, { id: 'a3' }] },
  { id: 'b', title: 'B', steps: [{ id: 'b1', only: 'desktop' }] },
  { id: 'c', title: 'C', steps: [{ id: 'c1' }, { id: 'c2' }] },
];

describe('Rundgang: Plan', () => {
  it('filtert Schritte nach Gerät und lässt leere Kapitel weg', () => {
    const phone = planTour(CHAPTERS, 'phone');
    expect(phone.map((c) => c.id)).toEqual(['a', 'c']);
    expect(phone[0].steps.map((s) => s.id)).toEqual(['a1', 'a2', 'a3']);
    const desk = planTour(CHAPTERS, 'desktop');
    expect(desk.map((c) => c.id)).toEqual(['a', 'b', 'c']);
    expect(desk[0].steps.map((s) => s.id)).toEqual(['a1', 'a3']);
  });

  it('einzelne Kapitel auswählen', () => {
    expect(planTour(CHAPTERS, 'phone', ['c']).map((c) => c.id)).toEqual(['c']);
    expect(planTour(CHAPTERS, 'phone', ['b'])).toEqual([]); // nur Desktop-Schritte → am Handy leer
    expect(tourStart(planTour(CHAPTERS, 'phone', ['b'])).done).toBe(true);
  });
});

describe('Rundgang: Ablauf', () => {
  const plan = planTour(CHAPTERS, 'desktop'); // a1 a3 | b1 | c1 c2

  it('weiter über Kapitelgrenzen bis zum Ende', () => {
    const ids: string[] = [];
    let cur = tourStart(plan);
    while (!cur.done) {
      ids.push(current(plan, cur)!.step.id);
      cur = tourNext(plan, cur);
    }
    expect(ids).toEqual(['a1', 'a3', 'b1', 'c1', 'c2']);
    expect(current(plan, cur)).toBeUndefined();
    expect(tourNext(plan, cur)).toEqual(cur); // fertig bleibt fertig
  });

  it('zurück, auch über die Kapitelgrenze; am Anfang bleibt es stehen', () => {
    let cur = { c: 2, s: 0, done: false };
    cur = tourPrev(plan, cur);
    expect(current(plan, cur)!.step.id).toBe('b1');
    cur = tourPrev(plan, cur);
    expect(current(plan, cur)!.step.id).toBe('a3');
    expect(tourPrev(plan, tourStart(plan))).toEqual(tourStart(plan));
  });

  it('Kapitel überspringen springt an den Anfang des nächsten, im letzten Kapitel ans Ende', () => {
    expect(current(plan, skipChapter(plan, { c: 0, s: 1, done: false }))!.step.id).toBe('b1');
    expect(skipChapter(plan, { c: 2, s: 0, done: false }).done).toBe(true);
  });

  it('Fortschritt zählt über alle Kapitel', () => {
    const p = tourProgress(plan, { c: 2, s: 1, done: false });
    expect(p).toMatchObject({ chapterNo: 3, chapterCount: 3, stepNo: 2, stepCount: 2, doneSteps: 4, totalSteps: 5 });
    expect(tourProgress(plan, { c: 2, s: 1, done: true }).doneSteps).toBe(5);
  });

  it('gemerkte Position über IDs – geänderte Inhalte führen an einen sicheren Anfang', () => {
    const cur = { c: 2, s: 1, done: false };
    const mark = markOf(plan, cur)!;
    expect(mark).toEqual({ chapterId: 'c', stepId: 'c2' });
    expect(cursorOf(plan, mark)).toEqual(cur);
    expect(cursorOf(plan, { chapterId: 'c', stepId: 'weg' })).toEqual({ c: 2, s: 0, done: false });
    expect(cursorOf(plan, { chapterId: 'weg', stepId: 'x' })).toEqual(tourStart(plan));
    expect(cursorOf(plan, undefined)).toEqual(tourStart(plan));
  });
});

describe('Rundgang: Gemerktes', () => {
  it('wird nur einmal und nie in automatisierten Läufen angeboten', () => {
    expect(shouldOffer(emptyRecord(), false)).toBe(true);
    expect(shouldOffer(emptyRecord(), true)).toBe(false);
    expect(shouldOffer({ ...emptyRecord(), offered: 1 }, false)).toBe(false);
  });

  it('liest kaputte oder fehlende Daten als leer', () => {
    expect(parseRecord(null)).toEqual(emptyRecord());
    expect(parseRecord('{kaputt')).toEqual(emptyRecord());
    expect(parseRecord('{"offered":5,"chapters":{"a":"done"}}')).toEqual({ v: 1, offered: 5, finished: undefined, chapters: { a: 'done' } });
  });

  it('„gesehen“ wird nicht zu „übersprungen“', () => {
    let r = markChapter(emptyRecord(), 'a', 'done');
    r = markChapter(r, 'a', 'skipped');
    expect(r.chapters.a).toBe('done');
    expect(markChapter(r, 'b', 'skipped').chapters.b).toBe('skipped');
  });
});

describe('Rundgang: lokale Einstellungen sichern und wiederherstellen', () => {
  it('sichert nur RepLab-Nutzerschlüssel (keine Geräte-Vorlieben, nichts vom Rundgang, nichts Fremdes)', () => {
    expect(isUserKey('replab.games')).toBe(true);
    expect(isUserKey('replab.theme')).toBe(false);
    expect(isUserKey('replab.tutorial')).toBe(false);
    expect(isUserKey('replab.tutorial.backup')).toBe(false);
    expect(isUserKey('andere.app')).toBe(false);
    const store = { 'replab.games': 'G', 'replab.rep': 'R', 'replab.theme': 'dark', 'replab.tutorial': '{}', 'fremd': 'x' };
    expect(backupOf(store)).toEqual({ 'replab.games': 'G', 'replab.rep': 'R' });
  });

  it('Wiederherstellen: Rundgang-Schlüssel weg, alte Werte zurück, Vorlieben und Fremdes bleiben', () => {
    const backup = { 'replab.games': 'G', 'replab.rep': 'R' };
    const during = { 'replab.games': 'DEMO', 'replab.session': 'S', 'replab.theme': 'light', 'replab.tutorial': '{}', 'fremd': 'y' };
    const ops = restoreOps(during, backup);
    expect(ops.remove).toEqual(['replab.session']);
    expect(ops.set).toEqual({ 'replab.games': 'G', 'replab.rep': 'R' });
    // angewendet ergibt das genau die Sicherung (plus unberührte Schlüssel)
    const after: Record<string, string> = { ...during };
    ops.remove.forEach((k) => delete after[k]);
    Object.assign(after, ops.set);
    expect(backupOf(after)).toEqual(backup);
    expect(after['replab.theme']).toBe('light');
    expect(after.fremd).toBe('y');
  });
});

describe('Rundgang: Übungsdaten', async () => {
  const { DEMO_REP_PGN, DEMO_STUDY_PGN, demoExplorer, demoGames } = await import('../src/ui/tutorial/demoData');
  const { planImport, buildStudyTree } = await import('../src/core/pgn');
  const { START_FEN, playSan, posKeyOf } = await import('../src/core/chess');

  it('Repertoire importiert ohne Konflikte, nur eigene (weiße) Züge', () => {
    const plan = planImport(DEMO_REP_PGN, 'white', new Map());
    expect(plan.stats.conflicts).toBe(0);
    expect(plan.stats.newEntries).toBeGreaterThanOrEqual(7);
  });

  it('Datenbank-Zahlen: jeder Zug legal, Schlüssel = echter posKey, Anteile absteigend', () => {
    const data = demoExplorer('lichess|classical,rapid|1800,2000', 0);
    expect(data.length).toBeGreaterThan(10);
    const keys = new Set(data.map((d) => d.posKey));
    expect(keys.size).toBe(data.length); // keine Stellung doppelt
    expect(keys.has(posKeyOf(START_FEN))).toBe(true);
    for (const d of data) {
      expect(d.key).toBe(`${d.posKey}|lichess|classical,rapid|1800,2000`);
      const totals = d.moves.map((m) => m.white + m.draws + m.black);
      expect([...totals].sort((a, b) => b - a)).toEqual(totals);
    }
  });

  it('Studie hat zwei Kapitel mit Kommentaren, Beispielpartien sind legal', () => {
    const tree = buildStudyTree(DEMO_STUDY_PGN);
    expect(tree.chapters.length).toBe(2);
    for (const g of demoGames(0)) {
      let fen = START_FEN;
      for (const san of g.m.split(' ')) {
        const p = playSan(fen, san);
        expect(p, `${g.id}: ${san}`).toBeDefined();
        fen = p!.fen;
      }
    }
  });
});
