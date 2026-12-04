import { useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { PlanBlock } from '../api/briefing';
import type { DraftBlock, DraftInput } from '../api/plans';
import { createStudyApi, type StudyTask } from '../api/study';
import type { Session } from '../auth/session';
import { toApiInstant, toLocalDateTime } from '../lib/datetime';
import { isCanceled } from './formValues';
import { StudyButton, StudyChoice, StudyField, StudyMessage } from './ui';

type BlockInput = {
  key: string;
  original?: PlanBlock;
  task: string | null;
  start: string;
  end: string;
  locked: boolean;
};

const lockingOptions = [
  { value: 'flexible', label: 'Keep flexible' },
  { value: 'locked', label: 'Lock in confirmed plan' },
] as const;

function localBlockTime(value: string, date: string, zone: string): string {
  const local = toLocalDateTime(value, zone);
  if (local.date === date) return local.time;
  return local.time === '00:00' && local.date > date ? '24:00' : `${local.date} ${local.time}`;
}

function blockInput(block: PlanBlock, date: string, zone: string): BlockInput {
  return {
    key: block.id, original: block, task: block.task_id,
    start: localBlockTime(block.start, date, zone),
    end: localBlockTime(block.end, date, zone),
    locked: block.locked,
  };
}

function inputInstant(value: string, original: string | undefined, date: string, zone: string, allowEndOfDay: boolean) {
  const time = value.trim();
  if (original && time === localBlockTime(original, date, zone)) return original;
  return time !== '24:00' || allowEndOfDay ? toApiInstant(date, time, zone) : null;
}

function draftInput(
  rows: BlockInput[], unlocked: string[], tasks: ReadonlyMap<string, StudyTask>, date: string, zone: string, revision: number,
): DraftInput {
  const blocks: DraftBlock[] = [];
  const late = new Set<string>();
  rows.forEach((row, index) => {
    const original = row.original;
    if (original?.fixed && !unlocked.includes(original.id)) return;
    const label = `Block ${index + 1}`;
    const task = row.task === null ? null : tasks.get(row.task);
    if (task === undefined || (task !== null && task.remaining_minutes == null)) {
      throw new Error(`${label}: choose a task with a remaining estimate. Load more tasks if needed.`);
    }
    const start = inputInstant(row.start, original?.start, date, zone, false);
    const end = inputInstant(row.end, original?.end, date, zone, true);
    if (!start || !end || Date.parse(end) <= Date.parse(start)) {
      throw new Error(`${label}: enter valid local times in HH:mm format, with the end after the start.`);
    }
    if (task?.deadline && Date.parse(end) > Date.parse(task.deadline)) late.add(task.id);
    blocks.push({ id: original?.id, task_id: row.task, start, end, locked: row.locked });
  });
  return { base_revision: revision, blocks, late_task_ids: [...late], unlock_ids: unlocked };
}

export function PlanEditor({
  blocks, date, timezone, revision, initialTasks, initialUnlockIds, session, busy, onCancel, onPreview,
}: {
  blocks: PlanBlock[];
  date: string;
  timezone: string;
  revision: number;
  initialTasks: StudyTask[];
  initialUnlockIds: string[];
  session: Session;
  busy: boolean;
  onCancel: () => void;
  onPreview: (input: DraftInput) => void;
}) {
  const [rows, setRows] = useState(() => blocks.map((block) => blockInput(block, date, timezone)));
  const [unlocked, setUnlocked] = useState(initialUnlockIds);
  const [tasks, setTasks] = useState(() => new Map(initialTasks.map((task) => [task.id, task])));
  const [page, setPage] = useState<number | null>(1);
  const [loadingTasks, setLoadingTasks] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState('');
  const [approveLate, setApproveLate] = useState<DraftInput | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [openedAt] = useState(Date.now);
  const nextRow = useRef(0);
  const loadingRef = useRef(false);
  const api = useMemo(() => createStudyApi(session), [session]);

  function update(key: string, change: Partial<BlockInput>) {
    setRows((current) => current.map((row) => row.key === key ? { ...row, ...change } : row));
    setError('');
  }

  function add(task: string | null) {
    const key = `new-${nextRow.current++}`;
    setRows((current) => [...current, { key, task, start: '', end: '', locked: false }]);
    if (task !== null) {
      setQuery('');
      setPicking(key);
    }
    setError('');
  }

  async function moreTasks() {
    if (page === null || loadingRef.current) return;
    loadingRef.current = true;
    setLoadingTasks(true);
    setLoadError(false);
    try {
      const result = await api.listTasks(page);
      setTasks((current) => new Map([...current, ...result.results.map((task) => [task.id, task] as const)]));
      setPage(result.next ? page + 1 : null);
    } catch (failure) {
      if (!isCanceled(failure)) setLoadError(true);
    } finally {
      loadingRef.current = false;
      setLoadingTasks(false);
    }
  }

  function preview() {
    setError('');
    try {
      const input = draftInput(rows, unlocked, tasks, date, timezone, revision);
      if (input.late_task_ids.length) setApproveLate(input);
      else onPreview(input);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Review the block times and tasks.');
    }
  }

  const choices = [...tasks.values()].filter((task) =>
    (task.status === 'pending' || task.status === 'in_progress') && task.remaining_minutes != null &&
    task.remaining_minutes > 0 && task.title.toLowerCase().includes(query.trim().toLowerCase()));
  const editingDisabled = busy || approveLate !== null;

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>Edit plan blocks</Text>
      <StudyMessage>Use {timezone} time. Locked and past blocks carry forward when you preview.</StudyMessage>
      {rows.map((row, index) => {
        const label = `Block ${index + 1}`;
        const original = row.original;
        const fixed = original?.fixed && !unlocked.includes(original.id);
        const taskTitle = row.task === null ? 'Break' : tasks.get(row.task)?.title || original?.title || 'Choose a task';
        return (
          <View key={row.key} style={styles.row}>
            <Text accessibilityRole="header" style={styles.label}>{label} · {taskTitle}</Text>
            {fixed && original ? <>
              <StudyMessage>{row.start}–{row.end} · {original.locked ? 'Locked' : 'Preserved'}</StudyMessage>
              {original.locked && Date.parse(original.start) > openedAt &&
                <StudyButton label={`Unlock ${label.toLowerCase()} in draft`} secondary disabled={editingDisabled} onPress={() => {
                  if (Date.parse(original.start) <= Date.now()) {
                    setError('This block has started and can no longer be unlocked.');
                    return;
                  }
                  setUnlocked((current) => [...current, original.id]);
                  update(row.key, { locked: false });
                }} />}
            </> : <>
              {row.task !== null && <StudyButton label={`Choose task for ${label.toLowerCase()}`} disabled={editingDisabled}
                secondary onPress={() => { setQuery(''); setPicking(row.key); }} />}
              {picking === row.key && row.task !== null && <>
                <StudyField label="Find a task" value={query} onChangeText={setQuery} editable={!editingDisabled} />
                {choices.length > 0 ? <StudyChoice label="Eligible tasks" value={row.task}
                  options={choices.slice(0, 12).map(({ id, title }) => ({ value: id, label: title }))}
                  disabled={editingDisabled} onChange={(id) => { update(row.key, { task: id }); setPicking(null); }} />
                  : <StudyMessage>No matching tasks with a remaining estimate.</StudyMessage>}
                {choices.length > 12 && <StudyMessage>Enter a more specific task title to narrow the results.</StudyMessage>}
                {loadError && <StudyMessage alert>Could not load more tasks. Try again.</StudyMessage>}
                {page !== null && <StudyButton label={loadingTasks ? 'Loading tasks…' : 'Load more tasks'}
                  disabled={editingDisabled || loadingTasks} secondary onPress={() => void moreTasks()} />}
              </>}
              <StudyField label={`${label} start (HH:mm)`} value={row.start} editable={!editingDisabled}
                onChangeText={(start) => update(row.key, { start })} />
              <StudyField label={`${label} end (HH:mm or 24:00)`} value={row.end} editable={!editingDisabled}
                onChangeText={(end) => update(row.key, { end })} />
              <StudyChoice label={`${label} lock`} value={row.locked ? 'locked' : 'flexible'} options={lockingOptions}
                disabled={editingDisabled} onChange={(value) => update(row.key, { locked: value === 'locked' })} />
              <StudyButton label={`Remove ${label.toLowerCase()}`} secondary disabled={editingDisabled}
                onPress={() => { setRows((current) => current.filter((value) => value.key !== row.key)); setError(''); }} />
            </>}
          </View>
        );
      })}
      <StudyButton label="Add study block" secondary disabled={editingDisabled} onPress={() => add('')} />
      <StudyButton label="Add break" secondary disabled={editingDisabled} onPress={() => add(null)} />
      {!!error && <StudyMessage alert>{error}</StudyMessage>}
      {approveLate ? <>
        <StudyMessage alert>{`These blocks end after their task deadlines: ${approveLate.late_task_ids
          .map((id) => tasks.get(id)?.title).join(', ')}. The deadlines stay the same.`}</StudyMessage>
        <StudyButton label="Allow late blocks and preview" disabled={busy} onPress={() => {
          onPreview(approveLate);
          setApproveLate(null);
        }} />
        <StudyButton label="Keep editing" secondary disabled={busy} onPress={() => setApproveLate(null)} />
      </> : <StudyButton label="Preview draft" disabled={busy} onPress={preview} />}
      <StudyButton label="Cancel block edits" secondary disabled={busy} onPress={onCancel} />
    </View>
  );
}

const styles = StyleSheet.create({
  section: { backgroundColor: '#fff', borderRadius: 16, padding: 16, gap: 12 },
  row: { borderWidth: 1, borderColor: '#e0e9f4', borderRadius: 12, padding: 12, gap: 10 },
  heading: { color: '#17283e', fontSize: 20, fontWeight: '700' },
  label: { color: '#17283e', fontSize: 16, fontWeight: '600' },
});
