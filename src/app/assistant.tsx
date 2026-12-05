import { useSession } from '../auth/provider';
import { AssistantScreen } from '../study/AssistantScreen';
import { ProtectedStudyRoute } from '../study/ProtectedStudyRoute';

export default function AssistantRoute() {
  const session = useSession();
  return (
    <ProtectedStudyRoute session={session}>
      {(account, activeSession) => <AssistantScreen account={account} session={activeSession} />}
    </ProtectedStudyRoute>
  );
}
