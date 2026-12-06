// What a newly read CV proposes. A proposal never overwrites the profile: the candidate keeps or
// takes each differing field, decides whether new list items are added, or dismisses it.
import { useState, type ReactNode } from 'react';
import type { PendingProposal, ProfileData, ResumeExtraction } from '@jaa/contracts';
import { PROFILE_SCALAR_PATHS, type ProfileScalarPath } from '@jaa/contracts/enums';
import { Button, Checkbox, ErrorState, errorMessage, Skeleton } from '../../components';
import { formatDateTime } from '../../lib/format';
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
}

export function ProposalCard({ proposal, current, filename, disabled }: ProposalCardProps): ReactNode {
  const extraction = useApiQuery('resumeExtraction', { params: { resumeId: proposal.resumeId } });
  const headingId = `jaa-rc-proposal-${proposal.extractionId}`;
  const source = filename ?? 'a newer CV';

  return (
    <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby={headingId}>
      <h3 id={headingId}>
        {current === null ? `Details read from ${source}` : `Changes proposed by ${source}`}
      </h3>
      <p className="jaa-hint">
        Read {formatDateTime(proposal.createdAt)}. Nothing in your profile changes until you choose.
      </p>
      {extraction.data === undefined ? (
        extraction.status === 'error' ? (
          <ErrorState
            error={extraction.error}
            title="The proposal could not be loaded"
            onRetry={extraction.refetch}
            retryDisabled={disabled}
          />
        ) : (
          <Skeleton lines={3} label="Loading what was read from the CV" />
        )
      ) : (
        <ProposalChoices
          extraction={extraction.data}
          extractionId={proposal.extractionId}
          current={current}
          disabled={disabled}
        />
      )}
    </section>
  );
}

const ITEM_WORDS: readonly [keyof Omit<NewItemCounts, 'total'>, string, string][] = [
  ['roles', 'role', 'roles'],
  ['skills', 'skill', 'skills'],
  ['education', 'education entry', 'education entries'],
  ['certifications', 'certification', 'certifications'],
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
}: {
  extraction: ResumeExtraction;
  extractionId: string;
  current: ProfileData | null;
  disabled: boolean;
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
    onSuccess: () => announce('Your choices were applied to the profile draft'),
  });
  const dismiss = useApiMutation('profileDismissProposal', {
    ...after,
    onSuccess: () => announce('The proposal was dismissed'),
  });
  const busy = apply.isPending || dismiss.isPending;
  const failure = apply.error ?? dismiss.error;
  const params = { extractionId };

  const applyChoices = (): void => {
    dismiss.reset();
    const takeFields = rows.filter((row) => decisionOf(row) === 'take').map((row) => row.path);
    void apply.run({ params, body: { takeFields, addNewItems: current === null ? true : addNewItems } });
  };

  return (
    <>
      {extraction.warnings.length === 0 ? null : (
        <div>
          <p className="jaa-label">Notes from reading the file</p>
          <ul className="jaa-rc-plain">
            {extraction.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      {current === null ? (
        <>
          <ul className="jaa-rc-plain" aria-label="Details that were read">
            {rows.map((row) => (
              <li key={row.path}>
                <span className="jaa-label">{SCALAR_LABELS[row.path]}: </span>
                <span className="jaa-rc-wrap">{row.proposed}</span>
              </li>
            ))}
            {counts.total === 0 ? null : <li>{describeNewItems(counts)}</li>}
          </ul>
          <p className="jaa-hint">
            Everything arrives unconfirmed. You check, correct and confirm each entry before approving.
          </p>
        </>
      ) : rows.length === 0 && counts.total === 0 ? (
        <p>This CV adds nothing that is not already in your profile.</p>
      ) : (
        <>
          {rows.map((row) => (
            <RadioGroup<Decision>
              key={row.path}
              legend={SCALAR_LABELS[row.path]}
              value={decisionOf(row)}
              options={[
                { value: 'keep', label: row.current === null ? 'Keep it empty' : `Keep: ${row.current}` },
                { value: 'take', label: `Take from the new CV: ${row.proposed ?? ''}` },
              ]}
              onChange={(decision) => setDecisions({ ...decisions, [row.path]: decision })}
              disabled={disabled || busy}
            />
          ))}
          {counts.total === 0 ? (
            <p className="jaa-hint">The new CV lists no entries that your profile does not already have.</p>
          ) : (
            <Checkbox
              label={`Add the new entries: ${describeNewItems(counts)}`}
              checked={addNewItems}
              onCheckedChange={setAddNewItems}
              hint="They are added unconfirmed. Nothing already in your profile is changed or removed."
              disabled={disabled || busy}
            />
          )}
        </>
      )}

      {failure === undefined ? null : (
        <p className="jaa-field-error" role="alert">
          <span aria-hidden="true">! </span>
          {errorMessage(failure)}
        </p>
      )}
      <div className="jaa-row">
        <Button
          variant="primary"
          size="sm"
          busy={apply.isPending}
          disabled={disabled || busy}
          onClick={applyChoices}
        >
          {current === null ? 'Start my profile from this CV' : 'Apply my choices'}
        </Button>
        <Button
          size="sm"
          busy={dismiss.isPending}
          disabled={disabled || busy}
          onClick={() => {
            apply.reset();
            void dismiss.run({ params });
          }}
        >
          Dismiss this proposal
        </Button>
      </div>
    </>
  );
}
