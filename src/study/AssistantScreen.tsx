import { router, usePreventRemove } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { Account } from '../api/account';
import { createAssistantApi, type AssistantProposal } from '../api/assistant';
import { ApiError } from '../api/client';
import { createPlansApi } from '../api/plans';
import type { Session } from '../auth/session';
import { todayInTimeZone } from '../lib/datetime';
import { AssistantProposalReview } from './AssistantProposalReview';
import { deviceTimeZone, isCanceled } from './formValues';
import { StudyButton, StudyField, StudyLoading, StudyMessage, StudyPage } from './ui';
import { VoiceInput } from './VoiceInput';

type ConversationTurn = { user: string; assistant: string };
const maxMessageLength = 4000;

export function AssistantScreen({ account, session }: { account: Account; session: Session }) {
  const api = useMemo(() => createAssistantApi(session), [session]);
  const plans = useMemo(() => createPlansApi(session), [session]);
  const [consent, setConsent] = useState<boolean | null>(null);
  const [contextError, setContextError] = useState(false);
  const [contextAttempt, setContextAttempt] = useState(0);
  const [conversationId, setConversationId] = useState<string>();
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [proposal, setProposal] = useState<AssistantProposal | null>(null);
  const [message, setMessage] = useState('');
  const [transcriptReady, setTranscriptReady] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [proposalBusy, setProposalBusy] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const writing = useRef(false);
  usePreventRemove(busy || proposalBusy);

  useEffect(() => {
    let active = true;
    void api.context().then((context) => {
      if (active) setConsent(context.consent);
    }).catch((failure: unknown) => {
      if (active && !isCanceled(failure)) setContextError(true);
    });
    return () => { active = false; };
  }, [api, contextAttempt]);

  async function allowProvider() {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      if (!await plans.acknowledgeProvider()) throw new ApiError('protocol');
      setConsent(true);
    } catch (failure) {
      if (!isCanceled(failure)) setError('Could not save your consent. Try again.');
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  async function send() {
    const text = message.trim();
    if (!text || text.length > maxMessageLength || consent !== true ||
        writing.current || proposal || voiceBusy) return;
    writing.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { consent: allowed, revision } = await api.context();
      if (!allowed) {
        setConsent(false);
        return;
      }
      const timezone = account.timezone || deviceTimeZone();
      const reply = await api.message({
        date: todayInTimeZone(timezone), base_revision: revision, message: text, conversation_id: conversationId,
      });
      setConversationId(reply.conversationId);
      setTurns((previous) => [...previous.slice(-5), { user: text, assistant: reply.message }]);
      setProposal(reply.proposal);
      setMessage('');
      setTranscriptReady(false);
    } catch (failure) {
      if (isCanceled(failure)) return;
      if (failure instanceof ApiError && failure.status === 403) {
        setConsent(false);
        setError('Allow external processing before sending the message.');
      } else if (failure instanceof ApiError && failure.status === 409) {
        setError('Your study data changed during the request. Review or retry your message.');
      } else if (failure instanceof ApiError && failure.status === 404 && conversationId) {
        setConversationId(undefined);
        setTurns([]);
        setError('The previous conversation is unavailable. Send the message to start a new one.');
      } else if (failure instanceof ApiError && failure.status === 429) {
        setError('Too many requests. Wait a moment and retry your message.');
      } else {
        setError('Could not get an assistant reply. Your message is still available to edit or retry.');
      }
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function resolveProposal(result: string) {
    setProposal(null);
    setNotice(result);
  }

  return <StudyPage title="Assistant">
    <StudyButton label="Back to Today" secondary disabled={busy || proposalBusy}
      onPress={() => router.dismissTo('/')} />
    <StudyMessage>Transcription sends your recording to a speech provider. Sending a message shares the text and relevant study context with an AI provider.</StudyMessage>
    {contextError ? <>
      <StudyMessage alert>Could not check permission for external processing.</StudyMessage>
      <StudyButton label="Retry assistant setup" secondary onPress={() => {
        setContextError(false);
        setContextAttempt((value) => value + 1);
      }} />
    </> : consent === null ? <StudyLoading label="Loading assistant settings…" /> : null}
    {consent === false && <StudyButton label="Allow external AI processing" disabled={busy}
      secondary onPress={() => void allowProvider()} />}
    {turns.map((turn, index) => <View key={index} style={styles.turn}>
      <Text style={styles.speaker}>You</Text>
      <StudyMessage>{turn.user}</StudyMessage>
      <Text style={styles.speaker}>DayFlow</Text>
      <StudyMessage>{turn.assistant}</StudyMessage>
    </View>)}
    {!!notice && <StudyMessage>{notice}</StudyMessage>}
    {proposal ? <AssistantProposalReview key={proposal.id} proposal={proposal} session={session}
      onBusyChange={setProposalBusy} onResolved={resolveProposal} /> : <>
      {transcriptReady && <StudyMessage>Review and edit the transcript before sending.</StudyMessage>}
      <StudyField label="Message" value={message} onChangeText={setMessage}
        multiline maxLength={maxMessageLength} editable={!busy && !voiceBusy} />
      <StudyButton label={busy && consent ? 'Sending…' : 'Send message'}
        disabled={busy || voiceBusy || consent !== true || !message.trim()} onPress={() => void send()} />
      {!busy && consent === true && <VoiceInput disabled={Boolean(message.trim())}
        transcribe={api.transcribe} onBusyChange={setVoiceBusy}
        onConsentLost={() => setConsent(false)} onTranscript={(text) => {
          setMessage(text);
          setTranscriptReady(true);
        }} />}
    </>}
    {!!error && <StudyMessage alert>{error}</StudyMessage>}
    <StudyButton label="Open manual planner" secondary disabled={busy || proposalBusy}
      onPress={() => router.replace('/plan')} />
  </StudyPage>;
}

const styles = StyleSheet.create({
  turn: { padding: 14, gap: 7, borderRadius: 12, backgroundColor: '#fff' },
  speaker: { color: '#17283e', fontWeight: '700' },
});
