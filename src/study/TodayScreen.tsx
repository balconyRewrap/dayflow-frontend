import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';

import type { Account } from '../api/account';
import {
  createBriefingApi, type Briefing, type DeadlineRisk, type PlanBlock, type TimelineProgress,
} from '../api/briefing';
import type { StudyTask } from '../api/study';
import type { Session } from '../auth/session';
import { todayInTimeZone, toApiInstant, toLocalDateTime } from '../lib/datetime';
import { syncNotificationsForPlan } from '../notifications/sync';
import { deviceTimeZone, isCanceled } from './formValues';
import { StudyButton, StudyLoading, StudyMessage, StudyPage } from './ui';

type TodayView =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; briefing: Briefing; progress?: TimelineProgress; progressUnavailable?: boolean };

export function TodayScreen({ account, session }: { account: Account; session: Session }) {
  const [view, setView] = useState<TodayView>({ status: 'loading' });
  const retry = useRef<(() => void) | null>(null);
  const api = useMemo(() => createBriefingApi(session), [session]);
  const timezone = account.timezone || deviceTimeZone();

  useFocusEffect(useCallback(() => {
    let active = true;
    let generation = 0;
    let refreshTimer: ReturnType<typeof setTimeout>;

    function scheduleRefresh(date: string, requestedAt: number, briefing?: Briefing) {
      clearTimeout(refreshTimer);
      const midnight = toApiInstant(date, '24:00', timezone);
      const boundaries = [
        ...(briefing?.plan.blocks.filter((block) => block.kind === 'study').map((block) => block.end) ?? []),
        ...(briefing?.risks.map((risk) => risk.deadline) ?? []),
      ].map(Date.parse).filter((time) => time > requestedAt);
      const next = Math.min(midnight ? Date.parse(midnight) : requestedAt + 60_000, ...boundaries);
      // Give a response calculated on the server time to cross the boundary.
      refreshTimer = setTimeout(reload, Math.max(1000, next - Date.now() + 1000));
    }

    async function readToday(date: string, request: number, requestedAt: number) {
      let briefing: Briefing;
      try {
        briefing = await api.briefing(date);
      } catch (error) {
        if (active && generation === request && !isCanceled(error)) setView({ status: 'error' });
        return;
      }
      if (!active || generation !== request) return;
      setView({ status: 'ready', briefing });
      scheduleRefresh(date, requestedAt, briefing);
      const taskTitles = new Map(briefing.tasks.map((task) => [task.id, task.title]));

      if (!briefing.plan.blocks.some((block) => block.kind === 'study')) {
        void syncNotificationsForPlan(account.id, session, { plan: briefing.plan, taskTitles });
        return;
      }
      try {
        const progress = await api.timelineProgress(date);
        if (!active || generation !== request) return;
        if (progress.plan_id === briefing.plan.id && progress.plan_revision === briefing.plan.revision) {
          setView({ status: 'ready', briefing, progress });
          void syncNotificationsForPlan(account.id, session, { plan: briefing.plan, progress, taskTitles });
        } else {
          setView({ status: 'ready', briefing, progressUnavailable: true });
          void syncNotificationsForPlan(account.id, session, { plan: briefing.plan, taskTitles });
        }
      } catch (error) {
        if (active && generation === request && !isCanceled(error)) {
          setView({ status: 'ready', briefing, progressUnavailable: true });
          void syncNotificationsForPlan(account.id, session, { plan: briefing.plan, taskTitles });
        }
      }
    }

    function reload() {
      const requestedAt = Date.now();
      const date = todayInTimeZone(timezone);
      scheduleRefresh(date, requestedAt);
      setView({ status: 'loading' });
      void readToday(date, ++generation, requestedAt);
    }

    retry.current = reload;
    reload();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') reload();
    });
    return () => {
      active = false;
      retry.current = null;
      clearTimeout(refreshTimer);
      subscription.remove();
    };
  }, [account.id, api, session, timezone]));

  return (
    <StudyPage title="Today">
      <View style={styles.navigation}>
        <StudyButton label="Tasks" onPress={() => router.push('/tasks')} secondary />
        <StudyButton label="Settings" onPress={() => router.push('/settings')} secondary />
      </View>
      <StudyButton label="Availability and check-in" onPress={() => router.push('/day-setup')} />
      <StudyButton label="Plan a day" onPress={() => router.push('/plan')} />
      <StudyButton label="Study session" onPress={() => router.push('/execution')} />
      <StudyButton label="Assistant" secondary onPress={() => router.push('/assistant')} />
      {view.status === 'loading' && <StudyLoading label="Loading today’s briefing…" />}
      {view.status === 'error' && <>
        <StudyMessage alert>Could not load today’s briefing. Check your connection and try again.</StudyMessage>
        <StudyButton label="Retry briefing" onPress={() => retry.current?.()} secondary />
      </>}
      {view.status === 'ready' && <BriefingContent {...view} />}
    </StudyPage>
  );
}

