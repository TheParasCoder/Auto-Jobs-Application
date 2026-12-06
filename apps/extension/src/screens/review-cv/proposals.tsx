// What a newly read CV found. With no details yet: a preview and one big "Use these details". With
// details already saved: a newer CV never overwrites them; keep or take each field that differs.
import { useState, type ReactNode } from 'react';
import type { PendingProposal, ProfileData, ResumeExtraction } from '@jaa/contracts';
import { PROFILE_SCALAR_PATHS, type ProfileScalarPath } from '@jaa/contracts/enums';
import { BigButton, Button, Card, Checkbox, ErrorState, errorMessage, Skeleton } from '../../components';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation, useApiQuery } from '../../state/api';
import { RadioGroup } from '../preferences/choice';
import { countNewItems, SCALAR_LABELS, scalarText, type NewItemCounts } from './profile-data';
import './review-cv.css';

type Decision = 'keep' | 'take';

export interface ProposalCardProps {
  proposal: PendingProposal;
  /** The profile being edited; null when there is none yet (the proposal can then start it). */
  current: ProfileData | null;
  /** File name of the CV the proposal was read from, when known. */
  filename: string | null;
  disabled: boolean;
  /** "Fill in by hand instead" (only offered while there are no details yet). */
  onManual?: () => void;
}

export function ProposalCard({
  proposal,
  current,
  filename,
  disabled,
  onManual,
}: ProposalCardProps): ReactNode {
  const extraction = useApiQuery('resumeExtraction', { params: { resumeId: proposal.resumeId } });
  const fresh = current === null;
  const body =
    extraction.data === undefined ? (
      extraction.status === 'error' ? (
        <ErrorState
          error={extraction.error}
          title="We could not load what we found"
          onRetry={extraction.refetch}
          retryDisabled={disabled}
        />
      ) : (
        <Skeleton lines={3} label="Loading what we found in your CV" />
      )
    ) : (
      <ProposalChoices
        extraction={extraction.data}
        extractionId={proposal.extractionId}
        current={current}
        disabled={disabled}
        onManual={onManual}
      />
    );
  return (
    <Card
      tone={fresh ? 'primary' : 'info'}
      icon="sparkle"
      level={3}
      title={fresh ? 'We read your CV' : `Your newer CV has changes`}
    >
      <p className="jaa-hint">
        {fresh
          ? 'Here is what we found. Nothing is saved until you say so.'
          : `${filename ?? 'A newer CV'} differs from your details. Choose what to keep.`}
      </p>
      {body}
    </Card>
  );
}

const ITEM_WORDS: readonly [keyof Omit<NewItemCounts, 'total'>, string, string][] = [
  ['roles', 'job', 'jobs'],
  ['skills', 'skill', 'skills'],
  ['education', 'school', 'schools'],
  ['certifications', 'certificate', 'certificates'],
  ['languages', 'language', 'languages'],
  ['links', 'link', 'links'],
];

function describeNewItems(counts: NewItemCounts): string {
  return ITEM_WORDS.filter(([key]) => counts[key] > 0)
    .map(([key, one, many]) => `${counts[key]} ${counts[key] === 1 ? one : many}`)
    .join(', ');
}

const allItemCounts = (data: ProfileData): NewItemCounts => {
  const counts = {
    roles: data.roles.length,
    skills: data.skills.length,
    education: data.education.length,
    certifications: data.certifications.length,
    languages: data.languages.length,
    links: data.contact.links.length,
  };
  return { ...counts, total: Object.values(counts).reduce((sum, value) => sum + value, 0) };
};

