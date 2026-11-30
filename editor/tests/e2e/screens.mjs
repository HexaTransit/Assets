// Screenshots of the Shapes tab (overview and map editor) in light and dark themes, for a visual check.
// node screens.mjs <path of the repository> <folder for the screenshots>
import { launch } from './harness.mjs';

const repo = process.argv[2];
const out = process.argv[3];

for (const scheme of ['light', 'dark']) {
  const t = await launch(repo, { viewport: { width: 1440, height: 900 }, colorScheme: scheme });
  const { page } = t;
  await page.waitForSelector('.tiles');
  await page.click('.tile:has-text("France")');
  await page.click('.tile:has-text("idf")');
  await page.click('button[role=tab]:has-text("Shapes")');
  await page.waitForSelector('table tbody tr');
  await page.screenshot({ path: `${out}/shapes-${scheme}-0-list.png` });

  await page.click('tbody tr:has(button:has-text("IDFM:C01742")) button[aria-label="Edit the path"]');
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/shapes-${scheme}-1-overview.png` });

  await page.click('.seg-switch button:has-text("Edit points on a map")');
  await page.waitForSelector('.vtx');
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${out}/shapes-${scheme}-2-map.png` });
  console.log(scheme, 'errors:', JSON.stringify(t.errors.filter((e) => !/frame-ancestors/.test(e))));
  await t.close();
}
