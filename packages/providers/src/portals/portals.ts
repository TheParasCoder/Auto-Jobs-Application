// The four job portals the product only ever LINKS to: LinkedIn, Indeed, Naukri and Naukrigulf.
// Their terms do not permit third-party automation, so they are not adapters and never will be
// through this module: everything here is link data and pure string building. Nothing in this
// folder performs I/O or imports code that could (a test reads these sources to prove it). A link
// is opened by the candidate, in their own browser tab, after their own click.
import type { Portal, PortalId } from '@jaa/contracts';
import { assessUrl, parseLocation } from '@jaa/domain';

export interface PortalSearchQuery {
  /** What to search for, usually the candidate's first target title. */
  keywords?: string | null | undefined;
  /** Where, as free text ("Dubai", "Bengaluru, India"). */
  location?: string | null | undefined;
}

export interface PortalDefinition {
  readonly id: PortalId;
  readonly name: string;
  /** The portal's jobs landing page; also the answer when there is nothing to search for. */
  readonly homeUrl: string;
  /**
   * A link to the portal's own search for these terms. Returns `homeUrl` when no usable term is
   * left or the terms cannot be expressed in the portal's link format. Always an https link on the
   * portal's own host that passes `assessUrl`. The link is built, never requested.
   */
  searchUrl(query?: PortalSearchQuery): string;
  /** What the candidate does, step by step. */
  readonly instructions: readonly string[];
  /** Why this portal is link-only. */
  readonly policyNote: string;
  readonly mode: 'handoff_only';
}

/** Longest search term put into a link, in characters. */
export const MAX_PORTAL_TERM_LENGTH = 120;

/** The registrable domain of each portal: a host is the portal's when it is this name or a subdomain of it. */
export const PORTAL_DOMAINS: Readonly<Record<PortalId, string>> = Object.freeze({
  linkedin: 'linkedin.com',
  indeed: 'indeed.com',
  naukri: 'naukri.com',
  naukrigulf: 'naukrigulf.com',
});

/**
 * A search term as it may appear in a link: control, invisible, private-use and unpaired-surrogate
 * characters removed, whitespace collapsed, cut to `MAX_PORTAL_TERM_LENGTH` characters. Markup and
 * URL syntax are left alone here: `URLSearchParams` percent-encodes them, so they stay data.
 */
function cleanTerm(value: string | null | undefined): string {
  if (typeof value !== 'string') return '';
  const text = value
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return Array.from(text).slice(0, MAX_PORTAL_TERM_LENGTH).join('').trim();
}

