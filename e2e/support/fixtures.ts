// Playwright fixtures for the extension: a fresh Chrome profile per test, the extension loaded from the
// local-test build, its service worker, and the side panel opened as a normal tab (the real side panel
// is not a Playwright page). `launchExtension()` can be called again after `context.close()` on the
// same profile: that is a browser restart.
import { test as base, chromium } from '@playwright/test';
import type { BrowserContext, Page, Worker } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { EXTENSION_DIR, EXTENSION_ID } from './env.ts';

export interface ExtensionFixtures {
  /** A fresh profile directory, removed after the test. */
  userDataDir: string;
  /** Starts Chromium with the extension on `userDataDir`. Call again after closing = browser restart. */
  launchExtension: () => Promise<BrowserContext>;
  context: BrowserContext;
  serviceWorker: Worker;
  extensionId: string;
  /** `sidepanel.html` as a tab, 360 px wide like the real panel. */
  sidePanel: Page;
}

export async function getServiceWorker(context: BrowserContext): Promise<Worker> {
  return context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15_000 }));
}

export async function openSidePanel(context: BrowserContext, id?: string): Promise<Page> {
  const extensionId = id ?? new URL((await getServiceWorker(context)).url()).host;
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  return page;
}

/**
 * Stops the extension's service worker the way Chrome does when it idles one out (Playwright keeps it
 * alive otherwise). Latches on the first "stopped" report and re-sends the command if none arrives.
 */
export async function stopServiceWorkers(context: BrowserContext, page: Page): Promise<void> {
  const cdp = await context.newCDPSession(page);
  const seen: string[] = [];
  let stopped = false;
  cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
    for (const version of versions) {
      seen.push(version.runningStatus);
      if (version.runningStatus === 'stopped') stopped = true;
    }
  });
  try {
    await cdp.send('ServiceWorker.enable');
    for (let attempt = 0; attempt < 3 && !stopped; attempt += 1) {
      await cdp.send('ServiceWorker.stopAllWorkers');
      const deadline = Date.now() + 2_000;
      while (!stopped && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    if (!stopped) throw new Error(`the service worker did not stop; statuses seen: ${seen.join(' > ')}`);
  } finally {
    await cdp.detach();
  }
}

export const test = base.extend<ExtensionFixtures>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires the object pattern
  userDataDir: async ({}, use) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'jaa-e2e-profile-'));
    await use(dir);
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  },
  launchExtension: async ({ userDataDir }, use) => {
    const launched: BrowserContext[] = [];
    await use(async () => {
      const context = await chromium.launchPersistentContext(userDataDir, {
        // The full Chrome for Testing build in new headless mode: the headless shell loads no extension.
        channel: 'chromium',
        args: [`--disable-extensions-except=${EXTENSION_DIR}`, `--load-extension=${EXTENSION_DIR}`],
        viewport: { width: 360, height: 720 },
      });
      launched.push(context);
      return context;
    });
    for (const context of launched) await context.close();
  },
  context: async ({ launchExtension }, use) => {
    await use(await launchExtension());
  },
  serviceWorker: async ({ context }, use) => {
    await use(await getServiceWorker(context));
  },
  extensionId: async ({ serviceWorker }, use) => {
    const id = new URL(serviceWorker.url()).host;
    // The committed key fixes the id; the API allow-lists exactly this one.
    if (id !== EXTENSION_ID) throw new Error(`Unexpected extension id ${id}; expected ${EXTENSION_ID}.`);
    await use(id);
  },
  sidePanel: async ({ context, extensionId }, use) => {
    await use(await openSidePanel(context, extensionId));
  },
});

export const expect = test.expect;
