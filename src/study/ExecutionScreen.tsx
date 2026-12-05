import { router, useFocusEffect, usePreventRemove } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';

import type { Account } from '../api/account';
import { createBriefingApi, type Briefing } from '../api/briefing';
import { ApiError } from '../api/client';
import {
  createExecutionApi, type ExecutionTarget, type FinishDetails, type FinishOutcome,
  type ProgressAction, type StudySession,
} from '../api/execution';
import type { Session } from '../auth/session';
import { toLocalDateTime, todayInTimeZone } from '../lib/datetime';
import { deviceTimeZone, isCanceled, parseInteger } from './formValues';
import { StudyButton, StudyChoice, StudyField, StudyLoading, StudyMessage, StudyPage } from './ui';

type Snapshot = { current: StudySession | null; briefing: Briefing | null };
type WriteReceipt = { session?: StudySession; current?: StudySession | null; message: string; offerReplan?: boolean; clearTarget?: boolean };
type PendingWrite = { run: () => Promise<WriteReceipt> };
type FormMode = 'finish' | 'self-report' | 'progress';

const finishOptions: { value: FinishOutcome; label: string }[] = [
  { value: 'session_finished', label: 'Session finished, task still open' },
  { value: 'task_completed', label: 'Whole task completed' },
  { value: 'incomplete', label: 'Ended incomplete' },
];
const progressOptions: { value: ProgressAction; label: string }[] = [
  { value: 'on_track', label: 'On track' },
  { value: 'need_more_time', label: 'Need more time' },
  { value: 'need_break', label: 'Need a break' },
  { value: 'harder_than_expected', label: 'Harder than expected' },
];

