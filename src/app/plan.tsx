import { useSession } from '../auth/provider';
import { PlanScreen } from '../study/PlanScreen';
import { ProtectedStudyRoute } from '../study/ProtectedStudyRoute';

export default function PlanRoute() {
  const session = useSession();
  return (
    <ProtectedStudyRoute session={session}>
      {(account, activeSession) => <PlanScreen account={account} session={activeSession} />}
    </ProtectedStudyRoute>
  );
}
