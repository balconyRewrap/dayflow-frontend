import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import type { PlanBlock } from '../api/briefing';
import type { PlanCandidate } from '../api/plans';
import { createStudyApi, type StudyTask } from '../api/study';
import type { Session } from '../auth/session';
import { toLocalDateTime } from '../lib/datetime';
import { StudyMessage } from './ui';

export function CandidateDetails({ candidate, tasks, timezone, session }: {
  candidate: PlanCandidate; tasks: StudyTask[]; timezone: string; session: Session;
}) {
  const api = useMemo(() => createStudyApi(session), [session]);
  const titles = useMemo(() => {
    const known = new Map(tasks.map((task) => [task.id, task.title]));
    for (const block of candidate.blocks) {
      if (block.task_id && block.title && !known.has(block.task_id)) known.set(block.task_id, block.title);
    }
    return known;
  }, [tasks, candidate.blocks]);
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
      {!!candidate.diff?.removed.length && <StudyMessage alert>
        Confirming removes {candidate.diff.removed.length} {candidate.diff.removed.length === 1 ? 'block' : 'blocks'} from the confirmed plan.
      </StudyMessage>}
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

export function BlockList({ blocks, timezone }: { blocks: PlanBlock[]; timezone: string }) {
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
  heading: { color: '#17283e', fontSize: 17, fontWeight: '700' },
});
