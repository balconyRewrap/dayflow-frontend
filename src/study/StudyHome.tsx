import { router } from 'expo-router';

import type { Account } from '../api/account';
import type { Session } from '../auth/session';
import { StudyButton, StudyMessage } from './ui';

export function StudyHome({
  account,
  session,
}: {
  account: Account;
  session: Session;
}) {
  return (
    <>
      <StudyMessage>Signed in as {account.email}</StudyMessage>
      <StudyButton label="Tasks" onPress={() => router.push('/tasks')} />
      <StudyButton label="Availability and check-in" onPress={() => router.push('/day-setup')} />
      <StudyButton label="Sign out" onPress={() => void session.signOut()} secondary />
    </>
  );
}