function ProposalChoices({
  extraction,
  extractionId,
  current,
  disabled,
  onManual,
}: {
  extraction: ResumeExtraction;
  extractionId: string;
  current: ProfileData | null;
  disabled: boolean;
  onManual: (() => void) | undefined;
}): ReactNode {
  const proposed = extraction.data;
  const rows = PROFILE_SCALAR_PATHS.map((path) => ({
    path,
    current: current === null ? null : scalarText(current, path),
    proposed: scalarText(proposed, path),
  })).filter((row) => row.proposed !== null && row.proposed !== row.current);
  const counts = current === null ? allItemCounts(proposed) : countNewItems(current, proposed);

  // An empty field takes the proposal; a filled one is kept unless the candidate chooses otherwise.
  const [decisions, setDecisions] = useState<Partial<Record<ProfileScalarPath, Decision>>>({});
  const [addNewItems, setAddNewItems] = useState(true);
  const decisionOf = (row: (typeof rows)[number]): Decision =>
    decisions[row.path] ?? (row.current === null ? 'take' : 'keep');

  const after = { invalidate: [queryKey('profileGet'), queryKey('resumeList')] } as const;
  const apply = useApiMutation('profileApplyProposal', {
    ...after,
    onSuccess: () =>
      announce(current === null ? 'Your details are ready to check' : 'Your choices were saved'),
  });
  const dismiss = useApiMutation('profileDismissProposal', {
    ...after,
    onSuccess: () => announce('The changes were ignored'),
  });
  const busy = apply.isPending || dismiss.isPending;
  const failure = apply.error ?? dismiss.error;
  const params = { extractionId };

  const applyChoices = (): void => {
    dismiss.reset();
    const takeFields = rows.filter((row) => decisionOf(row) === 'take').map((row) => row.path);
    void apply.run({ params, body: { takeFields, addNewItems: current === null ? true : addNewItems } });
  };

  const problem =
    failure === undefined ? null : (
      <p className="jaa-field-error" role="alert">
        <span aria-hidden="true">! </span>
        {errorMessage(failure)}
      </p>
    );

  if (current === null) {
    const skills = proposed.skills.slice(0, 8);
    return (
      <>
        <dl className="jaa-rc-facts" aria-label="What we found">
          {rows
            .filter((row) => row.path !== 'summary')
            .map((row) => (
              <div key={row.path} className="jaa-rc-facts__row">
                <dt>{SCALAR_LABELS[row.path]}</dt>
                <dd className="jaa-rc-wrap">{row.proposed}</dd>
              </div>
            ))}
          {counts.total === 0 ? null : (
            <div className="jaa-rc-facts__row">
              <dt>Also found</dt>
              <dd>{describeNewItems(counts)}</dd>
            </div>
          )}
        </dl>
        {skills.length === 0 ? null : (
          <ul className="jaa-rc-skills" aria-label="Some of your skills">
            {skills.map((skill, index) => (
              <li key={skill.id} className={`jaa-rc-skill jaa-rc-skill--${index % 4}`}>
                {skill.label}
              </li>
            ))}
          </ul>
        )}
        {problem}
        <BigButton icon="check" busy={apply.isPending} disabled={disabled || busy} onClick={applyChoices}>
          Use these details
        </BigButton>
        {onManual === undefined ? null : (
          <div className="jaa-rc-center">
            <Button variant="ghost" size="sm" disabled={disabled || busy} onClick={onManual}>
              Fill in by hand instead
            </Button>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      {extraction.warnings.length === 0 ? null : (
        <ul className="jaa-rc-plain" aria-label="Notes about this file">
          {extraction.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      {rows.length === 0 && counts.total === 0 ? (
        <p>This CV has nothing new for your details.</p>
      ) : (
        <>
          {rows.map((row) => (
            <RadioGroup<Decision>
              key={row.path}
              legend={SCALAR_LABELS[row.path]}
              value={decisionOf(row)}
              options={[
                { value: 'keep', label: row.current === null ? 'Leave it empty' : `Keep: ${row.current}` },
                { value: 'take', label: `Use the new one: ${row.proposed ?? ''}` },
              ]}
              onChange={(decision) => setDecisions({ ...decisions, [row.path]: decision })}
              disabled={disabled || busy}
            />
          ))}
          {counts.total === 0 ? null : (
            <Checkbox
              label={`Also add: ${describeNewItems(counts)}`}
              checked={addNewItems}
              onCheckedChange={setAddNewItems}
              hint="Nothing you already have is changed or removed."
              disabled={disabled || busy}
            />
          )}
        </>
      )}
      {problem}
      <div className="jaa-row">
        <Button
          variant="primary"
          size="sm"
          busy={apply.isPending}
          disabled={disabled || busy}
          onClick={applyChoices}
        >
          Save my choices
        </Button>
        <Button
          size="sm"
          variant="ghost"
          busy={dismiss.isPending}
          disabled={disabled || busy}
          onClick={() => {
            apply.reset();
            void dismiss.run({ params });
          }}
        >
          Ignore these changes
        </Button>
      </div>
    </>
  );
}
