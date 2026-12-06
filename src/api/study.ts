import { ApiError, isRecord, type ApiClient } from './client';
import { isCalendarDate } from '../lib/datetime';
import { isValidTimeZone } from './account';

export type StudyStatus = 'pending' | 'in_progress' | 'completed' | 'archived';
export type StudyPriority = 'low' | 'normal' | 'high';
export type CognitiveLoad = 'low' | 'medium' | 'high';
export type EnergyLevel = StudyPriority;

export type StudyTask = {
  id: string;
  title: string;
  description?: string;
  subject?: string;
  activity_type?: string;
  priority?: StudyPriority;
  load?: CognitiveLoad;
  status: StudyStatus;
  original_estimate_minutes: number;
  estimate_minutes: number;
  remaining_minutes?: number | null;
  deadline?: string | null;
  allow_split?: boolean;
  created_at?: string;
  updated_at?: string;
};

export type TaskFields = {
  title: string;
  description?: string;
  subject?: string;
  activity_type?: string;
  priority: StudyPriority;
  load: CognitiveLoad;
  estimate_minutes: number;
  remaining_minutes?: number | null;
  deadline?: string | null;
  allow_split?: boolean;
};

export type TaskList = {
  count: number;
  next: string | null;
  previous: string | null;
  results: StudyTask[];
};

export type TimeWindow = { start: string; end: string };

export type AvailabilityInput = {
  free: TimeWindow[];
  busy?: TimeWindow[];
};

export type Availability = Required<AvailabilityInput> & {
  date: string;
  timezone: string;
  confirmed: boolean;
  effective: TimeWindow[];
};

export type DailyCheckIn = {
  day: string;
  energy: EnergyLevel;
  high_focus_minutes: number;
  note?: string;
};

function protocolError(): never {
  throw new ApiError('protocol');
}

export function isInstant(value: unknown): value is string {
  return typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    isCalendarDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value));
}

function isEnumValue(value: unknown, choices: readonly string[]): boolean {
  return typeof value === 'string' && choices.includes(value);
}

export function isResourceId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
}

function taskPath(id: string): `/tasks/${string}` {
  if (!isResourceId(id)) return protocolError();
  return `/tasks/${id}`;
}

export function decodeStudyTask(value: unknown): StudyTask {
  const optionalStrings = ['description', 'subject', 'activity_type', 'created_at', 'updated_at'];
  if (
    !isRecord(value) || !isResourceId(value.id) || typeof value.title !== 'string' ||
    !isEnumValue(value.status, ['pending', 'in_progress', 'completed', 'archived']) ||
    !Number.isInteger(value.original_estimate_minutes) ||
    !Number.isInteger(value.estimate_minutes) ||
    (value.priority !== undefined && !isEnumValue(value.priority, ['low', 'normal', 'high'])) ||
    (value.load !== undefined && !isEnumValue(value.load, ['low', 'medium', 'high'])) ||
    (value.remaining_minutes !== undefined && value.remaining_minutes !== null &&
      !Number.isInteger(value.remaining_minutes)) ||
    (value.deadline !== undefined && value.deadline !== null && !isInstant(value.deadline)) ||
    (value.allow_split !== undefined && typeof value.allow_split !== 'boolean') ||
    optionalStrings.some((key) => value[key] !== undefined && typeof value[key] !== 'string')
  ) {
    return protocolError();
  }

  return value as StudyTask;
}

function decodeTaskList(value: unknown): TaskList {
  if (
    !isRecord(value) || !Number.isInteger(value.count) ||
    !(value.next === undefined || value.next === null || typeof value.next === 'string') ||
    !(value.previous === undefined || value.previous === null || typeof value.previous === 'string') ||
    !Array.isArray(value.results)
  ) {
    return protocolError();
  }

  return {
    count: value.count as number,
    next: decodeNullableUri(value.next),
    previous: decodeNullableUri(value.previous),
    results: value.results.map(decodeStudyTask),
  };
}

