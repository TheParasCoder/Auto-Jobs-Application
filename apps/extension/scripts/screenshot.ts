// Visual check of the side panel: starts the dev-only preview page (preview/vite.config.ts), opens it
// in headless Chromium at side-panel size (380 x 760) and saves one PNG per preview state.
//
//   pnpm --filter @jaa/extension screenshots --out <dir> [--width 320] [state ...]
//   (the same as: pnpm --filter @jaa/extension exec tsx scripts/screenshot.ts --out <dir> [state ...])
//
// Playwright is not a dependency of the extension: it is loaded from the e2e workspace (resolved
// from e2e/package.json, as `@playwright/test` would be there). Its browsers must already be
// installed (PLAYWRIGHT_BROWSERS_PATH, as for the e2e tests). Without --out the PNGs go to
// <os temp>/jaa-ui-shots. Nothing keeps running afterwards: the server and browser are closed.
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { LIFECYCLE_SHOTS } from '../preview/states/lifecycle';
import { QUEUE_SHOTS } from '../preview/states/review-queue';

interface Locator {
  click(options?: { timeout?: number }): Promise<void>;
  first(): Locator;
}
interface Page {
  goto(url: string, options?: { waitUntil?: 'load' | 'networkidle' }): Promise<unknown>;
  screenshot(options: { path: string; fullPage?: boolean }): Promise<unknown>;
  getByRole(role: string, options: { name: string | RegExp; exact?: boolean }): Locator;
  waitForTimeout(ms: number): Promise<void>;
  on(event: 'console', listener: (message: { type(): string; text(): string }) => void): void;
  on(event: 'pageerror', listener: (error: Error) => void): void;
  close(): Promise<void>;
}
interface Browser {
  newPage(options: {
    viewport: { width: number; height: number };
    colorScheme?: 'light' | 'dark';
    deviceScaleFactor?: number;
  }): Promise<Page>;
  close(): Promise<void>;
}
interface Playwright {
  chromium: { launch(options: { headless: boolean; channel?: string }): Promise<Browser> };
}

type Action = (page: Page) => Promise<void>;
interface Shot {
  state: string;
  /** File name without .png; default: the state. */
  name?: string;
  dark?: boolean;
  full?: boolean;
  actions?: Action[];
}

const tab =
  (name: string): Action =>
  (page) =>
    page.getByRole('tab', { name, exact: true }).first().click();
const button =
  (name: string): Action =>
  (page) =>
    page.getByRole('button', { name, exact: true }).first().click();
const menuItem =
  (name: string): Action =>
  (page) =>
    page.getByRole('menuitem', { name, exact: true }).first().click();
/** A click by part of the accessible name, as the state files describe them. */
const partial =
  (role: string, name: string): Action =>
  (page) =>
    page.getByRole(role, { name }).first().click({ timeout: 5000 });

const SHOTS: Shot[] = [
  { state: 'signed-out' },
  { state: 'setup-cv' },
  { state: 'setup-cv', name: 'setup-cv-full', full: true },
  { state: 'setup-check' },
  { state: 'setup-wishes' },
  { state: 'setup-wishes', name: 'setup-wishes-dark', dark: true },
  { state: 'home-setup', actions: [tab('Home')] },
  { state: 'jobs-locked', actions: [tab('Jobs')] },
  { state: 'home' },
  { state: 'home', name: 'home-dark', dark: true },
  { state: 'home', name: 'home-full', full: true },
  { state: 'home-empty' },
  { state: 'jobs' },
  { state: 'jobs', name: 'jobs-full', full: true },
  { state: 'jobs', name: 'jobs-dark', dark: true },
  { state: 'applied' },
  { state: 'applied', name: 'applied-dark', dark: true },
  { state: 'history' },
  { state: 'history', name: 'history-dark', dark: true },
  { state: 'menu', actions: [button('Account')] },
  { state: 'account', actions: [button('Account'), menuItem('My account')] },
  // Extra states from preview/states/*.ts.
  { state: 'setup-reading' },
  { state: 'setup-unreadable' },
  { state: 'setup-cv-done' },
  { state: 'setup-pick-cv' },
  { state: 'setup-found', full: true },
  { state: 'setup-wishes-filled', full: true },
  { state: 'jobs-rich', full: true },
  { state: 'jobs-first' },
  { state: 'jobs-running' },
  { state: 'jobs-empty' },
  { state: 'jobs-partial' },
  { state: 'jobs-portal-only' },
  ...[...QUEUE_SHOTS, ...LIFECYCLE_SHOTS].map((shot): Shot => ({
    state: shot.state,
    ...(shot.name === undefined ? {} : { name: shot.name }),
    ...(shot.dark === undefined ? {} : { dark: shot.dark }),
    ...(shot.full === undefined ? {} : { full: shot.full }),
    actions: shot.clicks.map((click) => partial(click.role, click.name)),
  })),
];

function parseArgs(argv: string[]): { out: string; width: number; only: Set<string> } {
  let out = process.env.JAA_SHOTS_DIR ?? join(tmpdir(), 'jaa-ui-shots');
  let width = 380;
  const only = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--out') {
      out = argv[index + 1] ?? out;
      index += 1;
    } else if (arg === '--width') {
      const value = Number(argv[index + 1]);
      if (!Number.isInteger(value) || value < 280 || value > 800) {
        throw new Error('--width must be a whole number of pixels between 280 and 800.');
      }
      width = value;
      index += 1;
    } else if (arg !== '--') only.add(arg);
  }
  return { out: resolve(out), width, only };
}

async function main(): Promise<void> {
  const { out, width, only } = parseArgs(process.argv.slice(2));
  const shots =
    only.size === 0 ? SHOTS : SHOTS.filter((shot) => only.has(shot.state) || only.has(shot.name ?? ''));
  await mkdir(out, { recursive: true });

  const e2ePackage = new URL('../../../e2e/package.json', import.meta.url);
  const playwright = createRequire(e2ePackage)('@playwright/test') as Playwright;

  const server = await createServer({
    configFile: fileURLToPath(new URL('../preview/vite.config.ts', import.meta.url)),
    logLevel: 'warn',
    server: { port: 0, strictPort: false },
  });
  let browser: Browser | null = null;
  try {
    await server.listen();
    const base = server.resolvedUrls?.local[0];
    if (base === undefined) throw new Error('The preview server did not report its address.');
    browser = await playwright.chromium.launch({ headless: true, channel: 'chromium' });
    const problems: string[] = [];
    for (const shot of shots) {
      const name = shot.name ?? shot.state;
      const page = await browser.newPage({
        viewport: { width, height: 760 },
        colorScheme: shot.dark === true ? 'dark' : 'light',
        deviceScaleFactor: 1,
      });
      page.on('pageerror', (error) => problems.push(`${name}: ${error.message}`));
      page.on('console', (message) => {
        if (message.type() === 'error') problems.push(`${name}: ${message.text()}`);
      });
      await page.goto(`${base}?state=${encodeURIComponent(shot.state)}`, { waitUntil: 'load' });
      await page.waitForTimeout(1200);
      for (const action of shot.actions ?? []) {
        try {
          await action(page);
        } catch (error) {
          // A missing control is reported, and the shot is still taken.
          const message = error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error);
          problems.push(`${name}: a click did not work: ${message}`);
        }
        await page.waitForTimeout(600);
      }
      const file = join(out, `${name}.png`);
      await page.screenshot({ path: file, fullPage: shot.full === true });
      await page.close();
      console.log(`saved ${file}`);
    }
    if (problems.length > 0) console.warn(`Page problems:\n${problems.join('\n')}`);
  } finally {
    await browser?.close();
    await server.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
