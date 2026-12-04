import { router, usePreventRemove } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';

import type { Account } from '../api/account';
import { ApiError } from '../api/client';
import {
  createStudyApi, type Availability, type DailyCheckIn, type EnergyLevel, type StudyApi, type TimeWindow,
} from '../api/study';
import type { Session } from '../auth/session';
import { todayInTimeZone, toApiInstant, toLocalDateTime } from '../lib/datetime';
import { deviceTimeZone, isCanceled, parseInteger } from './formValues';
import { StudyButton, StudyChoice, StudyField, StudyLoading, StudyMessage, StudyPage } from './ui';

const budgets: Record<EnergyLevel, number> = { low: 60, normal: 120, high: 180 };
const energyOptions: { value: EnergyLevel; label: string }[] = [
  { value: 'low', label: 'Low' },
  { value: 'normal', label: 'Normal' },
  { value: 'high', label: 'High' },
];

function datesFrom(today: string) {
  const first = Date.parse(`${today}T00:00:00Z`);
  return Array.from({ length: 8 }, (_, offset) => {
    const value = new Date(first + offset * 86400000).toISOString().slice(0, 10);
    const label = offset === 0 ? 'Today' : offset === 1 ? 'Tomorrow' : value;
    return { value, label };
  });
}

export function DaySetupScreen({ account, session }: { account: Account; session: Session }) {
  const api = useMemo(() => createStudyApi(session), [session]);
  const timezone = account.timezone || deviceTimeZone();
  const [today, setToday] = useState(() => todayInTimeZone(timezone));
  const [date, setDate] = useState(today);
  const [selectedUnder, setSelectedUnder] = useState(today);
  const [saving, setSaving] = useState(false);
  const needsDateSelection = selectedUnder !== today;
  usePreventRemove(saving);

  const refreshToday = useCallback(() => {
    const actualToday = todayInTimeZone(timezone);
    if (actualToday !== today) setToday(actualToday);
    return actualToday;
  }, [timezone, today]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function scheduleRollover() {
      const midnight = toApiInstant(today, '24:00', timezone);
      const untilMidnight = midnight ? Date.parse(midnight) - Date.now() : 0;
      timer = setTimeout(() => {
        if (refreshToday() === today) scheduleRollover();
      }, untilMidnight > 0 ? untilMidnight : 1000);
    }
    scheduleRollover();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshToday();
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [today, timezone, refreshToday]);

  function chooseDate(nextDate: string) {
    // A tap on an old relative label must not count as a new selection.
    if (saving || refreshToday() !== today) return;
    setDate(nextDate);
    setSelectedUnder(today);
  }

  function confirmWriteDate() {
    return refreshToday() === today && !needsDateSelection;
  }

  return (
    <StudyPage title="Availability and check-in">
      <StudyButton label="Back" secondary disabled={saving} onPress={() => router.dismissTo('/')} />
      <StudyChoice label="Date" options={datesFrom(today)} value={needsDateSelection ? '' : date}
        onChange={chooseDate} disabled={saving} />
      {needsDateSelection && (
        <StudyMessage alert>The day changed. Select a date again before saving.</StudyMessage>
      )}
      <LoadedDay key={date} api={api} date={date} onSavingChange={setSaving}
        dateLocked={needsDateSelection} confirmWriteDate={confirmWriteDate} />
    </StudyPage>
  );
}

type DayData = { availability: Availability; checkIn: DailyCheckIn | null };
type DayActions = { dateLocked: boolean; confirmWriteDate: () => boolean; onSavingChange: (saving: boolean) => void };

function LoadedDay({
  api, date, ...actions
}: { api: StudyApi; date: string } & DayActions) {
  const [state, setState] = useState<DayData | 'error' | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    const checkIn = api.getCheckIn(date).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    });
    void Promise.all([api.getAvailability(date), checkIn]).then(([availability, record]) => {
      if (active) setState({ availability, checkIn: record });
    }).catch((failure: unknown) => {
      if (active && !isCanceled(failure)) setState('error');
    });
    return () => { active = false; };
  }, [api, attempt, date]);

  if (!state) return <StudyLoading label={`Loading ${date}…`} />;
  if (state === 'error') {
    return (
      <>
        <StudyMessage alert>Could not load this date. Check your connection and try again.</StudyMessage>
        <StudyButton label="Retry" secondary onPress={() => {
          setState(null);
          setAttempt((current) => current + 1);
        }} />
      </>
    );
  }
  return <DayForms api={api} date={date} initial={state} {...actions} />;
}

type WindowDraft = {
  id: number;
  start: string;
  end: string;
  original?: { start: string; end: string; startLabel: string; endLabel: string };
};

