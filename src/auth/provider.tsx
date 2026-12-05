import { createContext, useContext, useEffect, useState, type PropsWithChildren } from 'react';
import { AppState } from 'react-native';

import { createAccountApi } from '../api/account';
import { apiOrigin, createApiClient } from '../api/client';
import { purgeVoiceFiles } from '../study/voiceFiles';
import { Session } from './session';
import { createRefreshStorage } from './storage';

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: PropsWithChildren) {
  const [session] = useState(() => {
    const origin = apiOrigin(process.env.EXPO_PUBLIC_DAYFLOW_API_URL, __DEV__);
    if (!origin) return null;

    const api = createApiClient(origin);
    return new Session(api, createAccountApi(api), createRefreshStorage(origin));
  });

  useEffect(() => {
    purgeVoiceFiles();
    if (!session) return;
    void session.restore();
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active' && session.getSnapshot().status === 'restoreFailed') {
        void session.restore();
      }
    });
    return () => listener.remove();
  }, [session]);

  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

export function useSession() {
  return useContext(SessionContext);
}
