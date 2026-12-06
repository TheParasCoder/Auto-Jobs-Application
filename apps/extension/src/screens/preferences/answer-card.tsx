import { useId, useState, type ReactNode } from 'react';
import type { AnswerInput, AnswerRecord } from '@jaa/contracts';
import { Badge, Button, Disclosure, errorMessage } from '../../components';
import { formatDate } from '../../lib/format';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation } from '../../state/api';
import { describeAnswer, isExpired, type AnswerCommon } from './answers';
import { dateFromExpiresAt, expiresAtFromDate, ReuseControls, type ReuseSettings } from './choice';
import './preferences.css';

export const AFTER_ANSWER_CHANGE = [queryKey('answersList'), queryKey('questionnaireGet')] as const;

export interface AnswerCardProps {
  title: string;
  /** What the answer is about, lower case, for accessible names: "expected pay". */
  subject: string;
  record: AnswerRecord | null;
  /** Not part of the required questionnaire. */
  optional?: boolean;
  /** Offline or otherwise read-only. */
  disabled: boolean;
  /** The editor fields. */
  children: ReactNode;
  /**
   * Validates the editor and returns the body for `answerPut`, or null when something is missing
   * (the editor then shows its own messages).
   */
  buildInput: (common: AnswerCommon) => AnswerInput | null;
}

function StatusBadge({ record, optional }: { record: AnswerRecord | null; optional: boolean }): ReactNode {
  const [now] = useState(() => Date.now());
  if (record === null) {
    return optional ? <Badge>Optional</Badge> : <Badge tone="warning">Not answered</Badge>;
  }
  if (isExpired(record, now)) return <Badge tone="warning">Expired, answer again</Badge>;
  if (record.state === 'prefer_not_to_say') return <Badge tone="info">Saved: prefer not to say</Badge>;
  if (record.state === 'unknown') return <Badge tone="info">Saved: not sure yet</Badge>;
  return <Badge tone="success">Saved</Badge>;
}

/**
 * One verified answer: its editor, the reuse permission, an optional expiry, and Save / Remove.
 * Saving always replaces the active record for the same key and scope.
 */
export function AnswerCard({
  title,
  subject,
  record,
  optional = false,
  disabled,
  children,
  buildInput,
}: AnswerCardProps): ReactNode {
  const headingId = useId();
  const [reuse, setReuse] = useState<ReuseSettings>({
    reusePermission: record?.reusePermission ?? 'always',
    expiresOn: dateFromExpiresAt(record?.expiresAt ?? null),
  });
  const [invalid, setInvalid] = useState(false);
  const put = useApiMutation('answerPut', { invalidate: AFTER_ANSWER_CHANGE });
  const remove = useApiMutation('answerDelete', { invalidate: AFTER_ANSWER_CHANGE });
  const busy = put.isPending || remove.isPending;
  const failure = put.error ?? remove.error;

  const save = async (): Promise<void> => {
    const expiresAt = reuse.expiresOn === '' ? null : expiresAtFromDate(reuse.expiresOn);
    const input =
      reuse.expiresOn !== '' && expiresAt === null
        ? null
        : buildInput({ reusePermission: reuse.reusePermission, expiresAt });
    if (input === null) {
      setInvalid(true);
      announce(`${title} was not saved. Check the marked fields.`);
      return;
    }
    setInvalid(false);
    remove.reset();
    const result = await put.run({ body: input });
    announce(result.ok ? `${title} saved` : `${title} could not be saved`);
  };

  const removeRecord = async (): Promise<void> => {
    if (record === null) return;
    put.reset();
    const result = await remove.run({ params: { answerId: record.id } });
    announce(result.ok ? `${title} removed` : `${title} could not be removed`);
  };

  return (
    <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby={headingId}>
      <div className="jaa-pf-card-head">
        <h4 id={headingId}>{title}</h4>
        <StatusBadge record={record} optional={optional} />
      </div>
      {record === null ? null : (
        <p className="jaa-hint">
          Saved: {describeAnswer(record)}
          {record.expiresAt === null ? '' : ` · valid until ${formatDate(record.expiresAt)}`}
        </p>
      )}
      {children}
      <Disclosure summary="Answer settings" hint="When we may use it, and until when">
        <ReuseControls subject={subject} value={reuse} onChange={setReuse} disabled={disabled || busy} />
      </Disclosure>
      {invalid ? (
        <p className="jaa-field-error" role="alert">
          <span aria-hidden="true">! </span>
          Not saved yet. Check the fields above.
        </p>
      ) : null}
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
          busy={put.isPending}
          disabled={disabled || busy}
          onClick={() => void save()}
        >
          Save <span className="jaa-visually-hidden">{subject}</span>
        </Button>
        {record === null ? null : (
          <Button
            size="sm"
            busy={remove.isPending}
            disabled={disabled || busy}
            onClick={() => void removeRecord()}
          >
            Remove <span className="jaa-visually-hidden">saved {subject}</span>
          </Button>
        )}
      </div>
    </section>
  );
}
