import type { ProfileData } from '@jaa/contracts';
import { ProfileDataSchema, ProfileKitSchema } from '@jaa/contracts';
import { describe, expect, it } from 'vitest';

import {
  buildProfileKit,
  confirmProfile,
  emptyProfile,
  fieldHasValue,
  headlineSuggestion,
  isProfileEmpty,
  markUserEdits,
  mergeProposal,
  withRecomputedExperience,
} from './index';
import { answer, ashaAnswers, ashaProfile, evidence, extracted, NOW } from './test-data';

const KEEP = { takeFields: [], addNewItems: true } as const;

/** What a second, newer CV yields: different contact details, one known and one new role, a new skill. */
function newProposal(): ProfileData {
  const proposal = ashaProfile();
  proposal.contact.fullName = extracted('Asha R. Verma', 'Asha R. Verma', false);
  proposal.contact.phone = extracted('+971 50 555 0100', '+971 50 555 0100', false);
  proposal.headline = extracted('Senior IT Support Engineer', 'Senior IT Support Engineer', false);
  proposal.summary = extracted('Seven years in IT support.', 'Seven years in IT support.', false);
  proposal.roles = [
    // Same role as role-1, written slightly differently, with a colliding id.
    {
      ...proposal.roles[0]!,
      id: 'role-2',
      title: 'Senior IT Support Engineer',
      employer: 'ACME Networks',
      confirmed: false,
    },
    {
      id: 'role-1',
      origin: 'extracted',
      confirmed: true,
      confidence: 0.8,
      evidence: [evidence('Helpdesk Engineer, Initech')],
      title: 'Helpdesk Engineer',
      employer: 'Initech',
      location: null,
      start: '2019-01',
      end: '2020-05',
      description: null,
      skills: [],
    },
  ];
  proposal.skills = [
    { ...proposal.skills[0]!, id: 'skill-x', skillId: 'Fortinet' },
    {
      id: 'skill-1',
      origin: 'extracted',
      confirmed: true,
      confidence: 0.7,
      evidence: [evidence('Crestron')],
      skillId: 'crestron',
      label: 'Crestron',
    },
  ];
  proposal.experience.snapshotDate = '2026-12-06';
  return proposal;
}

describe('emptyProfile', () => {
  it('is a valid profile with no facts, and a fresh object every time', () => {
    const empty = emptyProfile();
    expect(ProfileDataSchema.safeParse(empty).success).toBe(true);
    expect(isProfileEmpty(empty)).toBe(true);
    expect(isProfileEmpty(ashaProfile())).toBe(false);
    empty.roles.push(ashaProfile().roles[0]!);
    expect(emptyProfile().roles).toEqual([]);
    expect(fieldHasValue({ value: '  ' })).toBe(false);
    expect(fieldHasValue({ value: 'x' })).toBe(true);
  });
});

