import { useSession } from '../auth/provider';
import { ProtectedStudyRoute } from '../study/ProtectedStudyRoute';
import { TasksScreen } from '../study/TasksScreen';

export default function TasksRoute() {
  const session = useSession();
  return (
    <ProtectedStudyRoute session={session}>
      {(account, activeSession) => <TasksScreen account={account} session={activeSession} />}
    </ProtectedStudyRoute>
  );
}
