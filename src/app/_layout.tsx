import * as Notifications from 'expo-notifications';
import { router, Stack } from 'expo-router';
import { useEffect, useSyncExternalStore } from 'react';

import { SessionProvider, useSession } from '../auth/provider';
import {
  ensureNotificationSetup, markResponseHandled, parseNotificationResponse,
} from '../notifications/scheduler';

try {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
} catch {
  // Ignore when running outside a native notification runtime.
}

const signedOutSnapshot = { status: 'signedOut' as const, expired: false };
const noopSubscribe = () => () => undefined;

function NotificationBridge() {
  const session = useSession();
  const snapshot = useSyncExternalStore(
    session ? session.subscribe : noopSubscribe,
    session ? session.getSnapshot : () => signedOutSnapshot,
  );
  const accountId = snapshot.status === 'signedIn' ? snapshot.account.id : null;

  useEffect(() => {
    if (!accountId) return;
    let active = true;
    void ensureNotificationSetup(false);

    function handleResponse(response: Notifications.NotificationResponse | null | undefined) {
      if (!active || !accountId) return;
      const parsed = parseNotificationResponse(response);
      if (!parsed || parsed.accountId !== accountId) return;
      if (!markResponseHandled(parsed.notificationId, parsed.actionIdentifier)) return;

      if (parsed.kind === 'morning') {
        router.dismissTo('/');
        return;
      }
      if (parsed.kind === 'study' && parsed.taskId) {
        router.push({
          pathname: '/execution',
          params: {
            taskId: parsed.taskId,
            ...(parsed.planId ? { planId: parsed.planId } : {}),
            ...(parsed.blockId ? { blockId: parsed.blockId } : {}),
            notifId: parsed.notificationId,
            notifAction: parsed.actionIdentifier,
            ...(parsed.planRevision !== undefined ? { notifPlanRevision: String(parsed.planRevision) } : {}),
            ...(parsed.sessionId ? { notifSessionId: parsed.sessionId } : {}),
            ...(parsed.sessionRevision !== undefined ? { notifSessionRevision: String(parsed.sessionRevision) } : {}),
          },
        });
      }
    }

    void Notifications.getLastNotificationResponseAsync?.()
      .then(handleResponse)
      .catch(() => undefined);

    const subscription = Notifications.addNotificationResponseReceivedListener?.(handleResponse);
    return () => {
      active = false;
      subscription?.remove?.();
    };
  }, [accountId]);

  return null;
}

export default function RootLayout() {
  return (
    <SessionProvider>
      <NotificationBridge />
      <Stack screenOptions={{ headerShown: false }} />
    </SessionProvider>
  );
}