function drafts(windows: TimeWindow[], date: string, timezone: string): WindowDraft[] {
  return windows.map(({ start, end }, id) => {
    const startLabel = toLocalDateTime(start, timezone).time;
    const localEnd = toLocalDateTime(end, timezone);
    const endLabel = localEnd.date === date ? localEnd.time : '24:00';
    return { id, start: startLabel, end: endLabel, original: { start, end, startLabel, endLabel } };
  });
}

function parseWindows(rows: WindowDraft[], date: string, timezone: string, label: string): TimeWindow[] {
  return rows.map(({ start, end, original }, index) => {
    const startText = start.trim();
    const endText = end.trim();
    const startAt = original?.startLabel === startText ? original.start
      : startText !== '24:00' ? toApiInstant(date, startText, timezone) : null;
    const endAt = original?.endLabel === endText ? original.end : toApiInstant(date, endText, timezone);
    if (!startAt || !endAt) {
      throw new Error(`${label} window ${index + 1} needs valid local times in HH:mm format.`);
    }
    if (Date.parse(endAt) <= Date.parse(startAt)) {
      throw new Error(`${label} window ${index + 1} must end after it starts.`);
    }
    return { start: startAt, end: endAt };
  });
}

function DayForms({
  api, date, initial, dateLocked, confirmWriteDate, onSavingChange,
}: { api: StudyApi; date: string; initial: DayData } & DayActions) {
  const [availability, setAvailability] = useState(initial.availability);
  const [free, setFree] = useState(() => drafts(initial.availability.free, date, initial.availability.timezone));
  const [busy, setBusy] = useState(() => drafts(initial.availability.busy, date, initial.availability.timezone));
  const [checkIn, setCheckIn] = useState(initial.checkIn);
  const [energy, setEnergy] = useState<EnergyLevel>(initial.checkIn?.energy ?? 'normal');
  const [budget, setBudget] = useState(String(initial.checkIn?.high_focus_minutes ?? budgets[energy]));
  const [customBudget, setCustomBudget] = useState(
    initial.checkIn != null && initial.checkIn.high_focus_minutes !== budgets[energy],
  );
  const [note, setNote] = useState(initial.checkIn?.note ?? '');
  const [availabilityError, setAvailabilityError] = useState('');
  const [checkInError, setCheckInError] = useState('');
  const [availabilitySaved, setAvailabilitySaved] = useState(false);
  const [checkInSaved, setCheckInSaved] = useState(false);
  const [saving, setSaving] = useState<'availability' | 'check-in' | null>(null);
  const writing = useRef(false);
  const nextId = useRef(50);
  const timezone = availability.timezone;

  function startSave(kind: 'availability' | 'check-in') {
    writing.current = true;
    setSaving(kind);
    onSavingChange(true);
  }

  function endSave() {
    writing.current = false;
    setSaving(null);
    onSavingChange(false);
  }

  async function saveAvailability() {
    if (writing.current || !confirmWriteDate()) return;
    setAvailabilityError('');
    setAvailabilitySaved(false);
    let body;
    try {
      body = {
        free: parseWindows(free, date, timezone, 'Available'),
        busy: parseWindows(busy, date, timezone, 'Busy'),
      };
    } catch (failure) {
      setAvailabilityError(failure instanceof Error ? failure.message : 'Check the time windows.');
      return;
    }

    if (!confirmWriteDate()) return;
    startSave('availability');
    try {
      const saved = await api.saveAvailability(date, body);
      setAvailability(saved);
      setFree(drafts(saved.free, date, saved.timezone));
      setBusy(drafts(saved.busy, date, saved.timezone));
      setAvailabilitySaved(true);
    } catch (failure) {
      if (!isCanceled(failure)) setAvailabilityError(saveError(failure, 'availability'));
    } finally {
      endSave();
    }
  }

  async function saveCheckIn() {
    if (writing.current || !confirmWriteDate()) return;
    setCheckInError('');
    setCheckInSaved(false);
    const minutes = parseInteger(budget);
    if (minutes === null || minutes > 1440) {
      setCheckInError('High-focus minutes must be a whole number from 0 to 1,440.');
      return;
    }

    startSave('check-in');
    try {
      const saved = await api.saveCheckIn(date, { energy, high_focus_minutes: minutes, note: note.trim() });
      setCheckIn(saved);
      setEnergy(saved.energy);
      setBudget(String(saved.high_focus_minutes));
      setNote(saved.note ?? '');
      setCheckInSaved(true);
    } catch (failure) {
      if (!isCanceled(failure)) setCheckInError(saveError(failure, 'check-in'));
    } finally {
      endSave();
    }
  }

  function newWindow(): WindowDraft {
    return { id: nextId.current++, start: '', end: '' };
  }

  return (
    <>
      <StudyMessage>{date} · {timezone}</StudyMessage>
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.heading}>Availability</Text>
        <StudyMessage>{!availability.confirmed ? 'Availability is unknown for this date.'
          : availability.effective.length === 0 ? 'Confirmed: no study time.' : 'Availability confirmed.'}</StudyMessage>
        <WindowFields label="Available" rows={free} disabled={saving !== null} onChange={(rows) => {
          setFree(rows);
          setAvailabilitySaved(false);
        }} newWindow={newWindow} />
        <WindowFields label="Busy" rows={busy} disabled={saving !== null} onChange={(rows) => {
          setBusy(rows);
          setAvailabilitySaved(false);
        }} newWindow={newWindow} />
        {!!availabilityError && <StudyMessage alert>{availabilityError}</StudyMessage>}
        {availabilitySaved && <StudyMessage>Availability saved.</StudyMessage>}
        <StudyButton label={saving === 'availability' ? 'Saving availability…' : 'Save availability'}
          disabled={saving !== null || dateLocked} onPress={() => void saveAvailability()} />
      </View>
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.heading}>Daily check-in</Text>
        {!checkIn && <StudyMessage>No check-in saved for this date.</StudyMessage>}
        <StudyChoice label="Energy" options={energyOptions} value={energy} disabled={saving !== null}
          onChange={(value) => {
            setEnergy(value);
            if (!customBudget) setBudget(String(budgets[value]));
            setCheckInSaved(false);
          }} />
        <StudyField label="High-focus minutes" value={budget} editable={saving === null} keyboardType="number-pad"
          onChangeText={(value) => { setBudget(value); setCustomBudget(true); setCheckInSaved(false); }} />
        <StudyField label="Check-in note (optional)" value={note} editable={saving === null} multiline maxLength={1000}
          onChangeText={(value) => { setNote(value); setCheckInSaved(false); }} />
        {!!checkInError && <StudyMessage alert>{checkInError}</StudyMessage>}
        {checkInSaved && <StudyMessage>Check-in saved.</StudyMessage>}
        <StudyButton label={saving === 'check-in' ? 'Saving check-in…' : 'Save check-in'}
          disabled={saving !== null || dateLocked} onPress={() => void saveCheckIn()} />
      </View>
    </>
  );
}

