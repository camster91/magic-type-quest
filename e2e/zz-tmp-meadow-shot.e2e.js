// TEMPORARY: prints small pictures of the 3D meadow into the CI log for review.
import { expect, test } from '@playwright/test';

async function shot(page, label) {
  const data = await page.evaluate(() => {
    const src = document.getElementById('game-canvas');
    const c = document.createElement('canvas');
    c.width = 480;
    c.height = Math.round((src.height / src.width) * 480);
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.75);
  });
  console.log(`MEADOWSHOT ${label} ${data}`);
}

for (const size of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`meadow pictures ${size.width}x${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.addInitScript(() => {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      localStorage.clear();
      localStorage.setItem('bloomtype-profile', JSON.stringify({ tutorialSeen: true, seenFingerGuide: true }));
    });
    await page.goto('');
    await page.locator('#btn-start').click();
    for (const id of ['#btn-close-finger-guide', '#btn-chapter-continue']) {
      if (await page.locator(id).isVisible().catch(() => false)) await page.locator(id).click();
    }
    await expect.poll(() => page.evaluate(() => window.bloomtypeMeadow?.is3d()), { timeout: 15_000 }).toBe(true);
    await page.waitForTimeout(1500);
    await shot(page, `${size.width}-start`);
    for (let i = 0; i < 7; i++) {
      await expect.poll(() => page.evaluate(() => window.gameState.targetWord?.text || '')).not.toBe('');
      const word = await page.evaluate(() => window.gameState.targetWord.text);
      await page.keyboard.type(word);
    }
    await page.waitForTimeout(2000);
    await shot(page, `${size.width}-7words`);
  });
}
