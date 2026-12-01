// E2E: Training – Stellungen zurückblättern (Brett nur ansehen) und Bewertung nach dem richtigen Zug (Lichess-Cloud, gemockt).
import { test, expect } from '@playwright/test';
import { makeUci } from 'chessops/util';
import { mockExplorer, move } from './helpers';
import { positionFromFen } from '../src/core/chess';

const PGN = `[Event "Train"]
[Orientation "white"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 *`;

test('Training: zurückblättern und Bewertung nach dem Zug', async ({ page }) => {
  // Bewertungen unter Playwright gezielt einschalten; Cloud antwortet mit Weiß +0,31 (erster legaler Zug als Linie)
  await page.addInitScript(() => localStorage.setItem('replab.e2eEvals', '1'));
  let cloudCalls = 0;
  await page.route('https://lichess.org/api/cloud-eval**', async (route) => {
    cloudCalls++;
    const fen = new URL(route.request().url()).searchParams.get('fen')!;
    const [from, dests] = [...positionFromFen(fen).allDests()].find(([, d]) => d.nonEmpty())!;
    const uci = makeUci({ from, to: dests.first()! });
    await route.fulfill({ json: { fen, depth: 42, pvs: [{ moves: uci, cp: 31 }] } });
  });

  await mockExplorer(page, {
    'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b': [['e7e5', 'e5', 900]],
    'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w': [],
    'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b': [['b8c6', 'Nc6', 900]],
  });
  await page.goto('/#/settings');
  await page.getByPlaceholder('Name, z. B. Zweitwaffe 1.d4').fill('Train Weiß');
  await page.getByRole('button', { name: 'Anlegen' }).click();
  const token = page.getByPlaceholder('lip_…');
  await token.fill('lip_e2e_test');
  await token.blur();
  await page.getByRole('button', { name: 'PGN direkt ins Repertoire' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.locator('textarea').fill(PGN);
  await dlg.getByRole('button', { name: 'Vorschau' }).click();
  await dlg.getByRole('button', { name: 'Importieren' }).click();
  await expect(dlg).toHaveCount(0);

  await page.locator('.nav-top').getByRole('button', { name: 'Training' }).click();
  await page.getByRole('button', { name: /neu lernen/ }).click();
  const trainer = page.locator('.trainer');
  // Auto-Weiter aus: jede Karte bleibt stehen, bis man „Weiter“ drückt (Einstellung pro Gerät)
  const sw = page.getByTestId('train-auto');
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  expect(await page.evaluate(() => localStorage.getItem('replab.trainAuto'))).toBe('0');
  const weiter = trainer.getByRole('button', { name: 'Weiter', exact: true });

  // bis zur ersten echten Abfrage mit Vorgeschichte (Lb5 nach 1.e4 e5 2.Sf3 Sc6)
  for (let guard = 0; guard < 20; guard++) {
    await expect(trainer).not.toHaveAttribute('data-phase', 'context', { timeout: 15000 });
    const kind = await trainer.getAttribute('data-step-kind');
    const answer = (await trainer.getAttribute('data-answer'))!;
    if (kind === 'ask' && answer === 'f1b5') break;
    const card = await trainer.getAttribute('data-card');
    const phase = await trainer.getAttribute('data-phase');
    if (kind === 'ask' || phase === 'ask' || kind === 'show') {
      await move(page, answer);
      await expect(weiter).toBeVisible(); // bleibt stehen
      await page.waitForTimeout(700);
      await expect(trainer).toHaveAttribute('data-card', card!);
      await weiter.click();
    }
    await expect(trainer).not.toHaveAttribute('data-card', card!, { timeout: 6000 }).catch(() => undefined);
  }
  await expect(trainer).toHaveAttribute('data-phase', 'ask');
  await expect(trainer).toHaveAttribute('data-answer', 'f1b5');

  // Zurück: Brett zeigt die Stellung davor, Ziehen ist gesperrt; ganz nach vorn wieder spielbar
  const pieces = () => page.locator('.train-board cg-board piece:not(.ghost)').evaluateAll((ps) => ps.map((p) => p.className + (p as HTMLElement).style.transform).sort().join('|'));
  await page.waitForTimeout(400); // letzte Zug-Animation abwarten
  const live = await pieces();
  await page.getByTestId('train-back').click();
  await expect(page.locator('.train-nav')).toContainText('zum Ziehen ganz nach vorn');
  await expect.poll(pieces).not.toBe(live);
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('train-fwd')).toBeDisabled();
  await expect.poll(pieces).toBe(live);

  // richtiger Zug → Bewertung aus der (gemockten) Cloud, aus Sicht von Weiß
  await move(page, 'f1b5');
  await expect(trainer).toHaveAttribute('data-phase', 'right');
  await expect(page.getByTestId('train-eval')).toContainText('Bewertung nach 3.Lb5: +0,31');
  await expect(page.getByTestId('train-eval')).toContainText('Tiefe 42 · Lichess-Cloud');
  expect(cloudCalls).toBeGreaterThan(0);
  await page.waitForTimeout(1800); // kein Auto-Weiter
  await expect(trainer).toHaveAttribute('data-phase', 'right');
  await expect(weiter).toBeVisible();
});
