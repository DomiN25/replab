// E2E: Rundgang im Übungsmodus – komplett durchlaufen, jedes Ziel gefunden, jeder Ausprobier-Schritt erledigt;
// danach sind echte Daten und lokale Einstellungen exakt wie vorher, die Übungs-Datenbank ist weg, Sync wurde nie gerufen.
import { test, expect, type Page } from '@playwright/test';
import { move } from './helpers';

const PGN = `[Event "Echt"]
[Orientation "white"]

1. d4 d5 2. c4 e6 3. Nc3 *`;

async function realState(page: Page) {
  return page.evaluate(async () => {
    const ls: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      // lastActive/view ändern sich bei jedem Neuladen bzw. Seitenwechsel von selbst – nicht Teil des Vergleichs
      if (k.startsWith('replab.') && !k.startsWith('replab.tutorial') && k !== 'replab.lastActive' && k !== 'replab.view') ls[k] = localStorage.getItem(k)!;
    }
    const db = await new Promise<IDBDatabase>((r, j) => {
      const q = indexedDB.open('replab');
      q.onsuccess = () => r(q.result);
      q.onerror = () => j(q.error);
    });
    const all = (st: string) =>
      new Promise<unknown[]>((r) => {
        const q = db.transaction(st).objectStore(st).getAll();
        q.onsuccess = () => r(q.result);
      });
    const reps = (await all('repertoires')) as { name: string }[];
    const moves = (await all('moves')) as { san: string; updatedAt: number }[];
    const studies = await all('studies');
    db.close();
    const dbs = (await indexedDB.databases()).map((d) => d.name);
    return { ls, reps: reps.map((r) => r.name).sort(), moves: moves.map((m) => `${m.san}@${m.updatedAt}`).sort(), studies: studies.length, dbs };
  });
}