function WindowFields({
  label, rows, disabled, onChange, newWindow,
}: {
  label: 'Available' | 'Busy'; rows: WindowDraft[]; disabled: boolean;
  onChange: (rows: WindowDraft[]) => void; newWindow: () => WindowDraft;
}) {
  function update(id: number, patch: Partial<Pick<WindowDraft, 'start' | 'end'>>) {
    onChange(rows.map((row) => row.id === id ? { ...row, ...patch } : row));
  }

  return (
    <View style={styles.windows}>
      {rows.map((row, index) => (
        <View key={row.id} style={styles.windows}>
          <StudyField label={`${label} window ${index + 1} start (HH:mm)`} value={row.start} editable={!disabled}
            onChangeText={(start) => update(row.id, { start })} placeholder="09:00" />
          <StudyField label={`${label} window ${index + 1} end (HH:mm or 24:00)`} value={row.end} editable={!disabled}
            onChangeText={(end) => update(row.id, { end })} placeholder="12:00" />
          <StudyButton label={`Remove ${label.toLowerCase()} window ${index + 1}`} secondary disabled={disabled}
            onPress={() => onChange(rows.filter((item) => item.id !== row.id))} />
        </View>
      ))}
      <StudyButton label={`Add ${label.toLowerCase()} window`} secondary disabled={disabled || rows.length >= 50}
        onPress={() => onChange([...rows, newWindow()])} />
    </View>
  );
}

function saveError(error: unknown, section: 'availability' | 'check-in'): string {
  if (error instanceof ApiError && error.kind === 'network') {
    return 'Could not reach DayFlow. Check your connection and try again.';
  }
  if (error instanceof ApiError && error.fieldErrors.includes('date')) {
    return 'Choose today or one of the next seven dates in your time zone.';
  }
  return `Could not save your ${section}. Check the values and try again.`;
}

const styles = StyleSheet.create({
  section: { backgroundColor: '#fff', borderRadius: 14, gap: 12, padding: 16 },
  heading: { color: '#17283e', fontSize: 20, fontWeight: '700' },
  windows: { gap: 10 },
});
