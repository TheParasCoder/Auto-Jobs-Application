import type { Evidence, ProfileSkill } from '@jaa/contracts';
import { MAX_PROFILE_SKILLS, MAX_SHORT_TEXT } from '@jaa/contracts';
import { customSkillId, findSkills, skillLabel } from '@jaa/domain';

import { CONFIDENCE } from './confidence';
import type { Ln } from './lines';
import {
  addEvidence,
  collapse,
  evidenceAt,
  hasLetter,
  joinBlock,
  locateInBlock,
  splitLn,
  stripBullet,
  sub,
  wordCount,
} from './lines';

type SkillDraft = Omit<ProfileSkill, 'id'>;

const EVIDENCE_PER_SKILL = 3;
const TOKEN_SEPARATOR = /[,;|•·●▪\t]|\s{3,}/gu;
const HAS_SEPARATOR = /[,;|•·●▪]/u;
const ENDS_WITH_SEPARATOR = /[,;|•·●▪:]\s*$/u;
const GROUP_LABEL = /^([\p{L}][\p{L} &/+-]{0,40}?)\s*(?:[:：]\s+|\t)(?=\S)/u;
const NOT_A_SKILL = /^(?:and|or|etc|others?|more|various|including|e\.g|i\.e|n\/a|none)\.?$/iu;

class SkillSet {
  private readonly byId = new Map<string, SkillDraft>();

  public add(skillId: string, label: string, confidence: number, evidence: Evidence): void {
    const have = this.byId.get(skillId);
    if (have === undefined) {
      if (this.byId.size >= MAX_PROFILE_SKILLS) return;
      this.byId.set(skillId, {
        origin: 'extracted',
        confirmed: false,
        confidence,
        evidence: [evidence],
        skillId,
        label: label.slice(0, MAX_SHORT_TEXT),
      });
      return;
    }
    addEvidence(have.evidence, [evidence], EVIDENCE_PER_SKILL);
    if (have.confidence !== null && confidence > have.confidence) have.confidence = confidence;
  }

  public has(skillId: string): boolean {
    return this.byId.has(skillId);
  }

  public list(): SkillDraft[] {
    return [...this.byId.values()];
  }
}

/** Glues a wrapped PDF line of a comma list to the line it continues ("…, Windows" + "Server, Wi-Fi"). */
function logicalLines(lines: readonly Ln[], isPdf: boolean): Ln[][] {
  const groups: Ln[][] = [];
  for (const ln of lines) {
    const previous = groups[groups.length - 1];
    const tail = previous?.[previous.length - 1];
    const continues =
      isPdf &&
      previous !== undefined &&
      tail !== undefined &&
      HAS_SEPARATOR.test(tail.text) &&
      !ENDS_WITH_SEPARATOR.test(tail.text) &&
      !GROUP_LABEL.test(ln.text) &&
      !stripBullet(ln).bullet;
    if (continues) previous.push(ln);
    else groups.push([ln]);
  }
  return groups;
}

function cleanToken(text: string): string {
  return collapse(text.replace(/^[\s([{"'“”-]+|[\s)\]}"'“”.]+$/gu, ''));
}

function customCandidate(token: string): string | null {
  const text = cleanToken(token);
  if (text.length < 2 || text.length > 40 || !hasLetter(text) || wordCount(text) > 4) return null;
  if (/[()[\]{}:@]/u.test(text) || /[.!?]$/u.test(text) || NOT_A_SKILL.test(text)) return null;
  return text;
}

function addFromSkillsSection(
  set: SkillSet,
  lines: readonly Ln[],
  isPdf: boolean,
  cvAssetId: string | null,
): void {
  for (const group of logicalLines(lines, isPdf)) {
    const head = group[0];
    if (head === undefined) continue;
    // A bold line without any known skill is a sub-heading or the header row of a skills table.
    if (group.length === 1 && head.src.bold && findSkills(head.text).length === 0) continue;

    const views = group.map((ln, i) => {
      const view = stripBullet(ln).ln;
      if (i > 0) return view;
      const label = GROUP_LABEL.exec(view.text);
      return label === null ? view : sub(view, label[0].length);
    });
    const block = joinBlock(views, ' ');
    const blockLn: Ln = { text: block.text, src: head.src, offset: 0 };
    for (const token of splitLn(blockLn, TOKEN_SEPARATOR)) {
      const where = locateInBlock(block, token.offset);
      if (where === null) continue;
      const matches = findSkills(token.text);
      if (matches.length === 0) {
        const label = customCandidate(token.text);
        const id = label === null ? null : customSkillId(label);
        if (label !== null && id !== null) {
          set.add(id, label, CONFIDENCE.low, evidenceAt(where.ln, cvAssetId, where.index, token.text.length));
        }
        continue;
      }
      const printed = cleanToken(token.text);
      const usePrinted = matches.length === 1 && wordCount(printed) <= 4 && !/[()[\]:]/u.test(printed);
      for (const match of matches) {
        const at = locateInBlock(block, token.offset + match.index) ?? where;
        set.add(
          match.skillId,
          usePrinted ? printed : skillLabel(match.skillId),
          CONFIDENCE.high,
          evidenceAt(at.ln, cvAssetId, at.index, match.length),
        );
      }
    }
  }
}

function addFromText(
  set: SkillSet,
  lines: readonly Ln[],
  confidence: number,
  cvAssetId: string | null,
): void {
  if (lines.length === 0) return;
  const block = joinBlock(lines, ' ');
  for (const match of findSkills(block.text)) {
    const at = locateInBlock(block, match.index);
    if (at === null) continue;
    set.add(
      match.skillId,
      skillLabel(match.skillId),
      confidence,
      evidenceAt(at.ln, cvAssetId, at.index, match.length),
    );
  }
}

export interface SkillSources {
  skillsSection: readonly Ln[];
  /** One entry per role: its title and description lines. */
  roleTexts: readonly (readonly Ln[])[];
  certifications: readonly Ln[];
  projects: readonly Ln[];
  isPdf: boolean;
}

/**
 * Skills with evidence: first the skills section in printed order (known skills, then unknown tokens
 * as `custom:<slug>` with a lower confidence), then skills only mentioned in role, certification and
 * project text.
 */
export function extractSkills(sources: SkillSources, cvAssetId: string | null): SkillDraft[] {
  const set = new SkillSet();
  addFromSkillsSection(set, sources.skillsSection, sources.isPdf, cvAssetId);
  for (const lines of sources.roleTexts) addFromText(set, lines, CONFIDENCE.good, cvAssetId);
  addFromText(set, sources.certifications, CONFIDENCE.medium, cvAssetId);
  addFromText(set, sources.projects, CONFIDENCE.medium, cvAssetId);
  return set.list();
}
