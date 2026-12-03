import { useSession } from '../auth/provider';
import { DaySetupScreen } from '../study/DaySetupScreen';
import { ProtectedStudyRoute } from '../study/ProtectedStudyRoute';

export default function DaySetupRoute() {
  const session = useSession();
  return (
    <ProtectedStudyRoute session={session}>
      {(account, activeSession) => <DaySetupScreen account={account} session={activeSession} />}
    </ProtectedStudyRoute>
  );
}
