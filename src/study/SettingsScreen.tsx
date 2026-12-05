import { router, usePreventRemove } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { Account } from '../api/account';
import { ApiError } from '../api/client';
import { createPreferencesApi, type Preferences } from '../api/preferences';
import type { Session } from '../auth/session';
import { reconcileNotifications } from '../notifications/scheduler';
import { deviceTimeZone, isCanceled } from './formValues';
import { StudyButton, StudyChoice, StudyField, StudyLoading, StudyMessage, StudyPage } from './ui';

type PreferencesApi = ReturnType<typeof createPreferencesApi>;

export function SettingsScreen({ account, session }: { account: Account; session: Session }) {
  const api = useMemo(() => createPreferencesApi(session), [session]);
  const [prefs, setPrefs] = useState<Preferences | 'error' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [mutating, setMutating] = useState(false);
  usePreventRemove(mutating);

  useEffect(() => {
    let active = true;
    void api.read().then((settings) => {
      if (active) setPrefs(settings);
    }).catch((failure: unknown) => {
      if (active && !isCanceled(failure)) setPrefs('error');
    });
    return () => { active = false; };
  }, [api, attempt]);

  return (
    <StudyPage title="Settings">
      <StudyButton label="Back" secondary disabled={mutating} onPress={() => router.dismissTo('/')} />
      <StudyMessage>{account.email} · {account.timezone || deviceTimeZone()}</StudyMessage>
      {prefs === null && <StudyLoading label="Loading settings…" />}
      {prefs === 'error' && <>
        <StudyMessage alert>Could not load settings. Check your connection and try again.</StudyMessage>
        <StudyButton label="Retry settings" secondary onPress={() => {
          setPrefs(null);
          setAttempt((current) => current + 1);
        }} />
      </>}
      {prefs !== null && prefs !== 'error' && <PreferencesForm accountId={account.id} initial={prefs} api={api} onMutatingChange={setMutating} />}
      <StudyButton label="Sign out" secondary disabled={mutating} onPress={() => void session.signOut()} />
    </StudyPage>
  );
}

const reminderOptions = [{ value: 'on', label: 'Reminders on' }, { value: 'off', label: 'Reminders off' }] as const;
const historyOptions = [{ value: 'on', label: 'Use history' }, { value: 'off', label: 'Opt out of history' }] as const;

function displayTime(value: string | null) {
  return value?.slice(0, 5) ?? '';
}

