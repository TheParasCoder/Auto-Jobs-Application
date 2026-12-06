// Session state for the UI. Only the signed-in user's identity enters React state; the tokens stay in
// chrome.storage.session and are read by the API client when a request is made.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  onSessionChange,
  readSession,
  readSessionEndReason,
  type SessionEndReason,
  type SessionUser,
  type StoredSession,
} from '../lib/session-store';
import { clearQueryCache } from './query';

export type SessionState =
  | { status: 'loading' }
  | { status: 'signed_out'; endReason: SessionEndReason | null }
  | { status: 'signed_in'; user: SessionUser };

const SessionContext = createContext<SessionState>({ status: 'loading' });

const sameUser = (a: SessionUser, b: SessionUser): boolean =>
  a.id === b.id && a.email === b.email && a.displayName === b.displayName;

export function SessionProvider({ children }: { children: ReactNode }): ReactNode {
  const [state, setState] = useState<SessionState>({ status: 'loading' });
  const lastUserId = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    const apply = (session: StoredSession | null, endReason: SessionEndReason | null): void => {
      if (!active) return;
      const userId = session?.user.id ?? null;
      // Whatever was loaded belonged to the user who just left.
      if (lastUserId.current !== null && lastUserId.current !== userId) clearQueryCache();
      lastUserId.current = userId;
      if (session === null) {
        setState({ status: 'signed_out', endReason });
        return;
      }
      // A token refresh rewrites the session with the same user: keep the state object stable.
      setState((previous) =>
        previous.status === 'signed_in' && sameUser(previous.user, session.user)
          ? previous
          : { status: 'signed_in', user: session.user },
      );
    };
    const sync = async (session: StoredSession | null): Promise<void> => {
      apply(session, session === null ? await readSessionEndReason() : null);
    };
    // Subscribe before the first read so a change in between is not lost.
    const unsubscribe = onSessionChange((session) => void sync(session).catch(() => apply(null, null)));
    void readSession().then(sync, () => apply(null, null));
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return <SessionContext value={state}>{children}</SessionContext>;
}

export function useSessionState(): SessionState {
  return useContext(SessionContext);
}

/** The signed-in user. Use inside the signed-in part of the app only. */
export function useSessionUser(): SessionUser {
  const state = useContext(SessionContext);
  if (state.status !== 'signed_in') throw new Error('useSessionUser needs a signed-in session');
  return state.user;
}
