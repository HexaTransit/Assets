// Sending a pull request, then updating it, with the state of its checks, in a real Chrome.
// GitHub is a fake (harness.mjs): forks, branches, commits, pull requests, check runs, statuses, comments.
// node submit-pr.mjs <path of the repository> <folder for the screenshots>
import { launch } from './harness.mjs';

const repo = process.argv[2];
const out = process.argv[3];
const ok = (label, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`); if (!cond) process.exitCode = 1; };

const t = await launch(repo, { viewport: { width: 1300, height: 1000 } });
const { page, backend } = t;
const review = () => page.click('button[role=tab]:has-text("Review")');

await page.waitForSelector('.tiles');
await page.click('.tile:has-text("France")');
await page.locator('.tile', { has: page.locator('.name', { hasText: /^star$/ }) }).click();
await page.waitForSelector('table tbody tr');
await page.locator('tbody tr input[aria-label="Line name"]').first().fill('First edit');
await review();
await page.waitForSelector('button:has-text("Open the pull request")');
await page.click('button:has-text("Open the pull request")');
await page.waitForSelector('.pr-card');
ok('a pull request is opened and shown', (await page.locator('.pr-card').innerText()).includes('#100'));
ok('from a branch of the fork, on the base commit', backend.commits.length === 1 && backend.commits[0].parents[0] === 'basecommit0' && backend.pulls[0].branch.startsWith('editor/fr-star-'));
ok('the confirmation is shown once', (await page.locator('.pr-card').innerText()).includes('Pull request opened'));
ok('no check yet', (await page.locator('.pr-card').innerText()).includes('No check reported yet'));

// checks: one passes, the conformity status fails with its comment
backend.checkRuns = [{ name: 'Syntax & architecture checks', status: 'completed', conclusion: 'success', html_url: 'https://x/1' },
  { name: 'GTFS routes check', status: 'in_progress', conclusion: null, html_url: 'https://x/2' }];
backend.statuses = [{ context: 'Data ↔ app conformity', state: 'failure', description: "The app's tests fail with the PR data", target_url: 'https://x/3' }];
backend.comments = [{ body: '<!-- app-conformity -->\n### ❌ Assets ↔ app conformity\nline 111 is ignored by the app' }];
await page.click('.pr-card button:has-text("Refresh")');
await page.waitForSelector('li.check.failure');
const card = await page.locator('.pr-card').innerText();
ok('checks are listed with their state', card.includes('Syntax & architecture checks') && card.includes('passed') && card.includes('running') && card.includes('failed'));
ok('the failure is explained in the editor', card.includes('line 111 is ignored by the app') && card.includes('fix the problem here'));
await page.screenshot({ path: out + '/pr-card-failed.png' });

// fix and update the same pull request
await page.click('button[role=tab]:has-text("Lines")');
await page.locator('tbody tr input[aria-label="Line name"]').nth(1).fill('Second edit');
await review();
await page.waitForSelector('button:has-text("Update the pull request")');
ok('the send button now updates', await page.locator('.pr-card').count() === 1 && await page.locator('label:has-text("Title")').count() === 0);
await page.click('button:has-text("Update the pull request")');
await page.waitForSelector('.pr-card:has-text("was updated")');
const last = backend.patches.at(-1);
ok('the same branch is force-updated, no second pull request', last.force === true && last.branch === backend.pulls[0].branch && backend.pulls.length === 1, JSON.stringify({ force: last.force, pulls: backend.pulls.length }));
ok('the new commit is again on the base commit', backend.commits.at(-1).parents[0] === 'basecommit0');
ok('the new head is remembered', await page.evaluate(async () => (await import('/editor/src/state.js')).state.pr.headSha) === backend.commits.at(-1).sha);

// someone else pushed to the branch: refuse to erase it
backend.heads.set(backend.pulls[0].branch, 'someone-elses-commit');
await page.click('button:has-text("Update the pull request")');
await page.waitForSelector('.err');
ok('commits added by someone else are not erased', (await page.locator('.err').innerText()).includes('not made by this editor'));
backend.heads.set(backend.pulls[0].branch, backend.commits.at(-1).sha);

// the draft remembers the pull request
await page.waitForTimeout(1600);
await page.reload();
await page.waitForSelector('.banner');
ok('after a reload the banner knows the pull request', (await page.locator('.banner').innerText()).includes('already sent as pull request #100'));
await page.click('.banner button:has-text("Restore it")');
await review();
await page.waitForSelector('.pr-card');
ok('and the card is back', (await page.locator('.pr-card').innerText()).includes('#100'));

// merged: start over
backend.merged = true; backend.checkRuns = []; backend.statuses = []; backend.comments = [];
await page.click('.pr-card button:has-text("Refresh")');
await page.waitForSelector('.pr-card:has-text("was merged")');
ok('a merged pull request offers to start over', await page.locator('button:has-text("Start over")').count() === 1);
await page.screenshot({ path: out + '/pr-card-merged.png' });
await page.click('button:has-text("Start over")');
await page.waitForSelector('.tiles');
ok('start over: no draft, no banner', await page.locator('.banner').count() === 0);

const real = t.errors.filter((e) => !/frame-ancestors/.test(e));
ok('no console error', real.length === 0, JSON.stringify(real) + JSON.stringify(t.log.failed.slice(0, 3)));
await t.close();
