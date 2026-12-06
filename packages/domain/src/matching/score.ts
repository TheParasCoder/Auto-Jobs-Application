import type {
  AnswerRecord,
  JobStatus,
  LocationValue,
  MatchResult,
  PostingCompensation,
  Preferences,
  ProfileData,
  QuestionnaireStatus,
  RouteFilter,
  RouteInfo,
  Signal,
  WorkMode,
} from '@jaa/contracts';

import { answersOfKey, findActiveAnswer, isAnswerExpired } from '../answers/lookup';
import { canonicalScope } from '../answers/scope';
import { sameCompany } from '../dedup/company';
import { formatMonths } from '../experience/format';
import { countryName, isCountryCode } from '../location/countries';
import { formatLocation, locationFromTarget, locationsMatch, matchesAnyLocation } from '../location/match';
import { isRemoteText, parseLocations } from '../location/parse';
import { moneyOverlapsOrExceeds } from '../money/compare';
import { formatMoney } from '../money/format';
import { parseExperienceRequirement } from '../requirements/experience-requirement';
import { detectSponsorshipStatement } from '../requirements/sponsorship';
import { bestTitleSimilarity } from '../roles/similarity';
import { findSkills, skillLabel } from '../skills/find';
import { containsWords, foldKey } from '../text/fold';
import { truncate } from '../text/whitespace';

import { effectiveTitles } from './route';

// Mirrors the contract caps (MAX_EXPLANATION_TEXT, MAX_MATCH_LIST) so a result always validates.
const MAX_TEXT = 500;
const MAX_LIST = 100;

/** Score of a job in an approved relocation destination (a target location scores 1). */
export const RELOCATION_LOCATION_SCORE = 0.7;
/** `relevant` thresholds: a title this similar, or this share of skills with at least two matched. */
export const RELEVANT_TITLE_SCORE = 0.5;
export const RELEVANT_SKILLS_SCORE = 0.4;
export const RELEVANT_MIN_SKILLS = 2;

/** The part of a canonical job the ranking reads. */
export interface MatchJob {
  id: string;
  title: string;
  company: string;
  locationText: string | null;
  /** Parsed location, when the caller has it; otherwise `locationText` is parsed. */
  city?: string | null;
  country?: string | null;
  workMode: WorkMode | null;
  descriptionText: string;
  compensation: PostingCompensation | null;
  /** Default `active`. */
  status?: JobStatus;
  /** The EFFECTIVE route (see `effectiveRoute`); needed only to flag an unknown route under Easy / on-site. */
  route?: RouteInfo;
  /** A probable duplicate is waiting for the candidate's merge decision. */
  probableDuplicatePending?: boolean;
}

export interface MatchCandidate {
  /** The approved profile; null before a CV was approved. */
  profile: ProfileData | null;
  answers: readonly AnswerRecord[];
  /** Titles of this search run; default `effectiveTitles(preferences, profile)`. */
  titles?: readonly string[];
  /** When given and incomplete, the job needs review. */
  questionnaire?: QuestionnaireStatus | null;
  /** Route filter of this search run; default `preferences.routeFilter`. */
  routeFilter?: RouteFilter;
}

function cap(text: string): string {
  return truncate(text, MAX_TEXT);
}

function capList(items: readonly string[]): string[] {
  return items.slice(0, MAX_LIST).map(cap);
}

function unknown(weight: number, explanation: string): Signal {
  return { known: false, score: null, weight, explanation: cap(explanation), matched: [], missing: [] };
}

function known(
  weight: number,
  score: number,
  explanation: string,
  matched: readonly string[] = [],
  missing: readonly string[] = [],
): Signal {
  return {
    known: true,
    score: Math.min(1, Math.max(0, score)),
    weight,
    explanation: cap(explanation),
    matched: capList(matched),
    missing: capList(missing),
  };
}

function countryText(code: string): string {
  return isCountryCode(code) ? countryName(code) : code;
}

/**
 * Whole-word match of an exclude keyword that also accepts the plural of its last word, so
 * "night shift" excludes "rotating night shifts". Nothing longer is accepted: "intern" must not
 * exclude "internal" or "international". Both arguments are already `foldKey`ed.
 */
