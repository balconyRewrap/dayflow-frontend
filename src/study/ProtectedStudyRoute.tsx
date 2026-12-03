import { Fragment, useSyncExternalStore, type ReactNode } from 'react';
import { Redirect } from 'expo-router';

import type { Account } from '../api/account';
import type { Session } from '../auth/session';
import { StudyLoading, StudyMessage, StudyPage } from './ui';

export function ProtectedStudyRoute({
  session,
  children,
}: {
  session: Session | null;
  children: (account: Account, session: Session) => ReactNode;
}) {
  if (!session) {
    return (
      <StudyPage title="DayFlow">
        <StudyMessage alert>The DayFlow server address is missing or invalid.</StudyMessage>
      </StudyPage>
    );
  }

  return <SessionStudyRoute session={session}>{children}</SessionStudyRoute>;
}

function SessionStudyRoute({
  session,
  children,
}: {
  session: Session;
  children: (account: Account, session: Session) => ReactNode;
}) {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  if (state.status === 'restoring' || state.status === 'clearing') {
    return <StudyPage title="DayFlow"><StudyLoading label="Checking your account…" /></StudyPage>;
  }
  if (state.status !== 'signedIn') return <Redirect href="/" />;

  return <Fragment key={state.account.id}>{children(state.account, session)}</Fragment>;
}
