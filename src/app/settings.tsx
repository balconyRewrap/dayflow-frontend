import { useSession } from '../auth/provider';
import { ProtectedStudyRoute } from '../study/ProtectedStudyRoute';
import { SettingsScreen } from '../study/SettingsScreen';

export default function SettingsRoute() {
  const session = useSession();
  return (
    <ProtectedStudyRoute session={session}>
      {(account, activeSession) => <SettingsScreen account={account} session={activeSession} />}
    </ProtectedStudyRoute>
  );
}