function containsKeyword(haystack: string, keyword: string): boolean {
  if (keyword === '') return false;
  return (
    containsWords(haystack, keyword) ||
    containsWords(haystack, `${keyword}s`) ||
    containsWords(haystack, `${keyword}es`) ||
    (keyword.endsWith('y') && containsWords(haystack, `${keyword.slice(0, -1)}ies`))
  );
}

/** Title and description: what the exclude keywords are searched in. */
function jobText(job: MatchJob): string {
  return `${job.title}\n${job.descriptionText}`;
}

/** Skills the candidate confirmed, that the CV backs with evidence, or that have a confirmed experience answer. */
function candidateSkillIds(candidate: MatchCandidate, now: Date): Set<string> {
  const owned = new Set<string>();
  for (const skill of candidate.profile?.skills ?? []) {
    if (skill.confirmed || skill.evidence.length > 0) owned.add(skill.skillId);
  }
  for (const record of answersOfKey(candidate.answers, 'experience.skill')) {
    if (record.state === 'answered' && !isAnswerExpired(record, now)) owned.add(record.scope.skillId);
  }
  return owned;
}

function skillsSignal(job: MatchJob, candidate: MatchCandidate, weight: number, now: Date): Signal {
  // The description only: the title has its own signal and must not count twice.
  const required = findSkills(job.descriptionText);
  if (required.length === 0) return unknown(weight, 'The posting names no skill we recognise.');
  const owned = candidateSkillIds(candidate, now);
  const matched = required.filter((s) => owned.has(s.skillId)).map((s) => skillLabel(s.skillId));
  const missing = required.filter((s) => !owned.has(s.skillId)).map((s) => skillLabel(s.skillId));
  return known(
    weight,
    matched.length / required.length,
    `${matched.length} of ${required.length} skills named in the posting are in your confirmed profile.`,
    matched,
    missing,
  );
}

function titleSignal(job: MatchJob, titles: readonly string[], weight: number): Signal {
  if (titles.length === 0) return unknown(weight, 'You have no target titles yet.');
  const score = bestTitleSimilarity(job.title, titles);
  const best = titles.find((t) => bestTitleSimilarity(job.title, [t]) === score);
  return known(
    weight,
    score,
    score >= 1
      ? 'The title is one of your target titles.'
      : score >= RELEVANT_TITLE_SCORE
        ? `The title is close to your target title "${best ?? ''}".`
        : 'The title is not close to any of your target titles.',
    score >= RELEVANT_TITLE_SCORE && best !== undefined ? [best] : [],
  );
}

function jobLocations(job: MatchJob): LocationValue[] {
  if (job.country !== undefined && job.country !== null) {
    return [{ raw: job.locationText ?? '', city: job.city ?? null, region: null, country: job.country }];
  }
  if (job.locationText === null || job.locationText.trim() === '') return [];
  return parseLocations(job.locationText).filter((l) => l.country !== null || l.city !== null);
}

interface LocationFacts {
  signal: Signal;
  remote: boolean;
  /** First known country of the posting. */
  country: string | null;
}