function decodeWindow(value: unknown): TimeWindow {
  if (!isRecord(value) || !isInstant(value.start) || !isInstant(value.end) ||
    Date.parse(value.end) <= Date.parse(value.start)) {
    return protocolError();
  }
  return { start: value.start, end: value.end };
}

function decodeAvailability(value: unknown, date: string): Availability {
  if (
    !isRecord(value) || value.date !== date ||
    !isValidTimeZone(value.timezone) ||
    typeof value.confirmed !== 'boolean' || !Array.isArray(value.free) ||
    !Array.isArray(value.effective) ||
    !(value.busy === undefined || Array.isArray(value.busy))
  ) {
    return protocolError();
  }

  return {
    date: value.date,
    timezone: value.timezone,
    confirmed: value.confirmed,
    free: value.free.map(decodeWindow),
    busy: value.busy === undefined ? [] : value.busy.map(decodeWindow),
    effective: value.effective.map(decodeWindow),
  };
}

export function decodeCheckIn(value: unknown, date: string): DailyCheckIn {
  if (
    !isRecord(value) || value.day !== date ||
    !isEnumValue(value.energy, ['low', 'normal', 'high']) ||
    !Number.isInteger(value.high_focus_minutes) ||
    !(value.note === undefined || typeof value.note === 'string')
  ) {
    return protocolError();
  }
  return value as DailyCheckIn;
}

function decodeNullableUri(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  return protocolError();
}

export type DailySeriesInput = Omit<TaskFields, 'deadline' | 'remaining_minutes'> & {
  start_date: string;
  weekdays?: number[];
};

export function createStudyApi(client: ApiClient) {
  return {
    task: (id: string) => client.request({
      path: taskPath(id),
      decode(value) {
        const task = decodeStudyTask(value);
        if (task.id !== id) throw new ApiError('protocol');
        return task;
      },
    }),
    listTasks: (page = 1, status?: StudyStatus) => {
      const query = new URLSearchParams({ page: String(page) });
      if (status) query.set('status', status);
      return client.request({
        path: `/tasks?${query.toString()}`,
        decode: decodeTaskList,
      });
    },
    createTask: (body: TaskFields) => client.request({
      path: '/tasks', method: 'POST', body, decode: decodeStudyTask,
    }),
    createDailySeries: (body: DailySeriesInput) => client.request({
      path: '/tasks/daily-series',
      method: 'POST',
      body,
      decode(value) {
        if (!Array.isArray(value)) return protocolError();
        return value.map(decodeStudyTask);
      },
    }),
    updateTask: async (id: string, body: Partial<TaskFields>) => client.request({
      path: taskPath(id), method: 'PATCH', body, decode: decodeStudyTask,
    }),
    completeTask: async (id: string) => client.request({
      path: `${taskPath(id)}/complete`, method: 'POST', decode: decodeStudyTask,
    }),
    archiveTask: async (id: string) => client.request({
      path: `${taskPath(id)}/archive`, method: 'POST', decode: decodeStudyTask,
    }),
    reopenTask: async (id: string) => client.request({
      path: `${taskPath(id)}/reopen`, method: 'POST', decode: decodeStudyTask,
    }),
    getAvailability: (date: string) => client.request({
      path: `/availability/${date}`, decode: (value) => decodeAvailability(value, date),
    }),
    saveAvailability: (date: string, body: AvailabilityInput) => client.request({
      path: `/availability/${date}`, method: 'PUT', body, decode: (value) => decodeAvailability(value, date),
    }),
    getCheckIn: (date: string) => client.request({
      path: `/check-ins/${date}`, decode: (value) => decodeCheckIn(value, date),
    }),
    saveCheckIn: (date: string, body: Omit<DailyCheckIn, 'day'>) => client.request({
      path: `/check-ins/${date}`, method: 'PUT', body, decode: (value) => decodeCheckIn(value, date),
    }),
  };
}

export type StudyApi = ReturnType<typeof createStudyApi>;
