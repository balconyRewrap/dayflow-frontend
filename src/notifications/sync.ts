import type { ActivePlan, TimelineProgress } from '../api/briefing';
import { createExecutionApi, type StudySession } from '../api/execution';
import { createPreferencesApi, type Preferences } from '../api/preferences';
import type { Session } from '../auth/session';
import { reconcileNotifications } from './scheduler';

export async function syncNotificationsForPlan(
  accountId: string,
  session: Session,
  context: {
    plan?: ActivePlan | null;
    progress?: TimelineProgress | null;
    studySession?: StudySession | null;
    taskTitles?: Map<string, string>;
    preferences?: Preferences;
    requestPermission?: boolean;
  } = {},
): Promise<{ permitted: boolean; scheduled: number; cancelled: number } | null> {
  let preferences = context.preferences;
  if (!preferences) {
    try {
      preferences = await createPreferencesApi(session).read();
    } catch {
      return null;
    }
  }

  let studySession = context.studySession;
  if (studySession === undefined && context.plan?.id) {
    try {
      studySession = await createExecutionApi(session).current();
    } catch {
      studySession = null;
    }
  }

  return reconcileNotifications({
    accountId,
    nowMs: Date.now(),
    preferences,
    plan: context.plan,
    progress: context.progress,
    session: studySession,
    taskTitles: context.taskTitles,
  }, { requestPermission: context.requestPermission });
}
