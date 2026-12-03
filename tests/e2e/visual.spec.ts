import { test, expect, type Page } from '@playwright/test';

/**
 * The dashboard as pixels, in both themes.
 *
 * The reason this exists is in the git history: five hand-rolled switches in three sizes, two with a hard-coded
 * `#f0643b` and one animating `left`, and nothing noticed for releases. Every guard we had read source code, and a
 * control can be correct in source and wrong on screen.
 *
 * Three decisions make this a test rather than a source of noise:
 *
 * - **The clock is fixed.** The keys page renders `Last used 5 min ago`, which would change the pixels every morning
 *   and turn a baseline into a chore. `page.clock.install` pins `Date.now()` inside the page.
 * - **The gateway is stubbed with fixed dates**, for the same reason.
 * - **Animations are off and the skeleton must be gone** before the shot, so a slow machine does not photograph a
 *   half-loaded page.
 *
 * Baselines are per-platform (`-linux` in the filename) because font rasterisation differs, and the e2e job runs on
 * `ubuntu-latest` — the same platform they were recorded on.
 *
 * A baseline is a claim about how the dashboard is *supposed* to look. When it fails, the first question is whether
 * the change was intended — and regenerating it is `--update-snapshots`, which is a commit, not a reflex.
 */

const FIXED_NOW = new Date('2026-11-17T10:00:00.000Z');

const connection = {
  id: 'openai-main',
  providerId: 'openai',
  name: 'Main account',
  endpoint: 'https://api.openai.com/v1',
  priority: 1,
  proxyPool: 'none',
  enabled: true,
  hasCredential: true,
  credentialType: 'oauth',
  credentialState: 'expiring',
  credentialExpiresAt: '2026-11-17T10:10:00.000Z',
  modelPolicy: 'all',
  modelIds: ['gpt-4o-mini'],
  customModelIds: [],
  resilience: { maxRetries: 1, requestsPerMinute: 60, timeoutMs: 30_000, hedgeAfterMs: 0 },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const apiKey = {
  id: 'key_fixture1',
  name: 'Laptop CLI',
  prefix: 'ohk_fixture',
  enabled: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  lastUsedAt: '2026-11-17T09:00:00.000Z',
  requests: 128,
  rpm: 60,
  expiresAt: '2027-01-01T00:00:00.000Z',
};

async function prepare(page: Page, theme: 'dark' | 'light') {
  await page.clock.install({ time: FIXED_NOW });
  await page.addInitScript((value) => window.localStorage.setItem('omnihilbras-theme', value), theme);

  await page.route('**/v1/**', (route) => route.fulfill({
    json: { object: 'list', data: [], models: [], connections: [], keys: [], requireApiKey: false, failureThreshold: 3, strategies: {}, usage: [] },
  }));
  await page.route('**/v1/connections*', (route) => route.fulfill({ json: { object: 'list', data: [connection], build: { version: '3.64.0' } } }));
  await page.route('**/v1/keys', (route) => route.fulfill({ json: { object: 'list', keys: [apiKey], requireApiKey: true } }));
  // The shell's liveness badge polls `/`; a refused probe renders "Gateway offline" and is not the page's state.
  for (const origin of ['**://127.0.0.1:20138/', '**://localhost:20138/']) {
    await page.route(origin, (route) => route.fulfill({ json: { service: 'omnihilbras-gateway', build: { version: '3.64.0' } } }));
  }
  await page.route('**/health', (route) => route.fulfill({ json: { status: 'ok', providers: [], build: { version: '3.64.0', startedAt: '2026-11-17T09:00:00.000Z' } } }));
  // **Open, not closed.** `fulfill` with an empty SSE body ends the response immediately; EventSource treats
  // that as an error, reconnects about three seconds later and reports the feed down again, so a toast can
  // arrive between the dismissal below and the screenshot. Measured: with the closing stub the dark baseline
  // caught a toast (1,996 differing pixels) while the light one did not. A healthy gateway's stream emits
  // nothing and stays open; a stub cannot stream, but it can leave the request pending, which is the closest
  // honest simulation and removes the race rather than photographing one of its outcomes.
  await page.route('**/v1/logs/stream*', () => new Promise<void>(() => undefined));
}

/**
 * All three pages are deterministic now.
 *
 * `providers` and `settings` were `fixme` with a measured 1,845 / 541 differing pixels between two
 * identical runs. The cause was the shell's liveness probe: the pages themselves are clock-fixed and
 * gateway-stubbed, but the probe was not stubbed, so a refused request could render "Gateway offline"
 * on one run and not the next. The probe now targets `/`, which this spec stubs like every other
 * gateway call. The numbers stay in the history; the baselines are the claim.
 */
const ROUTES = [
  ['keys', '/dashboard/keys'],
  ['providers', '/dashboard/providers'],
  ['settings', '/dashboard/settings'],
] as const;

for (const theme of ['dark', 'light'] as const) {
  for (const [name, path] of ROUTES) {
    test(`${name} looks the same in ${theme}`, async ({ page }) => {
      await prepare(page, theme);
      await page.goto(path);
      // The skeleton carries `aria-busy`; photographing a page that is still loading bakes the loading state in.
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0, { timeout: 20_000 });
      await expect(page.locator('main')).toBeVisible();
      // A screenshot taken while the failure-feed notice is arriving is a screenshot of a race: the
      // baseline was captured before the toast on one run and after it on the next. Wait for the notice
      // (or for the stream to prove it works), dismiss what is there, and assert the viewport is clean.
      await page.getByText('Live failure feed unavailable. Failed requests will not be announced.').waitFor({ state: 'visible', timeout: 5_000 }).catch(() => undefined);
      for (const dismiss of await page.getByLabel('Dismiss notification').all()) await dismiss.click();
      await expect(page.getByLabel('Dismiss notification')).toHaveCount(0);
      await expect(page).toHaveScreenshot(`dashboard-${name}-${theme}.png`, {
        animations: 'disabled',
        timeout: 20_000,
        /**
         * The gateway-status hint is masked because it necessarily names the page's own version
         * (`local gateway · build 4.14.2`). Without the mask every release rewrites six baselines for a
         * string that is supposed to change, which teaches people to regenerate without looking.
         */
        mask: [page.locator('aside p[title]')],
        // **Absolute pixels, not a ratio.** A 1% ratio on a 1280×720 shot is 9,216 pixels, and changing the gold token
        // to magenta slipped under it — the guard passed while the dashboard was the wrong colour. 40 pixels is
        // enough for subpixel font rendering and far too few to hide a control, a badge or a token change.
        maxDiffPixels: 40,
        threshold: 0.2,
      });
    });
  }
}
