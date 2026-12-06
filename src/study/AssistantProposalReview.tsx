import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { AssistantProposal } from '../api/assistant';
import { ApiError } from '../api/client';
import { createPlansApi, type ConfirmInput } from '../api/plans';
import { createStudyApi, type StudyTask } from '../api/study';
import type { Session } from '../auth/session';
import { toLocalDateTime } from '../lib/datetime';
import { isCanceled } from './formValues';
import { CandidateDetails } from './PlanPreview';
import { StudyButton, StudyChoice, StudyMessage } from './ui';

type ProposedChange = AssistantProposal['proposed_changes'][number];
type FieldValue = ProposedChange['payload'][string];
type Confirmation = { body: ConfirmInput; key: string };

const fieldLabels: Record<string, string> = {
  title: 'Title',
  description: 'Description',
  subject: 'Subject',
  activity_type: 'Activity',
  estimate_minutes: 'Estimate (min)',
  remaining_minutes: 'Remaining (min)',
  deadline: 'Deadline',
  priority: 'Priority',
  load: 'Cognitive load',
  allow_split: 'Splitting allowed',
  start_date: 'Start date',
  weekdays: 'Weekdays',
  local_time: 'Local time',
  start_time: 'Start time',
  duration_minutes: 'Duration (min)',
  energy: 'Energy',
  high_focus_minutes: 'High-focus time (min)',
  free: 'Available windows',
  busy: 'Busy windows',
};

function localTime(instant: string, timezone: string): string {
  const { date, time } = toLocalDateTime(instant, timezone);
  return `${date} ${time}`;
}

const weekdayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function fieldText(key: string, value: FieldValue, timezone: string): string {
  if (Array.isArray(value)) {
    if (!value.length) return 'None';
    if (typeof value[0] === 'number') {
      return (value as number[]).map((day) => weekdayNames[day - 1] ?? String(day)).join(', ');
    }
    return (value as { start: string; end: string }[]).map(({ start, end }) =>
      `${localTime(start, timezone)} to ${localTime(end, timezone)}`).join('\n');
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (key === 'deadline' && typeof value === 'string') return localTime(value, timezone);
  return value === '' ? 'Empty' : String(value);
}

function ChangeSummary({ change, task, timezone }: {
  change: ProposedChange; task?: StudyTask; timezone: string;
}) {
  const labels: Record<ProposedChange['kind'], string> = {
    create_task: 'Create task',
    create_daily_series: 'Create daily series',
    update_task: task ? `Update task · ${task.title}` : 'Update task · title unavailable',
    archive_task: task ? `Archive task · ${task.title}` : 'Archive task',
    delete_task: task ? `Delete task · ${task.title}` : 'Delete task',
    check_in: 'Update check-in',
    availability: 'Replace availability',
  };
  // The backend defaults omitted busy windows to an empty list when replacing availability.
  const payload = change.kind === 'availability' && change.payload.busy === undefined
    ? { ...change.payload, busy: [] } : change.payload;
  return <View style={styles.change}>
    <Text accessibilityRole="header" style={styles.heading}>{labels[change.kind]}</Text>
    {Object.entries(payload).map(([key, value]) => (
      <StudyMessage key={key}>{`${fieldLabels[key]} · ${fieldText(key, value, timezone)}`}</StudyMessage>
    ))}
  </View>;
}

export function AssistantProposalReview({ proposal, session, onBusyChange, onResolved }: {
  proposal: AssistantProposal;
  session: Session;
  onBusyChange: (value: boolean) => void;
  onResolved: (notice: string) => void;
}) {
  const plans = useMemo(() => createPlansApi(session), [session]);
  const study = useMemo(() => createStudyApi(session), [session]);
  const [candidateId, setCandidateId] = useState(proposal.candidates[0].id);
  const [tasks, setTasks] = useState<StudyTask[]>([]);
  const [titleError, setTitleError] = useState(false);
  const [retryTitles, setRetryTitles] = useState(0);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState<Confirmation | null>(null);
  const [error, setError] = useState('');
  const writing = useRef(false);
  const candidate = proposal.candidates.find(({ id }) => id === candidateId)!;
  const changedTasks = useMemo(() => proposal.proposed_changes.flatMap(({ id, kind }) =>
    kind === 'update_task' && id ? [id] : []), [proposal.proposed_changes]);
  const missingTitle = changedTasks.some((id) => !tasks.some((task) => task.id === id));
  const changeOnly = candidate.strategy === 'assistant' && !candidate.blocks.length &&
    candidate.study_minutes === undefined && Boolean(proposal.proposed_changes.length);

  useEffect(() => {
    if (!changedTasks.length) return;
    let active = true;
    void Promise.all(changedTasks.map(study.task)).then((values) => {
      if (active) setTasks(values);
    }).catch((failure: unknown) => {
      if (active && !isCanceled(failure)) setTitleError(true);
    });
    return () => { active = false; };
  }, [study, changedTasks, retryTitles]);

  async function submit(action: 'confirm' | 'reject') {
    if (writing.current || (action === 'reject' && uncertain) ||
        (action === 'confirm' && missingTitle)) return;
    if (action === 'confirm' && !uncertain && Date.parse(proposal.expires_at) <= Date.now()) {
      onResolved('This proposal expired. Send a new message to request another draft.');
      return;
    }

    writing.current = true;
    setBusy(true);
    onBusyChange(true);
    setError('');
    const confirmation = uncertain ?? {
      key: `confirm-${proposal.id}-${candidate.id}`,
      body: { candidate_id: candidate.id, late_task_ids: [], accept_changes: proposal.proposed_changes.length > 0 },
    };
    try {
      if (action === 'reject') {
        const rejected = await plans.reject(proposal.date, proposal.id);
        if (rejected.status !== 'rejected') throw new ApiError('protocol');
        onResolved('Proposal rejected. Your plan and tasks are unchanged.');
      } else {
        const result = await plans.confirm(proposal.date, proposal.id, confirmation.body, confirmation.key);
        if (result.base_revision === undefined || result.base_revision <= proposal.base_revision) {
          throw new ApiError('protocol');
        }
        onResolved(changeOnly ? 'Changes confirmed.' : 'Plan confirmed.');
      }
    } catch (failure) {
      if (isCanceled(failure)) return;
      if (failure instanceof ApiError && failure.status === 409) {
        onResolved('This proposal is no longer current. Review Today before requesting another draft.');
        return;
      }
      if (action === 'confirm' && (!(failure instanceof ApiError) || failure.kind === 'network' ||
          failure.kind === 'protocol' || (failure.status ?? 0) >= 500 || (uncertain && failure.status === 429))) {
        setUncertain(confirmation);
        setError('Could not verify the confirmation. Retry to check the same request.');
      } else {
        setUncertain(null);
        setError(failure instanceof ApiError && failure.status === 429
          ? 'Too many requests. Wait a moment and try again.'
          : 'Could not complete the proposal action. Review the draft and try again.');
      }
    } finally {
      writing.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  return <View style={styles.review}>
    <Text accessibilityRole="header" style={styles.heading}>Review assistant proposal</Text>
    <StudyMessage>{`${proposal.date} · ${proposal.timezone}`}</StudyMessage>
    {proposal.proposed_changes.map((change) => (
      <ChangeSummary key={`${change.kind}-${change.id}`} change={change}
        task={tasks.find(({ id }) => id === change.id)} timezone={proposal.timezone} />
    ))}
    {missingTitle && (titleError
      ? <>
        <StudyMessage alert>Could not identify all tasks in this proposal.</StudyMessage>
        <StudyButton label="Reload task details" secondary disabled={busy} onPress={() => {
          setTitleError(false);
          setRetryTitles((value) => value + 1);
        }} />
      </>
      : <StudyMessage>Loading related task details…</StudyMessage>)}
    {proposal.candidates.length > 1 && <StudyChoice label="Plan alternatives" value={candidateId}
      options={proposal.candidates.map(({ id }, index) => ({ value: id, label: `Option ${index + 1}` }))}
      disabled={busy || uncertain !== null} onChange={setCandidateId} />}
    {!changeOnly && <CandidateDetails key={candidate.id} candidate={candidate} tasks={tasks}
      timezone={proposal.timezone} session={session} />}
    {!!error && <StudyMessage alert>{error}</StudyMessage>}
    <StudyButton label={uncertain ? 'Retry confirmation'
      : changeOnly ? 'Confirm proposed changes'
        : proposal.proposed_changes.length ? 'Confirm plan and changes' : 'Confirm plan'}
      disabled={busy || missingTitle} onPress={() => void submit('confirm')} />
    <StudyButton label="Reject proposal" secondary disabled={busy || uncertain !== null}
      onPress={() => void submit('reject')} />
  </View>;
}

const styles = StyleSheet.create({
  review: { padding: 16, borderRadius: 14, gap: 12, backgroundColor: '#fff' },
  change: { paddingVertical: 6, gap: 6 },
  heading: { color: '#17283e', fontSize: 17, fontWeight: '700' },
});