async function setupRealData(page: Page) {
  await page.goto('/#/settings');
  await page.getByPlaceholder('Name, z. B. Zweitwaffe 1.d4').fill('Echt Weiß');
  await page.getByRole('button', { name: 'Anlegen' }).click();
  await page.getByRole('button', { name: 'PGN direkt ins Repertoire' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.locator('textarea').fill(PGN);
  await dlg.getByRole('button', { name: 'Vorschau' }).click();
  await dlg.getByRole('button', { name: 'Importieren' }).click();
  await expect(dlg).toHaveCount(0);
  // eigene lokale Daten, die der Rundgang nicht verändern darf
  await page.evaluate(() => {
    localStorage.setItem('replab.games', '{"sources":{},"games":[],"marker":"ECHT"}');
    localStorage.setItem('replab.trainAuto', '0');
  });
  await page.reload();
  await expect(page.locator('.rep-select')).toContainText('Echt Weiß');
}

test('Rundgang: komplett durchlaufen, danach alles exakt wie vorher', async ({ page }) => {
  test.setTimeout(240_000);
  const drive: string[] = [];
  await page.route(/googleapis\.com|accounts\.google\.com/, (r) => {
    drive.push(r.request().url());
    return r.abort();
  });
  await setupRealData(page);
  const before = await realState(page);
  expect(before.reps).toEqual(['Echt Weiß']);

  // Start aus den Einstellungen (Playwright bekommt kein automatisches Angebot)
  await page.goto('/#/settings');
  await expect(page.getByTestId('tour-offer')).toHaveCount(0);
  await page.getByTestId('tour-start').click();
  const tour = page.getByTestId('tour');
  await expect(tour).toBeVisible();
  await expect(page.locator('.rep-select')).toContainText('Übungsrepertoire Weiß');

  const visited: { step: string; target: string; found: string; how: string }[] = [];
  for (let guard = 0; guard < 80; guard++) {
    const step = (await tour.getAttribute('data-step'))!;
    if (visited.some((v) => v.step === step && v.how !== 'retry')) throw new Error(`Schritt doppelt: ${step}`);
    await page.waitForTimeout(700); // Ziel suchen, ins Bild holen
    // TOUR_SHOTS=1: Bild je Schritt (Sichtprüfung von Karte und Spotlight)
    if (process.env.TOUR_SHOTS) await page.screenshot({ path: `test-results/tour-shots/${test.info().project.name}-${String(visited.length + 1).padStart(2, '0')}-${step.replace('/', '-')}.png` });
    const target = (await tour.getAttribute('data-target')) ?? '';
    const found = (await tour.getAttribute('data-found')) ?? '0';
    const kind = await tour.getAttribute('data-kind');
    let how = 'weiter';
    if (kind === 'do' && (await page.getByTestId('tour-next').count()) === 0) {
      if (step === 'train/answer') {
        // echter Zug am Brett: die erwartete Antwort steht am Trainer
        const answer = await page.locator('main.active .trainer').getAttribute('data-answer');
        await move(page, answer!);
        how = 'am Brett';
      } else {
        await page.getByTestId('tour-demo').click();
        how = 'zeig’s mir';
      }
      // erledigt → automatisch weiter
      await expect(tour).not.toHaveAttribute('data-step', step, { timeout: 10_000 });
      visited.push({ step, target, found, how });
      continue;
    }
    visited.push({ step, target, found, how });
    if (step === 'finish/done') break;
    await page.getByTestId('tour-next').click();
    await expect(tour).not.toHaveAttribute('data-step', step);
  }
  console.log(visited.map((v) => `${v.step.padEnd(22)} ${v.target.padEnd(15)} ${v.found === '1' ? 'Ziel ✓' : v.target ? 'Ziel ✗' : '      '} ${v.how}`).join('\n'));
  // jedes Ziel gefunden, keine Schritte ausgelassen (Desktop: alle außer den Handy-Schritten)
  expect(visited.filter((v) => v.target && v.found !== '1')).toEqual([]);
  expect(visited.length).toBeGreaterThanOrEqual(34);
  expect(visited[visited.length - 1].step).toBe('finish/done');

  // Fertig → zurück in die echte App
  await page.getByTestId('tour-next').click();
  await expect(tour).toHaveCount(0, { timeout: 20_000 });
  await expect(page.locator('.rep-select')).toContainText('Echt Weiß');
  await expect.poll(async () => (await realState(page)).dbs, { timeout: 10_000 }).not.toContain('replab-tutorial');
  const after = await realState(page);
  expect(after.reps).toEqual(before.reps);
  expect(after.moves).toEqual(before.moves);
  expect(after.studies).toBe(before.studies);
  expect(after.ls['replab.games']).toBe(before.ls['replab.games']);
  expect(after.ls['replab.trainAuto']).toBe('0');
  expect(after.ls['replab.rep']).toBe(before.ls['replab.rep']);
  expect(drive).toEqual([]);

  // gemerkt: fertig, alle Kapitel gesehen
  await page.goto('/#/settings');
  const box = page.getByTestId('tour-settings');
  await expect(box).toContainText('Zuletzt vollständig gesehen');
  await expect(box.locator('li', { hasText: 'Repertoire bauen' })).toContainText('gesehen');
});

test('Rundgang: einzelnes Kapitel, Abbrechen mitten drin stellt alles wieder her', async ({ page }) => {
  await setupRealData(page);
  const before = await realState(page);
  await page.goto('/#/settings');
  const box = page.getByTestId('tour-settings');
  await box.locator('li', { hasText: 'Studien' }).getByRole('button', { name: 'Ansehen' }).click();
  const tour = page.getByTestId('tour');
  await expect(tour).toHaveAttribute('data-step', 'studies/go-studies');
  // Neuladen mitten im Rundgang: gleiche Stelle, Übungsdaten bleiben
  await page.getByTestId('tour-demo').click();
  await expect(tour).toHaveAttribute('data-step', 'studies/open');
  await page.reload();
  await expect(page.getByTestId('tour')).toHaveAttribute('data-step', 'studies/open');
  await expect(page.locator('.rep-select')).toContainText('Übungsrepertoire Weiß');
  // Kapitel überspringen gibt es im einzigen Kapitel nicht; Abbrechen über ×
  await expect(page.getByTestId('tour-skip-chapter')).toHaveCount(0);
  await page.getByRole('button', { name: 'Rundgang beenden' }).click();
  await page.getByTestId('tour-exit').click();
  await expect(page.getByTestId('tour')).toHaveCount(0, { timeout: 20_000 });
  await expect(page).toHaveURL(/#\/settings/);
  await expect.poll(async () => (await realState(page)).dbs, { timeout: 10_000 }).not.toContain('replab-tutorial');
  const after = await realState(page);
  expect(after.moves).toEqual(before.moves);
  expect(after.ls).toEqual(before.ls);
});
