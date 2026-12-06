import { roleFamilyOf } from '@jaa/domain';

const TITLE_WORDS =
  /\b(?:engineer|developer|programmer|administrator|admin|technician|analyst|specialist|consultant|manager|architect|designer|officer|executive|associate|assistant|coordinator|co-ordinator|director|supervisor|operator|scientist|tester|intern|trainee|apprentice|lead|head|chief|president|founder|co-founder|owner|partner|advisor|adviser|instructor|teacher|lecturer|professor|tutor|researcher|accountant|auditor|recruiter|representative|agent|clerk|nurse|writer|editor|strategist|planner|controller|buyer|devops|sre|cto|ceo|cfo|coo|freelancer|support|helpdesk|sysadmin)\b/iu;

/** True when the text reads like a job title rather than an employer, a place or a sentence. */
export function looksLikeTitle(text: string): boolean {
  if (text.length > 120) return false;
  return TITLE_WORDS.test(text) || roleFamilyOf(text) !== null;
}

const TITLE_NOTE =
  /\s*[([](?:part[- ]time|full[- ]time|contract|contractor|internship|intern|freelance|temporary|temp|remote|hybrid|on[- ]site|volunteer|seasonal)[)\]]\s*$/iu;

/** "AV Support Technician (part-time)" → "AV Support Technician": an employment note is not part of the title. */
export function stripTitleNote(title: string): string {
  const stripped = title.replace(TITLE_NOTE, '').trim();
  return stripped === '' ? title.trim() : stripped;
}