function locationSignal(
  job: MatchJob,
  candidate: MatchCandidate,
  preferences: Preferences,
  weight: number,
  now: Date,
): LocationFacts {
  const places = jobLocations(job);
  const country = places.find((p) => p.country !== null)?.country ?? null;
  const remote = job.workMode === 'remote' || (job.locationText !== null && isRemoteText(job.locationText));
  const remoteOk = remote && (preferences.workModes.length === 0 || preferences.workModes.includes('remote'));
  const targets = preferences.locations.map((t) => locationFromTarget(t));
  const facts = (signal: Signal): LocationFacts => ({ signal, remote, country });

  const inTarget = places.find((p) => matchesAnyLocation(p, targets));
  if (inTarget !== undefined) {
    const where = formatLocation(inTarget);
    return facts(known(weight, 1, `${where} is one of your target locations.`, [where]));
  }
  if (remoteOk) return facts(known(weight, 1, 'Remote work, which you accept.', ['Remote']));

  const relocation = answersOfKey(candidate.answers, 'relocation').filter(
    (r) => r.state === 'answered' && !isAnswerExpired(r, now),
  );
  const approves = (r: (typeof relocation)[number]): boolean =>
    r.value?.answer === 'yes' || r.value?.answer === 'conditional';
  const destinations = relocation
    .filter(approves)
    .map((r) => locationFromTarget({ city: r.scope.city ?? null, country: r.scope.country }));
  // The most specific answer decides: a record for the job's own city wins over the record for its
  // country, so "yes" for the UAE does not approve Sharjah when Sharjah itself was answered "no".
  const approved = (place: LocationValue): boolean => {
    if (place.country === null) return matchesAnyLocation(place, destinations);
    const inCountry = relocation.filter((r) => r.scope.country === place.country);
    const countryLevel = inCountry.filter((r) => r.scope.city === undefined);
    if (place.city === null) {
      // A posting that names only the country: the country answer, else any approved city in it.
      return countryLevel.length > 0 ? countryLevel.some(approves) : inCountry.some(approves);
    }
    const forCity = inCountry.filter(
      (r) =>
        r.scope.city !== undefined &&
        locationsMatch(place, locationFromTarget({ city: r.scope.city, country: r.scope.country })),
    );
    return forCity.length > 0 ? forCity.every(approves) : countryLevel.some(approves);
  };
  const relocatable = places.find(approved);
  if (relocatable !== undefined) {
    const where = formatLocation(relocatable);
    return facts(
      known(weight, RELOCATION_LOCATION_SCORE, `${where} is a place you approved for relocation.`, [where]),
    );
  }

  if (places.length === 0) {
    if (remote) return facts(known(weight, 0, 'Remote work, which is not among your work modes.'));
    return facts(unknown(weight, 'The posting states no location we can read.'));
  }
  if (targets.length === 0 && destinations.length === 0) {
    return facts(unknown(weight, 'You have no target locations yet.'));
  }
  const where = places.map((p) => formatLocation(p)).join('; ');
  return facts(
    known(weight, 0, `${where} is outside your target locations and relocation destinations.`, [], [where]),
  );
}

function experienceSignal(job: MatchJob, candidate: MatchCandidate, weight: number, now: Date): Signal {
  const requirement = parseExperienceRequirement(job.descriptionText);
  if (requirement === null) return unknown(weight, 'The posting states no experience requirement.');
  const total = findActiveAnswer(candidate.answers, 'experience.total', {}, now);
  if (total === null || total.state !== 'answered' || total.value === null) {
    return unknown(weight, 'You have not confirmed your total experience.');
  }
  const needed = requirement.minYears * 12;
  const { months } = total.value;
  const asked = `${requirement.minYears}${requirement.maxYears === null ? '+' : `-${requirement.maxYears}`} years`;
  if (months >= needed) {
    return known(weight, 1, `The posting asks for ${asked}; you confirmed ${formatMonths(months)}.`, [asked]);
  }
  return known(
    weight,
    needed === 0 ? 1 : months / needed,
    `The posting asks for ${asked}; you confirmed ${formatMonths(months)}.`,
    [],
    [asked],
  );
}

interface PayFacts {
  signal: Signal;
  /** true = reaches the expectation, false = below it, null = cannot be compared. */
  meets: boolean | null;
  /**
   * Whether `meets` compares like with like. A posting states no basis and no component, which by
   * convention is gross base pay; an expectation that is net or total, or that was saved for
   * another market, is only an indication and must not exclude a job on its own.
   */
  likeForLike: boolean;
}

