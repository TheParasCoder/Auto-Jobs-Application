// A list of applications as friendly cards: the job, one status in words and ONE button.
import type { ReactNode } from 'react';
import type { Application } from '@jaa/contracts';
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  ErrorState,
  errorMessage,
  Icon,
  Skeleton,
  type ButtonProps,
  type IconName,
} from '../../components';
import { useApiQuery } from '../../state/api';
import { jobLine } from './JobSummaryBlock';
import { codeText, STATUS_PRESENTATION } from './labels';
import type { PagedApplications } from './use-paged-applications';

/** The colour family of a card: amber needs you, teal is ready, sky is on its way, violet is saved. */
export type CardTone = 'ready' | 'answer' | 'sending' | 'saved' | 'done' | 'problem';

export interface CardAction {
  /** The visible button text; the job title is added for screen readers. */
  label: string;
  variant?: ButtonProps['variant'];
}

const TONE_ICON: Readonly<Record<CardTone, IconName>> = {
  ready: 'check-circle',
  answer: 'alert',
  sending: 'send',
  saved: 'star',
  done: 'check',
  problem: 'alert',
};

export function cardToneOf(application: Application): CardTone {
  switch (application.status) {
    case 'draft_ready':
      return 'ready';
    case 'needs_review':
    case 'unknown_outcome':
    case 'failed_retryable':
      return 'answer';
    case 'queued':
    case 'submitting':
      return 'sending';
    case 'submitted':
    case 'submitted_manual':
      return 'done';
    case 'failed_final':
      return 'problem';
    case 'discovered':
    case 'shortlisted':
    case 'skipped':
      return 'saved';
  }
}

/** "Answer 2 questions": the open questions of a draft, read from the (cached) detail. */
function useOpenQuestions(application: Application): number | null {
  const wanted = application.status === 'needs_review';
  const detail = useApiQuery(
    'applicationGet',
    { params: { applicationId: application.id } },
    { enabled: wanted },
  );
  if (!wanted || detail.data === undefined) return null;
  return (detail.data.draft?.answers ?? []).filter((answer) => answer.status === 'needs_review').length;
}

/** The one action a card offers for the state the application is in. */
export function defaultAction(application: Application, openQuestions: number | null): CardAction {
  switch (application.status) {
    case 'draft_ready':
      return { label: 'Apply now', variant: 'soft' };
    case 'needs_review':
      if (openQuestions === null || openQuestions === 0) return { label: 'Check answers', variant: 'soft' };
      return {
        label: `Answer ${openQuestions} ${openQuestions === 1 ? 'question' : 'questions'}`,
        variant: 'soft',
      };
    case 'unknown_outcome':
      return { label: 'Tell us what happened', variant: 'soft' };
    case 'shortlisted':
      return { label: 'Get it ready', variant: 'secondary' };
    case 'discovered':
    case 'queued':
    case 'submitting':
    case 'failed_retryable':
    case 'failed_final':
    case 'submitted':
    case 'submitted_manual':
    case 'skipped':
      return { label: 'See details', variant: 'secondary' };
  }
}

export function ApplicationCard({
  application,
  onOpen,
  action,
  children,
}: {
  application: Application;
  onOpen?: (application: Application) => void;
  /** Overrides the default action of the status. */
  action?: CardAction;
  children?: ReactNode;
}): ReactNode {
  const status = STATUS_PRESENTATION[application.status];
  const tone = cardToneOf(application);
  const open = useOpenQuestions(application);
  const chosen = action ?? defaultAction(application, open);
  const line = jobLine(application.job);
  return (
    <li className={`jaa-rq-card jaa-rq-card--${tone}`}>
      <div className="jaa-rq-card__top">
        <span className="jaa-rq-card__icon">
          <Icon name={TONE_ICON[tone]} size={20} />
        </span>
        <div className="jaa-rq-card__text">
          <h3 className="jaa-rq-card__title">{application.job.title}</h3>
          <p className="jaa-rq-company">{application.job.company}</p>
          {line === null ? null : <p className="jaa-rq-meta">{line}</p>}
        </div>
      </div>
      <p className="jaa-row">
        <span className="jaa-visually-hidden">Status: </span>
        <Badge tone={status.tone}>{status.label}</Badge>
        {application.job.status === 'active' ? null : (
          <Badge tone={application.job.status === 'expired' ? 'danger' : 'warning'}>
            {application.job.status === 'expired' ? 'Job closed' : 'May be closed'}
          </Badge>
        )}
      </p>
      {application.statusReason === null ? null : (
        <p className="jaa-rq-reason">{codeText(application.statusReason)}</p>
      )}
      {children}
      {onOpen === undefined ? null : (
        <Button block variant={chosen.variant ?? 'soft'} iconEnd="arrow" onClick={() => onOpen(application)}>
          {chosen.label}
          <span className="jaa-visually-hidden">: {application.job.title}</span>
        </Button>
      )}
    </li>
  );
}

export interface ApplicationListProps {
  /** Accessible name of the list, e.g. "Ready to apply". */
  label: string;
  list: PagedApplications;
  online: boolean;
  onOpen: (application: Application) => void;
  /** Shown when the list is empty; null shows nothing. */
  empty?: { title: string; description?: ReactNode; action?: ReactNode; icon?: IconName } | null;
  /** Forces one action for every card (e.g. "See details"). */
  action?: CardAction;
}

/** One group of applications: loading, error, empty and loaded states, with "Show more". */
export function ApplicationList({
  label,
  list,
  online,
  onOpen,
  empty = null,
  action,
}: ApplicationListProps): ReactNode {
  if (list.isLoading) return <Skeleton lines={3} label={`Loading: ${label}`} />;
  if (list.error !== undefined) {
    return <ErrorState error={list.error} onRetry={list.refetch} retryDisabled={!online} />;
  }
  if (list.items.length === 0) {
    return empty === null ? null : (
      <EmptyState
        title={empty.title}
        description={empty.description}
        action={empty.action}
        {...(empty.icon === undefined ? {} : { icon: empty.icon })}
      />
    );
  }
  return (
    <div className="jaa-stack jaa-stack--tight">
      {list.isStale ? (
        <Banner tone="warning" title="This list may be out of date">
          We could not refresh it. You see what we loaded before.
        </Banner>
      ) : null}
      <ul className="jaa-rq-list" aria-label={label}>
        {list.items.map((application) => (
          <ApplicationCard
            key={application.id}
            application={application}
            onOpen={onOpen}
            {...(action === undefined ? {} : { action })}
          />
        ))}
      </ul>
      {list.loadMoreError === undefined ? null : (
        <Banner tone="danger" title="We could not load more">
          {errorMessage(list.loadMoreError)}
        </Banner>
      )}
      {list.hasMore ? (
        <Button variant="ghost" onClick={list.loadMore} busy={list.isLoadingMore} disabled={!online}>
          Show more
        </Button>
      ) : null}
    </div>
  );
}
