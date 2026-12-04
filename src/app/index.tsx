import { useRef, useState, useSyncExternalStore, type PropsWithChildren } from 'react';
import {
  ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApiError } from '../api/client';
import { useSession } from '../auth/provider';
import type { Session, SessionSnapshot } from '../auth/session';
import { TodayScreen } from '../study/TodayScreen';

export default function HomeScreen() {
  const session = useSession();
  if (session) return <AccountScreen session={session} />;
  return (
    <WelcomeLayout>
      <Text accessibilityRole="alert" style={styles.error}>
        The DayFlow server address is missing or invalid. Configure the app with its API URL.
      </Text>
    </WelcomeLayout>
  );
}

function WelcomeLayout({ children }: PropsWithChildren) {
  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.centered} keyboardShouldPersistTaps="handled">
        <View style={styles.content}>
          <Text accessibilityRole="header" style={styles.title}>DayFlow</Text>
          {children}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function AccountScreen({ session }: { session: Session }) {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  if (state.status === 'signedIn') {
    return <TodayScreen key={state.account.id} account={state.account} session={session} />;
  }
  return <WelcomeLayout><SessionContent session={session} state={state} /></WelcomeLayout>;
}

function SessionContent({ session, state }: { session: Session; state: Exclude<SessionSnapshot, { status: 'signedIn' }> }) {
  switch (state.status) {
    case 'restoring':
    case 'clearing':
      return (
        <View style={styles.status} accessibilityLiveRegion="polite">
          <ActivityIndicator color="#2157a3" />
          <Text style={styles.description}>
            {state.status === 'restoring' ? 'Checking your session…' : 'Signing out…'}
          </Text>
        </View>
      );
    case 'restoreFailed':
      return (
        <>
          <Text accessibilityRole="alert" style={styles.error}>
            {state.storageIssue ? 'Could not access your saved session.' :
              'Could not verify your session. Check your connection and try again.'}
          </Text>
          <Action label="Try again" onPress={() => void session.restore()} />
          <Action label="Sign out" onPress={() => void session.signOut()} secondary />
        </>
      );
    case 'cleanupFailed':
      return (
        <>
          <Text accessibilityRole="alert" style={styles.error}>
            Could not remove your saved session. Try signing out again.
          </Text>
          <Action label="Retry sign out" onPress={() => void session.retryCleanup()} />
        </>
      );
    case 'signedOut':
      return <AccountForm session={session} expired={state.expired} />;
  }
}

function AccountForm({ session, expired }: { session: Session; expired: boolean }) {
  const [creating, setCreating] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(expired ? 'Your session expired. Sign in again.' : '');
  const submitting = useRef(false);

  async function submit() {
    if (submitting.current) return;
    const credentials = { email: email.trim().toLowerCase(), password };
    if (!credentials.email || !password) {
      setError('Enter your email and password.');
      return;
    }

    submitting.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (creating) {
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
        await session.register({ ...credentials, timezone });
        setCreating(false);
        setPassword('');
        setNotice('Your account is ready. Sign in to continue.');
      } else {
        await session.signIn(credentials);
      }
    } catch (failure) {
      if (!(failure instanceof ApiError && failure.kind === 'canceled')) {
        setError(formError(failure, creating));
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <Text style={styles.description}>
        {creating ? 'Create an account to plan your study time.' : 'Sign in to your study planner.'}
      </Text>
      {!!notice && <Text accessibilityLiveRegion="polite" style={styles.description}>{notice}</Text>}
      <View style={styles.field}>
        <Text style={styles.label}>Email</Text>
        <TextInput
          accessibilityLabel="Email" autoCapitalize="none" autoComplete="email" autoCorrect={false}
          editable={!busy} keyboardType="email-address" onChangeText={setEmail}
          style={styles.input} value={email}
        />
      </View>
      <View style={styles.field}>
        <Text style={styles.label}>Password</Text>
        <TextInput
          accessibilityLabel="Password" autoCapitalize="none"
          autoComplete={creating ? 'new-password' : 'current-password'} editable={!busy}
          onChangeText={setPassword} onSubmitEditing={() => void submit()} secureTextEntry
          style={styles.input} value={password}
        />
      </View>
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      <Action
        disabled={busy}
        label={busy ? 'Please wait…' : creating ? 'Create account' : 'Sign in'}
        onPress={() => void submit()}
      />
      <Action
        disabled={busy}
        label={creating ? 'Back to sign in' : 'Create an account'}
        onPress={() => {
          setCreating(!creating);
          setError('');
          setNotice('');
          setPassword('');
        }}
        secondary
      />
    </>
  );
}

function formError(error: unknown, creating: boolean): string {
  if (error instanceof ApiError) {
    if (error.kind === 'network') return 'Could not reach DayFlow. Check your connection and try again.';
    if (error.status === 401 && !creating) return 'Check your email and password.';
    if (error.status === 429) return 'Too many attempts. Wait a moment and try again.';
    if (error.fieldErrors.includes('email')) {
      return 'Check your email address or sign in if you already have an account.';
    }
    if (error.fieldErrors.includes('password')) {
      return 'Choose a longer password that is hard to guess.';
    }
  }
  return creating ? 'Could not create the account. Try again.' : 'Could not sign in. Try again.';
}

type ActionProps = {
  disabled?: boolean;
  label: string;
  onPress: () => void;
  secondary?: boolean;
};

function Action({ disabled = false, label, onPress, secondary = false }: ActionProps) {
  return (
    <Pressable
      accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button, secondary && styles.secondary, (disabled || pressed) && styles.dimmed,
      ]}
    >
      <Text style={[styles.buttonText, secondary && styles.secondaryText]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#f5f7fb',
  },
  centered: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  content: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#ffffff',
    borderRadius: 20,
    padding: 24,
    gap: 16,
  },
  title: {
    color: '#17283e',
    fontSize: 36,
    fontWeight: '700',
  },
  description: { color: '#33465e', fontSize: 16 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  field: { gap: 6 },
  label: { color: '#17283e', fontSize: 15, fontWeight: '600' },
  input: {
    minHeight: 48,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#7d8b9b',
    color: '#17283e',
    paddingHorizontal: 12,
    fontSize: 16,
  },
  error: { color: '#a1252c', fontSize: 15 },
  button: {
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 10,
    backgroundColor: '#2157a3',
    padding: 10,
  },
  secondary: { backgroundColor: '#e9eff8' },
  dimmed: { opacity: 0.6 },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600', textAlign: 'center' },
  secondaryText: { color: '#17437e' },
});