/** Lower case, every run of characters outside a-z and 0-9 becomes one "-": safe as part of a path segment. */
function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function queryString(entries: readonly (readonly [string, string])[]): string {
  const params = new URLSearchParams();
  for (const [name, value] of entries) {
    if (value !== '') params.set(name, value);
  }
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

/** The built link if it is safe and stays on the portal's host, else the portal's landing page. */
function onPortal(id: PortalId, candidate: string, homeUrl: string): string {
  const assessed = assessUrl(candidate);
  return assessed.ok && hostBelongsTo(assessed.hostname, id) ? assessed.url : homeUrl;
}

function hostBelongsTo(hostname: string, id: PortalId): boolean {
  const domain = PORTAL_DOMAINS[id];
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

const SHARED_STEPS = [
  'Search and read jobs on the site as you normally would. The assistant does not read, change or fill in anything there.',
  'To keep track of a job, copy its link and choose "Add a job from this portal" in the side panel.',
  "Apply with the site's own Apply button. You can copy your approved answers from the side panel while you fill in the form.",
  'When you have applied, mark the job as applied in the side panel so that your history stays accurate.',
] as const;

function steps(name: string): readonly string[] {
  return Object.freeze([
    `Select "Open portal". ${name} opens in a new browser tab; sign in there yourself if it asks you to.`,
    ...SHARED_STEPS,
  ]);
}

function definePortal(
  portal: Omit<PortalDefinition, 'searchUrl' | 'instructions' | 'mode'>,
  build: (keywords: string, location: string) => string | null,
): PortalDefinition {
  return Object.freeze({
    ...portal,
    instructions: steps(portal.name),
    mode: 'handoff_only' as const,
    searchUrl(query: PortalSearchQuery = {}): string {
      const keywords = cleanTerm(query?.keywords);
      const location = cleanTerm(query?.location);
      const built = keywords === '' && location === '' ? null : build(keywords, location);
      return built === null ? portal.homeUrl : onPortal(portal.id, built, portal.homeUrl);
    },
  });
}

// Indeed runs one site per country, and a search on the wrong one finds nothing useful ("Dubai" on
// the India site). The site is picked from the country the location text names, using the domain's
// own location parser (pure, no I/O). Only the two markets of the product are mapped; any other
// recognised country goes to the worldwide site, and a location that names no country we know (or
// no location at all) stays on the default site, which is also the landing page.
const INDEED_DEFAULT_HOST = 'in.indeed.com';
const INDEED_WORLDWIDE_HOST = 'www.indeed.com';
const INDEED_COUNTRY_HOSTS: Readonly<Record<string, string>> = Object.freeze({
  AE: 'ae.indeed.com',
  IN: 'in.indeed.com',
});

function indeedHost(location: string): string {
  const country = location === '' ? null : parseLocation(location).country;
  if (country === null) return INDEED_DEFAULT_HOST;
  return Object.hasOwn(INDEED_COUNTRY_HOSTS, country)
    ? (INDEED_COUNTRY_HOSTS[country] ?? INDEED_DEFAULT_HOST)
    : INDEED_WORLDWIDE_HOST;
}

// None of these link formats is documented by its portal, and none was ever requested by this
// project (see research/providers.md): each one falls back to the landing page when in doubt.
export const PORTALS: readonly PortalDefinition[] = Object.freeze([
  definePortal(
    {
      id: 'linkedin',
      name: 'LinkedIn',
      homeUrl: 'https://www.linkedin.com/jobs/',
      policyNote:
        'LinkedIn does not permit third-party software that scrapes or automates its site. The assistant only opens a link when you select it; nothing on linkedin.com is read, filled in or submitted for you.',
    },
    (keywords, location) =>
      `https://www.linkedin.com/jobs/search/${queryString([
        ['keywords', keywords],
        ['location', location],
      ])}`,
  ),
  definePortal(
    {
      id: 'indeed',
      name: 'Indeed',
      homeUrl: 'https://in.indeed.com/',
      policyNote:
        'Indeed forbids automated access and automated applications, including automating Indeed Apply. The assistant only opens a link when you select it; nothing on indeed.com is read, filled in or submitted for you.',
    },
    (keywords, location) =>
      `https://${indeedHost(location)}/jobs${queryString([
        ['q', keywords],
        ['l', location],
      ])}`,
  ),
  definePortal(
    {
      id: 'naukri',
      name: 'Naukri',
      homeUrl: 'https://www.naukri.com/',
      policyNote:
        'Naukri does not allow automated tools to read or use its site. The assistant only opens a link when you select it; nothing on naukri.com is read, filled in or submitted for you.',
    },
    (keywords, location) => {
      const keywordSlug = slug(keywords);
      if (keywordSlug === '') return null;
      const locationSlug = slug(location);
      const path = locationSlug === '' ? `${keywordSlug}-jobs` : `${keywordSlug}-jobs-in-${locationSlug}`;
      return `https://www.naukri.com/${path}${queryString([
        ['k', keywords],
        ['l', location],
      ])}`;
    },
  ),
  definePortal(
    {
      id: 'naukrigulf',
      name: 'Naukrigulf',
      homeUrl: 'https://www.naukrigulf.com/',
      policyNote:
        'Naukrigulf is treated like Naukri: no automated tool may read or use its site. The assistant only opens a link when you select it; nothing on naukrigulf.com is read, filled in or submitted for you.',
    },
    (keywords, location) => {
      const keywordSlug = slug(keywords);
      if (keywordSlug === '') return null;
      const locationSlug = slug(location);
      return `https://www.naukrigulf.com/${locationSlug === '' ? `${keywordSlug}-jobs` : `${keywordSlug}-jobs-in-${locationSlug}`}`;
    },
  ),
]);

/** The portal with this id; null for anything else (provider ids included). */
export function getPortal(id: string): PortalDefinition | null {
  return PORTALS.find((portal) => portal.id === id) ?? null;
}

/** The portal a host name belongs to (the domain itself or any subdomain), or null. */
export function portalForHost(hostname: string): PortalId | null {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  return PORTALS.find((portal) => hostBelongsTo(host, portal.id))?.id ?? null;
}

/** The portal a link leads to, or null: for an unsafe link, a link elsewhere, or anything unparsable. */
export function portalForUrl(url: string): PortalId | null {
  const assessed = assessUrl(url);
  return assessed.ok ? portalForHost(assessed.hostname) : null;
}

/**
 * The portal cards as the API returns them (`portalsList`). `searchUrl` is null when there is
 * nothing to search for, or when the terms cannot be put into that portal's link: the card then
 * only offers the landing page.
 */
export function portalCards(query: PortalSearchQuery = {}): Portal[] {
  return PORTALS.map((portal) => {
    const searchUrl = portal.searchUrl(query);
    return {
      id: portal.id,
      name: portal.name,
      homeUrl: portal.homeUrl,
      searchUrl: searchUrl === portal.homeUrl ? null : searchUrl,
      instructions: [...portal.instructions],
      policyNote: portal.policyNote,
      mode: portal.mode,
    };
  });
}
