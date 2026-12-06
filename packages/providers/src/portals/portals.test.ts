import { readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

import { PORTAL_IDS, PortalListSchema, PROVIDER_IDS } from '@jaa/contracts';
import type { PortalId } from '@jaa/contracts';
import { assessUrl } from '@jaa/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { startScriptedServer } from '../http/testing/scripted-server';
import * as portalsModule from './index';
import {
  getPortal,
  MAX_PORTAL_TERM_LENGTH,
  PORTAL_DOMAINS,
  portalCards,
  portalForHost,
  portalForUrl,
  PORTALS,
} from './index';

/** Every host a built link may point at. Indeed has one site per country; three of them are used. */
const HOSTS: Record<PortalId, readonly string[]> = {
  linkedin: ['www.linkedin.com'],
  indeed: ['in.indeed.com', 'ae.indeed.com', 'www.indeed.com'],
  naukri: ['www.naukri.com'],
  naukrigulf: ['www.naukrigulf.com'],
};

/** What a built link may look like: fixed paths, a slug path, and only the documented parameter names. */
const SHAPES: Record<PortalId, { path: RegExp; params: readonly string[] }> = {
  linkedin: { path: /^\/jobs\/(?:search\/)?$/, params: ['keywords', 'location'] },
  indeed: { path: /^\/(?:jobs)?$/, params: ['q', 'l'] },
  naukri: { path: /^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*)?$/, params: ['k', 'l'] },
  naukrigulf: { path: /^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*)?$/, params: [] },
};

const char = (code: number): string => String.fromCharCode(code);

const HOSTILE: readonly unknown[] = [
  '"><script>alert(1)</script>',
  "'; DROP TABLE jobs; --",
  'javascript:alert(1)',
  'data:text/html,<script>alert(1)</script>',
  'https://evil.example/?next=',
  '//evil.example/path',
  '@evil.example',
  'x@evil.example:8080/',
  '\\\\evil.example\\share',
  '../../../etc/passwd',
  '..%2f..%2fadmin',
  '%2e%2e/%2e%2e/',
  '/absolute/path',
  '#fragment',
  '?injected=1&also=2',
  'engineer&location=Elsewhere&f_AL=true',
  'engineer#top',
  'a\r\nHost: evil.example',
  '%0d%0aSet-Cookie:%20session=1',
  `nul${char(0)}byte`,
  `tab${char(9)}and${char(0x1f)}unit${char(0x7f)}delete`,
  `rtl${char(0x202e)}override`,
  `zero${char(0x200b)}width${char(0xfeff)}bom`,
  `lone${char(0xd800)}surrogate`,
  `line${char(0x2028)}separator`,
  `private${char(0xe000)}use`,
  `${char(0xff1c)}script${char(0xff1e)}`,
  `${char(0x645)}${char(0x647)}${char(0x646)}${char(0x62f)}${char(0x633)}`,
  `${char(0xd83d)}${char(0xde80)} rocket engineer`,
  'engineer'.repeat(2_000),
  `${'a '.repeat(5_000)}`,
  '    ',
  '-',
  '---',
  '.',
  '..',
  'jobs-in',
  'C++ / C# Developer',
  '100% remote',
  'R&D Engineer (m/f/d)',
  '',
  null,
  undefined,
  42,
  true,
  {},
  [],
  ['Network Engineer'],
  { toString: () => 'https://evil.example/' },
];