function writeKey() {
  return `execution-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function uncertainWrite(failure: unknown, retrying: boolean) {
  return !(failure instanceof ApiError) || failure.kind === 'network' || failure.kind === 'protocol' ||
    (failure.status ?? 0) >= 500 || (retrying && failure.status === 429);
}

export function ExecutionScreen({ account, session, initialTarget }: {
  account: Account; session: Session; initialTarget?: ExecutionTarget;
}) {
  const api = useMemo(() => createExecutionApi(session), [session]);
  const briefingApi = useMemo(() => createBriefingApi(session), [session]);
  const timezone = account.timezone || deviceTimeZone();
  const [target, setTarget] = useState(initialTarget);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState<{ mode: FormMode; reference: string } | null>(null);
  const [pending, setPending] = useState<PendingWrite | null>(null);
  const [receipt, setReceipt] = useState<WriteReceipt | null>(null);
  const focused = useRef(false);
  const lookup = useRef(0);
  const refreshing = useRef(true);
  const writing = useRef(false);
  const pendingWrite = useRef(false);
  usePreventRemove(busy);

  const refresh = useCallback(async () => {
    const request = ++lookup.current;
    refreshing.current = true;
    setLoading(true);
    setLoadError(false);
    const date = todayInTimeZone(timezone);
    const [current, briefing] = await Promise.allSettled([api.current(), briefingApi.briefing(date)]);
    if (!focused.current || request !== lookup.current) return;
    refreshing.current = false;
    if (current.status === 'fulfilled') {
      setSnapshot({ current: current.value, briefing: briefing.status === 'fulfilled' ? briefing.value : null });
    } else {
      setLoadError(true);
    }
    setLoading(false);
  }, [api, briefingApi, timezone]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    void refresh();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active' && !writing.current && !pendingWrite.current) void refresh();
    });
    return () => {
      focused.current = false;
      lookup.current++;
      subscription.remove();
    };
  }, [refresh]));

  const current = snapshot?.current;
  const briefing = snapshot?.briefing;
  const block = target?.block_id && briefing?.plan.id === target.plan_id
    ? briefing.plan.blocks.find(({ id, task_id, kind }) => id === target.block_id && task_id === target.task_id && kind === 'study')
    : undefined;
  const task = briefing?.tasks.find(({ id }) => id === target?.task_id);
  const currentTitle = briefing?.tasks.find(({ id }) => id === current?.task_id)?.title ??
    briefing?.plan.blocks.find(({ task_id }) => task_id === current?.task_id)?.title ?? 'Study task';
  const validTarget = target && briefing && (target.block_id ? Boolean(block) : Boolean(task));
  const reference = current
    ? `${current.id}/${current.session_revision}`
    : `${briefing?.date}/${briefing?.plan.base_revision}/${target?.task_id}/${target?.block_id}`;
  const mode = form?.reference === reference ? form.mode : null;
  const disabled = busy || loading || loadError || pending !== null;

  function setMode(mode: FormMode | null) {
    setForm(mode === null ? null : { mode, reference });
  }

  function usableTarget() {
    if (validTarget && briefing?.date === todayInTimeZone(timezone)) return target;
    setMode(null);
    setError('Reload the current plan before recording this action.');
    void refresh();
    return undefined;
  }

  async function submit(attempt: PendingWrite, retrying = false) {
    if (!focused.current || writing.current || refreshing.current || (!retrying && disabled)) return;
    writing.current = true;
    lookup.current++;
    setBusy(true);
    setError('');
    try {
      const saved = await attempt.run();
      if (!focused.current) return;
      pendingWrite.current = false;
      setPending(null);
      setMode(null);
      if (saved.clearTarget) setTarget(undefined);
      const nextSession = saved.current !== undefined ? saved.current : saved.session;
      if (nextSession !== undefined) {
        const nextCurrent = nextSession && (nextSession.status === 'active' || nextSession.status === 'paused')
          ? nextSession
          : null;
        setSnapshot((previous) => previous ? { ...previous, current: nextCurrent } : previous);
      }
      setReceipt(saved);
      await refresh();
    } catch (failure) {
      if (!focused.current || isCanceled(failure)) return;
      if (uncertainWrite(failure, retrying)) {
        pendingWrite.current = true;
        setPending(attempt);
        setError('Could not verify this action. Retry the same request to check its result.');
      } else {
        pendingWrite.current = false;
        setPending(null);
        if (failure instanceof ApiError && failure.status === 409) {
          setMode(null);
          setError('Study state changed. The latest session and plan have been requested.');
          await refresh();
        } else if (failure instanceof ApiError && failure.status === 429) {
          setError('Too many requests. Wait a moment before trying again.');
        } else {
          setError('This action was not saved. Check your entries and try again.');
        }
      }
    } finally {
      writing.current = false;
      if (focused.current) setBusy(false);
    }
  }

  function write(run: (key: string) => Promise<WriteReceipt>) {
    const key = writeKey();
    void submit({ run: () => run(key) });
  }

  function transition(action: 'pause' | 'resume') {
    if (!current) return;
    write(async (key) => ({
      current: await api.transition(current, { action }, key),
      message: action === 'pause' ? 'Session paused.' : 'Session resumed.',
    }));
  }

  function finish(details: FinishDetails, activeMinutes?: number) {
    const canReplan = Boolean(briefing?.plan.id);
    const clearTarget = details.outcome === 'task_completed';
    if (mode === 'finish' && current) {
      write(async (key) => ({
        session: await api.transition(current, { action: 'finish', details }, key),
        message: 'Session saved.', offerReplan: canReplan, clearTarget,
      }));
    } else if (mode === 'self-report' && activeMinutes !== undefined) {
      const selected = usableTarget();
      if (selected) {
        write(async (key) => ({
          session: await api.selfReport(selected, { ...details, active_minutes: activeMinutes }, key),
          message: 'Reported study saved.', offerReplan: canReplan, clearTarget,
        }));
      }
    }
  }

  function progress(action: ProgressAction, minutes?: number) {
    const context = current
      ? { session_id: current.id, session_revision: current.session_revision }
      : usableTarget();
    if (!context) return;
    write(async (key) => {
      const result = await api.progress({
        ...context, action, ...(minutes === undefined ? {} : { remaining_minutes: minutes }),
      }, key);
      return {
        message: action === 'completed' ? 'Task completed.' : 'Progress saved.',
        offerReplan: result.hints.includes('replan') && Boolean(briefing?.plan.id),
        clearTarget: action === 'completed',
      };
    });
  }

  return (
    <StudyPage title="Study session">
      <StudyButton label="Back to Today" secondary disabled={busy} onPress={() => router.dismissTo('/')} />
      {loading && <StudyLoading label="Checking your study session…" />}
      {loadError && <StudyMessage alert>Could not check the current session. Reconnect and refresh before recording any changes.</StudyMessage>}
      {!!error && <StudyMessage alert>{error}</StudyMessage>}
      {pending
        ? <StudyButton label="Retry same study action" disabled={busy || loading} onPress={() => void submit(pending, true)} />
        : <StudyButton label="Refresh study state" secondary disabled={loading || busy} onPress={() => void refresh()} />}
      {receipt && <View style={styles.section}>
        <StudyMessage>{receipt.message}</StudyMessage>
        {receipt.session && <SessionFacts session={receipt.session} />}
        {receipt.offerReplan && <StudyButton label="Review replan" secondary disabled={disabled}
          onPress={() => router.push({ pathname: '/plan', params: { replanDate: todayInTimeZone(timezone) } })} />}
      </View>}
      {current && <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.heading}>{currentTitle}</Text>
        <StudyMessage>{current.status === 'paused' ? 'Paused' : 'In progress'}{loadError ? ' · Last known status' : ''}</StudyMessage>
        <SessionFacts session={current} />
        {!mode && !pending && <>
          {current.status === 'active'
            ? <StudyButton label="Pause session" onPress={() => transition('pause')} disabled={disabled} />
            : <StudyButton label="Resume session" onPress={() => transition('resume')} disabled={disabled} />}
          <StudyButton label="Finish session" onPress={() => setMode('finish')} disabled={disabled} />
          <StudyButton label="Report progress" secondary onPress={() => setMode('progress')} disabled={disabled} />
        </>}
      </View>}
      {!current && snapshot && !briefing && <StudyMessage>Today&apos;s plan is unavailable. Refresh before choosing a task or block.</StudyMessage>}
      {!current && validTarget && <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.heading}>{block?.title || task?.title || 'Study task'}</Text>
        {!mode && !pending && <>
          <StudyButton label="Start study" disabled={disabled} onPress={() => {
            const selected = usableTarget();
            if (selected) write(async (key) => ({
              current: await api.start(selected, key),
              message: 'Session started.',
            }));
          }} />
          <StudyButton label="Log study time" secondary disabled={disabled} onPress={() => setMode('self-report')} />
          <StudyButton label="Report progress" secondary disabled={disabled} onPress={() => setMode('progress')} />
        </>}
      </View>}
      {!current && target && !validTarget && briefing && !loading && (
        <StudyMessage alert>The selected task or block is no longer available. Choose again from the current plan.</StudyMessage>
      )}
      {!current && briefing && !mode && !pending && <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.heading}>Choose study work</Text>
        {briefing.plan.blocks.filter((item) => item.kind === 'study' && item.task_id !== null).map((item) =>
          briefing.plan.id && item.task_id && <StudyButton key={item.id} label={`Block · ${item.title || 'Study'} · ${toLocalDateTime(item.start, briefing.plan.timezone).time}`}
            secondary disabled={disabled} onPress={() => {
              setTarget({ task_id: item.task_id!, block_id: item.id, plan_id: briefing.plan.id! });
              setReceipt(null);
            }} />)}
        {briefing.tasks.map((item) => <StudyButton key={item.id} label={`Task · ${item.title}`}
          secondary disabled={disabled} onPress={() => { setTarget({ task_id: item.id }); setReceipt(null); }} />)}
        {briefing.tasks.length === 0 && !briefing.plan.blocks.some(({ kind }) => kind === 'study') && (
          <StudyMessage>No study tasks or blocks are available.</StudyMessage>
        )}
      </View>}
      {mode && (current || validTarget) && <ExecutionForm key={`${mode}/${reference}`} mode={mode}
        remaining={current?.remaining_minutes ?? task?.remaining_minutes}
        allowCompletion={!current} allowNotStarted={!current && Boolean(block)} disabled={disabled}
        onCancel={() => setMode(null)} onFinish={finish} onProgress={progress} />}
    </StudyPage>
  );
}

function SessionFacts({ session }: { session: StudySession }) {
  const measured = session.source === 'measured';
  const { date, time } = toLocalDateTime(session.server_time, session.timezone);
  return (
    <>
      <StudyMessage>{session.active_minutes} min {measured ? 'measured active study' : 'self-reported study'}</StudyMessage>
      {(session.status === 'active' || session.status === 'paused') && <StudyMessage>Server snapshot · {date} {time}</StudyMessage>}
      <StudyMessage>Original estimate · {session.original_estimate_minutes} min</StudyMessage>
      {session.planned_minutes !== null && <StudyMessage>Planned block · {session.planned_minutes} min</StudyMessage>}
      {session.completed_task && <StudyMessage>Task completed.</StudyMessage>}
      {!session.completed_task && (Boolean(session.ended_at) || session.source === 'self_reported') && session.remaining_minutes !== null && (
        <StudyMessage>Remaining work · {session.remaining_minutes} min</StudyMessage>
      )}
      {session.status === 'incomplete' && <StudyMessage>Session ended incomplete.</StudyMessage>}
      {session.status === 'finished' && !session.completed_task && <StudyMessage>Session finished. Task still open.</StudyMessage>}
      {session.started_late && <StudyMessage>Started after the planned block start.</StudyMessage>}
      {session.ended_late && <StudyMessage>Ended after the planned block end.</StudyMessage>}
      {session.ended_early && <StudyMessage>Ended before the planned block end.</StudyMessage>}
    </>
  );
}

function ExecutionForm({ mode, remaining, allowCompletion, allowNotStarted, disabled, onCancel, onFinish, onProgress }: {
  mode: FormMode;
  remaining: number | null | undefined;
  allowCompletion: boolean;
  allowNotStarted: boolean;
  disabled: boolean;
  onCancel: () => void;
  onFinish: (details: FinishDetails, activeMinutes?: number) => void;
  onProgress: (action: ProgressAction, minutes?: number) => void;
}) {
  const [outcome, setOutcome] = useState<FinishOutcome>('session_finished');
  const [action, setAction] = useState<ProgressAction>('on_track');
  const [remainingText, setRemainingText] = useState(mode !== 'progress' && remaining != null ? String(remaining) : '');
  const [actualText, setActualText] = useState('');
  const [error, setError] = useState('');
  const showRemaining = mode === 'progress'
    ? action === 'need_more_time' || action === 'harder_than_expected'
    : outcome !== 'task_completed';
  const submittingProgress = mode === 'progress';

  function save() {
    setError('');
    const minutes = showRemaining && remainingText.trim() ? parseInteger(remainingText) : undefined;
    if (minutes === null || (minutes !== undefined && minutes > 14_400)) {
      setError('Enter whole remaining minutes between 0 and 14400, or leave them blank.');
      return;
    }
    if (submittingProgress) {
      onProgress(action, minutes);
    } else {
      const activeMinutes = mode === 'self-report' ? parseInteger(actualText) : undefined;
      if (activeMinutes === null || (activeMinutes !== undefined && (activeMinutes < 1 || activeMinutes > 1440))) {
        setError('Enter the actual whole minutes you studied, between 1 and 1440.');
        return;
      }
      onFinish({ outcome, ...(minutes === undefined ? {} : { remaining_minutes: minutes }) }, activeMinutes);
    }
  }

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>{submittingProgress ? 'Progress report' : 'Study outcome'}</Text>
      {submittingProgress ? <StudyChoice label="What happened?" value={action} onChange={setAction}
        options={[
          ...progressOptions,
          ...(allowCompletion ? [{ value: 'completed', label: 'Whole task completed' } as const] : []),
          ...(allowNotStarted ? [{ value: 'not_started', label: 'Not started' } as const] : []),
        ]}
        disabled={disabled} />
        : <StudyChoice label="What finished?" value={outcome} onChange={setOutcome} options={finishOptions} disabled={disabled} />}
      {mode === 'self-report' && <StudyField label="Actual study minutes" keyboardType="number-pad"
        value={actualText} onChangeText={setActualText} editable={!disabled} maxLength={4} />}
      {showRemaining && <StudyField label="Remaining minutes (optional)" keyboardType="number-pad"
        value={remainingText} onChangeText={setRemainingText} editable={!disabled} maxLength={5} />}
      {!!error && <StudyMessage alert>{error}</StudyMessage>}
      <StudyButton label={submittingProgress ? 'Save progress' : 'Save study outcome'} onPress={save} disabled={disabled} />
      <StudyButton label="Cancel report" secondary onPress={onCancel} disabled={disabled} />
    </View>
  );
}

const styles = StyleSheet.create({
  section: { backgroundColor: '#fff', borderRadius: 16, padding: 16, gap: 12 },
  heading: { color: '#17283e', fontSize: 20, fontWeight: '700' },
});
