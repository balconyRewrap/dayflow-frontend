import { router, useFocusEffect, usePreventRemove } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';

import type { Account } from '../api/account';
import { createBriefingApi, type Briefing } from '../api/briefing';
import { ApiError } from '../api/client';
import {
  createExecutionApi, type ExecutionTarget, type FinishDetails, type FinishOutcome,
  type ProgressAction, type ProgressInput, type StudySession,
} from '../api/execution';
import type { DailyCheckIn, EnergyLevel } from '../api/study';
import type { Session } from '../auth/session';
import { toLocalDateTime, todayInTimeZone } from '../lib/datetime';
import {
  isStaleNotificationAction, NOTIF_ACTION_COMPLETED, NOTIF_ACTION_NEED_MORE_TIME, NOTIF_ACTION_ON_TRACK,
} from '../notifications/scheduler';
import { syncNotificationsForPlan } from '../notifications/sync';
import { deviceTimeZone, isCanceled, parseInteger } from './formValues';
import { decodePendingStudyReport, type PendingStudyReport } from './pendingStudyReport';
import { StudyButton, StudyChoice, StudyField, StudyLoading, StudyMessage, StudyPage } from './ui';

type Snapshot = { current: StudySession | null; briefing: Briefing | null };
type WriteReceipt = { session?: StudySession; current?: StudySession | null; message: string; offerReplan?: boolean; clearTarget?: boolean };
type PendingWrite = { run: () => Promise<WriteReceipt>; clear?: () => Promise<void> };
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
  { value: 'energy_changed', label: 'Energy changed' },
];
const energyOptions: { value: EnergyLevel; label: string; budget: number }[] = [
  { value: 'low', label: 'Low', budget: 60 },
  { value: 'normal', label: 'Normal', budget: 120 },
  { value: 'high', label: 'High', budget: 180 },
];

