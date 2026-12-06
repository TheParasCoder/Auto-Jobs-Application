import type {
  AnswerRecord,
  Preferences,
  ProfileData,
  QuestionnaireItem,
  QuestionnaireItemState,
  QuestionnaireStatus,
} from '@jaa/contracts';

import { findAnswer, findRelocationAnswer, isAnswerExpired } from '../answers/lookup';
import { locationFromTarget, locationsMatch } from '../location/match';
import { suggestTitles } from '../roles/suggest-titles';

function item(id: string, required: boolean, state: QuestionnaireItemState): QuestionnaireItem {
  return { id, required, satisfied: state !== 'missing', state };
}

/** A saved record satisfies its item in any state (answered, withheld or "not sure"); an expired one does not. */
function recordState(record: AnswerRecord | null, now: Date): QuestionnaireItemState {
  return record === null || isAnswerExpired(record, now) ? 'missing' : record.state;
}

function preferenceState(present: boolean): QuestionnaireItemState {
  return present ? 'answered' : 'missing';
}

/**
 * The questionnaire that must be complete before any application work (10-domain section 4).
 * One item per fact; per-country and per-destination items carry a `:<scope>` suffix
 * (`work_authorization:AE`, `relocation:AE:Dubai`). Current compensation is optional and is never
 * required, estimated or invented. `complete` is true when every required item is satisfied.
 */
export function questionnaireStatus(
  profile: ProfileData | null,
  preferences: Preferences,
  answers: readonly AnswerRecord[],
  now: Date,
): QuestionnaireStatus {
  const items: QuestionnaireItem[] = [];

  const hasTitles =
    preferences.targetTitles.length > 0 ||
    (preferences.useSuggestedTitles && profile !== null && suggestTitles(profile, 1).length > 0);
  items.push(item('target_titles', true, preferenceState(hasTitles)));
  items.push(item('target_locations', true, preferenceState(preferences.locations.length > 0)));
  items.push(item('work_modes', true, preferenceState(preferences.workModes.length > 0)));
  items.push(item('employment_types', true, preferenceState(preferences.employmentTypes.length > 0)));

  // General willingness is a preference; each destination is its own relocation answer.
  const willing = preferences.relocation.willing;
  items.push(
    item(
      'relocation',
      true,
      willing === 'unknown' ? 'missing' : willing === 'prefer_not_to_say' ? 'prefer_not_to_say' : 'answered',
    ),
  );
  const home = profile?.contact.location.value ?? null;
  const destinationsRequired = willing === 'yes' || willing === 'conditional';
  const seenDestinations = new Set<string>();
  for (const target of preferences.locations) {
    const place = locationFromTarget(target);
    // Where the candidate already lives is not a relocation.
    if (home !== null && (home.country !== null || home.city !== null) && locationsMatch(home, place))
      continue;
    const id =
      target.city === null ? `relocation:${target.country}` : `relocation:${target.country}:${target.city}`;
    if (seenDestinations.has(id)) continue;
    seenDestinations.add(id);
    const record = findRelocationAnswer(answers, target);
    items.push(item(id, destinationsRequired, recordState(record, now)));
  }

  items.push(item('experience_total', true, recordState(findAnswer(answers, 'experience.total', {}), now)));

  const market = preferences.market.country;
  const expected =
    (market === null ? null : findAnswer(answers, 'compensation.expected', { country: market })) ??
    findAnswer(answers, 'compensation.expected', {});
  items.push(item('compensation_expected', true, recordState(expected, now)));
  const current =
    (market === null ? null : findAnswer(answers, 'compensation.current', { country: market })) ??
    findAnswer(answers, 'compensation.current', {});
  items.push(item('compensation_current', false, recordState(current, now)));

  items.push(item('notice_period', true, recordState(findAnswer(answers, 'notice_period', {}), now)));
  items.push(item('earliest_start', true, recordState(findAnswer(answers, 'earliest_start', {}), now)));

  const countries = [...new Set(preferences.locations.map((l) => l.country))].sort();
  for (const country of countries) {
    items.push(
      item(
        `work_authorization:${country}`,
        true,
        recordState(findAnswer(answers, 'work_authorization', { country }), now),
      ),
    );
  }
  for (const country of countries) {
    items.push(
      item(
        `sponsorship_required:${country}`,
        true,
        recordState(findAnswer(answers, 'sponsorship_required', { country }), now),
      ),
    );
  }

  return { complete: items.every((i) => !i.required || i.satisfied), items };
}

/** Ids of the required items that are still open. */
export function missingQuestionnaireItems(status: QuestionnaireStatus): string[] {
  return status.items.filter((i) => i.required && !i.satisfied).map((i) => i.id);
}
