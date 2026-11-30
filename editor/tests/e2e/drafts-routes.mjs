// Drafts kept in the browser and links to a network / tab / line, in a real Chrome.
// node drafts-routes.mjs <path of the repository> <folder for the screenshots>
import { launch } from './harness.mjs';

const repo = process.argv[2];
const out = process.argv[3];
const ok = (label, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`); if (!cond) process.exitCode = 1; };

// ---- Drafts ----
{
  const t = await launch(repo, { viewport: { width: 1300, height: 900 } });
  const { page } = t;
  const changes = () => page.evaluate(async () => (await import('/editor/src/state.js')).computeChanges().map((c) => c.path.split('/').pop()));
  const stored = () => page.evaluate(() => new Promise((resolve) => {
    const r = indexedDB.open('assets-editor', 1);
    r.onsuccess = () => { const q = r.result.transaction('drafts').objectStore('drafts').getAll(); q.onsuccess = () => resolve(q.result.length); };
    r.onerror = () => resolve(-1);
  }));
  await page.waitForSelector('.tiles');
  ok('no draft banner on a fresh start', await page.locator('.banner').count() === 0);
  await page.click('.tile:has-text("France")');
  await page.locator('.tile', { has: page.locator('.name', { hasText: /^star$/ }) }).click(); // not "eurostar"
  await page.waitForSelector('table tbody tr');
  const name = page.locator('tbody tr input[aria-label="Line name"]').first();
  await name.fill('Renamed by the test');
  await page.waitForTimeout(1800);
  ok('an edit is saved in the browser', await stored() === 1);

  await page.reload();
  await page.waitForSelector('.banner');
  ok('after a reload the saved work is offered back', (await page.locator('.banner').innerText()).includes('Unsent work was saved in this browser'));
  await page.screenshot({ path: out + '/draft-banner.png' });
  await page.click('.banner button:has-text("Restore it")');
  await page.waitForSelector('table tbody tr');
  ok('restore: the edit is back and in the pull request', (await changes()).includes('lines_picto.csv'));
  ok('restore: the network is open again', (await page.locator('.context').innerText()).includes('fr-star'));
  ok('restore: the name is shown', await page.locator('tbody tr input[aria-label="Line name"]').first().inputValue() === 'Renamed by the test');

  await page.reload();
  await page.waitForSelector('.banner');
  await page.click('.banner button:has-text("Discard")');
  ok('discard removes the draft', await stored() === 0 && await page.locator('.banner').count() === 0);
  await page.reload();
  await page.waitForSelector('.tiles');
  ok('and nothing is offered afterwards', await page.locator('.banner').count() === 0);
  const real = t.errors.filter((e) => !/frame-ancestors/.test(e));
  ok('no console error', real.length === 0, JSON.stringify(real) + ' ' + JSON.stringify(t.log.failed.slice(0, 4)));
  await t.close();
}

// ---- Links ----
{
  const t = await launch(repo, { viewport: { width: 1300, height: 900 } });
  const { page } = t;
  const ID = 'IDFM:C01742';
  await page.goto(page.url().split('#')[0] + `#/fr-idf/shapes/${encodeURIComponent(ID)}`);
  await page.reload();
  await page.waitForSelector('.line-editor .le-head h3');
  ok('a link opens the line in the Shapes tab', (await page.locator('.le-head h3').innerText()).includes('RER A'));
  ok('the Shapes tab is the active one', await page.locator('nav.tabs button[aria-selected=true]').innerText().then((t) => t.includes('Shapes')));
  await page.click('button[role=tab]:has-text("Rules")');
  ok('the address follows the tab', (await page.evaluate(() => location.hash)) === '#/fr-idf/rules');
  await page.click('button[role=tab]:has-text("Shapes")');
  await page.click('tbody tr:has(button:has-text("IDFM:C01743")) button[aria-label="Edit the path"]');
  ok('and the line', (await page.evaluate(() => location.hash)) === '#/fr-idf/shapes/IDFM%3AC01743');

  await page.goto(page.url().split('#')[0] + '#/fr-star/lines');
  await page.reload();
  await page.waitForSelector('table tbody tr');
  ok('a link opens the lines of a network', (await page.locator('.context').innerText()).includes('fr-star'));
  await page.click('button:has-text("Close")');
  ok('closing the network clears the address', (await page.evaluate(() => location.hash)) === '');
  await page.goto(page.url().split('#')[0] + '#/zz-nothing');
  await page.reload();
  await page.waitForSelector('.tiles');
  ok('a link to an unknown network falls back to Browse', true);
  const real = t.errors.filter((e) => !/frame-ancestors/.test(e));
  ok('no console error', real.length === 0, JSON.stringify(real) + ' ' + JSON.stringify(t.log.failed.slice(0, 4)));
  await t.close();
}
