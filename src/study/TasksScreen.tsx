import { useMemo, useRef, useState, useEffect } from 'react';
import { router } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import type { Account } from '../api/account';
import { ApiError } from '../api/client';
import {
  createStudyApi,
  type CognitiveLoad,
  type DailySeriesInput,
  type StudyPriority,
  type StudyStatus,
  type StudyTask,
  type TaskFields,
} from '../api/study';
import type { Session } from '../auth/session';
import { isCalendarDate, toApiInstant, todayInTimeZone, toLocalDateTime } from '../lib/datetime';
import { deviceTimeZone, isCanceled, parseInteger } from './formValues';
import {
  StudyButton, StudyChoice, StudyField, StudyLoading, StudyMessage, StudyPage,
} from './ui';

const priorities: { value: StudyPriority; label: string }[] = [
  { value: 'low', label: 'Low' },
  { value: 'normal', label: 'Normal' },
  { value: 'high', label: 'High' },
];

const loads: { value: CognitiveLoad; label: string }[] = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

const statusOptions: { value: StudyStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'pending', label: 'Pending' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'completed', label: 'Completed' },
  { value: 'archived', label: 'Archived' },
];

const repeatOptions = [
  { value: 'once', label: 'One-time' },
  { value: 'daily', label: 'Daily series' },
] as const;

