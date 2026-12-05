import { router, usePreventRemove } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';

import type { Account } from '../api/account';
import { createBriefingApi, type Briefing, type PlanBlock } from '../api/briefing';
import { ApiError } from '../api/client';
import { createPlansApi, type ConfirmInput, type DraftInput, type PlanCandidate, type PlanProposal } from '../api/plans';
import { createStudyApi } from '../api/study';
import type { Session } from '../auth/session';
import { todayInTimeZone, toApiInstant, toLocalDateTime } from '../lib/datetime';
import { deviceTimeZone, isCanceled } from './formValues';
import { PlanEditor } from './PlanEditor';
import { StudyButton, StudyChoice, StudyLoading, StudyMessage, StudyPage } from './ui';

function planningDates(today: string) {
  const first = Date.parse(`${today}T00:00:00Z`);
  return Array.from({ length: 8 }, (_, offset) => {
    const value = new Date(first + offset * 86_400_000).toISOString().slice(0, 10);
    return { value, label: value };
  });
}

export function PlanScreen({ account, session, replanDate }: { account: Account; session: Session; replanDate?: string }) {
  const timezone = account.timezone || deviceTimeZone();
  const [today, setToday] = useState(() => todayInTimeZone(timezone));
  const [date, setDate] = useState(() => planningDates(today).find(({ value }) => value === replanDate)?.value ?? today);
  const [busy, setBusy] = useState(false);
  const replan = date === replanDate;
  usePreventRemove(busy);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function checkDate() {
      const current = todayInTimeZone(timezone);
      setToday(current);
      const midnight = toApiInstant(current, '24:00', timezone);
      clearTimeout(timer);
      timer = setTimeout(checkDate, midnight ? Math.max(Date.parse(midnight) - Date.now(), 1000) : 60_000);
    }
    checkDate();
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') checkDate();
    });
    return () => { clearTimeout(timer); listener.remove(); };
  }, [timezone]);

  return (
    <StudyPage title={replan ? 'Replan remaining study' : 'Plan'}>
      <StudyButton label="Back to Today" secondary disabled={busy} onPress={() => router.dismissTo('/')} />
      <StudyChoice label={`Plan date · ${timezone}`} value={date} options={planningDates(today)}
        onChange={setDate} disabled={busy} />
      <PlanningDay key={date} date={date} today={today} timezone={timezone} session={session} replan={replan}
        busy={busy} setBusy={setBusy} />
    </StudyPage>
  );
}

type Preview = { proposal: PlanProposal; lateTaskIds: string[]; unlockIds: string[] };
type Confirmation = { proposalId: string; key: string; body: ConfirmInput };
type Operation = 'consent' | 'generate' | 'draft' | 'edit' | 'reject' | 'confirm';

function failureMessage(failure: unknown, operation: Operation): string {
  if (failure instanceof ApiError) {
    if (failure.status === 409) return 'This draft no longer matches the current inputs. Reload the plan to make a new draft.';
    if (failure.status === 429) return 'Too many requests. Wait a moment and try again.';
    if (operation === 'generate') {
      if (failure.status === 403) return 'Review your permission for external AI processing before generating.';
      if (failure.status === 502 || failure.status === 503 || failure.kind === 'protocol') {
        return 'AI planning is unavailable. Try again or make a manual draft.';
      }
    }
    if ((operation === 'draft' || operation === 'edit') && failure.status === 400) {
      return 'DayFlow could not validate these blocks. Check free time, timing, remaining estimates, deadlines and the high-focus budget.';
    }
    if (failure.kind === 'network') return 'Could not reach DayFlow. Check your connection and try again.';
  }
  return 'DayFlow could not complete this action. Review the current plan and try again.';
}

function uncertainWrite(failure: unknown): boolean {
  return !(failure instanceof ApiError) || failure.kind === 'network' || failure.kind === 'protocol' ||
    (failure.status !== undefined && failure.status >= 500);
}

