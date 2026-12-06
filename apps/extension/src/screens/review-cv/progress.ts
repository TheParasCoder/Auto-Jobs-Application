// The CV files while setup is open: re-read the list while a file is being checked or read, tell the
// shell when a file is done, and pick the CV automatically when there is only one readable file.
import { useEffect, useRef } from 'react';
import type { Resume } from '@jaa/contracts';
import type { CvAssetStatus } from '@jaa/contracts/enums';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation, useApiQuery } from '../../state/api';
import { invalidateQueries, type QueryResult } from '../../state/query';
import { useShell } from '../../state/shell';
import { isProcessing, timing } from './resume-messages';

export const AFTER_RESUME_CHANGE = [queryKey('resumeList'), queryKey('profileGet')] as const;

/** The list of CV files, re-read every few seconds while one of them is still being checked or read. */
export function useResumeList(): QueryResult<{ items: Resume[] }> {
  return useApiQuery('resumeList', undefined, {
    pollMs: (data) =>
      data?.items.some((resume) => isProcessing(resume.status)) === true ? timing.pollMs : false,
  });
}

/** The newest file (highest version), or null. */
export function latestResume(items: readonly Resume[] | undefined): Resume | null {
  if (items === undefined || items.length === 0) return null;
  return [...items].sort((a, b) => b.versionNo - a.versionNo)[0] ?? null;
}

/**
 * The single readable CV that should be chosen automatically: no CV is chosen yet and exactly one
 * file was read. With two or more readable files the candidate picks one ("Use this CV").
 */
export function autoPickCandidate(items: readonly Resume[] | undefined): Resume | null {
  if (items === undefined || items.some((resume) => resume.isActive)) return null;
  const readable = items.filter((resume) => resume.status === 'parsed');
  return readable.length === 1 ? (readable[0] ?? null) : null;
}

/**
 * Mount once while the setup wizard is open. When a file finishes, the profile and the shell's
 * onboarding state are reloaded (the file may have produced the details to check). When there is
 * exactly one readable CV and none is chosen, it is chosen right away, so setup never stops at a
 * step that only says "press Use this CV".
 */
export function useCvProgress(): QueryResult<{ items: Resume[] }> {
  const { online, refreshMe } = useShell();
  const resumes = useResumeList();
  const items = resumes.data?.items;

  const seen = useRef(new Map<string, CvAssetStatus>());
  useEffect(() => {
    if (items === undefined) return;
    let finished = false;
    for (const resume of items) {
      const before = seen.current.get(resume.id);
      if (before !== undefined && isProcessing(before) && !isProcessing(resume.status)) {
        finished = true;
        announce(
          resume.status === 'parsed'
            ? `We have read ${resume.filename}.`
            : `${resume.filename} could not be read.`,
        );
      }
      seen.current.set(resume.id, resume.status);
    }
    if (finished) {
      invalidateQueries(queryKey('profileGet'));
      refreshMe();
    }
  }, [items, refreshMe]);

  const select = useApiMutation('resumeSelect', {
    invalidate: AFTER_RESUME_CHANGE,
    onSuccess: () => {
      announce('We will send this CV with your applications.');
      refreshMe();
    },
  });
  const run = select.run;
  // Each file is picked automatically at most once; a refusal is not retried in a loop.
  const tried = useRef(new Set<string>());
  useEffect(() => {
    const candidate = autoPickCandidate(items);
    if (candidate === null || !online || tried.current.has(candidate.id)) return;
    tried.current.add(candidate.id);
    void run({ params: { resumeId: candidate.id } });
  }, [items, online, run]);

  return resumes;
}