function writeKey() {
  return `execution-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function uncertainWrite(failure: unknown, retrying: boolean) {
  return !(failure instanceof ApiError) || failure.kind === 'network' || failure.kind === 'protocol' ||
    (failure.status ?? 0) >= 500 || (retrying && failure.status === 429);
}

export type NotificationPrompt = {
  notificationId: string;
  action: string;
  planRevision?: number;
  sessionId?: string;
  sessionRevision?: number;
};

export function ExecutionScreen({ account, session, initialTarget, notificationPrompt }: {
  account: Account; session: Session; initialTarget?: ExecutionTarget; notificationPrompt?: NotificationPrompt;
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
  const [unreadableReport, setUnreadableReport] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [receipt, setReceipt] = useState<WriteReceipt | null>(null);
  const focused = useRef(false);
  const lookup = useRef(0);
  const refreshing = useRef(true);
  const writing = useRef(false);
  const pendingWrite = useRef(false);
  const handledPromptId = useRef<string | null>(null);
  usePreventRemove(busy);

  const selfReportAttempt = useCallback((saved: string, report: PendingStudyReport): PendingWrite => ({
    async run() {
      if (!await session.reservePendingStudyReport(account.id, saved)) throw new ApiError('http', 409);
      const reported = await api.selfReport(report.target, report.details, report.key);
      return {
        session: reported, message: 'Reported study saved.', offerReplan: true,
        clearTarget: report.details.outcome === 'task_completed',
      };
    },
    clear: () => session.clearPendingStudyReport(account.id, saved),
  }), [account.id, api, session]);

  const refresh = useCallback(async () => {
    const request = ++lookup.current;
    refreshing.current = true;
    setLoading(true);
    setLoadError(false);
    const date = todayInTimeZone(timezone);
    const [current, briefing, savedReport] = await Promise.allSettled([
      api.current(), briefingApi.briefing(date), session.readPendingStudyReport(account.id),
    ]);
    if (!focused.current || request !== lookup.current) return;
    refreshing.current = false;
    setConfirmDiscard(false);
    if (savedReport.status === 'fulfilled') {
      let unreadable: string | null = null;
      if (savedReport.value !== null) {
        try {
          const attempt = selfReportAttempt(savedReport.value, decodePendingStudyReport(savedReport.value));
          pendingWrite.current = true;
          setPending(attempt);
          setError('Could not verify this action. Retry the same request to check its result.');
        } catch {
          unreadable = savedReport.value;
        }
      }
      setUnreadableReport(unreadable);
    }
    if (current.status === 'fulfilled') {
      const nextBriefing = briefing.status === 'fulfilled' ? briefing.value : null;
      setSnapshot({ current: current.value, briefing: nextBriefing });
      if (nextBriefing?.plan) {
        const taskTitles = new Map(nextBriefing.tasks.map((item) => [item.id, item.title]));
        void syncNotificationsForPlan(account.id, session, {
          plan: nextBriefing.plan, studySession: current.value, taskTitles,
        });
      }
      if (notificationPrompt && handledPromptId.current !== notificationPrompt.notificationId) {
        handledPromptId.current = notificationPrompt.notificationId;
        const stale = isStaleNotificationAction({
          kind: 'study',
          dedupeKey: '',
          accountId: account.id,
          taskId: initialTarget?.task_id,
          planId: initialTarget?.plan_id,
          planRevision: notificationPrompt.planRevision,
          sessionId: notificationPrompt.sessionId,
          sessionRevision: notificationPrompt.sessionRevision,
        }, {
          accountId: account.id,
          currentPlanId: nextBriefing?.plan.id,
          currentPlanRevision: nextBriefing?.plan.revision ?? undefined,
          currentSession: current.value,
        });
        if (stale) {
          setError('This reminder is outdated for the current plan or session.');
        } else if (notificationPrompt.action === NOTIF_ACTION_ON_TRACK) {
          const context = current.value
            ? { session_id: current.value.id, session_revision: current.value.session_revision }
            : initialTarget;
          if (context) {
            const key = `notif-${notificationPrompt.notificationId}-${NOTIF_ACTION_ON_TRACK}`;
            const attempt: PendingWrite = {
              async run() {
                const result = await api.progress({
                  ...context,
                  action: 'on_track',
                  ...(notificationPrompt.planRevision !== undefined ? { reminder_revision: notificationPrompt.planRevision } : {}),
                }, key);
                return {
                  message: 'Progress saved.',
                  offerReplan: result.hints.includes('replan') && Boolean(nextBriefing?.plan.id),
                };
              },
            };
            pendingWrite.current = true;
            setPending(attempt);
          }
        } else if (notificationPrompt.action === NOTIF_ACTION_COMPLETED) {
          const nextRef = current.value
            ? `${current.value.id}/${current.value.session_revision}`
            : `${nextBriefing?.date}/${nextBriefing?.plan.base_revision}/${initialTarget?.task_id}/${initialTarget?.block_id}`;
          setForm({ mode: current.value ? 'finish' : 'self-report', reference: nextRef });
        } else if (notificationPrompt.action === NOTIF_ACTION_NEED_MORE_TIME) {
          const nextRef = current.value
            ? `${current.value.id}/${current.value.session_revision}`
            : `${nextBriefing?.date}/${nextBriefing?.plan.base_revision}/${initialTarget?.task_id}/${initialTarget?.block_id}`;
          setForm({ mode: 'progress', reference: nextRef });
        }
      }
    }
    setLoadError(current.status === 'rejected' || savedReport.status === 'rejected');
    setLoading(false);
  }, [account.id, api, briefingApi, initialTarget, notificationPrompt, selfReportAttempt, session, timezone]);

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
  const currentTask = briefing?.tasks.find(({ id }) => id === current?.task_id);
  const currentTitle = currentTask?.title ??
    briefing?.plan.blocks.find(({ task_id }) => task_id === current?.task_id)?.title ?? 'Study task';
  const validTarget = target && briefing && (target.block_id ? Boolean(block) : Boolean(task));
  const reference = current
    ? `${current.id}/${current.session_revision}`
    : `${briefing?.date}/${briefing?.plan.base_revision}/${target?.task_id}/${target?.block_id}`;
  const mode = form?.reference === reference ? form.mode : null;
  const disabled = busy || loading || loadError || pending !== null || unreadableReport !== null;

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
      await attempt.clear?.();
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
      let uncertain = uncertainWrite(failure, retrying);
      if (!uncertain && attempt.clear) {
        try {
          await attempt.clear();
        } catch (cleanupFailure) {
          if (!focused.current || isCanceled(cleanupFailure)) return;
          uncertain = true;
        }
      }
      if (!focused.current) return;
      if (uncertain) {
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

  async function discardUnreadableReport() {
    if (!confirmDiscard || unreadableReport === null || writing.current || refreshing.current || !focused.current) return;
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      await session.clearPendingStudyReport(account.id, unreadableReport);
      if (focused.current) await refresh();
    } catch (failure) {
      if (!isCanceled(failure) && focused.current) setError('Could not clear the unreadable retry. Try again.');
    } finally {
      writing.current = false;
      if (focused.current) setBusy(false);
    }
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
      if (selected && briefing) {
        const report = { key: writeKey(), target: selected, details: {
          ...details, active_minutes: activeMinutes, work_date: briefing.date,
        } };
        void submit(selfReportAttempt(JSON.stringify(report), report));
      }
    }
  }

  function progress(action: ProgressAction, minutes?: number, checkIn?: ProgressInput['check_in']) {
    const context = current
      ? { session_id: current.id, session_revision: current.session_revision }
      : usableTarget();
    if (!context) return;
    write(async (key) => {
      const result = await api.progress({
        ...context, action, ...(minutes === undefined ? {} : { remaining_minutes: minutes }),
        ...(checkIn ? { check_in: checkIn } : {}),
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
      {loadError && <StudyMessage alert>Could not check the current session or saved report. Reconnect and refresh before recording any changes.</StudyMessage>}
      {!!error && <StudyMessage alert>{error}</StudyMessage>}
      {unreadableReport !== null && <View style={styles.section}>
        <StudyMessage alert>A saved study report could not be read. The server may already have counted it.</StudyMessage>
        {confirmDiscard ? <>
          <StudyMessage>Clearing this retry removes it from this device. Avoid entering the same study time again.</StudyMessage>
          <StudyButton label="Confirm clear unreadable retry" disabled={busy || loading} onPress={() => void discardUnreadableReport()} />
          <StudyButton label="Keep retry" secondary disabled={busy} onPress={() => setConfirmDiscard(false)} />
        </> : <StudyButton label="Clear unreadable retry" secondary disabled={busy || loading} onPress={() => setConfirmDiscard(true)} />}
      </View>}
      {pending
        ? <StudyButton label="Retry same study action" disabled={busy || loading || unreadableReport !== null} onPress={() => void submit(pending, true)} />
        : <StudyButton label="Refresh study state" secondary disabled={loading || busy} onPress={() => void refresh()} />}
      {receipt && <View style={styles.section}>
        <StudyMessage>{receipt.message}</StudyMessage>
        {receipt.session && <SessionFacts session={receipt.session} />}
        {receipt.offerReplan && Boolean(briefing?.plan.id) && <StudyButton label="Review replan" secondary disabled={disabled}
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
        checkIn={briefing?.check_in}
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

function ExecutionForm({ mode, checkIn, allowCompletion, allowNotStarted, disabled, onCancel, onFinish, onProgress }: {
  mode: FormMode;
  checkIn: DailyCheckIn | null | undefined;
  allowCompletion: boolean;
  allowNotStarted: boolean;
  disabled: boolean;
  onCancel: () => void;
  onFinish: (details: FinishDetails, activeMinutes?: number) => void;
  onProgress: (action: ProgressAction, minutes?: number, checkIn?: ProgressInput['check_in']) => void;
}) {
  const [outcome, setOutcome] = useState<FinishOutcome>('session_finished');
  const [action, setAction] = useState<ProgressAction>('on_track');
  const [remainingText, setRemainingText] = useState<string | null>(null);
  const [actualText, setActualText] = useState('');
  const [energy, setEnergy] = useState<EnergyLevel>(checkIn?.energy ?? 'normal');
  const [budgetText, setBudgetText] = useState(String(checkIn?.high_focus_minutes ?? 120));
  const [error, setError] = useState('');
  const showRemaining = mode === 'progress'
    ? action === 'need_more_time' || action === 'harder_than_expected'
    : outcome !== 'task_completed';
  const submittingProgress = mode === 'progress';
  const changingEnergy = submittingProgress && action === 'energy_changed';

  function save() {
    setError('');
    const minutes = showRemaining && remainingText?.trim() ? parseInteger(remainingText) : undefined;
    if (minutes === null || (minutes !== undefined && minutes > 14_400)) {
      setError('Enter whole remaining minutes between 0 and 14400, or leave them blank.');
      return;
    }
    if (submittingProgress) {
      if (changingEnergy) {
        const budget = parseInteger(budgetText);
        if (budget === null || budget > 1440) {
          setError('High-focus minutes must be a whole number from 0 to 1,440.');
          return;
        }
        onProgress(action, undefined, { energy, high_focus_minutes: budget });
      } else {
        onProgress(action, minutes);
      }
    } else {
      const activeMinutes = mode === 'self-report' ? parseInteger(actualText) : undefined;
      if (activeMinutes === null || (activeMinutes !== undefined && (activeMinutes < 1 || activeMinutes > 1440))) {
        setError('Enter the actual whole minutes you studied, between 1 and 1440.');
        return;
      }
      const details: FinishDetails = showRemaining
        ? remainingText === null ? { outcome, preserve_remaining: true } : { outcome, remaining_minutes: minutes ?? null }
        : { outcome };
      onFinish(details, activeMinutes);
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
      {changingEnergy && <>
        <StudyChoice label="Current energy" value={energy} options={energyOptions} disabled={disabled}
          onChange={(value) => {
            setEnergy(value);
            setBudgetText(String(energyOptions.find((option) => option.value === value)!.budget));
          }} />
        <StudyField label="High-focus minutes" keyboardType="number-pad"
          value={budgetText} onChangeText={setBudgetText} editable={!disabled} maxLength={4} />
      </>}
      {showRemaining && <StudyField label="Remaining minutes (optional)" keyboardType="number-pad"
        value={remainingText ?? ''} onChangeText={setRemainingText} editable={!disabled} maxLength={5}
        placeholder={!submittingProgress && remainingText === null ? 'Keep current estimate' : undefined} />}
      {showRemaining && !submittingProgress && <>
        {remainingText !== null && !remainingText.trim() && <StudyMessage>The remaining estimate will be cleared.</StudyMessage>}
        <StudyButton label={remainingText === null ? 'Clear remaining estimate' : 'Keep current estimate'} secondary disabled={disabled}
          onPress={() => setRemainingText(remainingText === null ? '' : null)} />
      </>}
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
