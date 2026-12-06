// Acceptance 1 (first half): a demo candidate signs in through Chrome's real auth window.
import { Api } from '../support/api.ts';
import type { Me } from '../support/api.ts';
import { DEMO_ACCOUNT, EXTENSION_ORIGIN } from '../support/env.ts';
import { expect, test } from '../support/fixtures.ts';
import { demoSignInButton, readStoredSession, signInThroughAuthWindow } from '../support/flows.ts';

test('demo sign-in through the real auth window', async ({
  context,
  sidePanel,
  serviceWorker,
  extensionId,
}) => {
  // Signed out: the panel offers sign-in and holds no session.
  await expect(demoSignInButton(sidePanel)).toBeVisible({ timeout: 20_000 });
  expect(await readStoredSession(serviceWorker)).toBeNull();

  const session = await signInThroughAuthWindow(context, sidePanel, serviceWorker, DEMO_ACCOUNT);
  expect(session.user).toMatchObject({ email: DEMO_ACCOUNT.email, displayName: DEMO_ACCOUNT.displayName });
  expect(session.accessToken.length).toBeGreaterThan(20);
  expect(session.refreshToken.length).toBeGreaterThan(20);

  // Tokens live only in session storage: nothing in local or sync storage.
  const local = await serviceWorker.evaluate(() => chrome.storage.local.get(null));
  expect(JSON.stringify(local)).not.toContain(session.accessToken);
  expect(JSON.stringify(local)).not.toContain(session.refreshToken);

  // The token the extension holds is a real session at the API, for that user.
  const me = await new Api(session.accessToken).get<Me>('/v1/me');
  expect(me.user.email).toBe(DEMO_ACCOUNT.email);
  expect(EXTENSION_ORIGIN).toBe(`chrome-extension://${extensionId}`);

  // The panel shows the signed-in app; after a reload it still does (the session is read back).
  await sidePanel.reload();
  await expect(demoSignInButton(sidePanel)).toBeHidden({ timeout: 15_000 });
  await expect(sidePanel.getByRole('heading').first()).toBeVisible();
});

test('closing the auth window cancels the sign-in', async ({ context, sidePanel, serviceWorker }) => {
  const button = demoSignInButton(sidePanel);
  await expect(button).toBeEnabled({ timeout: 20_000 });
  const authPagePromise = context.waitForEvent('page', { timeout: 15_000 });
  await button.click();
  const authPage = await authPagePromise;
  await authPage.waitForLoadState('domcontentloaded');
  await authPage.close();
  // Back on the sign-in screen, still signed out, the button usable again.
  await expect(demoSignInButton(sidePanel)).toBeEnabled({ timeout: 15_000 });
  expect(await readStoredSession(serviceWorker)).toBeNull();
});
