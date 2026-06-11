import { MutableRefObject, useCallback, useRef } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { isSpeaking as ttsIsSpeaking } from '../services/tts';
import { shouldUseGatewaySpeechToText, transcribeSpeechBlob } from '../services/speechToText';

type SpeechRecognitionInstance = any;

interface UseVoiceInputOptions {
  isListening: boolean;
  setIsListening: Dispatch<SetStateAction<boolean>>;
  setChatInput: Dispatch<SetStateAction<string>>;
  recognitionRef: MutableRefObject<SpeechRecognitionInstance | null>;
  onPhaseChange?: (phase: VoiceInputPhase) => void;
  onUnsupported: () => void;
  onDenied: () => void;
  onTranscriptionError?: (err: Error) => void;
}

export type VoiceInputPhase = 'idle' | 'listening' | 'transcribing';

export interface VoiceInputController {
  start: () => void;
  stop: () => void;
  toggle: () => void;
}

function waitForTTSFinish(maxWaitMs: number): Promise<void> {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const check = () => {
      if (!ttsIsSpeaking() || Date.now() - startedAt > maxWaitMs) {
        resolve();
        return;
      }
      window.setTimeout(check, 200);
    };
    check();
  });
}

export function useVoiceInput({
  isListening,
  setIsListening,
  setChatInput,
  recognitionRef,
  onPhaseChange,
  onUnsupported,
  onDenied,
  onTranscriptionError,
}: UseVoiceInputOptions): VoiceInputController {
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaChunksRef = useRef<Blob[]>([]);
  const autoStopTimerRef = useRef<number | null>(null);
  const lastWebSpeechTranscriptRef = useRef('');
  const manuallyStoppedRef = useRef(false);

  const cleanupGatewayRecording = useCallback((nextPhase: VoiceInputPhase = 'idle') => {
    if (autoStopTimerRef.current) {
      window.clearTimeout(autoStopTimerRef.current);
      autoStopTimerRef.current = null;
    }
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
    mediaRecorderRef.current = null;
    mediaChunksRef.current = [];
    setIsListening(false);
    onPhaseChange?.(nextPhase);
  }, [onPhaseChange, setIsListening]);

  const stopGatewayRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    if (!recorder) return;

    if (recorder.state !== 'inactive') {
      recorder.stop();
    } else {
      cleanupGatewayRecording();
    }
  }, [cleanupGatewayRecording]);

  const stop = useCallback(() => {
    manuallyStoppedRef.current = true;
    if (mediaRecorderRef.current) {
      stopGatewayRecording();
      return;
    }
    if (recognitionRef.current) {
      recognitionRef.current.stop();
      recognitionRef.current = null;
      setIsListening(false);
      onPhaseChange?.('idle');
    }
  }, [onPhaseChange, recognitionRef, setIsListening, stopGatewayRecording]);

  const startGatewayRecording = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onPhaseChange?.('idle');
      onUnsupported();
      return;
    }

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
        cleanupGatewayRecording();
        onTranscriptionError?.(new Error('语音录制出错了'));
      };

      recorder.onstop = () => {
        const chunks = mediaChunksRef.current;
        const mimeType = recorder.mimeType || 'audio/webm';
        cleanupGatewayRecording(chunks.length > 0 ? 'transcribing' : 'idle');

        if (chunks.length === 0) return;

        const blob = new Blob(chunks, { type: mimeType });
        void transcribeSpeechBlob(blob)
          .then(({ text }) => {
            if (!manuallyStoppedRef.current && text) setChatInput(text);
          })
          .catch((err) => {
            console.warn('[VoiceInput] STT failed:', err);
            onTranscriptionError?.(err instanceof Error ? err : new Error(String(err)));
          })
          .finally(() => {
            onPhaseChange?.('idle');
          });
      };

      recorder.start();
      setIsListening(true);
      onPhaseChange?.('listening');
      autoStopTimerRef.current = window.setTimeout(() => {
        stopGatewayRecording();
      }, 7000);
    } catch (err) {
      cleanupGatewayRecording();
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        onDenied();
        return;
      }
      onTranscriptionError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }, [
    cleanupGatewayRecording,
    onDenied,
    onPhaseChange,
    onTranscriptionError,
    onUnsupported,
    setChatInput,
    setIsListening,
    stopGatewayRecording,
  ]);

  const startWebSpeechRecognition = useCallback(() => {
    if (recognitionRef.current) return;

    const SpeechRecognitionAPI = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognitionAPI) {
      onPhaseChange?.('idle');
      onUnsupported();
      return;
    }

    const recognition = new SpeechRecognitionAPI();
    lastWebSpeechTranscriptRef.current = '';
    manuallyStoppedRef.current = false;
    recognition.lang = 'zh-CN';
    recognition.interimResults = true;
    recognition.continuous = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      setIsListening(true);
      onPhaseChange?.('listening');
    };

    recognition.onresult = (event: any) => {
      if (manuallyStoppedRef.current) return;

      if (ttsIsSpeaking()) {
        setChatInput('');
        recognition.stop();
        setIsListening(false);
        onPhaseChange?.('idle');
        return;
      }

      const finalParts: string[] = [];
      const interimParts: string[] = [];
      for (let i = 0; i < event.results.length; i += 1) {
        const result = event.results[i];
        const transcript = String(result?.[0]?.transcript || '').trim();
        if (!transcript) continue;
        if (result.isFinal) {
          finalParts.push(transcript);
        } else {
          interimParts.push(transcript);
        }
      }

      const displayTranscript = [...finalParts, ...interimParts].join(' ').trim();
      if (!displayTranscript) return;

      lastWebSpeechTranscriptRef.current = displayTranscript;
      setChatInput(displayTranscript);
    };

    recognition.onerror = (event: any) => {
      console.warn('[VoiceInput] Error:', event.error);
      setIsListening(false);
      onPhaseChange?.('idle');
      if (event.error === 'not-allowed') onDenied();
    };

    recognition.onend = () => {
      if (recognitionRef.current === recognition) {
        recognitionRef.current = null;
      }
      setIsListening(false);
      onPhaseChange?.('idle');
      if (!manuallyStoppedRef.current && lastWebSpeechTranscriptRef.current.trim()) {
        setChatInput(lastWebSpeechTranscriptRef.current.trim());
      }
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch (err) {
      recognitionRef.current = null;
      setIsListening(false);
      onPhaseChange?.('idle');
      onTranscriptionError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }, [
    onDenied,
    onPhaseChange,
    onTranscriptionError,
    onUnsupported,
    recognitionRef,
    setChatInput,
    setIsListening,
  ]);

  const start = useCallback(() => {
    void (async () => {
      await waitForTTSFinish(30000);
      if (recognitionRef.current || mediaRecorderRef.current) return;

      if (shouldUseGatewaySpeechToText()) {
        void startGatewayRecording();
        return;
      }
      startWebSpeechRecognition();
    })();
  }, [recognitionRef, startGatewayRecording, startWebSpeechRecognition]);

  const toggle = useCallback(() => {
    if (isListening || recognitionRef.current || mediaRecorderRef.current) {
      stop();
      return;
    }
    start();
  }, [isListening, recognitionRef, start, stop]);

  return { start, stop, toggle };
}