function BriefingContent({
  briefing, progress, progressUnavailable,
}: { briefing: Briefing; progress?: TimelineProgress; progressUnavailable?: boolean }) {
  const { plan, tasks, risks, date, timezone } = briefing;
  const titles = new Map(tasks.map((task) => [task.id, task.title]));
  for (const block of plan.blocks) {
    if (block.task_id && block.title && !titles.has(block.task_id)) titles.set(block.task_id, block.title);
  }
  const warnings = risks.filter((risk) => risk.status !== 'no_known_time_conflict' || risk.reported_missed);
  const progressByBlock = new Map(progress?.blocks.map((item) => [item.block_id, item]));
  const sortedBlocks = [...plan.blocks].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const studyBlocks = plan.blocks.filter((block) => block.kind === 'study');
  const studyMinutes = plan.study_minutes ?? studyBlocks.reduce((sum, block) => sum + blockMinutes(block), 0);
  const focusMinutes = plan.high_focus_minutes ?? studyBlocks
    .filter((block) => block.load === 'high').reduce((sum, block) => sum + blockMinutes(block), 0);

  return (
    <>
      <StudyMessage>{date} · {timezone}</StudyMessage>
      <View style={styles.section}>
        <Heading>Morning briefing</Heading>
        <StudyMessage>{briefing.availability_confirmed && briefing.available_minutes !== null
          ? `${briefing.available_minutes} min available for study` : 'Study availability is unknown.'}</StudyMessage>
        <StudyMessage>{briefing.check_in
          ? `${capitalize(briefing.check_in.energy)} energy · ${briefing.check_in.high_focus_minutes} min high-focus budget`
          : 'Check in to set your energy and high-focus budget.'}</StudyMessage>
      </View>
      <View style={styles.section}>
        <Heading>Confirmed schedule</Heading>
        {plan.id === null ? <StudyMessage>No confirmed plan for today.</StudyMessage> : <>
          <StudyMessage>{studyMinutes} min planned study · {focusMinutes} min high-focus</StudyMessage>
          {plan.replan_needed && <>
            <StudyMessage alert>The confirmed plan may need review after recent changes.</StudyMessage>
            <StudyButton label="Review replan" secondary
              onPress={() => router.push({ pathname: '/plan', params: { replanDate: date } })} />
          </>}
          {sortedBlocks.length === 0 && <StudyMessage>No blocks in the confirmed plan.</StudyMessage>}
          {progressUnavailable && <StudyMessage>Block progress is unavailable.</StudyMessage>}
          {sortedBlocks.map((block) => (
            <TimelineBlock key={block.id} block={block} planId={plan.id} timezone={plan.timezone} progress={progressByBlock.get(block.id)} />
          ))}
        </>}
      </View>
      <View style={styles.section}>
        <Heading>Deadline warnings</Heading>
        {warnings.length === 0 && <StudyMessage>No deadline warnings in this briefing.</StudyMessage>}
        {warnings.map((risk) => <RiskRow key={risk.task_id} risk={risk} timezone={timezone} titles={titles} />)}
      </View>
      <View style={styles.section}>
        <Heading>Remaining tasks</Heading>
        {tasks.length === 0 && <StudyMessage>No remaining tasks.</StudyMessage>}
        {tasks.map((task) => <TaskRow key={task.id} task={task} timezone={timezone} />)}
      </View>
      {briefing.history_hints.length > 0 && <View style={styles.section}>
        <Heading>Recent study patterns</Heading>
        {briefing.history_hints.map((hint) => <StudyMessage key={hint.id}>
          {capitalize(hint.activity_type || 'Other')} · {hint.load} load · {hint.count} completed tasks{'\n'}
          Median {hint.source === 'measured' ? 'measured' : 'self-reported'} time was {hint.median_ratio}× the original estimate.
        </StudyMessage>)}
      </View>}
    </>
  );
}