const weekdayOptions = [
  { value: 1, label: 'Mon' },
  { value: 2, label: 'Tue' },
  { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' },
  { value: 6, label: 'Sat' },
  { value: 7, label: 'Sun' },
] as const;

export function TasksScreen({ account, session }: { account: Account; session: Session }) {
  const api = useMemo(() => createStudyApi(session), [session]);
  const [filter, setFilter] = useState<StudyStatus | 'all'>('all');
  const [tasks, setTasks] = useState<StudyTask[]>([]);
  const [nextPage, setNextPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [editorTask, setEditorTask] = useState<StudyTask | null | undefined>(undefined);
  const [refreshNumber, setRefreshNumber] = useState(0);
  const activeLoad = useRef(0);
  const activePaging = useRef<number | null>(null);
  const mutating = useRef(false);

  useEffect(() => {
    const requestId = ++activeLoad.current;
    void api.listTasks(1, filter === 'all' ? undefined : filter).then((page) => {
      if (activeLoad.current !== requestId) return;
      setTasks(page.results);
      setNextPage(2);
      setHasMore(page.next !== null);
    }).catch((failure: unknown) => {
      if (activeLoad.current !== requestId || isCanceled(failure)) return;
      setLoadError(requestError(failure, 'Could not load tasks. Try again.'));
    }).finally(() => {
      if (activeLoad.current === requestId) setLoading(false);
    });
    return () => {
      if (activeLoad.current === requestId) activeLoad.current += 1;
    };
  }, [api, filter, refreshNumber]);

  function invalidateList() {
    activeLoad.current += 1;
    setLoading(true);
    setLoadingMore(false);
    setTasks([]);
    setNextPage(1);
    setHasMore(false);
    setLoadError('');
    setActionError('');
  }

  function reload() {
    invalidateList();
    setRefreshNumber((current) => current + 1);
  }

  async function loadMore() {
    const requestId = activeLoad.current;
    if (loading || !hasMore || activePaging.current === requestId) return;
    activePaging.current = requestId;
    setLoadingMore(true);
    setLoadError('');
    try {
      const page = await api.listTasks(nextPage, filter === 'all' ? undefined : filter);
      if (activeLoad.current !== requestId) return;
      setTasks((current) => [...current, ...page.results.filter(
        (task) => !current.some((existing) => existing.id === task.id),
      )]);
      setNextPage((current) => current + 1);
      setHasMore(page.next !== null);
    } catch (failure) {
      if (activeLoad.current === requestId && !isCanceled(failure)) {
        setLoadError(requestError(failure, 'Could not load more tasks. Try again.'));
      }
    } finally {
      if (activePaging.current === requestId) activePaging.current = null;
      if (activeLoad.current === requestId) setLoadingMore(false);
    }
  }

  async function saveTask(fields: TaskFields, dailySeries?: DailySeriesInput) {
    if (mutating.current) return;
    mutating.current = true;
    setActionBusy(true);
    setActionError('');
    setNotice('');
    try {
      if (dailySeries) {
        const created = await api.createDailySeries(dailySeries);
        setTasks((current) => [...created, ...current]);
        setEditorTask(undefined);
        setNotice(`Created ${created.length} daily tasks.`);
      } else {
        if (editorTask) await api.updateTask(editorTask.id, fields);
        else await api.createTask(fields);
        setEditorTask(undefined);
        setNotice(editorTask ? 'Task updated.' : 'Task created.');
        reload();
      }
    } finally {
      mutating.current = false;
      setActionBusy(false);
    }
  }

  async function transition(task: StudyTask, action: 'complete' | 'reopen' | 'archive') {
    if (mutating.current) return;
    mutating.current = true;
    setActionBusy(true);
    setActionError('');
    setNotice('');
    try {
      if (action === 'complete') await api.completeTask(task.id);
      else if (action === 'reopen') await api.reopenTask(task.id);
      else await api.archiveTask(task.id);
      reload();
    } catch (failure) {
      if (!isCanceled(failure)) setActionError(requestError(failure));
    } finally {
      mutating.current = false;
      setActionBusy(false);
    }
  }

  if (editorTask !== undefined) {
    return (
      <TaskEditor
        account={account}
        busy={actionBusy}
        onCancel={() => setEditorTask(undefined)}
        onSave={saveTask}
        task={editorTask}
      />
    );
  }

  return (
    <StudyPage title="Tasks">
      <StudyButton label="Back" secondary onPress={() => router.dismissTo('/')} />
      <StudyButton label="Add task" onPress={() => setEditorTask(null)} disabled={actionBusy} />
      <StudyChoice
        label="Show"
        onChange={(value) => {
          if (value === filter) return;
          invalidateList();
          setFilter(value);
          setNotice('');
        }}
        options={statusOptions}
        value={filter}
      />
      {!!notice && <StudyMessage>{notice}</StudyMessage>}
      {!!actionError && (
        <>
          <StudyMessage alert>{actionError}</StudyMessage>
          <StudyButton label="Refresh tasks" secondary onPress={reload} />
        </>
      )}
      {!!loadError && <StudyMessage alert>{loadError}</StudyMessage>}
      {!!loadError && <StudyButton label="Retry" secondary onPress={reload} />}
      {loading ? <StudyLoading label="Loading tasks…" /> : null}
      {!loading && !loadError && tasks.length === 0 ? (
        <StudyMessage>No tasks in this list yet. Add a task to get started.</StudyMessage>
      ) : null}
      {tasks.map((task) => (
        <TaskCard
          key={task.id}
          onAction={(action) => void transition(task, action)}
          onEdit={() => setEditorTask(task)}
          task={task}
          timezone={account.timezone || deviceTimeZone()}
          busy={actionBusy}
        />
      ))}
      {hasMore && !loading && (
        <StudyButton
          label={loadingMore ? 'Loading…' : 'Load more'}
          onPress={() => void loadMore()}
          disabled={loadingMore}
          secondary
        />
      )}
    </StudyPage>
  );
}

function TaskCard({
  task,
  timezone,
  onEdit,
  onAction,
  busy,
}: {
  task: StudyTask;
  timezone: string;
  onEdit: () => void;
  onAction: (action: 'complete' | 'reopen' | 'archive') => void;
  busy: boolean;
}) {
  const deadline = task.deadline ? toLocalDateTime(task.deadline, timezone) : null;
  return (
    <View style={cardStyles.card}>
      <Text accessibilityRole="header" style={cardStyles.heading}>{task.title}</Text>
      <Text style={cardStyles.line}>Status: {task.status.replace('_', ' ')}</Text>
      <Text style={cardStyles.line}>
        Estimate: {task.remaining_minutes ?? task.estimate_minutes} min remaining
        {' · '}Original estimate: {task.original_estimate_minutes} min
      </Text>
      {!!task.subject && <Text style={cardStyles.line}>{task.subject}</Text>}
      {deadline && <Text style={cardStyles.line}>Deadline: {deadline.date} {deadline.time}</Text>}
      {task.status !== 'archived' && <StudyButton label="Edit" secondary onPress={onEdit} disabled={busy} />}
      {(task.status === 'pending' || task.status === 'in_progress') && (
        <StudyButton label="Mark complete" onPress={() => onAction('complete')} disabled={busy} />
      )}
      {task.status === 'completed' && (
        <StudyButton label="Reopen task" secondary onPress={() => onAction('reopen')} disabled={busy} />
      )}
      {task.status !== 'archived' && (
        <StudyButton label="Archive task" secondary onPress={() => onAction('archive')} disabled={busy} />
      )}
      {task.status === 'archived' && (
        <StudyButton label="Restore task" secondary onPress={() => onAction('reopen')} disabled={busy} />
      )}
    </View>
  );
}

function TaskEditor({
  task,
  account,
  busy,
  onSave,
  onCancel,
}: {
  task: StudyTask | null;
  account: Account;
  busy: boolean;
  onSave: (fields: TaskFields, dailySeries?: DailySeriesInput) => Promise<void>;
  onCancel: () => void;
}) {
  const timezone = account.timezone || deviceTimeZone();
  const today = todayInTimeZone(timezone);
  const initialDeadline = task?.deadline ? toLocalDateTime(task.deadline, timezone) : null;
  const [title, setTitle] = useState(task?.title ?? '');
  const [description, setDescription] = useState(task?.description ?? '');
  const [subject, setSubject] = useState(task?.subject ?? '');
  const [activityType, setActivityType] = useState(task?.activity_type ?? 'other');
  const [priority, setPriority] = useState<StudyPriority>(task?.priority ?? 'normal');
  const [load, setLoad] = useState<CognitiveLoad>(task?.load ?? 'medium');
  const [estimate, setEstimate] = useState(String(task?.estimate_minutes ?? ''));
  const [remaining, setRemaining] = useState(
    task?.remaining_minutes == null ? '' : String(task.remaining_minutes),
  );
  const [deadlineDate, setDeadlineDate] = useState(initialDeadline?.date ?? '');
  const [deadlineTime, setDeadlineTime] = useState(initialDeadline?.time ?? '');
  const [repeatMode, setRepeatMode] = useState<'once' | 'daily'>('once');
  const [startDate, setStartDate] = useState(today);
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [allowSplit, setAllowSplit] = useState(task?.allow_split ?? true);
  const [error, setError] = useState('');
  const [fieldError, setFieldError] = useState('');
  const submitting = useRef(false);

  async function submit() {
    if (submitting.current || busy) return;
    setError('');
    setFieldError('');
    const cleanTitle = title.trim();
    const parsedEstimate = parseInteger(estimate);
    const parsedRemaining = remaining.trim() ? parseInteger(remaining) : null;
    if (!cleanTitle || cleanTitle.length > 200) {
      setFieldError('Enter a title with no more than 200 characters.');
      return;
    }
    if (description.length > 4000 || subject.length > 120 || activityType.length > 60) {
      setFieldError('Description, subject, or activity type is too long.');
      return;
    }
    if (parsedEstimate === null || parsedEstimate < 1 || parsedEstimate > 14400) {
      setFieldError('Estimated minutes must be a whole number from 1 to 14,400.');
      return;
    }
    if (remaining.trim() && (parsedRemaining === null || parsedRemaining < 0 || parsedRemaining > 14400)) {
      setFieldError('Remaining minutes must be a whole number from 0 to 14,400.');
      return;
    }
    if (!task && repeatMode === 'daily') {
      if (!isCalendarDate(startDate) || startDate < today) {
        setFieldError('Enter a valid start date in YYYY-MM-DD format (today or later).');
        return;
      }
      const series: DailySeriesInput = {
        start_date: startDate,
        ...(weekdays.length > 0 && weekdays.length < 7 ? { weekdays: [...weekdays].sort((a, b) => a - b) } : {}),
        title: cleanTitle,
        description: description.trim(),
        subject: subject.trim(),
        activity_type: activityType.trim(),
        estimate_minutes: parsedEstimate,
        priority,
        load,
        allow_split: allowSplit,
      };
      submitting.current = true;
      try {
        await onSave(series, series);
      } catch (failure) {
        if (!isCanceled(failure)) setError(requestError(failure));
      } finally {
        submitting.current = false;
      }
      return;
    }

    if (Boolean(deadlineDate) !== Boolean(deadlineTime)) {
      setFieldError('Enter both a deadline date and time, or leave both empty.');
      return;
    }

    let deadline: string | null = null;
    if (deadlineDate && deadlineTime) {
      if (!isCalendarDate(deadlineDate)) {
        setFieldError('Enter a valid deadline date in YYYY-MM-DD format.');
        return;
      }
      if (deadlineTime !== '24:00') {
        deadline = task?.deadline && initialDeadline?.date === deadlineDate && initialDeadline.time === deadlineTime
          ? task.deadline
          : toApiInstant(deadlineDate, deadlineTime, timezone);
      }
      if (!deadline) {
        setFieldError('Enter a valid local time. That time may not exist on the daylight-saving change.');
        return;
      }
    }

    const fields: TaskFields = {
      title: cleanTitle,
      description: description.trim(),
      subject: subject.trim(),
      activity_type: activityType.trim(),
      priority,
      load,
      estimate_minutes: parsedEstimate,
      deadline,
      allow_split: allowSplit,
    };
    if (task || parsedRemaining !== null) fields.remaining_minutes = parsedRemaining;

    submitting.current = true;
    try {
      await onSave(fields);
    } catch (failure) {
      if (!isCanceled(failure)) setError(requestError(failure));
    } finally {
      submitting.current = false;
    }
  }

  return (
    <StudyPage title={task ? 'Edit task' : 'New task'}>
      <StudyButton label="Cancel" secondary onPress={onCancel} disabled={busy} />
      <StudyField label="Title" value={title} onChangeText={setTitle} maxLength={200} editable={!busy} />
      {!task && (
        <StudyChoice
          label="Repeat"
          options={repeatOptions}
          value={repeatMode}
          onChange={setRepeatMode}
          disabled={busy}
        />
      )}
      {!task && repeatMode === 'daily' && (
        <>
          <StudyField
            label="Start date (YYYY-MM-DD)"
            value={startDate}
            onChangeText={setStartDate}
            placeholder={today}
            editable={!busy}
          />
          <View style={editorStyles.weekdays}>
            {weekdayOptions.map((day) => {
              const selected = weekdays.includes(day.value);
              return (
                <StudyButton
                  key={day.value}
                  label={selected ? `${day.label} ✓` : day.label}
                  secondary={!selected}
                  disabled={busy}
                  onPress={() => setWeekdays((current) =>
                    current.includes(day.value) ? current.filter((d) => d !== day.value) : [...current, day.value],
                  )}
                />
              );
            })}
          </View>
          <StudyMessage>Leave weekdays unselected to repeat every day.</StudyMessage>
        </>
      )}
      <StudyField
        label="Description"
        value={description}
        onChangeText={setDescription}
        multiline
        maxLength={4000}
        editable={!busy}
      />
      <StudyField label="Subject" value={subject} onChangeText={setSubject} maxLength={120} editable={!busy} />
      <StudyField
        label="Activity type"
        value={activityType}
        onChangeText={setActivityType}
        maxLength={60}
        placeholder="Other"
        editable={!busy}
      />
      <StudyChoice label="Priority" options={priorities} value={priority} onChange={setPriority} disabled={busy} />
      <StudyChoice label="Cognitive load" options={loads} value={load} onChange={setLoad} disabled={busy} />
      <StudyField
        label="Estimated minutes"
        value={estimate}
        onChangeText={setEstimate}
        keyboardType="number-pad"
        editable={!busy}
      />
      <StudyField
        label="Remaining minutes (optional)"
        value={remaining}
        onChangeText={setRemaining}
        keyboardType="number-pad"
        editable={!busy}
      />
      <StudyField
        label="Deadline date (YYYY-MM-DD, optional)"
        value={deadlineDate}
        onChangeText={setDeadlineDate}
        placeholder="2026-12-03"
        editable={!busy}
      />
      <StudyField
        label="Deadline time (HH:mm, optional)"
        value={deadlineTime}
        onChangeText={setDeadlineTime}
        placeholder="17:30"
        editable={!busy}
      />
      <StudyChoice
        label="Long task can be split"
        value={allowSplit ? 'yes' : 'no'}
        options={[{ value: 'yes', label: 'Allow split' }, { value: 'no', label: 'Keep together' }]}
        onChange={(value) => setAllowSplit(value === 'yes')}
        disabled={busy}
      />
      {!!fieldError && <StudyMessage alert>{fieldError}</StudyMessage>}
      {!!error && <StudyMessage alert>{error}</StudyMessage>}
      <StudyButton label={busy ? 'Saving…' : task ? 'Save changes' : 'Create task'} onPress={() => void submit()} disabled={busy} />
    </StudyPage>
  );
}

function requestError(error: unknown, fallback = 'DayFlow could not save this change. Check the information and try again.'): string {
  if (error instanceof ApiError) {
    if (error.kind === 'network') return 'Could not reach DayFlow. Check your connection and try again.';
    if (error.status === 401) return 'Your session expired. Sign in again.';
    if (error.status === 404) return 'This task is no longer available. Refresh the list.';
  }
  return fallback;
}

const cardStyles = StyleSheet.create({
  card: { gap: 10, padding: 16, borderRadius: 14, backgroundColor: '#fff' },
  heading: { color: '#17283e', fontSize: 18, fontWeight: '700' },
  line: { color: '#33465e', fontSize: 14 },
});

const editorStyles = StyleSheet.create({
  weekdays: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
