// Session lifetime: Chrome stopping the extension's service worker keeps the user signed in; a browser
// restart ends the session (tokens live only in chrome.storage.session) and asks for sign-in again.
import { Api } from '../support/api.ts';
import type { Me } from '../support/api.ts';
import { e2eAccount } from '../support/env.ts';
import { expect, openSidePanel, stopServiceWorkers, test } from '../support/fixtures.ts';
import {
  demoSignInButton,
  readStoredSession,
  reopenPanel,
  signInThroughAuthWindow,
} from '../support/flows.ts';

declare global {
  // A marker set inside one service worker instance; a restarted worker does not have it.
  var __jaaE2eBoot: string | undefined;
}

test('a service-worker restart keeps the session', async ({
  context,
  sidePanel,
  serviceWorker,
  extensionId,
}, testInfo) => {
  const account = e2eAccount('restart', testInfo.retry);
  const session = await signInThroughAuthWindow(context, sidePanel, serviceWorker, account);

  await serviceWorker.evaluate(() => {
    globalThis.__jaaE2eBoot = 'first instance';
  });
  await stopServiceWorkers(context, sidePanel);

  // Chrome starts the worker again for its next event; do the same through CDP.
  const cdp = await context.newCDPSession(sidePanel);
  try {
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.startWorker', { scopeURL: `chrome-extension://${extensionId}/` });
  } finally {
    await cdp.detach();
  }
  // A new instance (Playwright keeps the same Worker handle across the restart).
  await expect
    .poll(() => serviceWorker.evaluate(() => globalThis.__jaaE2eBoot ?? 'new instance'), { timeout: 10_000 })
    .toBe('new instance');

  // The session survived, the panel is still signed in, and the token still works.
  expect((await readStoredSession(serviceWorker))?.accessToken).toBe(session.accessToken);
  await reopenPanel(sidePanel);
  await expect(sidePanel.getByRole('heading').first()).toBeVisible({ timeout: 15_000 });
  await expect(demoSignInButton(sidePanel)).toBeHidden({ timeout: 15_000 });
  const me = await new Api(session.accessToken).get<Me>('/v1/me');
  expect(me.user.email).toBe(account.email);
});

test('a browser restart requires signing in again', async ({
  context,
  sidePanel,
  serviceWorker,
  launchExtension,
  extensionId,
}, testInfo) => {
  const account = e2eAccount('restart', testInfo.retry);
  await signInThroughAuthWindow(context, sidePanel, serviceWorker, account);
  // Proof that the restart reuses the same profile: local storage must survive it.
  await serviceWorker.evaluate(() => chrome.storage.local.set({ 'e2e.profileMarker': 'kept' }));

  await context.close();
  const restarted = await launchExtension();
  const panel = await openSidePanel(restarted);
  expect(new URL(panel.url()).host).toBe(extensionId);
  const worker = restarted.serviceWorkers()[0] ?? (await restarted.waitForEvent('serviceworker'));

  expect(await worker.evaluate(() => chrome.storage.local.get('e2e.profileMarker'))).toEqual({
    'e2e.profileMarker': 'kept',
  });
  expect(await readStoredSession(worker)).toBeNull();
  await expect(demoSignInButton(panel)).toBeVisible({ timeout: 20_000 });

  // Signing in again works as the first time.
  await signInThroughAuthWindow(restarted, panel, worker, account);
});
