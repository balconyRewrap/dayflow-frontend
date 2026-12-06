import {
  AudioModule, RecordingPresets, requestRecordingPermissionsAsync, type AudioRecorder, type RecordingOptions,
} from 'expo-audio';
import type { File } from 'expo-file-system';
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { ApiError } from '../api/client';
import { StudyButton, StudyMessage } from './ui';
import { discardVoiceFile, newVoiceFile } from './voiceFiles';

const maxDuration = 300;
const maxBytes = 25 * 1024 * 1024;
const nativeAudio: { AudioRecorder: new (options: RecordingOptions) => AudioRecorder } = AudioModule;
type Phase = 'permission' | 'preparing' | 'recording' | 'stopping' | 'ready' | 'uploading';
type Capture = {
  phase: Phase;
  file?: File;
  recorder?: AudioRecorder;
  listener?: { remove: () => void };
  timer?: ReturnType<typeof setInterval>;
  upload?: AbortController;
};

function releaseRecorder(capture: Capture) {
  clearInterval(capture.timer);
  capture.listener?.remove();
  capture.listener = undefined;
  capture.recorder?.release();
  capture.recorder = undefined;
}

function validFile(file: File) {
  try {
    return file.exists && file.size > 0 && file.size <= maxBytes;
  } catch {
    return false;
  }
}

export function VoiceInput({
  disabled, transcribe, onTranscript, onConsentLost, onBusyChange,
}: {
  disabled: boolean;
  transcribe: (audio: Blob, signal: AbortSignal) => Promise<string>;
  onTranscript: (value: string) => void;
  onConsentLost: () => void;
  onBusyChange: (value: boolean) => void;
}) {
  const current = useRef<Capture | null>(null);
  const focused = useRef(false);
  const [phase, setPhase] = useState<Phase | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const changePhase = useCallback((value: Phase | null) => {
    setPhase(value);
    onBusyChange(value !== null && value !== 'ready');
  }, [onBusyChange]);

  const discard = useCallback((visible: boolean) => {
    const capture = current.current;
    current.current = null;
    if (capture) {
      capture.upload?.abort();
      // The pending native call releases the recorder when it settles.
      if (capture.phase !== 'preparing' && capture.phase !== 'stopping') releaseRecorder(capture);
      if (capture.file) discardVoiceFile(capture.file);
    }
    if (visible) changePhase(null);
  }, [changePhase]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    if (!current.current) changePhase(null);
    const subscription = AppState.addEventListener('change', (state) => {
      // Android can report background while its microphone permission dialog is open.
      if (state !== 'active' && current.current?.phase !== 'permission') discard(true);
    });
    return () => {
      focused.current = false;
      subscription.remove();
      discard(false);
      onBusyChange(false);
    };
  }, [changePhase, discard, onBusyChange]));

  function setCapturePhase(capture: Capture, value: Phase) {
    capture.phase = value;
    if (current.current === capture) changePhase(value);
  }

  function failedRecording() {
    discard(true);
    setError('Could not record. Try again or type your message.');
  }

  async function start() {
    if (disabled || current.current || !focused.current || AppState.currentState === 'background') return;
    const capture: Capture = { phase: 'permission' };
    current.current = capture;
    changePhase('permission');
    setSeconds(0);
    setError('');
    try {
      const { granted } = await requestRecordingPermissionsAsync();
      if (current.current !== capture) return;
      if (!granted) {
        discard(true);
        setError('Microphone permission was denied. You can type your message.');
        return;
      }
      if (AppState.currentState === 'background') {
        discard(true);
        return;
      }
      const { name, file } = newVoiceFile();
      capture.file = file;
      const options = { ...RecordingPresets.HIGH_QUALITY, directory: 'cache' as const, fileName: name };
      const recorder = new nativeAudio.AudioRecorder(options);
      capture.recorder = recorder;
      setCapturePhase(capture, 'preparing');
      try {
        await recorder.prepareToRecordAsync(options);
      } finally {
        if (current.current !== capture) {
          releaseRecorder(capture);
          discardVoiceFile(file);
        }
      }
      if (current.current !== capture) return;
      capture.listener = recorder.addListener('recordingStatusUpdate', (status) => {
        if (current.current !== capture || !status.isFinished) return;
        releaseRecorder(capture);
        if (status.hasError || !status.url || !validFile(file)) {
          failedRecording();
          return;
        }
        setCapturePhase(capture, 'ready');
      });
      setCapturePhase(capture, 'recording');
      recorder.record({ forDuration: maxDuration });
      capture.timer = setInterval(() => {
        const time = Math.min(maxDuration, Math.floor(recorder.currentTime));
        if (current.current === capture) setSeconds(time);
      }, 500);
    } catch {
      if (current.current === capture) {
        releaseRecorder(capture);
        failedRecording();
      }
    }
  }

  async function stop() {
    const capture = current.current;
    if (capture?.phase !== 'recording' || !capture.recorder) return;
    capture.phase = 'stopping';
    changePhase('stopping');
    clearInterval(capture.timer);
    try {
      await capture.recorder.stop();
    } catch {
      if (current.current === capture && capture.phase === 'stopping') {
        releaseRecorder(capture);
        failedRecording();
      }
    } finally {
      if (current.current !== capture) {
        releaseRecorder(capture);
        if (capture.file) discardVoiceFile(capture.file);
      }
    }
  }

  async function upload() {
    const capture = current.current;
    if (disabled || capture?.phase !== 'ready' || !capture.file) return;
    if (!validFile(capture.file)) {
      failedRecording();
      return;
    }
    const controller = new AbortController();
    capture.upload = controller;
    setCapturePhase(capture, 'uploading');
    setError('');
    try {
      const transcript = await transcribe(capture.file, controller.signal);
      if (current.current !== capture) return;
      discard(true);
      onTranscript(transcript);
    } catch (failure) {
      if (current.current !== capture) return;
      if (failure instanceof ApiError && failure.status === 403) {
        discard(true);
        onConsentLost();
      } else if (failure instanceof ApiError && [400, 413, 415].includes(failure.status ?? 0)) {
        discard(true);
        setError('This recording could not be read. Record again or type your message.');
      } else {
        setCapturePhase(capture, 'ready');
        setError('Could not transcribe the recording. Retry, record again or type your message.');
      }
    } finally {
      capture.upload = undefined;
    }
  }

  function cancel() {
    discard(true);
    setError('');
  }

  return <>
    {!phase && <StudyButton label="Record voice" secondary disabled={disabled} onPress={() => void start()} />}
    {(phase === 'permission' || phase === 'preparing') && <StudyMessage>Preparing the microphone…</StudyMessage>}
    {phase === 'recording' && <>
      <StudyMessage>{`Recording · ${seconds}s / ${maxDuration}s`}</StudyMessage>
      <StudyButton label="Stop recording" onPress={() => void stop()} />
    </>}
    {phase === 'stopping' && <StudyMessage>Finishing recording…</StudyMessage>}
    {phase === 'ready' && <>
      <StudyButton label={error ? 'Retry transcription' : 'Transcribe recording'} disabled={disabled}
        onPress={() => void upload()} />
      {disabled && <StudyMessage>Clear the message field to use this recording.</StudyMessage>}
    </>}
    {phase === 'uploading' && <StudyMessage>Transcribing…</StudyMessage>}
    {phase && <StudyButton label="Discard recording" secondary onPress={cancel} />}
    {!!error && <StudyMessage alert>{error}</StudyMessage>}
  </>;
}