function Heading({ children }: { children: string }) {
  return <Text accessibilityRole="header" style={styles.heading}>{children}</Text>;
}

function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function blockMinutes(block: PlanBlock) {
  return block.planned_minutes ?? Math.floor((Date.parse(block.end) - Date.parse(block.start)) / 60000);
}

function TimelineBlock({
  block, planId, timezone, progress,
}: { block: PlanBlock; planId: string | null; timezone: string; progress?: TimelineProgress['blocks'][number] }) {
  const start = toLocalDateTime(block.start, timezone);
  const end = toLocalDateTime(block.end, timezone);
  const matchingProgress = progress?.task_id === block.task_id ? progress : undefined;
  const taskId = block.task_id;

  return (
    <View style={styles.row}>
      <Text style={styles.rowTitle}>{block.kind === 'rest' ? 'Break' : block.title || 'Study block'}</Text>
      <StudyMessage>{start.time}–{end.date === start.date ? end.time : `${end.date} ${end.time}`} · {blockMinutes(block)} min</StudyMessage>
      {block.locked && <StudyMessage>Locked</StudyMessage>}
      {matchingProgress?.outcome === 'awaiting_feedback' && (
        <StudyMessage>Scheduled time passed, no progress reported.</StudyMessage>
      )}
      {matchingProgress?.started_at && Date.parse(matchingProgress.started_at) > Date.parse(block.start) && (
        <StudyMessage>Started after the scheduled time.</StudyMessage>
      )}
      {matchingProgress?.planned_after_deadline && <StudyMessage>Scheduled to end after the task deadline.</StudyMessage>}
      {block.kind === 'study' && planId && taskId && <StudyButton label={`Open study block · ${start.time}`} secondary
        onPress={() => router.push({ pathname: '/execution', params: { taskId, planId, blockId: block.id } })} />}
    </View>
  );
}

const deadlineLabels: Record<DeadlineRisk['status'], string> = {
  overdue: 'Deadline overdue',
  at_risk: 'Deadline at risk',
  insufficient_information: 'Not enough information to assess deadline risk',
  no_known_time_conflict: 'No known deadline conflict',
};

function RiskRow({
  risk, timezone, titles,
}: { risk: DeadlineRisk; timezone: string; titles: Map<string, string> }) {
  const deadline = toLocalDateTime(risk.deadline, timezone);
  const knownTitles = risk.affected_task_ids.flatMap((id) => titles.get(id) ?? []);
  const unknownCount = risk.affected_task_ids.length - knownTitles.length;
  const affected = [...knownTitles, ...(unknownCount ? [`${unknownCount} other`] : [])];

  return (
    <View style={styles.row}>
      <Text style={styles.rowTitle}>{titles.get(risk.task_id) ?? 'Study task'}</Text>
      <StudyMessage>{deadlineLabels[risk.status]} · {deadline.date} {deadline.time}</StudyMessage>
      {risk.reported_missed && <StudyMessage>Reported as missed.</StudyMessage>}
      {risk.shortfall_minutes !== null && <StudyMessage>{risk.shortfall_minutes} min short of available study time.</StudyMessage>}
      {affected.length > 0 && <StudyMessage>Affected tasks · {affected.join(', ')}</StudyMessage>}
    </View>
  );
}

function TaskRow({ task, timezone }: { task: StudyTask; timezone: string }) {
  const deadline = task.deadline ? toLocalDateTime(task.deadline, timezone) : null;
  return (
    <View style={styles.row}>
      <Text style={styles.rowTitle}>{task.title}</Text>
      <StudyMessage>{task.remaining_minutes == null ? 'Remaining time unknown' : `${task.remaining_minutes} min remaining`}</StudyMessage>
      {deadline && <StudyMessage>Due {deadline.date} at {deadline.time}</StudyMessage>}
      <StudyButton label={`Study · ${task.title}`} secondary
        onPress={() => router.push({ pathname: '/execution', params: { taskId: task.id } })} />
    </View>
  );
}

const styles = StyleSheet.create({
  navigation: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  section: { backgroundColor: '#fff', borderRadius: 14, gap: 10, padding: 16 },
  heading: { color: '#17283e', fontSize: 20, fontWeight: '700' },
  row: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#bdc6d2', gap: 4, paddingTop: 10 },
  rowTitle: { color: '#17283e', fontSize: 16, fontWeight: '600' },
});