describe('mergeProposal', () => {
  it('fills an empty profile from the proposal, unconfirmed', () => {
    const merged = mergeProposal(emptyProfile(), ashaProfile(), KEEP);
    expect(merged.contact.fullName).toMatchObject({
      value: 'Asha Verma',
      origin: 'extracted',
      confirmed: false,
    });
    expect(merged.roles.map((r) => r.id)).toEqual(['role-1', 'role-2']);
    expect(merged.roles.every((r) => !r.confirmed)).toBe(true);
    expect(merged.skills).toHaveLength(8);
    expect(merged.experience.suggestedTotalMonths).toBe(79);
    expect(ProfileDataSchema.safeParse(merged).success).toBe(true);
  });

  it('user edits survive a new proposal', () => {
    const current = markUserEdits(ashaProfile(), {
      ...ashaProfile(),
      contact: {
        ...ashaProfile().contact,
        fullName: { ...ashaProfile().contact.fullName, value: 'Asha Verma-Rao' },
      },
    });
    expect(current.contact.fullName.origin).toBe('user');
    const merged = mergeProposal(current, newProposal(), KEEP);
    expect(merged.contact.fullName).toEqual(current.contact.fullName);
    // Confirmed extractions are protected the same way.
    expect(merged.contact.phone.value).toBe('+91 98765 43210');
    expect(merged.headline.value).toBe('IT Support Engineer · 6 years');
    // The summary was empty, so the proposal fills it, unconfirmed.
    expect(merged.summary).toMatchObject({ value: 'Seven years in IT support.', confirmed: false });
  });

  it('takes the proposal for a protected field only when the candidate chose it', () => {
    const merged = mergeProposal(ashaProfile(), newProposal(), {
      takeFields: ['contact.phone'],
      addNewItems: true,
    });
    expect(merged.contact.phone).toMatchObject({ value: '+971 50 555 0100', confirmed: true });
    expect(merged.contact.fullName.value).toBe('Asha Verma');
    // Choosing a field the proposal has no value for changes nothing.
    const proposal = newProposal();
    proposal.contact.email = {
      value: null,
      confidence: null,
      evidence: [],
      origin: 'extracted',
      confirmed: false,
    };
    expect(
      mergeProposal(ashaProfile(), proposal, { takeFields: ['contact.email'], addNewItems: true }).contact
        .email.value,
    ).toBe('asha.verma@example.com');
  });

  it('replaces an unreviewed older extraction with the newer one', () => {
    const current = ashaProfile();
    current.contact.phone.confirmed = false;
    expect(mergeProposal(current, newProposal(), KEEP).contact.phone.value).toBe('+971 50 555 0100');
  });

  it('adds new list items unconfirmed, keeps existing ones untouched and deletes nothing', () => {
    const current = ashaProfile();
    const merged = mergeProposal(current, newProposal(), KEEP);
    // Existing items are identical and first.
    expect(merged.roles.slice(0, 2)).toEqual(current.roles);
    expect(merged.skills.slice(0, 8)).toEqual(current.skills);
    expect(merged.certifications).toEqual(current.certifications);
    expect(merged.contact.links).toEqual(current.contact.links);
    // The role that only differs in seniority and company casing is the same role.
    expect(merged.roles).toHaveLength(3);
    const added = merged.roles[2]!;
    expect(added).toMatchObject({ title: 'Helpdesk Engineer', confirmed: false });
    // Its id collided with an existing one and was made unique.
    expect(added.id).toBe('role-1-2');
    expect(new Set(merged.roles.map((r) => r.id)).size).toBe(3);
    // Skill ids match case-insensitively; the new skill is added unconfirmed with a unique id.
    expect(merged.skills).toHaveLength(9);
    expect(merged.skills[8]).toMatchObject({ skillId: 'crestron', confirmed: false, id: 'skill-1-2' });
    // The experience suggestion is recomputed for the merged roles.
    expect(merged.experience.snapshotDate).toBe('2026-12-06');
    expect(merged.experience.intervals.map((i) => i.roleId).sort()).toEqual(['role-1', 'role-1-2', 'role-2']);
    // 2019-01 to 2026-12 without a gap: adjacent ranges merge.
    expect(merged.experience.suggestedTotalMonths).toBe(96);
    expect(ProfileDataSchema.safeParse(merged).success).toBe(true);
  });

  it('adds nothing to lists when the candidate declined new items', () => {
    const current = ashaProfile();
    const merged = mergeProposal(current, newProposal(), { takeFields: [], addNewItems: false });
    expect(merged.roles).toEqual(current.roles);
    expect(merged.skills).toEqual(current.skills);
    expect(merged.experience).toEqual(current.experience);
  });

  it('is idempotent and does not mutate its inputs', () => {
    const current = ashaProfile();
    const proposal = newProposal();
    const once = mergeProposal(current, proposal, KEEP);
    expect(current).toEqual(ashaProfile());
    expect(proposal).toEqual(newProposal());
    expect(mergeProposal(once, proposal, KEEP)).toEqual(once);
  });
});