function draftKey(): string {
  // This is a transaction correlation key. Authorization is enforced independently.
  return `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function PlanningDay({
  date, today, timezone, session, busy, setBusy, replan,
}: {
  date: string; today: string; timezone: string; session: Session; busy: boolean; setBusy: (value: boolean) => void; replan: boolean;
}) {
  const plans = useMemo(() => createPlansApi(session), [session]);
  const day = useMemo(() => createBriefingApi(session), [session]);
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [consent, setConsent] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [candidateId, setCandidateId] = useState('');
  const [editor, setEditor] = useState<{ blocks: PlanBlock[]; id?: string } | null>(null);
  const [unverifiedEdit, setUnverifiedEdit] = useState(false);
  const [closed, setClosed] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const writing = useRef(false);
  const draftAttempt = useRef<{ body: string; key: string } | null>(null);
  const proposal = preview?.proposal;
  const candidate = proposal?.candidates.find((option) => option.id === candidateId);
  const revision = briefing?.plan.base_revision;
  const wrongDay = !planningDates(today).some(({ value }) => value === date);

  useEffect(() => {
    let active = true;
    const providerConsent = plans.providerConsent().catch(() => null);
    void Promise.all([day.briefing(date), providerConsent]).then(([value, accepted]) => {
      if (!active) return;
      if (value.plan.base_revision === undefined) throw new ApiError('protocol');
      setBriefing(value);
      setConsent(accepted);
    }).catch((failure: unknown) => {
      if (active && !isCanceled(failure)) setLoadError(true);
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [date, day, plans, refresh]);

  useEffect(() => {
    if (!proposal || closed || confirmation) return;
    const timer = setTimeout(() => setClosed(true), Math.max(Date.parse(proposal.expires_at) - Date.now(), 0));
    return () => clearTimeout(timer);
  }, [proposal, closed, confirmation]);

  function reload() {
    setLoading(true);
    setLoadError(false);
    setRefresh((current) => current + 1);
  }

  function clearDraft() {
    setPreview(null);
    setEditor(null);
    setUnverifiedEdit(false);
    setClosed(false);
    draftAttempt.current = null;
  }

  function review(proposal: PlanProposal, revision: number, input?: DraftInput) {
    if (proposal.status !== 'pending' || proposal.candidates.length === 0 || proposal.proposed_changes.length ||
        proposal.base_revision !== revision) throw new ApiError('protocol');
    setPreview({ proposal, lateTaskIds: input?.late_task_ids ?? [], unlockIds: input?.unlock_ids ?? [] });
    setCandidateId(proposal.candidates[0].id);
    setClosed(false);
    setEditor(null);
    setUnverifiedEdit(false);
    draftAttempt.current = null;
  }

  async function mutate(operation: Operation, run: () => Promise<void>) {
    if (writing.current) return;
    if (!(operation === 'confirm' && confirmation) &&
        !planningDates(todayInTimeZone(timezone)).some(({ value }) => value === date)) {
      setError('The day changed. Choose an available plan date.');
      return;
    }
    writing.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await run();
    } catch (failure) {
      if (isCanceled(failure)) return;
      if (operation === 'confirm' && confirmation && failure instanceof ApiError && failure.status === 429) {
        setError('Too many requests. Wait a moment, then retry the same confirmation to check its result.');
        return;
      }
      if (operation === 'confirm' && uncertainWrite(failure)) {
        setError('Could not verify the confirmation. Retry the same confirmation to check its result.');
        return;
      }
      if (operation === 'edit' && uncertainWrite(failure)) {
        setUnverifiedEdit(true);
        setError('Could not verify the draft update. Preview again, or reload the plan.');
        return;
      }
      if (operation === 'confirm') setConfirmation(null);
      if (failure instanceof ApiError && failure.status === 409) setClosed(true);
      setError(failureMessage(failure, operation));
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function canUseDraft() {
    if (!proposal || closed || Date.parse(proposal.expires_at) <= Date.now()) {
      setClosed(true);
      return false;
    }
    return true;
  }

  function confirm() {
    if (writing.current || !proposal || !candidate || (!confirmation && !canUseDraft())) return;
    const transaction = confirmation ?? {
      proposalId: proposal.id,
      key: `confirm-${proposal.id}-${candidate.id}`,
      body: { candidate_id: candidate.id, late_task_ids: preview?.lateTaskIds ?? [] },
    };
    void mutate('confirm', async () => {
      setConfirmation(transaction);
      const plan = await plans.confirm(date, transaction.proposalId, transaction.body, transaction.key);
      if (!plan.id) throw new ApiError('protocol');
      setConfirmation(null);
      clearDraft();
      setNotice('Plan confirmed.');
      reload();
    });
  }

  return (
    <>
      {wrongDay && <StudyMessage alert>Choose today or one of the next seven dates to plan.</StudyMessage>}
      {loading && <StudyLoading label="Loading the plan…" />}
      {loadError && <>
        <StudyMessage alert>Could not load the current plan. Check your connection and try again.</StudyMessage>
        <StudyButton label="Retry loading plan" onPress={reload} secondary />
      </>}
      {briefing && <View style={styles.section}>
        <Heading>Confirmed schedule</Heading>
        {(loadError || loading) && <StudyMessage>Last loaded schedule.</StudyMessage>}
        {briefing.plan.id === null ? <StudyMessage>No confirmed plan for this date.</StudyMessage>
          : <BlockList blocks={briefing.plan.blocks} timezone={briefing.plan.timezone} />}
      </View>}
      {!!notice && <StudyMessage>{notice}</StudyMessage>}
      {!!error && <StudyMessage alert>{error}</StudyMessage>}
      {!loading && !loadError && briefing && revision !== undefined && <>
        {!editor && !preview && !closed && <>
          {consent === null && <>
            <StudyMessage>Could not check permission for external AI processing. Manual planning is available.</StudyMessage>
            <StudyButton label="Retry planning preferences" secondary disabled={busy} onPress={reload} />
          </>}
          {consent === false && <>
            <StudyMessage>AI planning sends relevant tasks, deadlines, availability, check-in and authorized study summaries to an external AI provider.</StudyMessage>
            <StudyButton label="Allow external AI processing" secondary disabled={busy || wrongDay}
              onPress={() => void mutate('consent', async () => {
                if (!await plans.acknowledgeProvider()) throw new ApiError('protocol');
                reload();
              })} />
          </>}
          {consent && <StudyButton label={busy ? 'Working…' : replan ? 'Generate replan draft' : 'Generate AI draft'} disabled={busy || wrongDay}
            onPress={() => void mutate('generate', async () => {
              const request = { date, base_revision: revision };
              const result = await (replan ? plans.replan(request) : plans.generate(request));
              if (result.kind === 'proposal') review(result.proposal, revision);
              else setNotice(result.message || 'Review your tasks, free time and check-in or make a manual draft.');
            })} />}
          <StudyButton label="Create manual draft" secondary disabled={busy || wrongDay}
            onPress={() => { setError(''); setNotice(''); setEditor({ blocks: briefing.plan.blocks }); }} />
        </>}
        {closed && !confirmation && <StudyButton label="Reload plan" secondary disabled={busy} onPress={() => {
          clearDraft();
          setError('');
          reload();
        }} />}
        {closed && !confirmation && !error && <StudyMessage alert>This draft expired. Reload the plan to prepare a new draft.</StudyMessage>}
        {editor && !closed && <PlanEditor blocks={editor.blocks} date={date} timezone={timezone} revision={revision}
          initialUnlockIds={editor.id ? preview?.unlockIds ?? [] : []}
          initialTasks={briefing.tasks} session={session} busy={busy || wrongDay}
          onCancel={() => {
            setError('');
            draftAttempt.current = null;
            if (unverifiedEdit) {
              // PATCH can replace the selected server candidate even when its reply is lost.
              clearDraft();
              reload();
            } else {
              setEditor(null);
            }
          }}
          onPreview={(input) => {
            if (editor.id && !canUseDraft()) return;
            void mutate(editor.id ? 'edit' : 'draft', async () => {
              const body = JSON.stringify(input);
              if (draftAttempt.current?.body !== body) draftAttempt.current = { body, key: draftKey() };
              const updated = editor.id ? await plans.edit(date, editor.id, input)
                : await plans.draft(date, input, draftAttempt.current.key);
              review(updated, revision, input);
            });
          }} />}
        {proposal && candidate && !editor && <View style={styles.section}>
          <Heading>Draft · review before confirming</Heading>
          <StudyChoice label="Plan alternatives" value={candidateId}
            options={proposal.candidates.map((option, index) => ({ value: option.id, label: candidateLabel(option, index) }))}
            disabled={busy || closed || confirmation !== null} onChange={(id) => { setCandidateId(id); setError(''); }} />
          {replan && candidate.diff && <StudyMessage>
            Blocks added · {candidate.diff.added.length} · moved · {candidate.diff.moved.length} · removed · {candidate.diff.removed.length}
          </StudyMessage>}
          <CandidateDetails key={candidate.id} candidate={candidate} briefing={briefing}
            timezone={proposal.timezone} session={session} />
          {!!preview?.lateTaskIds.length && <StudyMessage alert>Confirmation includes the late blocks you approved. The task deadlines stay the same.</StudyMessage>}
          {(!closed || confirmation !== null) && <>
            {!confirmation && <StudyButton label="Edit draft blocks" secondary disabled={busy || wrongDay}
              onPress={() => { if (canUseDraft()) { setError(''); setEditor({ blocks: candidate.blocks, id: proposal.id }); } }} />}
            <StudyButton label={confirmation && !busy ? 'Retry confirmation'
              : preview?.lateTaskIds.length ? 'Confirm plan including late work' : 'Confirm plan'}
              disabled={busy || (wrongDay && !confirmation)} onPress={confirm} />
            <StudyButton label="Reject draft" secondary disabled={busy || wrongDay || confirmation !== null}
              onPress={() => {
                void mutate('reject', async () => {
                  const rejected = await plans.reject(date, proposal.id);
                  if (rejected.status !== 'rejected') throw new ApiError('protocol');
                  clearDraft();
                  setNotice('Draft rejected.');
                  reload();
                });
              }} />
          </>}
        </View>}
      </>}
    </>
  );
}

function candidateLabel(candidate: PlanCandidate, index: number) {
  const labels: Record<string, string> = { deadline_first: 'Deadline first', balanced: 'Balanced day', manual: 'Manual draft' };
  const name = candidate.strategy && Object.hasOwn(labels, candidate.strategy) ? labels[candidate.strategy] : 'Plan';
  return `${index + 1}. ${name}`;
}

function CandidateDetails({ candidate, briefing, timezone, session }: {
  candidate: PlanCandidate; briefing: Briefing; timezone: string; session: Session;
}) {
  const api = useMemo(() => createStudyApi(session), [session]);
  const titles = useMemo(() => {
    const known = new Map(briefing.tasks.map((task) => [task.id, task.title]));
    for (const block of candidate.blocks) {
      if (block.task_id && block.title && !known.has(block.task_id)) known.set(block.task_id, block.title);
    }
    return known;
  }, [briefing.tasks, candidate.blocks]);
  const suggestion = candidate.estimate_suggestion;
  const [resolvedTitles, setResolvedTitles] = useState<ReadonlyMap<string, string>>(() => new Map());
  useEffect(() => {
    let active = true;
    const missing = new Set([
      ...candidate.unallocated.map((entry) => entry.task_id),
      ...candidate.risks.flatMap((risk) => [risk.task_id, ...risk.affected_task_ids]),
      ...(suggestion ? [suggestion.task_id] : []),
    ].filter((id) => !titles.has(id)));
    if (!missing.size) return;

    async function readTitles() {
      const found = new Map<string, string>();
      for (let page = 1; active && missing.size; page++) {
        const result = await api.listTasks(page);
        for (const task of result.results) {
          if (missing.delete(task.id)) found.set(task.id, task.title);
        }
        if (active && found.size) setResolvedTitles(new Map(found));
        if (!result.next || !result.results.length) break;
      }
    }
    void readTitles().catch(() => undefined);
    return () => { active = false; };
  }, [api, candidate.risks, candidate.unallocated, suggestion, titles]);

  const taskTitle = (id: string) => titles.get(id) || resolvedTitles.get(id) || `Task details unavailable (${id.slice(-8)})`;
  return (
    <>
      {candidate.study_minutes !== undefined && <StudyMessage>
        {candidate.study_minutes} min study{candidate.high_focus_minutes === undefined ? '' : ` · ${candidate.high_focus_minutes} min high-focus`}
      </StudyMessage>}
      {!!candidate.explanation && <StudyMessage>{candidate.explanation}</StudyMessage>}
      {suggestion && <StudyMessage>{taskTitle(suggestion.task_id)} · Suggested estimate {suggestion.minutes} min from {suggestion.sample_count} comparable tasks.
        Your task estimate stays unchanged. Edit blocks or your task estimate to choose a different amount.</StudyMessage>}
      <BlockList blocks={candidate.blocks} timezone={timezone} />
      <Heading>Unallocated work</Heading>
      {candidate.unallocated.length === 0 && <StudyMessage>No unallocated work in this draft.</StudyMessage>}
      {candidate.unallocated.map((entry) => <StudyMessage key={entry.task_id}>
        {taskTitle(entry.task_id)} · {entry.remaining_minutes === null ? 'Estimate needed' : `${entry.remaining_minutes} min remaining`} · {entry.reason}
      </StudyMessage>)}
      {candidate.risks.filter((risk) => risk.status !== 'no_known_time_conflict').map((risk) => {
        const label = risk.status === 'overdue' ? 'Deadline overdue'
          : risk.status === 'at_risk' ? 'Deadline at risk' : 'Not enough information to assess deadline';
        const local = toLocalDateTime(risk.deadline, timezone);
        const affected = risk.affected_task_ids.filter((id) => id !== risk.task_id).map(taskTitle);
        return <StudyMessage key={risk.task_id}>
          {taskTitle(risk.task_id)} · {label} · {local.date} {local.time}
          {risk.shortfall_minutes === null ? '' : ` · ${risk.shortfall_minutes} min short`}
          {affected.length ? ` · Also affects ${affected.join(', ')}` : ''}
        </StudyMessage>;
      })}
    </>
  );
}

function BlockList({ blocks, timezone }: { blocks: PlanBlock[]; timezone: string }) {
  if (!blocks.length) return <StudyMessage>No blocks to show.</StudyMessage>;
  return blocks.map((block) => {
    const start = toLocalDateTime(block.start, timezone);
    const end = toLocalDateTime(block.end, timezone);
    const title = block.kind === 'rest' ? 'Break' : block.title || 'Study block';
    return <StudyMessage key={block.id}>
      {start.time}–{end.date === start.date ? end.time : `${end.date} ${end.time}`} · {title}
      {block.planned_minutes === undefined ? '' : ` · ${block.planned_minutes} min`}
      {block.locked ? ' · Locked' : block.fixed ? ' · Preserved' : ''}
    </StudyMessage>;
  });
}

function Heading({ children }: { children: string }) {
  return <Text accessibilityRole="header" style={styles.heading}>{children}</Text>;
}

const styles = StyleSheet.create({
  section: { backgroundColor: '#fff', borderRadius: 16, padding: 16, gap: 12 },
  heading: { color: '#17283e', fontSize: 20, fontWeight: '700' },
});
