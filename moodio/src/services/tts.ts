/**
 * TTS Service — MD 语音播报
 * 当前实现：百度智能云 TTS
 * 后续可替换为其他 TTS，只改本文件
 */

const BAIDU_API_KEY = import.meta.env.VITE_BAIDU_TTS_API_KEY || '';
const BAIDU_SECRET_KEY = import.meta.env.VITE_BAIDU_TTS_SECRET_KEY || '';

// Cache access_token (valid 30 days)
let accessToken = '';
let tokenExpiresAt = 0;

// Main player audio reference — registered by App on mount
let mainAudio: HTMLAudioElement | null = null;
let originalVolume = 1;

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

/** Get Baidu access_token, cached for 30 days */
async function getAccessToken(): Promise<string> {
  if (accessToken && Date.now() < tokenExpiresAt) return accessToken;

  const resp = await fetch(
    `/baidu-token/oauth/2.0/token?grant_type=client_credentials&client_id=${BAIDU_API_KEY}&client_secret=${BAIDU_SECRET_KEY}`,
    { method: 'POST' }
  );
  const data = await resp.json();
  if (data.access_token) {
    accessToken = data.access_token;
    // Expire 5 days early to be safe
    tokenExpiresAt = Date.now() + (data.expires_in - 432000) * 1000;
    return accessToken;
  }
  throw new Error('Failed to get Baidu access token: ' + JSON.stringify(data));
}

// Audio element for TTS playback
const ttsAudio = new Audio();
ttsAudio.volume = 1.0;

// Track whether TTS is pending (speak() called but audio hasn't started yet)
// This prevents isSpeaking() from returning false during the async startup phase
let ttsPending = false;

/** Duck: lower main player volume to 15% */
function duckMainAudio(): void {
  if (mainAudio && mainAudio.volume > 0) {
    originalVolume = mainAudio.volume;
    mainAudio.volume = originalVolume * 0.15;
    console.log('[TTS] Ducking main audio from', originalVolume.toFixed(2), 'to', mainAudio.volume.toFixed(2));
  }
}

/** Restore: bring main player volume back */
function restoreMainAudio(): void {
  if (mainAudio) {
    mainAudio.volume = originalVolume;
    console.log('[TTS] Restoring main audio to', originalVolume.toFixed(2));
  }
}

/** Play audio from URL with ducking */
function playAudioUrl(url: string): Promise<void> {
  duckMainAudio();

  ttsAudio.src = url;
  ttsAudio.onended = () => {
    ttsPending = false;
    restoreMainAudio();
  };
  ttsAudio.onerror = (e) => {
    console.error('[TTS] Audio element error:', e);
    ttsPending = false;
    restoreMainAudio();
  };
  return ttsAudio.play().then(() => {
    console.log('[TTS] Playback started');
  }).catch(err => {
    console.warn('[TTS] play() failed:', err.name, err.message);
    ttsPending = false;
    restoreMainAudio();
    throw err;
  });
}

/** 播报文本 — 百度 TTS */
export async function speak(text: string): Promise<void> {
  stop();
  ttsPending = true; // Mark as pending immediately

  const cleanText = stripEmojis(text);
  if (!cleanText) {
    ttsPending = false;
    return;
  }

  if (!BAIDU_API_KEY || !BAIDU_SECRET_KEY) {
    console.warn('[TTS] No Baidu TTS keys configured, skipping speech');
    ttsPending = false;
    return;
  }

  const token = await getAccessToken();
  // Truncate to 2048 chars (Baidu limit)
  const truncated = cleanText.length > 2048 ? cleanText.slice(0, 2048) : cleanText;

  const params = new URLSearchParams({
    tok: token,
    tex: truncated,
    per: '4154',  // 度老崔-北京男声，京腔味儿
    spd: '6',     // 稍快
    pit: '5',     // 正常音调
    vol: '8',     // 较大音量
    aue: '3',     // MP3
    cuid: 'moodio-web',
    ctp: '1',
    lan: 'zh',
  });

  // Stream audio directly — no blob download, browser starts playing as data arrives
  const url = `/baidu-tts/text2audio?${params.toString()}`;
  await playAudioUrl(url);
}

/** 停止播报 */
export function stop(): void {
  ttsPending = false;
  // Stop Baidu audio
  if (!ttsAudio.paused) {
    ttsAudio.pause();
    ttsAudio.currentTime = 0;
    restoreMainAudio();
  }
}

/** 是否正在播报（包括等待启动阶段） */
export function isSpeaking(): boolean {
  return ttsPending || (!ttsAudio.paused && ttsAudio.src !== '');
}

/** Pre-fetch Baidu access token so first speak() is instant */
export function preloadToken(): void {
  if (BAIDU_API_KEY && BAIDU_SECRET_KEY) {
    getAccessToken().then(() => {
      console.log('[TTS] Token preloaded, ready for instant playback');
    }).catch(() => {});
  }
}