describe('markUserEdits', () => {
  it("marks a changed scalar as the user's and drops its evidence and confidence", () => {
    const next = ashaProfile();
    next.contact.phone = { ...next.contact.phone, value: '+971 50 555 0100' };
    const saved = markUserEdits(ashaProfile(), next);
    expect(saved.contact.phone).toEqual({
      value: '+971 50 555 0100',
      confidence: null,
      evidence: [],
      origin: 'user',
      confirmed: true,
    });
    expect(saved.contact.email).toEqual(ashaProfile().contact.email);
  });

  it('ignores client-sent provenance on untouched fields but honours the confirmation flag', () => {
    const next = ashaProfile();
    next.contact.email = {
      ...next.contact.email,
      evidence: [evidence('forged')],
      confidence: 1,
      origin: 'user',
      confirmed: false,
    };
    next.skills[0] = { ...next.skills[0]!, evidence: [evidence('forged')], origin: 'manual', confidence: 1 };
    const saved = markUserEdits(ashaProfile(), next);
    expect(saved.contact.email).toEqual({ ...ashaProfile().contact.email, confirmed: false });
    expect(saved.skills[0]).toEqual(ashaProfile().skills[0]);
  });

  it('drops client-sent evidence on fields and items the candidate changed or added', () => {
    const next = ashaProfile();
    next.headline = {
      value: 'Network Engineer',
      confidence: 0.99,
      evidence: [evidence('forged')],
      origin: 'extracted',
      confirmed: false,
    };
    next.roles[0] = { ...next.roles[0]!, title: 'IT Support Lead', evidence: [evidence('forged')] };
    next.skills.push({
      id: 'skill-new',
      origin: 'extracted',
      confirmed: false,
      confidence: 0.9,
      evidence: [evidence('forged')],
      skillId: 'crestron',
      label: 'Crestron',
    });
    const saved = markUserEdits(ashaProfile(), next);
    expect(saved.headline).toEqual({
      value: 'Network Engineer',
      confidence: null,
      evidence: [],
      origin: 'user',
      confirmed: true,
    });
    expect(saved.roles[0]).toMatchObject({
      title: 'IT Support Lead',
      origin: 'user',
      confirmed: true,
      confidence: null,
      evidence: [],
    });
    expect(saved.roles[1]).toEqual(ashaProfile().roles[1]);
    expect(saved.skills[8]).toMatchObject({
      skillId: 'crestron',
      origin: 'user',
      confirmed: true,
      confidence: null,
      evidence: [],
    });
  });

  it('clearing a field empties it; removing an item removes it', () => {
    const next = ashaProfile();
    next.contact.phone = { ...next.contact.phone, value: '  ' };
    next.certifications = [];
    const saved = markUserEdits(ashaProfile(), next);
    expect(saved.contact.phone).toEqual({
      value: null,
      confidence: null,
      evidence: [],
      origin: 'user',
      confirmed: false,
    });
    expect(saved.certifications).toEqual([]);
  });

  it("recomputes the experience suggestion when role dates change and never trusts the client's figure", () => {
    const forged = ashaProfile();
    forged.experience.suggestedTotalMonths = 480;
    expect(markUserEdits(ashaProfile(), forged).experience).toEqual(ashaProfile().experience);

    const next = ashaProfile();
    next.roles[1] = { ...next.roles[1]!, start: '2021-06' };
    const saved = markUserEdits(ashaProfile(), next);
    // 2021-06 to 2026-12, both months included.
    expect(saved.experience.suggestedTotalMonths).toBe(67);
    expect(saved.experience.snapshotDate).toBe('2026-12-01');
  });

  it('treats everything as user-entered when there is no stored profile, and keeps ids unique', () => {
    const next = ashaProfile();
    next.skills[1] = { ...next.skills[1]!, id: 'skill-1' };
    const saved = markUserEdits(null, next);
    expect(saved.contact.fullName).toMatchObject({ origin: 'user', confirmed: true, evidence: [] });
    expect(saved.roles.every((r) => r.origin === 'user' && r.evidence.length === 0)).toBe(true);
    expect(saved.skills.map((s) => s.id).slice(0, 2)).toEqual(['skill-1', 'skill-1-2']);
    expect(ProfileDataSchema.safeParse(saved).success).toBe(true);
  });

  it('recomputes experience on request and confirms everything on approval', () => {
    const recomputed = withRecomputedExperience(ashaProfile(), new Date('2027-06-15T00:00:00.000Z'));
    expect(recomputed.experience).toMatchObject({ suggestedTotalMonths: 85, snapshotDate: '2027-06-15' });

    const draft = mergeProposal(emptyProfile(), ashaProfile(), KEEP);
    const approved = confirmProfile(draft);
    expect(approved.contact.fullName.confirmed).toBe(true);
    expect(approved.summary.confirmed).toBe(false);
    expect(
      [...approved.roles, ...approved.skills, ...approved.certifications].every((i) => i.confirmed),
    ).toBe(true);
    expect(approved.roles[0]?.evidence).toEqual(draft.roles[0]?.evidence);
  });
});