function PreferencesForm({
  accountId, initial, api, onMutatingChange,
}: { accountId: string; initial: Preferences; api: PreferencesApi; onMutatingChange: (mutating: boolean) => void }) {
  const [saved, setSaved] = useState(initial);
  const [reminders, setReminders] = useState(initial.reminders_enabled);
  const [morning, setMorning] = useState(displayTime(initial.morning_reminder_time));
  const [history, setHistory] = useState(initial.use_history);
  const [confirmClear, setConfirmClear] = useState(false);
  const [busy, setBusy] = useState<'save' | 'clear' | null>(null);
  const [saveError, setSaveError] = useState('');
  const [clearError, setClearError] = useState('');
  const [savedMessage, setSavedMessage] = useState(false);
  const [permissionNotice, setPermissionNotice] = useState(false);
  const [clearedMessage, setClearedMessage] = useState(false);
  const writing = useRef(false);
  const changesPending = reminders !== saved.reminders_enabled || history !== saved.use_history ||
    morning.trim() !== displayTime(saved.morning_reminder_time);

  function setMutation(mode: 'save' | 'clear' | null) {
    writing.current = mode !== null;
    setBusy(mode);
    onMutatingChange(writing.current);
  }

  async function save() {
    if (writing.current || !changesPending || confirmClear) return;
    setSaveError('');
    setSavedMessage(false);
    const time = morning.trim();
    if (time && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      setSaveError('Enter the morning reminder time in HH:mm format, or leave it blank.');
      return;
    }

    const patch: Partial<Preferences> = {};
    if (reminders !== saved.reminders_enabled) patch.reminders_enabled = reminders;
    if (history !== saved.use_history) patch.use_history = history;
    if (time !== displayTime(saved.morning_reminder_time)) patch.morning_reminder_time = time || null;

    setMutation('save');
    try {
      const current = await api.save(patch);
      setSaved(current);
      setReminders(current.reminders_enabled);
      setMorning(displayTime(current.morning_reminder_time));
      setHistory(current.use_history);
      const sync = await reconcileNotifications(
        { accountId, nowMs: Date.now(), preferences: current },
        { requestPermission: current.reminders_enabled },
      );
      setPermissionNotice(current.reminders_enabled && !sync.permitted);
      setSavedMessage(true);
    } catch (failure) {
      if (!isCanceled(failure)) setSaveError(actionError(failure, 'Could not save your settings. Try again.'));
    } finally {
      setMutation(null);
    }
  }

  async function clearHistory() {
    if (writing.current || !confirmClear) return;
    setClearError('');
    setMutation('clear');
    try {
      await api.clearHistory();
      setConfirmClear(false);
      setClearedMessage(true);
    } catch (failure) {
      if (!isCanceled(failure)) setClearError(actionError(failure, 'Could not clear learning history. Try again.'));
    } finally {
      setMutation(null);
    }
  }

  const locked = busy !== null || confirmClear;
  return (
    <>
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.heading}>Reminders</Text>
        <StudyChoice label="Reminders" options={reminderOptions} value={reminders ? 'on' : 'off'} disabled={locked}
          onChange={(value) => { setReminders(value === 'on'); setSavedMessage(false); }} />
        <StudyField label="Morning reminder time (HH:mm)" value={morning} editable={!locked} placeholder="08:00"
          onChangeText={(value) => { setMorning(value); setSavedMessage(false); }} />
        <StudyMessage>Leave the time blank to skip the morning reminder.</StudyMessage>
      </View>
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.heading}>Personalization</Text>
        <StudyChoice label="Use your study history in planning" options={historyOptions} value={history ? 'on' : 'off'}
          disabled={locked} onChange={(value) => { setHistory(value === 'on'); setSavedMessage(false); }} />
        <StudyMessage>Study history can help DayFlow adjust future estimates using comparable sessions.</StudyMessage>
      </View>
      {!!saveError && <StudyMessage alert>{saveError}</StudyMessage>}
      {savedMessage && <StudyMessage>Settings saved.</StudyMessage>}
      {permissionNotice && <StudyMessage>Notification permission is off on this device. Manual tracking still works.</StudyMessage>}
      <StudyButton label={busy === 'save' ? 'Saving settings…' : 'Save settings'} disabled={locked || !changesPending}
        onPress={() => void save()} />
      {confirmClear ? (
        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.heading}>Clear learning history?</Text>
          <StudyMessage>This removes assistant conversations, discards pending AI proposals, and stops earlier study sessions from influencing personalization.</StudyMessage>
          {!!clearError && <StudyMessage alert>{clearError}</StudyMessage>}
          <StudyButton label="Cancel" secondary disabled={busy !== null} onPress={() => setConfirmClear(false)} />
          <StudyButton label={busy === 'clear' ? 'Clearing history…' : 'Clear history'} disabled={busy !== null}
            onPress={() => void clearHistory()} />
        </View>
      ) : <StudyButton label="Clear learning history" secondary disabled={busy !== null} onPress={() => {
        setClearError('');
        setClearedMessage(false);
        setConfirmClear(true);
      }} />}
      {clearedMessage && <StudyMessage>Learning history cleared.</StudyMessage>}
    </>
  );
}

function actionError(error: unknown, fallback: string) {
  if (error instanceof ApiError && error.kind === 'network') {
    return 'Could not reach DayFlow. Check your connection and try again.';
  }
  return fallback;
}

const styles = StyleSheet.create({
  section: { backgroundColor: '#fff', borderRadius: 14, gap: 10, padding: 16 },
  heading: { color: '#17283e', fontSize: 20, fontWeight: '700' },
});
