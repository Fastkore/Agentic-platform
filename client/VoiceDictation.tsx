import { useEffect, useRef, useState } from 'react';
import { ArrowUp, LoaderCircle, Mic, Square, X } from 'lucide-react';

import { DictationPhrases } from './dictation-phrases';

type Phase = 'idle' | 'starting' | 'recording' | 'transcribing';
const recordingLimitMs = 60_000;
const idleLevels = Array<number>(240).fill(0.08);

export function VoiceDictation({ transcribe, onText, onPreview, onError, canSend }: {
  transcribe: (wav: Blob, signal: AbortSignal) => Promise<string>;
  onPreview: (text: string | null) => void;
  onText: (text: string, send: boolean) => void;
  onError: (error: unknown) => void;
  canSend: boolean;
}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [levels, setLevels] = useState(idleLevels);
  const operation = useRef<AbortController | null>(null);
  const finishCapture = useRef<((send: boolean) => void) | null>(null);
  const callbacks = useRef({ onPreview, onText, onError, canSend });
  callbacks.current = { onPreview, onText, onError, canSend };
  useEffect(() => () => operation.current?.abort(), []);

  async function record() {
    if (operation.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') {
      onError(new Error('Диктовка недоступна в этом браузере.'));
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    operation.current = controller;
    let context: AudioContext | undefined;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopTimeout: ReturnType<typeof setTimeout> | undefined;
    let transcript = '';
    let send = false;
    let queue = Promise.resolve();
    let recognitionFailed = false;
    let recognitionError: unknown;
    const releaseMic = () => {
      clearTimeout(timer);
      clearTimeout(stopTimeout);
      stream?.getTracks().forEach(track => track.stop());
      if (context && context.state !== 'closed') void context.close().catch(() => {});
      context = undefined;
    };
    signal.addEventListener('abort', () => { releaseMic(); onPreview(null); }, { once: true });
    setLevels(idleLevels);
    setPhase('starting');
    onPreview('');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      if (signal.aborted) return;
      context = new AudioContext();
      await Promise.all([context.resume(), context.audioWorklet.addModule('/dictation-capture.js')]);
      if (signal.aborted) return;
      const source = context.createMediaStreamSource(stream);
      const capture = new AudioWorkletNode(context, 'dictation-capture', { channelCount: 1, channelCountMode: 'explicit' });
      const phrases = new DictationPhrases(context.sampleRate, wav => {
        queue = queue.then(async () => {
          if (signal.aborted || recognitionFailed) return;
          const part = (await transcribe(wav, signal)).trim();
          if (!signal.aborted && part) {
            transcript += (transcript ? ' ' : '') + part;
            callbacks.current.onPreview(transcript);
          }
        }).catch(error => {
          if (signal.aborted) return;
          recognitionFailed = true;
          recognitionError = error;
          finishCapture.current?.(false);
        });
      });
      await new Promise<void>((resolve, reject) => {
        const interrupted = () => reject(new Error('Микрофон прервал запись.'));
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        capture.onprocessorerror = interrupted;
        stream!.getAudioTracks()[0].addEventListener('ended', interrupted, { once: true });
        let meterFrames = 0;
        capture.port.onmessage = ({ data }) => {
          if (signal.aborted) return;
          if (data === 'finished') {
            phrases.finish();
            resolve();
          } else {
            const level = phrases.push(data);
            if (++meterFrames % 4 === 0) setLevels(old => [...old.slice(1), Math.min(1, 0.08 + 4 * level)]);
          }
        };
        finishCapture.current = shouldSend => {
          finishCapture.current = null;
          send = shouldSend;
          setPhase('transcribing');
          capture.port.postMessage('finish');
          stopTimeout = setTimeout(interrupted, 2000);
        };
        source.connect(capture);
        capture.connect(context!.destination);
        timer = setTimeout(() => finishCapture.current?.(false), recordingLimitMs);
        setPhase('recording');
      });
      releaseMic();
      await queue;
      if (signal.aborted) return;
      if (recognitionFailed) throw recognitionError;
      if (!transcript) throw new Error('Речь не распознана. Попробуйте сказать ещё раз.');
      callbacks.current.onText(transcript, send && callbacks.current.canSend);
    } catch (error) {
      if (!signal.aborted) {
        if (transcript) callbacks.current.onText(transcript, false);
        if (error instanceof DOMException && error.name === 'NotAllowedError') callbacks.current.onError(new Error('Разрешите доступ к микрофону, чтобы начать диктовку.'));
        else if (error instanceof DOMException && error.name === 'NotFoundError') callbacks.current.onError(new Error('Микрофон не найден.'));
        else callbacks.current.onError(error);
      }
    } finally {
      releaseMic();
      if (operation.current === controller) {
        finishCapture.current = null;
        operation.current = null;
        if (!signal.aborted) {
          controller.abort();
          setPhase('idle');
        }
      }
    }
  }

  if (phase === 'recording' || phase === 'transcribing') return <div className="dictation-strip">
    <button type="button" className="workspace-icon" aria-label="Отменить диктовку" title="Отменить диктовку" onClick={() => {
      operation.current?.abort();
      setPhase('idle');
    }}><X size={17} /></button>
    {phase === 'recording' ? <div className="dictation-wave" role="img" aria-label="Идёт запись"><div className="dictation-wave-track">
      {levels.map((level, i) => <span key={i} style={{ height: Math.round(level * 25) + 'px' }} />)}
    </div></div> : <span className="dictation-status" role="status"><LoaderCircle size={16} className="spin" />Распознаём речь…</span>}
    {phase === 'recording' && <>
      <button type="button" className="workspace-icon dictation-stop" aria-label="Остановить запись" title="Остановить запись" onClick={() => finishCapture.current?.(false)}><Square size={14} /></button>
      <button type="button" className="bridge-send" aria-label="Отправить диктовку" title="Распознать и отправить" disabled={!canSend} onClick={() => finishCapture.current?.(true)}><ArrowUp size={18} /></button>
    </>}
  </div>;

  const label = phase === 'starting' ? 'Включаем микрофон…' : 'Диктовка';
  return <button type="button" className="workspace-icon dictation-button" aria-label={label} title={label} disabled={phase === 'starting'} onClick={() => void record()}>
    {phase === 'idle' ? <Mic size={17} /> : <LoaderCircle size={17} className="spin" />}
  </button>;
}