describe('buildProfileKit', () => {
  it('flattens the approved profile and lists only answers the candidate gave and allows to reuse', () => {
    const answers = [
      ...ashaAnswers(),
      answer('experience.skill', { skillId: 'cisco' }, { months: 40 }, { reusePermission: 'never' }),
      answer(
        'experience.skill',
        { skillId: 'dns' },
        { months: 12 },
        { expiresAt: '2026-01-01T00:00:00.000Z' },
      ),
    ];
    const kit = buildProfileKit(ashaProfile(), answers, {
      now: NOW,
      cv: { resumeId: '9d2f6c1e-3b4a-4c5d-8e6f-7a8b9c0d1e2f', filename: 'asha-verma-cv.pdf' },
    });
    expect(ProfileKitSchema.safeParse(kit).success).toBe(true);
    expect(kit.contact).toMatchObject({ fullName: 'Asha Verma', location: 'Bengaluru, India' });
    expect(kit.summary).toBeNull();
    expect(kit.experience).toHaveLength(2);
    expect(kit.cv?.filename).toBe('asha-verma-cv.pdf');
    const labels = kit.answers.map((a) => a.label);
    expect(labels).toContain('Relocation: Dubai, United Arab Emirates');
    expect(labels).toContain('Experience: Fortinet');
    // Withheld current pay, the never-reuse answer and the expired one are not offered.
    expect(labels.some((l) => l.startsWith('Current compensation'))).toBe(false);
    expect(labels).not.toContain('Experience: Cisco');
    expect(labels).not.toContain('Experience: DNS');
    expect(kit.answers.find((a) => a.label.startsWith('Expected compensation'))?.display).toBe(
      'AED 15,000 per month (gross, base pay)',
    );
    expect(buildProfileKit(ashaProfile(), [...answers].reverse(), { now: NOW }).answers).toEqual(kit.answers);
    expect(buildProfileKit(emptyProfile(), []).cv).toBeNull();
  });
});

describe('headlineSuggestion', () => {
  it('uses the most recent role and whole years of experience', () => {
    expect(headlineSuggestion(ashaProfile())).toBe('IT Support Engineer · 6 years');
    expect(headlineSuggestion(ashaProfile(), 12)).toBe('IT Support Engineer · 1 year');
    expect(headlineSuggestion(ashaProfile(), 7)).toBe('IT Support Engineer');
    expect(headlineSuggestion(emptyProfile())).toBeNull();
    const past = ashaProfile();
    past.roles[0] = { ...past.roles[0]!, end: '2021-01' };
    expect(headlineSuggestion(past)).toBe('Network Support Technician · 6 years');
  });
});
