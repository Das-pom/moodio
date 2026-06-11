export interface SpeechToTextResult {
  text: string;
}

export type VoiceInputMode = 'web-speech' | 'gateway-stt';

export function getVoiceInputMode(): VoiceInputMode {
  return shouldUseGatewaySpeechToText() ? 'gateway-stt' : 'web-speech';
}

export function shouldUseGatewaySpeechToText(): boolean {
  return import.meta.env.VITE_MOODIO_VOICE_INPUT_MODE === 'gateway-stt';
}

export async function transcribeSpeechBlob(blob: Blob): Promise<SpeechToTextResult> {
  const audioBase64 = await blobToBase64(blob);
  const response = await fetch('/stt/transcribe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      audioBase64,
      mimeType: blob.type || 'audio/webm',
    }),
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || `STT failed with ${response.status}`);
  }

  const payload = await response.json() as SpeechToTextResult;
  return { text: payload.text?.trim() ?? '' };
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read audio blob'));
    reader.onload = () => {
      const result = String(reader.result || '');
      resolve(result.includes(',') ? result.split(',')[1] : result);
    };
    reader.readAsDataURL(blob);
  });
}