function compensationSignal(
  job: MatchJob,
  candidate: MatchCandidate,
  jobCountry: string | null,
  weight: number,
  now: Date,
): PayFacts {
  const pay = job.compensation;
  if (
    pay === null ||
    pay.currency === null ||
    pay.period === null ||
    (pay.min === null && pay.max === null)
  ) {
    return { signal: unknown(weight, 'The posting does not state pay.'), meets: null, likeForLike: false };
  }
  // Same currency only: currencies are never converted. Prefer the record saved for the job's market.
  const rank = (country: string | undefined): number =>
    country !== undefined && country === jobCountry ? 0 : country === undefined ? 1 : 2;
  const expected = answersOfKey(candidate.answers, 'compensation.expected')
    .filter(
      (r) => r.state === 'answered' && !isAnswerExpired(r, now) && r.value?.money.currency === pay.currency,
    )
    .map((record) => ({ record, order: canonicalScope('compensation.expected', record.scope) }))
    .sort(
      (a, b) =>
        rank(a.record.scope.country) - rank(b.record.scope.country) ||
        (a.order < b.order ? -1 : a.order > b.order ? 1 : 0),
    )[0]?.record;
  if (expected === undefined || expected.value === null) {
    return {
      signal: unknown(weight, `You have no expected compensation in ${pay.currency} to compare with.`),
      meets: null,
      likeForLike: false,
    };
  }
  const { money, allowPeriodConversion } = expected.value;
  const meets = moneyOverlapsOrExceeds(money, pay, { allowPeriodConversion });
  if (meets === null) {
    return {
      signal: unknown(
        weight,
        'The posted pay cannot be compared with your expectation (different pay period).',
      ),
      meets: null,
      likeForLike: false,
    };
  }
  const yours = formatMoney(money);
  const savedFor = expected.scope.country;
  return {
    signal: meets
      ? known(weight, 1, `The posted pay reaches your expectation of ${yours}.`, [yours])
      : known(weight, 0, `The posted pay is below your expectation of ${yours}.`, [], [yours]),
    meets,
    likeForLike:
      money.basis === 'gross' &&
      money.component === 'base' &&
      (savedFor === undefined || savedFor === jobCountry),
  };
}

/**
 * Scores one job for one candidate (10-domain section 7). Deterministic: the same inputs always
 * give the same result. An unknown signal is neutral — it is left out of the weighted average and
 * lowers `coverage` instead. `autoEligible` is always false here: eligibility is decided by
 * `autoEligibility` in the policy module, never by the score.
 */
