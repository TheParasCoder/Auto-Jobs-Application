import { AUTH_BROWSER_ROUTES } from '@jaa/contracts';
import { users } from '@jaa/db';
import { AppError, constantTimeEqual } from '@jaa/platform';
import { and, asc, eq } from 'drizzle-orm';

import type { AppContext } from '../context';
import { DEV_AUTH_ISSUER, DEV_LOGIN_FIELDS, devAuthAllowed } from './constants';
import { claimAuthTransaction, failAuthTransaction, issueHandoff } from './transactions';

const MAX_DEMO_ACCOUNTS = 20;

export function devNotOffered(): AppError {
  return new AppError('feature_disabled', 'This sign-in method is not available.');
}

/** The access code a dev sign-in must present, or null when none is needed. Staging without one is closed. */
export function requiredDevAccessCode(ctx: AppContext): string | null {
  const code = ctx.config.auth.devAccessCode;
  if (code === null && ctx.config.env === 'staging') throw devNotOffered();
  return code;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * The demo account chooser: a script-free page with one form. Choosing an account is still an explicit
 * sign-in; nothing on the page submits by itself.
 */
export async function renderDevChooser(ctx: AppContext, state: string): Promise<string> {
  const accessCode = requiredDevAccessCode(ctx);
  const accounts = await ctx.db
    .select({ subject: users.subject, displayName: users.displayName, email: users.email })
    .from(users)
    .where(and(eq(users.issuer, DEV_AUTH_ISSUER), eq(users.status, 'active')))
    .orderBy(asc(users.subject))
    .limit(MAX_DEMO_ACCOUNTS);

  const buttons = accounts
    .map(
      (account) =>
        `      <button type="submit" name="${DEV_LOGIN_FIELDS.subject}" value="${escapeHtml(account.subject)}">` +
        `${escapeHtml(account.displayName ?? account.subject)}<br><small>${escapeHtml(account.email)}</small></button>`,
    )
    .join('\n');
  const codeField =
    accessCode === null
      ? ''
      : `      <label for="access-code">Access code</label>\n` +
        `      <input id="access-code" name="${DEV_LOGIN_FIELDS.accessCode}" type="password" required minlength="16" maxlength="256" autocomplete="off">\n`;
  const body =
    accounts.length === 0
      ? '    <p>No demo accounts exist yet. Seed the database first.</p>'
      : `    <form method="post" action="${AUTH_BROWSER_ROUTES.authDevCallback.path}">\n` +
        `      <input type="hidden" name="${DEV_LOGIN_FIELDS.transaction}" value="${escapeHtml(state)}">\n` +
        codeField +
        `${buttons}\n    </form>`;

  return [
    '<!doctype html>',
    '<html lang="en">',
    '  <head>',
    '    <meta charset="utf-8">',
    `    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">`,
    '    <meta name="viewport" content="width=device-width, initial-scale=1">',
    '    <meta name="robots" content="noindex">',
    '    <title>Demo sign-in</title>',
    '    <style>body{font:16px/1.4 system-ui,sans-serif;margin:2rem auto;max-width:26rem;padding:0 1rem}' +
      'button{display:block;width:100%;margin:.5rem 0;padding:.75rem;text-align:left;font:inherit;cursor:pointer}' +
      'input[type=password]{display:block;width:100%;margin:.25rem 0 1rem;padding:.5rem;font:inherit;box-sizing:border-box}' +
      'small{color:#555}</style>',
    '  </head>',
    '  <body>',
    '    <h1>Demo sign-in</h1>',
    '    <p>Test environment only. Choose a demo account to continue.</p>',
    body,
    '  </body>',
    '</html>',
    '',
  ].join('\n');
}

export interface DevLoginForm {
  /** The transaction state issued by the start page (form field `state`). */
  tx: string;
  /** Subject of the seeded demo account that was chosen. */
  subject: string;
  accessCode?: string;
}

/**
 * The dev sign-in form post. Same transaction rules as the Google callback; the chosen subject must be
 * a seeded demo account, and where an access code is configured it must match (constant-time compare).
 */
export async function completeDevLogin(
  ctx: AppContext,
  form: DevLoginForm,
  bindingCookie: string | null,
): Promise<{ location: string }> {
  if (!devAuthAllowed(ctx.config)) throw devNotOffered();
  const requiredCode = requiredDevAccessCode(ctx);
  const tx = await claimAuthTransaction(ctx, 'dev', form.tx, bindingCookie);

  if (requiredCode !== null) {
    const given = typeof form.accessCode === 'string' ? form.accessCode : '';
    if (!constantTimeEqual(given, requiredCode)) {
      return failAuthTransaction(ctx, tx, 'forbidden', 'access_code_mismatch');
    }
  }

  const now = ctx.clock.now();
  const [user] = await ctx.db
    .update(users)
    .set({ lastLoginAt: now, updatedAt: now })
    .where(
      and(eq(users.issuer, DEV_AUTH_ISSUER), eq(users.subject, form.subject), eq(users.status, 'active')),
    )
    .returning({ id: users.id });
  if (user === undefined) return failAuthTransaction(ctx, tx, 'forbidden', 'unknown_demo_account');

  return issueHandoff(ctx, tx, user.id);
}
