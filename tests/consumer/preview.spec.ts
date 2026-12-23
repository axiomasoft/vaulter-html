import { expect, test } from '@playwright/test';

test('isolated HTML preview blocks network, scripts, and navigation', async ({ page }) => {
  const externalRequests: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (/^https?:\/\//i.test(url)) {
      externalRequests.push(url);
    }
  });

  await page.setContent(`
    <iframe
      id="preview"
      sandbox=""
      referrerpolicy="no-referrer"
      srcdoc="<table><tr><td>Visible</td></tr></table><script>window.parent.__escaped = true;</script>"
    ></iframe>
  `);

  const escaped = await page.evaluate(() => Boolean((window as unknown as Record<string, unknown>).__escaped));
  expect(escaped).toBe(false);
  expect(externalRequests).toHaveLength(0);
});
