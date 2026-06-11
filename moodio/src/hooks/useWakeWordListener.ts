import { useCallback, useRef, useState } from 'react';
import { transcribeSpeechBlob } from '../services/speechToText';

type SpeechRecognitionInstance = any;

export type WakeWordPhase = 'idle' | 'listening' | 'matched' | 'unsupported' | 'error';

interface UseWakeWordListenerOptions {
  onWake: (transcript: string) => void;
  onUnsupported?: () => void;
  onError?: (err: Error) => void;
}

export interface WakeWordController {
  phase: WakeWordPhase;
  start: () => void;
  stop: () => void;
  toggle: () => void;
}

const WAKE_PATTERNS = [
  /在[么吗]在[么吗]/,
  /在不在/,
  /在吗在吗/,
];

const RESTART_DELAY_MS = 350;
const GATEWAY_WAKE_CHUNK_MS = 2800;

function matchesWakeWord(transcript: string): boolean {
  const normalized = transcript
    .toLowerCase()
    .replace(/[\s,，.。!！?？:：;；、"'“”‘’]/g, '');

  return WAKE_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function useWakeWordListener({
  onWake,
  onUnsupported,
  onError,
}: UseWakeWordListenerOptions): WakeWordController {
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaChunksRef = useRef<Blob[]>([]);
  const keepListeningRef = useRef(false);
  const matchedRef = useRef(false);
  const restartTimerRef = useRef<number | null>(null);
  const [phase, setPhase] = useState<WakeWordPhase>('idle');

  const stop = useCallback(() => {
    keepListeningRef.current = false;
    matchedRef.current = false;
    if (restartTimerRef.current) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
    mediaChunksRef.current = [];
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Recorder may already be stopped by the browser.
      }
    }
    if (recognition) {
      try {
        recognition.stop();
      } catch {
        // Recognition may already be stopped by the browser.
      }
    }
    setPhase('idle');
  }, []);

  const startGatewayWakeLoop = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setPhase('unsupported');
      onUnsupported?.();
      return;
    }

    keepListeningRef.current = true;
    matchedRef.current = false;
    setPhase('listening');

    const recordChunk = async () => {
      if (!keepListeningRef.current || matchedRef.current) return;

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const recorder = new MediaRecorder(stream);
        mediaStreamRef.current = stream;
        mediaRecorderRef.current = recorder;
        mediaChunksRef.current = [];

        recorder.ondataavailable = (event) => {
          if (event.data.size > 0) mediaChunksRef.current.push(event.data);
        };

        recorder.onerror = () => {
          keepListeningRef.current = false;
          setPhase('error');
          onError?.(new Error('Wake word recorder failed'));
        };

        recorder.onstop = () => {
          const chunks = mediaChunksRef.current;
          const mimeType = recorder.mimeType || 'audio/webm';
          stream.getTracks().forEach((track) => track.stop());
          mediaRecorderRef.current = null;
          mediaStreamRef.current = null;
          mediaChunksRef.current = [];

          if (!keepListeningRef.current || matchedRef.current || chunks.length === 0) return;

          const blob = new Blob(chunks, { type: mimeType });
          void transcribeSpeechBlob(blob)
            .then(({ text }) => {
              if (!keepListeningRef.current || matchedRef.current) return;
              if (matchesWakeWord(text)) {
                matchedRef.current = true;
                keepListeningRef.current = false;
                setPhase('matched');
                onWake(text || '在么在么');
                setPhase('idle');
                return;
              }
              restartTimerRef.current = window.setTimeout(() => {
                restartTimerRef.current = null;
                void recordChunk();
              }, RESTART_DELAY_MS);
            })
            .catch((err) => {
              keepListeningRef.current = false;
              setPhase('error');
              onError?.(err instanceof Error ? err : new Error(String(err)));
            });
        };

        recorder.start();
        window.setTimeout(() => {
          if (recorder.state !== 'inactive') recorder.stop();
        }, GATEWAY_WAKE_CHUNK_MS);
      } catch (err) {
        keepListeningRef.current = false;
        setPhase(err instanceof DOMException && err.name === 'NotAllowedError' ? 'unsupported' : 'error');
        if (err instanceof DOMException && err.name === 'NotAllowedError') {
          onUnsupported?.();
          return;
        }
        onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    };

    await recordChunk();
  }, [onError, onUnsupported, onWake]);

  const start = useCallback(() => {
    if (recognitionRef.current || mediaRecorderRef.current || keepListeningRef.current) return;

    const SpeechRecognitionAPI = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognitionAPI) {
      void startGatewayWakeLoop();
      return;
    }

    const recognition = new SpeechRecognitionAPI();
    keepListeningRef.current = true;
    matchedRef.current = false;

    recognition.lang = 'zh-CN';
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      setPhase('listening');
    };

    recognition.onresult = (event: any) => {
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const transcript = String(event.results[i]?.[0]?.transcript || '').trim();
        if (!transcript || !matchesWakeWord(transcript)) continue;

        matchedRef.current = true;
        keepListeningRef.current = false;
        setPhase('matched');
        onWake(transcript);
        try {
          recognition.stop();
        } catch {
          recognitionRef.current = null;
          setPhase('idle');
        }
        return;
      }
    };

    recognition.onerror = (event: any) => {
      if (event.error === 'no-speech' || event.error === 'aborted') return;
      keepListeningRef.current = false;
      recognitionRef.current = null;
      setPhase(event.error === 'not-allowed' ? 'unsupported' : 'error');
      onError?.(new Error(`Wake word listener failed: ${event.error || 'unknown'}`));
    };

    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;

      if (keepListeningRef.current && !matchedRef.current) {
        restartTimerRef.current = window.setTimeout(() => {
          restartTimerRef.current = null;
          if (!keepListeningRef.current || recognitionRef.current !== recognition) return;
          try {
            recognition.start();
          } catch (err) {
            keepListeningRef.current = false;
            recognitionRef.current = null;
            setPhase('error');
            onError?.(err instanceof Error ? err : new Error(String(err)));
          }
        }, RESTART_DELAY_MS);
        return;
      }

      recognitionRef.current = null;
      if (matchedRef.current) {
        matchedRef.current = false;
      }
      setPhase('idle');
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch (err) {
      keepListeningRef.current = false;
      recognitionRef.current = null;
      setPhase('error');
      onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }, [onError, onWake, startGatewayWakeLoop]);

  const toggle = useCallback(() => {
    if (recognitionRef.current || mediaRecorderRef.current || keepListeningRef.current || phase === 'listening') {
      stop();
      return;
    }
    start();
  }, [phase, start, stop]);

  return { phase, start, stop, toggle };
}
