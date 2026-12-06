import { isNonnegativeInteger } from './briefing';
import { ApiError, isRecord, type ApiClient } from './client';
import { decodeProposal, type PlanProposal } from './plans';
import { isInstant, isResourceId } from './study';

export type AssistantInput = {
  date: string;
  base_revision: number;
  message: string;
  conversation_id?: string;
};

type ProposedWindow = { start: string; end: string };
type ChangeValue = string | number | boolean | number[] | ProposedWindow[];
type ChangeKind =
  | 'create_task'
  | 'create_daily_series'
  | 'update_task'
  | 'archive_task'
  | 'delete_task'
  | 'check_in'
  | 'availability';
type AssistantChange = {
  kind: ChangeKind;
  id: string | null;
  payload: Record<string, ChangeValue>;
};

export type AssistantProposal = Omit<PlanProposal, 'proposed_changes'> & { proposed_changes: AssistantChange[] };
type AssistantReply = {
  conversationId: string;
  message: string;
  proposal: AssistantProposal | null;
};

const taskFields = {
  title: isString,
  description: isString,
  subject: isString,
  activity_type: isString,
  estimate_minutes: isNonnegativeInteger,
  remaining_minutes: isNonnegativeInteger,
  deadline: isInstant,
  priority: (value: unknown) => value === 'low' || value === 'normal' || value === 'high',
  load: (value: unknown) => value === 'low' || value === 'medium' || value === 'high',
  allow_split: (value: unknown) => typeof value === 'boolean',
};

const fieldsByKind: Record<ChangeKind, Record<string, (value: unknown) => boolean>> = {
  create_task: taskFields,
  create_daily_series: {
    ...taskFields,
    start_date: isString,
    weekdays: isWeekdayList,
    local_time: isString,
    start_time: isString,
    duration_minutes: isNonnegativeInteger,
  },
  update_task: taskFields,
  archive_task: { title: isString },
  delete_task: { title: isString },
  check_in: {
    energy: taskFields.priority,
    high_focus_minutes: isNonnegativeInteger,
  },
  availability: {
    free: isWindowList,
    busy: isWindowList,
  },
};

function isWeekdayList(value: unknown): value is number[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 7 &&
    value.every((day) => Number.isInteger(day) && day >= 1 && day <= 7);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isWindowList(value: unknown): value is ProposedWindow[] {
  return Array.isArray(value) && value.length <= 50 && value.every((window) => isRecord(window) &&
    isInstant(window.start) && isInstant(window.end) && Date.parse(window.end) > Date.parse(window.start));
}

function protocolError(): never {
  throw new ApiError('protocol');
}

function normalizeProposedInstant(value: unknown): unknown {
  // The backend verifies these timestamps but returns the model's original spelling.
  return typeof value === 'string'
    ? value.replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
    : value;
}

function normalizeChangeField(key: string, value: unknown): unknown {
  if (key === 'deadline') return normalizeProposedInstant(value);
  if ((key === 'free' || key === 'busy') && Array.isArray(value)) {
    return value.map((window) => isRecord(window)
      ? { start: normalizeProposedInstant(window.start), end: normalizeProposedInstant(window.end) }
      : window);
  }
  return value;
}

function decodeChange(value: Record<string, unknown>): AssistantChange {
  const { kind, id, payload } = value;
  if ((kind !== 'create_task' && kind !== 'update_task' && kind !== 'check_in' && kind !== 'availability') ||
      !isRecord(payload) ||
      (kind === 'create_task' || kind === 'update_task' ? !isResourceId(id) : id !== null)) return protocolError();
  const validators = fieldsByKind[kind];
  const entries = Object.entries(payload).map(([key, field]) => [key, normalizeChangeField(key, field)] as const);
  if (entries.length === 0 || !entries.every(([key, field]) =>
    Object.hasOwn(validators, key) && validators[key](field))) return protocolError();
  return { kind, id: id as string | null, payload: Object.fromEntries(entries) as Record<string, ChangeValue> };
}

function decodeReply(value: unknown, input: AssistantInput): AssistantReply {
  if (!isRecord(value) || !isResourceId(value.conversation_id) ||
      (input.conversation_id !== undefined && value.conversation_id !== input.conversation_id) ||
      !isString(value.message) || !value.message.trim() || value.message.length > 500) return protocolError();
  const { conversation_id: conversationId, message } = value;
  if (value.kind === 'proposal') {
    const proposal = decodeProposal(value.proposal);
    if (proposal.status !== 'pending' || proposal.date !== input.date || proposal.base_revision !== input.base_revision ||
        !proposal.candidates.length || proposal.proposed_changes.length > 5) return protocolError();
    return {
      conversationId, message, proposal: { ...proposal, proposed_changes: proposal.proposed_changes.map(decodeChange) },
    };
  }
  if ((value.kind === 'clarification' || value.kind === 'infeasible' || value.kind === 'explanation') &&
      value.proposal === null) return { conversationId, message, proposal: null };
  return protocolError();
}

function decodeContext(value: unknown) {
  if (!isRecord(value) || !isNonnegativeInteger(value.planning_revision) ||
      typeof value.provider_processing_acknowledged !== 'boolean') return protocolError();
  return { revision: value.planning_revision, consent: value.provider_processing_acknowledged };
}

async function encodeM4a(audio: Blob, signal: AbortSignal) {
  if (signal.aborted) throw new ApiError('canceled');
  const bytes = new Uint8Array(await audio.arrayBuffer());
  if (signal.aborted) throw new ApiError('canceled');

  // The recorder writes AAC in MP4. Android's file provider can infer a different MIME type.
  const boundary = `DayFlow-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const encoder = new TextEncoder();
  const start = encoder.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="recording.m4a"\r\n` +
    'Content-Type: audio/mp4\r\n\r\n',
  );
  const end = encoder.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(start.length + bytes.length + end.length);
  body.set(start);
  body.set(bytes, start.length);
  body.set(end, start.length + bytes.length);
  return { data: body.buffer, contentType: `multipart/form-data; boundary=${boundary}` };
}

export function createAssistantApi(client: ApiClient) {
  return {
    context: () => client.request({ path: '/me', decode: decodeContext }),
    message: (input: AssistantInput) => client.request({
      path: '/assistant/messages', method: 'POST', body: input, timeoutMs: 40000,
      decode: (value) => decodeReply(value, input),
    }),
    transcribe: async (audio: Blob, signal: AbortSignal) => {
      const multipart = await encodeM4a(audio, signal);
      return client.request({
        path: '/assistant/transcribe', method: 'POST', multipart, signal, timeoutMs: 40000,
        decode(value) {
          if (!isRecord(value) || !isString(value.transcript) || !value.transcript.trim() ||
              value.transcript.length > 4000) return protocolError();
          return value.transcript.trim();
        },
      });
    },
  };
}
