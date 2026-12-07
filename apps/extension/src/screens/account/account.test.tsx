// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installChromeMock } from '../../../test/chrome-mock';
import { apiError, installFakeApi, json, tokens, type FakeApi, type Handler } from '../../../test/fake-api';
import { readSession, readSessionEndReason, writeSession } from '../../lib/session-store';
import { clearQueryCache } from '../../state/query';
import { AccountScreen } from '.';
import { safeFilename } from './save-file';
import { captureDownloads, renderInShell } from './testing';

let api: FakeApi;
let handler: Handler;

beforeEach(async () => {
  installChromeMock();
  await writeSession(tokens('g1'));
  handler = () => apiError(404, 'not_found');
  api = installFakeApi((request) => handler(request));
});
afterEach(() => clearQueryCache());

describe('Account screen', () => {
  it('shows who is signed in and the build target, version and server', () => {
    renderInShell(<AccountScreen />);

    expect(screen.getByRole('heading', { level: 2, name: 'My account' })).toBeInTheDocument();
    expect(screen.getByText('asha.verma@example.com')).toBeInTheDocument();
    const build = screen.getByRole('region', { name: 'About this app' });
    expect(build).toHaveTextContent('0.0.0');
    expect(build).toHaveTextContent('local-test');
    expect(build).toHaveTextContent('https://api.jaa-unit.example (test)');
    expect(document.documentElement.outerHTML).not.toContain('jaa_at_');
  });

  it('signs out on this device', async () => {
    handler = (request) =>
      request.url.pathname === '/v1/auth/logout'
        ? new Response(null, { status: 204 })
        : apiError(404, 'not_found');
    renderInShell(<AccountScreen />);

    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    await waitFor(async () => expect(await readSession()).toBeNull());
    expect(api.to('/v1/auth/logout')).toHaveLength(1);
  });

  it('signs out everywhere through the revoke-all route and forgets the session', async () => {
    handler = (request) =>
      request.url.pathname === '/v1/auth/revoke-all'
        ? new Response(null, { status: 204 })
        : apiError(404, 'not_found');
    renderInShell(<AccountScreen />);

    await userEvent.click(screen.getByRole('button', { name: 'Sign out everywhere' }));

    await waitFor(async () => expect(await readSession()).toBeNull());
    expect(api.to('/v1/auth/revoke-all')).toHaveLength(1);
    expect(api.to('/v1/auth/revoke-all')[0]?.method).toBe('POST');
  });

  it('keeps the session and shows the server message when sign out everywhere fails', async () => {
    handler = () => apiError(503, 'service_unavailable', 'The service is busy. Try again in a minute.');
    renderInShell(<AccountScreen />);

    await userEvent.click(screen.getByRole('button', { name: 'Sign out everywhere' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('You are still signed in on your other devices');
    expect(alert).toHaveTextContent('The service is busy. Try again in a minute.');
    expect(await readSession()).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Sign out everywhere' })).toBeEnabled();
  });

  it('exports my data as a downloaded JSON file', async () => {
    const saved = captureDownloads();
    handler = (request) =>
      request.url.pathname === '/v1/account/export'
        ? json(
            200,
            { formatVersion: 1, answers: [] },
            { 'Content-Disposition': 'attachment; filename="jaa-export-2026-12-06.json"' },
          )
        : apiError(404, 'not_found');
    renderInShell(<AccountScreen />);

    await userEvent.click(screen.getByRole('button', { name: 'Download my data' }));

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.name).toBe('jaa-export-2026-12-06.json');
    expect(JSON.parse(await saved[0]!.blob.text())).toEqual({ formatVersion: 1, answers: [] });
    expect(api.to('/v1/account/export')[0]?.method).toBe('GET');
    expect(await screen.findByText(/Look in your browser/)).toBeInTheDocument();
  });

  it('shows the server message when the export fails', async () => {
    handler = () => apiError(429, 'rate_limited', 'Too many exports. Try again later.');
    renderInShell(<AccountScreen />);

    await userEvent.click(screen.getByRole('button', { name: 'Download my data' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Too many exports. Try again later.');
  });

  it('deletes the account only after the exact phrase is typed', async () => {
    handler = (request) =>
      request.url.pathname === '/v1/account' && request.method === 'DELETE'
        ? new Response(null, { status: 204 })
        : apiError(404, 'not_found');
    renderInShell(<AccountScreen />);

    await userEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete your account?' });
    const confirm = within(dialog).getByRole('button', { name: 'Delete for good' });
    const box = within(dialog).getByRole('textbox', { name: /Type DELETE MY ACCOUNT to confirm/ });
    expect(confirm).toBeDisabled();

    await userEvent.type(box, 'delete my account');
    expect(confirm).toBeDisabled();
    expect(api.to('/v1/account')).toHaveLength(0);

    await userEvent.clear(box);
    await userEvent.type(box, 'DELETE MY ACCOUNT');
    expect(confirm).toBeEnabled();
    await userEvent.click(confirm);

    await waitFor(async () => expect(await readSession()).toBeNull());
    // The sign-in screen then says the account is gone, instead of looking like a plain sign-out.
    expect(await readSessionEndReason()).toBe('deleted');
    const [call] = api.to('/v1/account');
    expect(call?.method).toBe('DELETE');
    expect(call?.body).toEqual({ confirm: 'DELETE MY ACCOUNT' });
  });

  it('keeps the account and shows the server message when deletion is refused', async () => {
    handler = () => apiError(409, 'conflict', 'An Auto Apply run is still active. Stop it first.');
    renderInShell(<AccountScreen />);

    await userEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox'), 'DELETE MY ACCOUNT');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete for good' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'An Auto Apply run is still active. Stop it first.',
    );
    expect(await readSession()).not.toBeNull();
  });

  it('closes the confirmation with Escape without deleting anything', async () => {
    renderInShell(<AccountScreen />);

    await userEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    await userEvent.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.requests).toHaveLength(0);
  });

  it('offline: only signing out on this device stays available', () => {
    renderInShell(<AccountScreen />, { online: false });

    expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Sign out everywhere' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Download my data' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete my account' })).toBeDisabled();
    expect(screen.getByText(/You are offline/)).toBeInTheDocument();
  });
});

describe('safeFilename', () => {
  it('removes path separators and control characters and falls back when nothing is left', () => {
    expect(safeFilename('..\\..\\evil/name.json', 'export.json')).toBe('_.._evil_name.json');
    expect(safeFilename('cv\u0000.pdf', 'cv.pdf')).toBe('cv.pdf');
    expect(safeFilename(null, 'export.json')).toBe('export.json');
    expect(safeFilename('   ', 'export.json')).toBe('export.json');
  });
});
