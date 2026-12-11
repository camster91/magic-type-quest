import { expect, test } from '@playwright/test';

async function startPlaying(page, search = '') {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.clear();
    localStorage.setItem('bloomtype-profile', JSON.stringify({ tutorialSeen: true, seenFingerGuide: true }));
  });
  await page.goto(search);
  await page.locator('#btn-start').click();
  for (const id of ['#btn-close-finger-guide', '#btn-chapter-continue']) {
    if (await page.locator(id).isVisible().catch(() => false)) await page.locator(id).click();
  }
}

async function typeWords(page, count) {
  for (let i = 0; i < count; i++) {
    await expect.poll(() => page.evaluate(() => window.gameState.targetWord?.text || '')).not.toBe('');
    const word = await page.evaluate(() => window.gameState.targetWord.text);
    await page.keyboard.type(word);
  }
}

test('the meadow is drawn in 3D when the browser supports WebGL', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await startPlaying(page);
  await expect.poll(() => page.evaluate(() => window.bloomtypeMeadow?.is3d()), { timeout: 15_000 }).toBe(true);

  // Light sky at the top, as in the painted meadow.
  await expect.poll(() => page.evaluate(() => {
    const canvas = document.getElementById('game-canvas');
    const [r, g, b] = canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height * 0.12, 1, 1).data;
    return b > 180 && g > 150 && r > 100;
  })).toBe(true);

  await typeWords(page, 4);
  await expect.poll(() => page.evaluate(() => window.gameState.wordsCompleted)).toBe(4);
  expect(errors).toEqual([]);
});

test('?meadow=2d keeps the painted meadow', async ({ page }) => {
  await startPlaying(page, '?meadow=2d');
  await expect.poll(() => page.evaluate(() => window.gameState.targetWord?.text || '')).not.toBe('');
  expect(await page.evaluate(() => window.bloomtypeMeadow.is3d())).toBe(false);
});
