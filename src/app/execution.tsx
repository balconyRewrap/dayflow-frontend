import { useLocalSearchParams } from 'expo-router';

import type { ExecutionTarget } from '../api/execution';
import { isResourceId } from '../api/study';
import { useSession } from '../auth/provider';
import { ExecutionScreen } from '../study/ExecutionScreen';
import { ProtectedStudyRoute } from '../study/ProtectedStudyRoute';
import { StudyMessage, StudyPage } from '../study/ui';

function readTarget(task: unknown, plan: unknown, block: unknown): ExecutionTarget | undefined | null {
  if (task === undefined && plan === undefined && block === undefined) return undefined;
  if (!isResourceId(task)) return null;
  if (plan === undefined && block === undefined) return { task_id: task };
  if (!isResourceId(plan) || !isResourceId(block)) return null;
  return { task_id: task, plan_id: plan, block_id: block };
}

export default function ExecutionRoute() {
  const session = useSession();
  const { taskId, planId, blockId } = useLocalSearchParams();
  const target = readTarget(taskId, planId, blockId);
  return (
    <ProtectedStudyRoute session={session}>
      {(account, activeSession) => target === null
        ? <StudyPage title="Study session"><StudyMessage alert>Open a study task or block from Today.</StudyMessage></StudyPage>
        : <ExecutionScreen key={`${target?.task_id ?? ''}/${target?.plan_id ?? ''}/${target?.block_id ?? ''}`}
            account={account} session={activeSession} initialTarget={target} />}
    </ProtectedStudyRoute>
  );
}
