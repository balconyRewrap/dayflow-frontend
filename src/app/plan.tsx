import { useLocalSearchParams } from 'expo-router';

import { useSession } from '../auth/provider';
import { PlanScreen } from '../study/PlanScreen';
import { ProtectedStudyRoute } from '../study/ProtectedStudyRoute';

export default function PlanRoute() {
  const session = useSession();
  const { replanDate } = useLocalSearchParams<{ replanDate?: string | string[] }>();
  return (
    <ProtectedStudyRoute session={session}>
      {(account, activeSession) => <PlanScreen account={account} session={activeSession}
        replanDate={typeof replanDate === 'string' ? replanDate : undefined} />}
    </ProtectedStudyRoute>
  );
}