export function scoreJob(
  job: MatchJob,
  candidate: MatchCandidate,
  preferences: Preferences,
  now: Date,
): MatchResult {
  const weights = preferences.rankingWeights;
  const rules = preferences.hardRules;
  const titles = candidate.titles ?? effectiveTitles(preferences, candidate.profile).titles;

  const skills = skillsSignal(job, candidate, weights.skills, now);
  const title = titleSignal(job, titles, weights.title);
  const location = locationSignal(job, candidate, preferences, weights.location, now);
  const experience = experienceSignal(job, candidate, weights.experience, now);
  const pay = compensationSignal(job, candidate, location.country, weights.compensation, now);
  const signals = {
    skills,
    title,
    location: location.signal,
    experience,
    compensation: pay.signal,
  };

  let weighted = 0;
  let knownWeight = 0;
  for (const signal of Object.values(signals)) {
    if (!signal.known || signal.score === null) continue;
    weighted += signal.weight * signal.score;
    knownWeight += signal.weight;
  }
  const score = knownWeight === 0 ? 0 : Math.round((1000 * weighted) / knownWeight) / 10;
  const coverage = Math.min(1, Math.round(knownWeight) / 100);

  const relevant =
    (title.score ?? 0) >= RELEVANT_TITLE_SCORE ||
    ((skills.score ?? 0) >= RELEVANT_SKILLS_SCORE && skills.matched.length >= RELEVANT_MIN_SKILLS);

  const dealBreakers: string[] = [];
  const missingRequirements: string[] = [];

  const excludedCompany = rules.excludeCompanies.find((c) => sameCompany(c, job.company));
  if (excludedCompany !== undefined)
    dealBreakers.push(`The company is on your exclude list (${excludedCompany}).`);
  const haystack = foldKey(jobText(job));
  for (const keyword of rules.excludeKeywords) {
    if (containsKeyword(haystack, foldKey(keyword))) {
      dealBreakers.push(`The posting contains a keyword you excluded (${keyword}).`);
    }
  }

  if (rules.locationRequired) {
    if (!location.signal.known)
      missingRequirements.push('Location is a hard rule and the posting states none we can read.');
    else if (location.signal.score === 0)
      dealBreakers.push('Outside your target locations (location is a hard rule).');
  }
  if (rules.workModeRequired && preferences.workModes.length > 0) {
    const mode = job.workMode ?? (location.remote ? 'remote' : null);
    if (mode === null)
      missingRequirements.push('Work mode is a hard rule and the posting does not state it.');
    else if (!preferences.workModes.includes(mode)) {
      dealBreakers.push(`The work mode (${mode}) is not one you accept (work mode is a hard rule).`);
    }
  }
  if (rules.compensationMinimum) {
    if (pay.meets === false && pay.likeForLike) {
      dealBreakers.push('The posted pay is below your minimum (pay is a hard rule).');
    } else if (pay.meets === false) {
      // Unlike amounts (net or total pay, or a figure saved for another market) never exclude.
      missingRequirements.push(
        'Pay is a hard rule: the posted pay looks lower than your expectation, but the two are not stated on the same basis (gross or net, base or total, or another market). Check the pay yourself.',
      );
    } else if (pay.meets === null) {
      missingRequirements.push('Pay is a hard rule and the posted pay is missing or cannot be compared.');
    }
  }

  const sponsorship = detectSponsorshipStatement(job.descriptionText);
  if (sponsorship !== null && !sponsorship.available && location.country !== null) {
    const need = findActiveAnswer(
      candidate.answers,
      'sponsorship_required',
      { country: location.country },
      now,
    );
    const answer = need?.state === 'answered' ? (need.value?.answer ?? null) : null;
    if (answer === 'yes' && rules.sponsorshipUnavailableIsDealBreaker) {
      dealBreakers.push(
        `The posting offers no sponsorship and you need it for ${countryText(location.country)}.`,
      );
    } else if (answer === null || answer === 'unknown' || answer === 'conditional') {
      missingRequirements.push(
        `The posting offers no sponsorship; your need for ${countryText(location.country)} is not settled.`,
      );
    }
  }

  if (location.country !== null) {
    const authorization = findActiveAnswer(
      candidate.answers,
      'work_authorization',
      { country: location.country },
      now,
    );
    if (authorization === null) {
      missingRequirements.push(`Work authorization for ${countryText(location.country)} is not answered.`);
    }
  }
  if (
    candidate.questionnaire !== undefined &&
    candidate.questionnaire !== null &&
    !candidate.questionnaire.complete
  ) {
    missingRequirements.push('Your questionnaire is incomplete.');
  }
  const status = job.status ?? 'active';
  if (status === 'stale')
    missingRequirements.push('The posting has not been refreshed recently and may be out of date.');
  if (status === 'expired') missingRequirements.push('The posting is no longer listed by its source.');
  if (job.probableDuplicatePending === true) {
    missingRequirements.push('This looks like a duplicate of another job; decide whether to merge them.');
  }
  const filter = candidate.routeFilter ?? preferences.routeFilter;
  if (filter === 'easy_onsite' && job.route !== undefined && job.route.type === 'unknown') {
    missingRequirements.push('The application route is unknown; label it to use the Easy / on-site filter.');
  }

  const classification =
    dealBreakers.length > 0 ? 'excluded' : missingRequirements.length > 0 ? 'needs_review' : 'ready';

  const reasons: string[] = [...dealBreakers];
  for (const signal of Object.values(signals)) {
    if (signal.known) reasons.push(signal.explanation);
  }
  if (classification === 'needs_review') reasons.push(...missingRequirements);

  return {
    relevant,
    score,
    coverage,
    signals,
    classification,
    reasons: capList(reasons),
    missingRequirements: capList(missingRequirements),
    dealBreakers: capList(dealBreakers),
    autoEligible: false,
    autoBlockers: [],
  };
}

/** Anything that carries a job id and its match. */
export interface Rankable {
  job: { id: string };
  match: Pick<MatchResult, 'score' | 'coverage'>;
}

/**
 * Best first: higher score, then higher coverage (the same score backed by more evidence), then
 * the job id so equal results always come out in the same order. Returns a new array.
 */
export function rankResults<T extends Rankable>(results: readonly T[]): T[] {
  return [...results].sort(
    (a, b) =>
      b.match.score - a.match.score ||
      b.match.coverage - a.match.coverage ||
      (a.job.id < b.job.id ? -1 : a.job.id > b.job.id ? 1 : 0),
  );
}