function checkLink(id: PortalId, link: string): void {
  const assessed = assessUrl(link);
  expect(assessed, link).toMatchObject({ ok: true });
  if (!assessed.ok) return;
  // Stored exactly as assessed: nothing is normalised away later.
  expect(assessed.url).toBe(link);
  const url = new URL(link);
  expect(url.protocol).toBe('https:');
  expect(HOSTS[id]).toContain(url.hostname);
  expect(portalForHost(url.hostname)).toBe(id);
  expect(url.port).toBe('');
  expect(url.username).toBe('');
  expect(url.password).toBe('');
  expect(url.hash).toBe('');
  expect(url.pathname).toMatch(SHAPES[id].path);
  for (const name of url.searchParams.keys()) expect(SHAPES[id].params).toContain(name);
  expect(new Set(url.searchParams.keys()).size).toBe([...url.searchParams.keys()].length);
  for (const value of url.searchParams.values()) {
    expect(Array.from(value).length).toBeLessThanOrEqual(MAX_PORTAL_TERM_LENGTH);
    expect(value).not.toMatch(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}]/u);
  }
  expect(link.length).toBeLessThan(2_048);
  // Printable ASCII only, with nothing that could close an attribute or start markup.
  expect(link).toMatch(/^[\x21-\x7e]+$/);
  expect(link).not.toMatch(/[<>"'`\\\s]/);
}

describe('PORTALS', () => {
  it('is the four link-only portals, in the contract order, and immutable', () => {
    expect(PORTALS.map((portal) => portal.id)).toEqual([...PORTAL_IDS]);
    expect(PORTALS.map((portal) => portal.name)).toEqual(['LinkedIn', 'Indeed', 'Naukri', 'Naukrigulf']);
    expect(Object.isFrozen(PORTALS)).toBe(true);
    for (const portal of PORTALS) {
      expect(Object.isFrozen(portal)).toBe(true);
      expect(Object.isFrozen(portal.instructions)).toBe(true);
      expect(portal.mode).toBe('handoff_only');
      expect(Object.keys(portal).sort()).toEqual(
        ['homeUrl', 'id', 'instructions', 'mode', 'name', 'policyNote', 'searchUrl'].sort(),
      );
      checkLink(portal.id, portal.homeUrl);
      expect(portal.instructions.length).toBeGreaterThanOrEqual(3);
      expect(portal.instructions[0]).toContain(portal.name);
      expect(portal.policyNote).toContain(PORTAL_DOMAINS[portal.id]);
      expect(portal.policyNote.length).toBeLessThanOrEqual(300);
    }
  });

  it('builds the documented search links for ordinary terms', () => {
    const query = { keywords: 'Network Engineer', location: 'Dubai' };
    const links = Object.fromEntries(PORTALS.map((portal) => [portal.id, portal.searchUrl(query)]));
    expect(links).toEqual({
      linkedin: 'https://www.linkedin.com/jobs/search/?keywords=Network+Engineer&location=Dubai',
      // Dubai is searched on Indeed's site for the Emirates, not on the India site.
      indeed: 'https://ae.indeed.com/jobs?q=Network+Engineer&l=Dubai',
      naukri: 'https://www.naukri.com/network-engineer-jobs-in-dubai?k=Network+Engineer&l=Dubai',
      naukrigulf: 'https://www.naukrigulf.com/network-engineer-jobs-in-dubai',
    });
  });

  it('omits an empty parameter and falls back to the landing page with nothing to search for', () => {
    const keywordsOnly = Object.fromEntries(
      PORTALS.map((portal) => [portal.id, portal.searchUrl({ keywords: '  IT   Support\tEngineer ' })]),
    );
    expect(keywordsOnly).toEqual({
      linkedin: 'https://www.linkedin.com/jobs/search/?keywords=IT+Support+Engineer',
      indeed: 'https://in.indeed.com/jobs?q=IT+Support+Engineer',
      naukri: 'https://www.naukri.com/it-support-engineer-jobs?k=IT+Support+Engineer',
      naukrigulf: 'https://www.naukrigulf.com/it-support-engineer-jobs',
    });
    const locationOnly = Object.fromEntries(
      PORTALS.map((portal) => [portal.id, portal.searchUrl({ location: 'Abu Dhabi' })]),
    );
    expect(locationOnly).toEqual({
      linkedin: 'https://www.linkedin.com/jobs/search/?location=Abu+Dhabi',
      indeed: 'https://ae.indeed.com/jobs?l=Abu+Dhabi',
      // The slug formats need a keyword: without one only the landing page is certain to exist.
      naukri: 'https://www.naukri.com/',
      naukrigulf: 'https://www.naukrigulf.com/',
    });
    for (const portal of PORTALS) {
      for (const empty of [
        undefined,
        {},
        { keywords: '', location: '   ' },
        { keywords: null, location: null },
      ]) {
        expect(portal.searchUrl(empty)).toBe(portal.homeUrl);
      }
    }
  });

  it.each([
    ['Dubai', 'ae.indeed.com'],
    ['Abu Dhabi', 'ae.indeed.com'],
    ['Dubai, United Arab Emirates', 'ae.indeed.com'],
    ['Pune', 'in.indeed.com'],
    ['Bengaluru, India', 'in.indeed.com'],
    ['London, United Kingdom', 'www.indeed.com'],
    // No country we can name: the default site, which is also the landing page.
    ['Springfield', 'in.indeed.com'],
    ['', 'in.indeed.com'],
  ])('searches Indeed on the site of the country that %j names', (location, host) => {
    const link = new URL(getPortal('indeed')!.searchUrl({ keywords: 'Network Engineer', location }));
    expect(link.hostname).toBe(host);
    expect(link.pathname).toBe('/jobs');
    expect(link.searchParams.get('q')).toBe('Network Engineer');
    expect(link.searchParams.get('l')).toBe(location === '' ? null : location);
  });

  it('keeps punctuation as data and derives slugs from letters and digits only', () => {
    const query = { keywords: 'C++ / C# Developer', location: 'Bengaluru, India' };
    expect(getPortal('naukri')?.searchUrl(query)).toBe(
      'https://www.naukri.com/c-c-developer-jobs-in-bengaluru-india?k=C%2B%2B+%2F+C%23+Developer&l=Bengaluru%2C+India',
    );
    expect(getPortal('naukrigulf')?.searchUrl(query)).toBe(
      'https://www.naukrigulf.com/c-c-developer-jobs-in-bengaluru-india',
    );
    const linkedin = new URL(getPortal('linkedin')!.searchUrl(query));
    expect(linkedin.searchParams.get('keywords')).toBe('C++ / C# Developer');
    expect(linkedin.searchParams.get('location')).toBe('Bengaluru, India');
    // Terms a slug cannot express: the keyword decides, the location is simply left out of the path.
    const arabic = [0x645, 0x647, 0x646, 0x62f, 0x633].map(char).join('');
    expect(getPortal('naukrigulf')?.searchUrl({ keywords: arabic, location: 'Dubai' })).toBe(
      'https://www.naukrigulf.com/',
    );
    expect(getPortal('naukrigulf')?.searchUrl({ keywords: 'Engineer', location: arabic })).toBe(
      'https://www.naukrigulf.com/engineer-jobs',
    );
    expect(new URL(getPortal('indeed')!.searchUrl({ keywords: arabic })).searchParams.get('q')).toBe(arabic);
  });

  it('cuts long terms and removes control and invisible characters', () => {
    const long = 'engineer '.repeat(500);
    const link = new URL(getPortal('linkedin')!.searchUrl({ keywords: long }));
    expect(Array.from(link.searchParams.get('keywords') ?? '').length).toBeLessThanOrEqual(
      MAX_PORTAL_TERM_LENGTH,
    );
    const dirty = `net${char(0)}work${char(0x202e)} engi${char(0x200b)}neer${char(0xd800)}`;
    expect(new URL(getPortal('indeed')!.searchUrl({ keywords: dirty })).searchParams.get('q')).toBe(
      'net work engi neer',
    );
  });

  it('every link built from hostile input is safe, stays on the portal host and carries no injected part', () => {
    let built = 0;
    for (const portal of PORTALS) {
      for (const a of HOSTILE) {
        for (const b of ['Dubai', '', a]) {
          const queries = [
            { keywords: a, location: b },
            { keywords: b, location: a },
          ] as { keywords: string; location: string }[];
          for (const query of queries) {
            checkLink(portal.id, portal.searchUrl(query));
            built += 1;
          }
        }
      }
    }
    expect(built).toBe(PORTALS.length * HOSTILE.length * 6);
    // A query that is not an object at all is treated as empty.
    for (const portal of PORTALS) {
      for (const query of [null, 'engineer', 7, []] as unknown as { keywords: string }[]) {
        expect(portal.searchUrl(query)).toBe(portal.homeUrl);
      }
    }
  });

  it('an injected parameter stays inside the value it was typed into', () => {
    const link = new URL(
      getPortal('linkedin')!.searchUrl({ keywords: 'engineer&location=Elsewhere&f_AL=true' }),
    );
    expect([...link.searchParams.keys()]).toEqual(['keywords']);
    expect(link.searchParams.get('keywords')).toBe('engineer&location=Elsewhere&f_AL=true');
    const naukri = new URL(
      getPortal('naukri')!.searchUrl({ keywords: '../../admin?x=1#y', location: '/etc' }),
    );
    expect(naukri.pathname).toBe('/admin-x-1-y-jobs-in-etc');
    expect(naukri.hash).toBe('');
  });
});

describe('portal helpers', () => {
  it('getPortal knows the four ids and nothing else', () => {
    for (const id of PORTAL_IDS) expect(getPortal(id)?.id).toBe(id);
    for (const id of [...PROVIDER_IDS, 'LinkedIn', '', 'constructor', '__proto__']) {
      expect(getPortal(id)).toBeNull();
    }
  });

  it('portalForHost and portalForUrl recognise a portal by its registrable domain only', () => {
    expect(portalForHost('www.linkedin.com')).toBe('linkedin');
    expect(portalForHost('LinkedIn.com.')).toBe('linkedin');
    expect(portalForHost('ae.indeed.com')).toBe('indeed');
    expect(portalForHost('www.naukri.com')).toBe('naukri');
    expect(portalForHost('www.naukrigulf.com')).toBe('naukrigulf');
    for (const host of [
      'notlinkedin.com',
      'linkedin.com.evil.example',
      'naukri.co',
      'boards.greenhouse.io',
      '',
    ]) {
      expect(portalForHost(host)).toBeNull();
    }
    expect(portalForUrl('https://www.linkedin.com/jobs/view/123')).toBe('linkedin');
    expect(portalForUrl('https://www.naukrigulf.com/some-job')).toBe('naukrigulf');
    for (const url of [
      'http://www.linkedin.com/jobs/',
      'https://linkedin.com@evil.example/',
      'https://evil.example/?u=https://www.linkedin.com/',
      'javascript:alert(1)',
      'not a url',
    ]) {
      expect(portalForUrl(url)).toBeNull();
    }
  });

  it('portalCards returns the API shape, with no search link when there is nothing to search for', () => {
    const cards = portalCards({ keywords: 'Network Engineer', location: 'Dubai' });
    expect(PortalListSchema.parse({ portals: cards })).toEqual({ portals: cards });
    expect(cards.map((card) => card.id)).toEqual([...PORTAL_IDS]);
    for (const card of cards) {
      expect(card.searchUrl).not.toBeNull();
      checkLink(card.id, card.searchUrl ?? '');
      expect(card.mode).toBe('handoff_only');
    }
    const empty = portalCards();
    expect(PortalListSchema.safeParse({ portals: empty }).success).toBe(true);
    expect(empty.map((card) => card.searchUrl)).toEqual([null, null, null, null]);
    expect(portalCards({ location: 'Dubai' }).map((card) => card.searchUrl)).toEqual([
      'https://www.linkedin.com/jobs/search/?location=Dubai',
      'https://ae.indeed.com/jobs?l=Dubai',
      null,
      null,
    ]);
    // A card is a copy: changing it does not change the definitions.
    cards[0]?.instructions.push('changed');
    expect(PORTALS[0]?.instructions).not.toContain('changed');
  });
});

describe('the portal module performs no I/O', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function watchNetwork() {
    return {
      fetch: vi.spyOn(globalThis, 'fetch'),
      httpRequest: vi.spyOn(http, 'request'),
      httpGet: vi.spyOn(http, 'get'),
      httpsRequest: vi.spyOn(https, 'request'),
      httpsGet: vi.spyOn(https, 'get'),
      // Every outbound TCP connection of the process goes through this, whatever library opens it.
      connect: vi.spyOn(net.Socket.prototype, 'connect'),
    };
  }

  it('the watch does see real traffic (so silence below means something)', async () => {
    const server = await startScriptedServer((_hit, res) => res.end('ok'));
    const watch = watchNetwork();
    try {
      expect(await (await fetch(server.url)).text()).toBe('ok');
      await new Promise<void>((resolve, reject) => {
        http.get(server.url, (res) => res.resume().on('end', resolve)).on('error', reject);
      });
    } finally {
      await server.close();
    }
    expect(watch.fetch).toHaveBeenCalledTimes(1);
    expect(watch.httpGet).toHaveBeenCalledTimes(1);
    expect(watch.connect.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('using every export opens no connection and calls no HTTP API', async () => {
    const watch = watchNetwork();
    expect(Object.keys(portalsModule).sort()).toEqual(
      [
        'MAX_PORTAL_TERM_LENGTH',
        'PORTALS',
        'PORTAL_DOMAINS',
        'getPortal',
        'portalCards',
        'portalForHost',
        'portalForUrl',
      ].sort(),
    );
    for (const portal of portalsModule.PORTALS) {
      for (const term of HOSTILE) {
        const link = portal.searchUrl({ keywords: term as string, location: 'Dubai' });
        expect(portalsModule.portalForUrl(link)).toBe(portal.id);
        expect(portalsModule.portalForHost(new URL(link).hostname)).toBe(portal.id);
      }
      expect(portalsModule.getPortal(portal.id)).toBe(portal);
      expect(portalsModule.PORTAL_DOMAINS[portal.id]).toBeTypeOf('string');
      void [portal.name, portal.homeUrl, portal.policyNote, portal.mode, ...portal.instructions];
    }
    expect(portalsModule.portalCards({ keywords: 'Network Engineer', location: 'Dubai' })).toHaveLength(4);
    expect(portalsModule.MAX_PORTAL_TERM_LENGTH).toBeGreaterThan(0);
    // Give anything that was scheduled a chance to run before the verdict.
    await new Promise((resolve) => setImmediate(resolve));
    for (const [name, spy] of Object.entries(watch)) {
      expect(spy.mock.calls, name).toHaveLength(0);
    }
  });

  it('its sources import only type declarations and the pure URL check', () => {
    const folder = fileURLToPath(new URL('.', import.meta.url));
    const sources = readdirSync(folder).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'));
    expect(sources.sort()).toEqual(['index.ts', 'portals.ts']);
    const imported = new Map<string, boolean>();
    for (const file of sources) {
      const text = readFileSync(`${folder}/${file}`, 'utf8');
      // No way to reach the network, a file or another process, by any spelling.
      expect(text).not.toMatch(
        /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|\brequire\s*\(|\bimport\s*\(/,
      );
      expect(text).not.toMatch(/\.\.\/http|node:|@jaa\/platform|child_process|undici/);
      for (const match of text.matchAll(/^\s*(import|export)\s+(type\s+)?[^;]*?\sfrom\s+'([^']+)'/gm)) {
        const specifier = match[3] ?? '';
        imported.set(specifier, (imported.get(specifier) ?? true) && match[2] !== undefined);
      }
      // Every `from` in the file was seen by the pattern above.
      expect([...text.matchAll(/\sfrom\s+'[^']+'/g)].length).toBe(
        [...text.matchAll(/^\s*(import|export)\s+(type\s+)?[^;]*?\sfrom\s+'([^']+)'/gm)].length,
      );
    }
    // specifier -> imported as types only?
    expect(Object.fromEntries(imported)).toEqual({
      '@jaa/contracts': true,
      '@jaa/domain': false,
      './portals': false,
    });
  });
});
