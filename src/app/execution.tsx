import { useLocalSearchParams } from 'expo-router';

import type { ExecutionTarget } from '../api/execution';
import { isResourceId } from '../api/study';
import { useSession } from '../auth/provider';
import { ExecutionScreen, type NotificationPrompt } from '../study/ExecutionScreen';
import { ProtectedStudyRoute } from '../study/ProtectedStudyRoute';
import { StudyMessage, StudyPage } from '../study/ui';

function readTarget(task: unknown, plan: unknown, block: unknown): ExecutionTarget | undefined | null {
  if (task === undefined && plan === undefined && block === undefined) return undefined;
  if (!isResourceId(task)) return null;
  if (plan === undefined && block === undefined) return { task_id: task };
  if (!isResourceId(plan) || !isResourceId(block)) return null;
  return { task_id: task, plan_id: plan, block_id: block };
}

function readOptionalInt(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return undefined;
  return Number(value);
}

function readNotificationPrompt(params: Record<string, unknown>): NotificationPrompt | undefined {
  if (typeof params.notifId !== 'string' || typeof params.notifAction !== 'string') return undefined;
  return {
    notificationId: params.notifId,
    action: params.notifAction,
    planRevision: readOptionalInt(params.notifPlanRevision),
    sessionId: typeof params.notifSessionId === 'string' ? params.notifSessionId : undefined,
    sessionRevision: readOptionalInt(params.notifSessionRevision),
  };
}

export default function ExecutionRoute() {
  const session = useSession();
  const params = useLocalSearchParams();
  const target = readTarget(params.taskId, params.planId, params.blockId);
  const notificationPrompt = readNotificationPrompt(params);
  return (
    <ProtectedStudyRoute session={session}>
      {(account, activeSession) => target === null
        ? <StudyPage title="Study session"><StudyMessage alert>Open a study task or block from Today.</StudyMessage></StudyPage>
        : <ExecutionScreen
            key={`${target?.task_id ?? ''}/${target?.plan_id ?? ''}/${target?.block_id ?? ''}/${notificationPrompt?.notificationId ?? ''}`}
            account={account}
            session={activeSession}
            initialTarget={target}
            notificationPrompt={notificationPrompt}
          />}
    </ProtectedStudyRoute>
  );
}
