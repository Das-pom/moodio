/**
 * TTS Service — MD 语音播报
 * 当前实现：百度智能云 TTS
 * 后续可替换为其他 TTS，只改本文件
 */

// Main player audio reference — registered by App on mount
const SILENT_AUDIO_DATA_URL = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQAAAAA=';
let mainAudio: HTMLAudioElement | null = null;
let originalVolume = 1;
let mainAudioDucked = false;

/** 注册主播放器 audio 对象，用于 ducking */
export function registerMainAudio(audio: HTMLAudioElement): void {
  mainAudio = audio;
}

/** 清除文本中的 emoji 和特殊符号，TTS 不读 */
function stripEmojis(text: string): string {
  return text
    .replace(/[\u{1F600}-\u{1F64F}]/gu, '')
    .replace(/[\u{1F300}-\u{1F5FF}]/gu, '')
    .replace(/[\u{1F680}-\u{1F6FF}]/gu, '')
    .replace(/[\u{1F1E0}-\u{1F1FF}]/gu, '')
    .replace(/[\u{2600}-\u{26FF}]/gu, '')
    .replace(/[\u{2700}-\u{27BF}]/gu, '')
    .replace(/[\u{FE00}-\u{FE0F}]/gu, '')
    .replace(/[\u{1F900}-\u{1F9FF}]/gu, '')
    .replace(/[\u{1FA00}-\u{1FA6F}]/gu, '')
    .replace(/[\u{1FA70}-\u{1FAFF}]/gu, '')
    .replace(/[\u{200D}]/gu, '')
    .replace(/[\u{FE0F}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Audio element for TTS playback
const ttsAudio = new Audio();
ttsAudio.volume = 1.0;
ttsAudio.preload = 'auto';
ttsAudio.addEventListener('play', () => {
  ttsPlaybackActive = true;
});
ttsAudio.addEventListener('playing', () => {
  ttsPlaybackActive = true;
});
ttsAudio.addEventListener('pause', () => {
  ttsPlaybackActive = false;
});
ttsAudio.addEventListener('ended', () => {
  ttsPlaybackActive = false;
});
ttsAudio.addEventListener('emptied', () => {
  ttsPlaybackActive = false;
});
ttsAudio.addEventListener('abort', () => {
  ttsPlaybackActive = false;
});

// Track whether TTS is pending (speak() called but audio hasn't started yet)
// This prevents isSpeaking() from returning false during the async startup phase
let ttsPending = false;
let ttsPlaybackActive = false;
let playbackSessionId = 0;
let streamingQueue: StreamingSpeechState | null = null;
let audioContext: AudioContext | null = null;
let analyserNode: AnalyserNode | null = null;
let mediaSourceNode: MediaElementAudioSourceNode | null = null;
let frequencyData: Uint8Array | null = null;
let timeDomainData: Uint8Array | null = null;
let smoothedEnergy = 0;
let smoothedPresence = 0;
let smoothedBrightness = 0;
let smoothedSpectrum = Array.from({ length: 95 }, () => 0);
let activeSpeechObjectUrl = '';

interface StreamingSpeechState {
  id: number;
  segments: string[];
  closed: boolean;
  playing: boolean;
  ducked: boolean;
}

export interface SpeechStreamController {
  enqueue: (text: string) => void;
  finish: () => void;
  cancel: () => void;
}

export interface SpeechMetrics {
  speaking: boolean;
  energy: number;
  presence: number;
  brightness: number;
  spectrum: number[];
}

export async function primeSpeechPlayback(): Promise<void> {
  const previousSrc = ttsAudio.currentSrc || ttsAudio.src;
  const previousVolume = ttsAudio.volume;

  ttsAudio.volume = 0;
  ttsAudio.src = SILENT_AUDIO_DATA_URL;
  ttsAudio.currentTime = 0;

  try {
    await ttsAudio.play();
    ttsAudio.pause();
    ttsAudio.currentTime = 0;
  } finally {
    ttsAudio.volume = previousVolume;
    if (previousSrc) {
      ttsAudio.src = previousSrc;
    } else {
      ttsAudio.removeAttribute('src');
    }
    ttsAudio.load();
    ttsPlaybackActive = false;
  }
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function resetSpeechMetricsState(): void {
  smoothedEnergy = 0;
  smoothedPresence = 0;
  smoothedBrightness = 0;
  smoothedSpectrum = Array.from({ length: 95 }, () => 0);
}

function ensureAnalyser(): void {
  const AudioContextCtor = window.AudioContext || (window as typeof window & {
    webkitAudioContext?: typeof AudioContext;
  }).webkitAudioContext;

  if (!AudioContextCtor || analyserNode) return;

  try {
    audioContext = new AudioContextCtor();
    mediaSourceNode = audioContext.createMediaElementSource(ttsAudio);
    analyserNode = audioContext.createAnalyser();
    analyserNode.fftSize = 256;
    analyserNode.smoothingTimeConstant = 0.82;
    mediaSourceNode.connect(analyserNode);
    analyserNode.connect(audioContext.destination);
    frequencyData = new Uint8Array(analyserNode.frequencyBinCount);
    timeDomainData = new Uint8Array(analyserNode.fftSize);
  } catch (err) {
    console.warn('[TTS] Failed to initialize analyser:', err);
    audioContext = null;
    analyserNode = null;
    mediaSourceNode = null;
    frequencyData = null;
    timeDomainData = null;
  }
}

/** Duck: lower main player volume to 15% */
function duckMainAudio(): void {
  if (!mainAudio || mainAudioDucked) return;

  originalVolume = mainAudio.volume;
  mainAudio.volume = originalVolume * 0.15;
  mainAudioDucked = true;
  console.log('[TTS] Ducking main audio from', originalVolume.toFixed(2), 'to', mainAudio.volume.toFixed(2));
}

/** Ensure music stays low while speech is pending or playing. */
export function duckMainAudioForSpeech(): void {
  duckMainAudio();
}

/** Restore: bring main player volume back */
function restoreMainAudio(): void {
  if (mainAudio && mainAudioDucked) {
    mainAudio.volume = originalVolume;
    console.log('[TTS] Restoring main audio to', originalVolume.toFixed(2));
  }
  mainAudioDucked = false;
}

function trimForBaiduLimit(text: string): string {
  return text.length > 2048 ? text.slice(0, 2048) : text;
}

function finishPlayback(sessionId: number): void {
  if (sessionId !== playbackSessionId) return;
  ttsPending = false;
  ttsPlaybackActive = false;
  restoreMainAudio();
}

function clearTtsCallbacks(): void {
  ttsAudio.onended = null;
  ttsAudio.onerror = null;
}

function clearTtsSource(): void {
  ttsAudio.pause();
  ttsAudio.currentTime = 0;
  ttsAudio.removeAttribute('src');
  ttsAudio.load();
  if (activeSpeechObjectUrl) {
    URL.revokeObjectURL(activeSpeechObjectUrl);
    activeSpeechObjectUrl = '';
  }
}

function finalizeSpeechPlayback(sessionId: number, options?: { clearSource?: boolean; resetMetrics?: boolean }): void {
  if (sessionId !== playbackSessionId) return;
  finishPlayback(sessionId);
  clearTtsCallbacks();
  if (options?.clearSource) {
    clearTtsSource();
  }
  if (options?.resetMetrics) {
    resetSpeechMetricsState();
  }
}

async function createTtsObjectUrl(text: string): Promise<string> {
  const resp = await fetch('/tts/audio', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text }),
  });

  if (!resp.ok) {
    const message = await resp.text().catch(() => '');
    throw new Error(`TTS API error: ${resp.status} ${message}`);
  }

  const blob = await resp.blob();
  if (!blob.type.startsWith('audio/')) {
    throw new Error('TTS API did not return audio');
  }

  return URL.createObjectURL(blob);
}

/** Play one audio URL with ducking */
function playAudioUrl(url: string, sessionId: number): Promise<void> {
  if (sessionId !== playbackSessionId) return Promise.resolve();

  duckMainAudio();
  ensureAnalyser();
  if (audioContext?.state === 'suspended') {
    void audioContext.resume().catch(() => {});
  }

  ttsAudio.onended = () => {
    finalizeSpeechPlayback(sessionId, { clearSource: true, resetMetrics: true });
  };
  ttsAudio.onerror = (e) => {
    console.error('[TTS] Audio element error:', e);
    finalizeSpeechPlayback(sessionId, { clearSource: true, resetMetrics: true });
  };

  ttsAudio.src = url;
  ttsAudio.currentTime = 0;

  return ttsAudio.play().then(() => {
    console.log('[TTS] Playback started');
  }).catch((err: any) => {
    console.warn('[TTS] play() failed:', err?.name, err?.message);
    finalizeSpeechPlayback(sessionId, { clearSource: true, resetMetrics: true });
    throw err;
  });
}

async function pumpStreamingQueue(state: StreamingSpeechState): Promise<void> {
  if (streamingQueue !== state || state.id !== playbackSessionId || state.playing) return;

  const nextText = state.segments.shift();
  if (!nextText) {
    if (state.closed) {
      streamingQueue = null;
      finalizeSpeechPlayback(state.id, { clearSource: true, resetMetrics: true });
    }
    return;
  }

  state.playing = true;
  if (!state.ducked) {
    duckMainAudio();
    state.ducked = true;
  }

  try {
    if (streamingQueue !== state || state.id !== playbackSessionId) return;
    const audioUrl = await createTtsObjectUrl(nextText);
    if (activeSpeechObjectUrl) URL.revokeObjectURL(activeSpeechObjectUrl);
    activeSpeechObjectUrl = audioUrl;

    ttsAudio.onended = () => {
      state.playing = false;
      ttsPlaybackActive = false;
      void pumpStreamingQueue(state);
    };
    ttsAudio.onerror = (e) => {
      console.error('[TTS] Audio element error:', e);
      streamingQueue = null;
      finalizeSpeechPlayback(state.id, { clearSource: true, resetMetrics: true });
    };

    ttsAudio.src = audioUrl;
    ttsAudio.currentTime = 0;
    await ttsAudio.play();
    console.log('[TTS] Streaming segment started');
  } catch (err: any) {
    console.warn('[TTS] streaming play() failed:', err?.name, err?.message);
    streamingQueue = null;
    finalizeSpeechPlayback(state.id, { clearSource: true, resetMetrics: true });
  }
}

/** 播报文本 — 百度 TTS */
export async function speak(text: string): Promise<void> {
  stop();
  ttsPending = true; // Mark as pending immediately
  const sessionId = ++playbackSessionId;

  const cleanText = stripEmojis(text);
  if (!cleanText) {
    ttsPending = false;
    return;
  }

  try {
    const audioUrl = await createTtsObjectUrl(trimForBaiduLimit(cleanText));
    if (activeSpeechObjectUrl) URL.revokeObjectURL(activeSpeechObjectUrl);
    activeSpeechObjectUrl = audioUrl;
    await playAudioUrl(audioUrl, sessionId);
  } catch (err) {
    finishPlayback(sessionId);
    throw err;
  }
}

/** 播放预生成语音资产 */
export async function playSpeechAsset(assetUrl: string): Promise<void> {
  stop();
  ttsPending = true;
  const sessionId = ++playbackSessionId;

  try {
    await playAudioUrl(assetUrl, sessionId);
  } catch (err) {
    finishPlayback(sessionId);
    throw err;
  }
}

/** 流式播报：先播已经成句的第一段，后续文本继续排队 */
export function startSpeechStream(): SpeechStreamController {
  stop();
  const state: StreamingSpeechState = {
    id: ++playbackSessionId,
    segments: [],
    closed: false,
    playing: false,
    ducked: false,
  };

  streamingQueue = state;
  ttsPending = true;

  return {
    enqueue(text: string) {
      if (streamingQueue !== state || state.id !== playbackSessionId) return;

      const cleanText = trimForBaiduLimit(stripEmojis(text));
      if (!cleanText) return;

      state.segments.push(cleanText);
      void pumpStreamingQueue(state);
    },
    finish() {
      if (streamingQueue !== state || state.id !== playbackSessionId) return;

      state.closed = true;
      void pumpStreamingQueue(state);
    },
    cancel() {
      if (streamingQueue === state) stop();
    },
  };
}

/** 停止播报 */
export function stop(): void {
  playbackSessionId += 1;
  streamingQueue = null;
  ttsPending = false;
  ttsPlaybackActive = false;
  clearTtsCallbacks();
  clearTtsSource();
  resetSpeechMetricsState();
  restoreMainAudio();
}

/** 是否正在播报（包括等待启动阶段） */
export function isSpeaking(): boolean {
  return ttsPending || (!ttsAudio.paused && ttsAudio.src !== '');
}

/** 是否已经实际发出语音（不包含等待启动阶段） */
export function isSpeechPlaying(): boolean {
  const hasSource = ttsAudio.currentSrc !== '' || ttsAudio.src !== '';
  const activelyPlaying = !ttsAudio.paused && !ttsAudio.ended && hasSource;
  return activelyPlaying || (ttsPlaybackActive && hasSource && ttsAudio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA);
}

export function getSpeechMetrics(): SpeechMetrics {
  const speaking = isSpeechPlaying();

  if (analyserNode && frequencyData && timeDomainData && speaking) {
    const freq = frequencyData;
    const time = timeDomainData;
    analyserNode.getByteFrequencyData(freq as unknown as Uint8Array<ArrayBuffer>);
    analyserNode.getByteTimeDomainData(time as unknown as Uint8Array<ArrayBuffer>);

    let energySum = 0;
    let weightedSum = 0;
    let totalWeight = 0;

    for (let i = 0; i < freq.length; i += 1) {
      const value = freq[i] / 255;
      energySum += value;
      weightedSum += value * i;
      totalWeight += value;
    }

    let rmsSum = 0;
    for (let i = 0; i < time.length; i += 1) {
      const normalized = (time[i] - 128) / 128;
      rmsSum += normalized * normalized;
    }

    const meanEnergy = energySum / Math.max(1, freq.length);
    const rms = Math.sqrt(rmsSum / Math.max(1, time.length));
    const brightness = totalWeight > 0
      ? weightedSum / totalWeight / Math.max(1, freq.length - 1)
      : 0;
    const nextSpectrum = Array.from({ length: smoothedSpectrum.length }, (_, barIndex) => {
      const startRatio = (barIndex / smoothedSpectrum.length) ** 1.55;
      const endRatio = ((barIndex + 1) / smoothedSpectrum.length) ** 1.55;
      const start = Math.floor(startRatio * freq.length);
      const end = Math.max(start + 1, Math.floor(endRatio * freq.length));
      let bandSum = 0;
      let peak = 0;
      for (let i = start; i < end; i += 1) {
        const value = freq[i] / 255;
        bandSum += value;
        peak = Math.max(peak, value);
      }
      const average = bandSum / Math.max(1, end - start);
      return average * 0.58 + peak * 0.42;
    });

    smoothedEnergy += (meanEnergy - smoothedEnergy) * 0.24;
    smoothedPresence += (rms - smoothedPresence) * 0.2;
    smoothedBrightness += (brightness - smoothedBrightness) * 0.18;
    smoothedSpectrum = smoothedSpectrum.map((band, index) => band + (nextSpectrum[index] - band) * 0.22);
  } else {
    smoothedEnergy += ((speaking ? 0.12 : 0) - smoothedEnergy) * 0.12;
    smoothedPresence += ((speaking ? 0.2 : 0) - smoothedPresence) * 0.12;
    smoothedBrightness += ((speaking ? 0.5 : 0) - smoothedBrightness) * 0.08;
    smoothedSpectrum = smoothedSpectrum.map((band) => band + ((speaking ? 0.08 : 0) - band) * 0.12);
  }

  return {
    speaking,
    energy: clamp01(smoothedEnergy * 2.8),
    presence: clamp01(smoothedPresence * 4.2),
    brightness: clamp01(smoothedBrightness),
    spectrum: smoothedSpectrum.map((band) => clamp01(band * 2.8)),
  };
}

/** Pre-fetch Baidu access token so first speak() is instant */
export function preloadToken(): void {
  fetch('/tts/health', { credentials: 'include' }).catch(() => {});
}
