import React, { useState, useEffect, useRef, useCallback } from 'react';

/* ─── Web Speech API type stubs (Chrome: webkitSpeechRecognition) ─── */
type SpeechRecognitionInstance = any;
import {
  searchSongs,
  getSongUrl,
  getLyric,
  getSongDetails,
  getQRKey,
  createQRCode,
  checkQRStatus,
  getAuthStatus,
  getUserAccount,
  getUserPlaylists,
  getLikelist as _getLikelist,
  MOODIO_PLAYLIST_NAME,
  syncMoodioPlaylistTrack,
  clearCookie,
  type SearchSong,
  type LyricLine,
  type UserProfile as _UserProfile,
  type PlaylistItem as _PlaylistItem,
  findCurrentLyricIndex,
} from './services/netease';
import {
  speak as ttsSpeak,
  stop as ttsStop,
  registerMainAudio,
  isSpeaking as ttsIsSpeaking,
  preloadToken,
  primeSpeechPlayback,
  startSpeechStream,
  duckMainAudioForSpeech,
  type SpeechStreamController,
} from './services/tts';
import { speakScene } from './services/voiceOrchestrator';
import { generateTransition } from './services/djTransition';
import {
  analyzeMusicTaste,
  type MusicTasteProfile,
} from './services/tasteAnalyzer';
import {
  streamChat,
  formatChatHistory,
  extractSearchCommands,
  type UserLocalTimeContext,
} from './services/llm';
import {
  getMoodioAlarms,
  saveMoodioAlarm,
  setMoodioAlarmEnabled,
  subscribeToMoodioAgent,
  type AlarmFiredPayload,
  type AlarmUpdatedPayload,
  type MoodioAlarm,
  type MoodioAgentEvent,
  type WakeWordPayload,
} from './services/moodioAgent';
import {
  refillQueue,
  recordPlayback,
  recordTrackFeedback,
  removeTrackFeedback,
  recordTrackFeedbackBatch,
  isCompilationLikeSong,
} from './services/radioEngine';
import { PlayerCard as PlayerCardView } from './components/player/PlayerCard';
import { ChatPanel as ChatPanelView } from './components/chat/ChatPanel';
import { QRLoginModal as QRLoginModalView } from './components/modals/QRLoginModal';
import { TasteProfileModal as TasteProfileModalView } from './components/modals/TasteProfileModal';
import { getGreetingText } from './config/voiceManifest';
import { useGreeting } from './hooks/useGreeting';
import { useMessageIds } from './hooks/useMessageIds';
import { usePersistedPlaylist } from './hooks/usePersistedPlaylist';
import { useSpeechMetricsLoop } from './hooks/useSpeechMetricsLoop';
import { useVoiceInput, type VoiceInputPhase } from './hooks/useVoiceInput';

/* ─── Helpers ─────────────────────────────────────────── */
const SILENT_AUDIO_DATA_URL = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQAAAAA=';

function pad2(n: number): string { return n.toString().padStart(2, '0'); }

function getUserLocalTimeContext(date: Date = new Date()): UserLocalTimeContext {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';
  const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'long' }).format(date);

  return {
    date: `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`,
    time: `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`,
    weekday,
    timeZone,
  };
}

function normalizeTrackText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9]+/gi, '')
    .trim();
}

function buildSongKey(song: SearchSong): string {
  const artists = (song.artists ?? [])
    .map(artist => normalizeTrackText(artist?.name ?? ''))
    .filter(Boolean)
    .sort()
    .join('|');
  return `${normalizeTrackText(song.name)}::${artists}`;
}

function filterUniqueSongs(songs: SearchSong[], existingItems: PlaylistItem[]): SearchSong[] {
  const seen = new Set(existingItems.map(item => buildSongKey(item.song)));
  const uniqueSongs: SearchSong[] = [];

  for (const song of songs) {
    const key = buildSongKey(song);
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueSongs.push(song);
  }

  return uniqueSongs;
}

async function enrichSongMetadata(song: SearchSong): Promise<SearchSong> {
  if (song.album?.picUrl) return song;

  try {
    const [detail] = await getSongDetails([song.id]);
    if (!detail) return song;

    return {
      id: detail.id,
      name: detail.name || song.name,
      artists: (detail.ar?.length ? detail.ar : song.artists).map((artist) => ({
        id: artist.id,
        name: artist.name,
      })),
      album: {
        id: detail.al?.id ?? song.album?.id ?? 0,
        name: detail.al?.name ?? song.album?.name ?? '',
        picUrl: detail.al?.picUrl ?? song.album?.picUrl,
      },
      duration: detail.dt ?? song.duration,
    };
  } catch {
    return song;
  }
}

type SearchMode = 'artist' | 'song' | 'discovery';

interface SearchPlan {
  query: string;
  mode: SearchMode;
}

interface LocalMusicCommand {
  searches: string[];
  hasSkip: boolean;
  hasClear: boolean;
  markCurrentDisliked: boolean;
}

const DISCOVERY_QUERY_RE = /英文|英语|欧美|english|western|外文|日语|日本|japanese|韩语|韩国|korean|粤语|摇滚|rock|流行|pop|民谣|folk|电子|electronic|edm|爵士|jazz|说唱|rap|hip.?hop|r&b|rb|独立|indie|lofi|chill|轻音乐|纯音乐|小众|宝藏|新歌|新发现|推荐|工作|助眠|放松|治愈/i;
const ENGLISH_QUERY_RE = /英文|英语|欧美|english|western|外文/i;
const NEGATIVE_MUSIC_RE = /不好听|难听|不喜欢|别放|不要|不想听|换掉|这歌不行|什么品味|太难听|跳过这个|别来这个/i;
const CHANGE_MUSIC_RE = /换|切|下一|next|skip|来点别的|换一首|换首|换一批|换成/i;
const MUSIC_REQUEST_RE = /播放|播|放|听|来首|来点|推荐|换|下一首|整一首|音乐|歌曲|歌\b|song|music/i;

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map(value => value.trim()).filter(Boolean))];
}

function buildLanguageStyleQueries(text: string): string[] {
  const queries: string[] = [];

  if (ENGLISH_QUERY_RE.test(text)) {
    queries.push('English pop', '欧美 流行 英文', 'English rock', '欧美 R&B 英文');
  }
  if (/摇滚|rock/i.test(text)) queries.push('rock 新发现', '欧美 rock', '摇滚 经典');
  if (/爵士|jazz/i.test(text)) queries.push('jazz vocal', '爵士 放松', 'smooth jazz');
  if (/电子|edm|electronic/i.test(text)) queries.push('electronic chill', '电子 新歌', 'EDM');
  if (/说唱|rap|hip.?hop/i.test(text)) queries.push('hip hop', 'rap new', '说唱 新歌');
  if (/日语|日本|japanese/i.test(text)) queries.push('J-pop', '日语 流行', '日本 rock');
  if (/韩语|韩国|korean|k-pop/i.test(text)) queries.push('K-pop', '韩语 流行', '韩国 R&B');
  if (/粤语/i.test(text)) queries.push('粤语 新歌', '粤语 流行', '粤语 经典');

  return uniqueStrings(queries);
}

function shuffleStrings(values: string[]): string[] {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function buildAlternativeStyleQueries(text: string): string[] {
  const alternatives = [
    '流行 新发现',
    'indie pop 新发现',
    'R&B 放松',
    '电子 chill',
    '摇滚 新发现',
    '民谣 温暖',
    '粤语 流行',
    '轻音乐 放松',
  ];

  const dislikedPatterns: RegExp[] = [];
  if (/说唱|rap|hip.?hop/i.test(text)) dislikedPatterns.push(/说唱|rap|hip.?hop/i);
  if (ENGLISH_QUERY_RE.test(text)) dislikedPatterns.push(/英文|英语|欧美|english|western/i);
  if (/摇滚|rock/i.test(text)) dislikedPatterns.push(/摇滚|rock/i);
  if (/电子|edm|electronic/i.test(text)) dislikedPatterns.push(/电子|edm|electronic/i);
  if (/爵士|jazz/i.test(text)) dislikedPatterns.push(/爵士|jazz/i);
  if (/日语|日本|japanese|j-pop/i.test(text)) dislikedPatterns.push(/日语|日本|japanese|j-pop/i);
  if (/韩语|韩国|korean|k-pop/i.test(text)) dislikedPatterns.push(/韩语|韩国|korean|k-pop/i);
  if (/粤语/i.test(text)) dislikedPatterns.push(/粤语/i);

  const filtered = alternatives.filter(query =>
    dislikedPatterns.every(pattern => !pattern.test(query)),
  );
  return shuffleStrings(filtered.length > 0 ? filtered : alternatives).slice(0, 4);
}

function inferLocalMusicCommand(userText: string): LocalMusicCommand | null {
  const text = userText.trim();
  if (!text) return null;

  const hasClear = /清理|清空|整理.*播放列表|把没收藏.*删|删除.*没收藏/i.test(text);
  if (hasClear) {
    return { searches: [], hasSkip: false, hasClear: true, markCurrentDisliked: false };
  }

  const styleQueries = buildLanguageStyleQueries(text);
  const hasMusicIntent = MUSIC_REQUEST_RE.test(text) || styleQueries.length > 0;
  if (!hasMusicIntent) return null;

  const hasSkip = CHANGE_MUSIC_RE.test(text) || NEGATIVE_MUSIC_RE.test(text);
  const isNegativeMusicIntent = NEGATIVE_MUSIC_RE.test(text);
  const searches = isNegativeMusicIntent
    ? buildAlternativeStyleQueries(text)
    : styleQueries.length > 0
    ? styleQueries
    : ['新歌 小众 推荐', '流行 新发现', '宝藏歌曲'];

  return {
    searches,
    hasSkip,
    hasClear: false,
    markCurrentDisliked: NEGATIVE_MUSIC_RE.test(text),
  };
}

function inferSearchMode(query: string): SearchMode {
  const trimmed = query.trim();
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (DISCOVERY_QUERY_RE.test(trimmed)) return 'discovery';
  if (parts.length === 1) return 'artist';
  return 'song';
}

function expandSearchPlans(queries: string[]): SearchPlan[] {
  const plans: SearchPlan[] = [];

  for (const query of queries) {
    const expanded = buildLanguageStyleQueries(query);
    const queryList = expanded.length > 0 ? expanded : [query];
    for (const item of queryList) {
      plans.push({ query: item, mode: inferSearchMode(item) });
    }
  }

  const seen = new Set<string>();
  return plans.filter(plan => {
    const key = `${plan.mode}:${plan.query.toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function scoreDiscoveryCandidate(song: SearchSong, query: string): number {
  const queryKey = normalizeTrackText(query);
  const title = song.name;
  const titleKey = normalizeTrackText(title);
  const artistNames = song.artists.map(artist => artist.name).join(' ');
  const artistKey = normalizeTrackText(artistNames);
  const wantsEnglish = ENGLISH_QUERY_RE.test(query);
  let score = 0;

  for (const token of query.split(/\s+/).map(normalizeTrackText).filter(Boolean)) {
    if (titleKey.includes(token)) score += 3;
    if (artistKey.includes(token)) score += 2;
  }

  if (wantsEnglish) {
    if (/[a-z]/i.test(title)) score += 10;
    if (/[a-z]/i.test(artistNames)) score += 5;
    if (/[\u4e00-\u9fa5]/.test(title)) score -= 8;
    if (/[\u4e00-\u9fa5]/.test(artistNames)) score -= 3;
  }

  if (titleKey && queryKey.includes(titleKey)) score += 4;
  return score;
}

function pickSongForSearchPlan(songs: SearchSong[], plan: SearchPlan): SearchSong | null {
  if (songs.length === 0) return null;

  if (plan.mode === 'artist') {
    const artistKeyword = plan.query.toLowerCase();
    return songs.find(song =>
      song.artists.some(artist => {
        const name = artist.name.toLowerCase();
        return name.includes(artistKeyword) || artistKeyword.includes(name);
      })
    ) ?? songs[0];
  }

  if (plan.mode === 'song') {
    const parts = plan.query.trim().split(/\s+/);
    const artistKeyword = parts[0]?.toLowerCase() ?? '';
    const songKeyword = parts.slice(1).join(' ').toLowerCase();
    return [...songs].sort((a, b) => {
      const aArtistMatch = a.artists.some(artist => artist.name.toLowerCase().includes(artistKeyword)) ? 1 : 0;
      const bArtistMatch = b.artists.some(artist => artist.name.toLowerCase().includes(artistKeyword)) ? 1 : 0;
      if (aArtistMatch !== bArtistMatch) return bArtistMatch - aArtistMatch;
      const aNameMatch = songKeyword && a.name.toLowerCase().includes(songKeyword) ? 1 : 0;
      const bNameMatch = songKeyword && b.name.toLowerCase().includes(songKeyword) ? 1 : 0;
      return bNameMatch - aNameMatch;
    })[0] ?? null;
  }

  return [...songs]
    .sort((a, b) => scoreDiscoveryCandidate(b, plan.query) - scoreDiscoveryCandidate(a, plan.query))
    [0] ?? null;
}

function pickRandomSongForSearchPlan(songs: SearchSong[], plan: SearchPlan): SearchSong | null {
  if (songs.length === 0) return null;
  if (plan.mode === 'song') return pickSongForSearchPlan(songs, plan);

  const ranked = plan.mode === 'artist'
    ? songs.filter(song =>
        song.artists.some(artist => {
          const name = artist.name.toLowerCase();
          const artistKeyword = plan.query.toLowerCase();
          return name.includes(artistKeyword) || artistKeyword.includes(name);
        }),
      )
    : [...songs].sort((a, b) => scoreDiscoveryCandidate(b, plan.query) - scoreDiscoveryCandidate(a, plan.query));

  const pool = (ranked.length > 0 ? ranked : songs).slice(0, Math.min(8, songs.length));
  return pickRandom(pool);
}

/* ─── Playlist types ───────────────────────────────────── */
interface PlaylistItem {
  song: SearchSong;
  liked: boolean; // ❤️ favorited — protected from clear
}

interface PlaybackOptions {
  /** Stop any MD speech before starting music. Used for direct user playback. */
  stopSpeech?: boolean;
  /** Wait until current MD speech finishes before fetching/playing. */
  waitForSpeech?: boolean;
  /** If MD is speaking, keep music at ducked volume and let speech restore it. */
  duckDuringSpeech?: boolean;
}

interface SearchPlaybackOptions extends PlaybackOptions {
  /** Randomize discovery picks from the strongest search results. */
  randomizeResults?: boolean;
}

/* ─── Chat types ──────────────────────────────────────── */
interface ChatMessage {
  id: number;
  sender: 'md' | 'user';
  text: string;
  time: string;
  /** If this message contains song choices, attach them */
  songChoices?: SearchSong[];
  /** If MD is still streaming a response */
  isStreaming?: boolean;
}

const INITIAL_CHAT: ChatMessage[] = [
  { id: 0, sender: 'md' as const, text: getGreetingText(), time: '' },
];

type AlarmTimeSlot = 'early_morning' | 'morning' | 'day' | 'afternoon' | 'evening' | 'night' | 'late_night';

const ALARM_GREETINGS: Record<AlarmTimeSlot, string[]> = {
  early_morning: [
    '闹铃响了。这个点不讲大道理，先放首轻一点的，把人慢慢叫回来。',
    '收到，天还没完全亮。先别硬启动，给你放首不刺耳的。',
  ],
  morning: [
    '早。闹铃已经尽力了，剩下靠这首歌把你从被窝里捞出来。',
    '醒醒，今天先别急着赢，先把眼睛睁开。歌我给你开了。',
    '早，今天的第一首歌来了。人可以慢热，但别直接断电。',
  ],
  day: [
    '闹铃到了。现在适合把注意力捡起来，我给你换首能进入状态的。',
    '时间到了。别让这一刻空过去，先放首能把节奏拉正的。',
  ],
  afternoon: [
    '闹铃响了。下午这段容易掉线，给你放首松一点但不散的。',
    '到点了。先听一首，把脑子从缓存里刷新出来。',
  ],
  evening: [
    '闹铃到了。白天先放一边，我给你放首适合降速的。',
    '时间到。现在别硬撑，先让这首歌把节奏放下来。',
  ],
  night: [
    '闹铃响了。这个点就别上强度了，给你来首安静一点的。',
    '到点了。夜里适合收束一下，我放首不吵的。',
  ],
  late_night: [
    '闹铃到了。深夜模式，声音轻一点，人也别太拧巴。',
    '这个点响铃确实狠。给你放首柔一点的，先稳住。',
  ],
};

const ALARM_SEARCH_QUERIES: Record<AlarmTimeSlot, string[]> = {
  early_morning: ['轻柔 唤醒 推荐', '清晨 轻音乐 推荐', 'ambient morning chill', '钢琴 清晨 放松'],
  morning: ['早晨 清新 元气 推荐', 'morning fresh pop', '通勤 清爽 推荐', '华语 元气 新歌'],
  day: ['工作 专注 推荐', '轻音乐 工作 推荐', 'indie pop focus', '白天 节奏 推荐'],
  afternoon: ['午后 chill 推荐', '下午 放松 推荐', 'coffeehouse pop', '慵懒 放松 新歌'],
  evening: ['傍晚 放松 推荐', '下班 温暖 推荐', 'evening chill pop', '晚餐 轻松 推荐'],
  night: ['夜晚 安静 治愈 推荐', 'night chill 推荐', '独处 放松 推荐', '轻柔 华语 推荐'],
  late_night: ['深夜 助眠 推荐', '轻柔 钢琴 推荐', 'late night ambient', '安静 治愈 推荐'],
};

function getAlarmTimeSlot(date: Date): AlarmTimeSlot {
  const hour = date.getHours();
  if (hour >= 5 && hour < 8) return 'early_morning';
  if (hour >= 8 && hour < 11) return 'morning';
  if (hour >= 11 && hour < 14) return 'day';
  if (hour >= 14 && hour < 18) return 'afternoon';
  if (hour >= 18 && hour < 22) return 'evening';
  if (hour >= 22 || hour < 1) return 'night';
  return 'late_night';
}

function pickRandom<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

function shuffle<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function pickAlarmGreeting(date: Date): string {
  return pickRandom(ALARM_GREETINGS[getAlarmTimeSlot(date)]);
}

function getAlarmSearchQueries(date: Date): string[] {
  const slot = getAlarmTimeSlot(date);
  return shuffle(ALARM_SEARCH_QUERIES[slot]).slice(0, 3);
}

function getAgentEventDate(payloadTime?: string): Date {
  const date = payloadTime ? new Date(payloadTime) : new Date();
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

type ParsedAlarmCommand =
  | { action: 'set'; time: string }
  | { action: 'disable' }
  | { action: 'needs_time' };

const DEFAULT_ALARM_DAYS = [0, 1, 2, 3, 4, 5, 6];
const CHINESE_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

function parseChineseNumber(value: string): number | null {
  const text = value.trim().replace(/\s+/g, '');
  if (!text) return null;
  if (/^\d+$/.test(text)) return Number(text);
  if (text === '十') return 10;
  if (text.includes('十')) {
    const [tensText, onesText = ''] = text.split('十');
    const tens = tensText ? CHINESE_DIGITS[tensText] : 1;
    const ones = onesText ? CHINESE_DIGITS[onesText] : 0;
    if (tens === undefined || ones === undefined) return null;
    return tens * 10 + ones;
  }
  let result = 0;
  for (const char of text) {
    const digit = CHINESE_DIGITS[char];
    if (digit === undefined) return null;
    result = result * 10 + digit;
  }
  return result;
}

function normalizeAlarmHour(hour: number, period = ''): number | null {
  if (hour < 0 || hour > 24) return null;
  let normalized = hour === 24 ? 0 : hour;

  if (/下午|傍晚|晚上|今晚|夜里/.test(period) && normalized < 12) {
    normalized += 12;
  }
  if (/中午/.test(period) && normalized >= 1 && normalized <= 10) {
    normalized += 12;
  }
  if (/凌晨/.test(period) && normalized === 12) {
    normalized = 0;
  }

  return normalized >= 0 && normalized <= 23 ? normalized : null;
}

function parseAlarmMinute(value?: string): number | null {
  const text = value?.replace(/\s+/g, '').replace(/分钟?$/, '') ?? '';
  if (!text) return 0;
  if (text === '半') return 30;
  if (text === '一刻') return 15;
  if (text === '三刻') return 45;

  const minute = parseChineseNumber(text);
  return minute !== null && minute >= 0 && minute <= 59 ? minute : null;
}

function formatAlarmTime(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function parseRelativeAlarmTime(text: string, now: Date): string | null {
  if (/半\s*(个)?小时后/.test(text)) {
    const target = new Date(now.getTime() + 30 * 60 * 1000);
    return formatAlarmTime(target);
  }

  const match = text.match(/([零〇一二两三四五六七八九十\d]+)\s*(分钟|分|小时|个小时)\s*后/);
  if (!match) return null;

  const amount = parseChineseNumber(match[1]);
  if (!amount || amount <= 0) return null;
  const unit = match[2];
  const minutes = unit.includes('小时') ? amount * 60 : amount;
  const target = new Date(now.getTime() + minutes * 60 * 1000);
  return formatAlarmTime(target);
}

function parseAbsoluteAlarmTime(text: string): string | null {
  const colonMatch = text.match(/(?:^|[^\d])([01]?\d|2[0-3])\s*[:：]\s*([0-5]\d)(?:[^\d]|$)/);
  if (colonMatch) {
    return `${pad2(Number(colonMatch[1]))}:${colonMatch[2]}`;
  }

  const timeMatch = text.match(/(明天早上|明早|今天晚上|今晚|凌晨|清晨|早上|上午|中午|下午|傍晚|晚上|夜里)?\s*([零〇一二两三四五六七八九十\d]{1,3})\s*[点时]\s*(半|一刻|三刻|[零〇一二两三四五六七八九十\d]{1,3}\s*(?:分钟?|分)?)?/);
  if (!timeMatch) return null;

  const rawHour = parseChineseNumber(timeMatch[2]);
  if (rawHour === null) return null;
  const hour = normalizeAlarmHour(rawHour, timeMatch[1] ?? '');
  const minute = parseAlarmMinute(timeMatch[3]);
  if (hour === null || minute === null) return null;

  return `${pad2(hour)}:${pad2(minute)}`;
}

function parseAlarmCommand(text: string, now: Date = new Date()): ParsedAlarmCommand | null {
  const normalized = text.trim();
  const hasAlarmIntent = /闹铃|提醒|叫我|喊我|叫醒|alarm|remind/i.test(normalized);
  if (!hasAlarmIntent) return null;

  if (/取消|关闭|关掉|不用|停掉|disable|cancel/i.test(normalized)) {
    return { action: 'disable' };
  }

  const time = parseRelativeAlarmTime(normalized, now) ?? parseAbsoluteAlarmTime(normalized);
  if (!time) return { action: 'needs_time' };
  return { action: 'set', time };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/* ─── Main App ────────────────────────────────────────── */
export default function App() {
  const nextMessageId = useMessageIds(INITIAL_CHAT.map((message) => message.id));
  useGreeting();

  // Player state
  const audioRef = useRef<HTMLAudioElement>(new Audio());
  // Register main player audio with TTS for ducking
  registerMainAudio(audioRef.current);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [currentSong, setCurrentSong] = useState<SearchSong | null>(null);
  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [currentLyricIdx, setCurrentLyricIdx] = useState(-1);
  const [, setIsLoading] = useState(false);
  const appSpeechMetrics = useSpeechMetricsLoop();
  const [isListening, setIsListening] = useState(false); // 语音输入状态
  const [voiceInputPhase, setVoiceInputPhase] = useState<VoiceInputPhase>('idle');
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);

  // Playlist (queue with favorites) — persisted to localStorage
  const [playlist, setPlaylist, playlistIndex, setPlaylistIndex] = usePersistedPlaylist();
  const playlistRef = useRef<PlaylistItem[]>(playlist);

  useEffect(() => {
    preloadToken(); // Pre-fetch Baidu TTS token once so first speak() is instant
  }, []);

  useEffect(() => {
    playlistRef.current = playlist;
    const likedSongs = playlist.filter(item => item.liked).map(item => item.song);
    recordTrackFeedbackBatch(likedSongs, 'liked');
  }, [playlist]);

  const resetPlayerToStoppedDisplay = useCallback(() => {
    playbackRequestIdRef.current += 1;
    const audio = audioRef.current;
    audio.pause();
    try {
      audio.currentTime = 0;
    } catch {
      // Some remote streams reject seeking before metadata is ready.
    }
    setIsPlaying(false);
    setCurrentTime(0);
    setCurrentLyricIdx(-1);
  }, []);

  // Restore currentSong from playlist on page load
  useEffect(() => {
    let cancelled = false;
    resetPlayerToStoppedDisplay();

    if (!currentSong && playlist.length > 0 && playlistIndex >= 0 && playlistIndex < playlist.length) {
      void (async () => {
        const song = await enrichSongMetadata(playlist[playlistIndex].song);
        if (cancelled) return;

        setCurrentSong(song);
        setPlaylist(prev => prev.map((item) =>
          item.song.id === song.id ? { ...item, song } : item
        ));
        recordPlayback(song);
        // Pre-load audio src so play button works (don't auto-play)
        getSongUrl(song.id).then(url => {
          if (url && !cancelled) {
            const audio = audioRef.current;
            audio.src = url;
            audio.currentTime = 0;
            setIsPlaying(false);
            setCurrentTime(0);
            setCurrentLyricIdx(-1);
            getLyric(song.id).then(l => { if (!cancelled && l.length > 0) setLyrics(l); });
          }
        }).catch(() => {});
      })();
    }

    return () => {
      cancelled = true;
    };
  }, []); // only on mount


  // Chat state
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>(INITIAL_CHAT);
  const [chatInput, setChatInput] = useState('');
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Login state (silent — only shows QR when cookie expired)
  const [showQRLogin, setShowQRLogin] = useState(false);
  const [qrImg, setQrImg] = useState('');
  const [qrStatus, setQrStatus] = useState<'idle' | 'loading' | 'waiting' | 'scanned' | 'expired' | 'success'>('idle');
  const [currentUserId, setCurrentUserId] = useState<number | null>(null);
  const [authStatus, setAuthStatus] = useState<'checking' | 'logged-in' | 'logged-out' | 'expired'>('checking');
  const [authNickname, setAuthNickname] = useState('');
  const qrPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [morningAlarm, setMorningAlarm] = useState<MoodioAlarm | null>(null);
  const [voiceConversationActive, setVoiceConversationActive] = useState(false);
  const handledAgentEventsRef = useRef<Set<string>>(new Set());
  const agentEventHandlerRef = useRef<(event: MoodioAgentEvent) => void>(() => {});
  const audioPrimedRef = useRef(false);
  const mainAudioPrimingRef = useRef(false);
  const playbackRequestIdRef = useRef(0);
  const voiceInputStartRef = useRef<() => void>(() => {});
  const voiceInputStopRef = useRef<() => void>(() => {});
  const voiceConversationActiveRef = useRef(false);
  const beginVoiceConversationRef = useRef<() => void>(() => {});
  const pendingNetEaseSyncRef = useRef<Map<number, boolean>>(new Map());
  const syncingNetEaseRef = useRef(false);

  // MD taste profile
  const [tasteProfile, setTasteProfile] = useState<MusicTasteProfile | null>(null);
  const [showTaste, setShowTaste] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const isRadioMode = true; // 电台模式始终开启
  const isRefilling = useRef(false); // 防止重复续播
  const radioRefillRef = useRef<(options?: { playWhenAppended?: boolean }) => void>(() => {}); // 电台续播函数引用

  const applyLoggedInUser = useCallback((userId: number, nickname = '') => {
    resetPlayerToStoppedDisplay();
    setCurrentUserId(userId);
    setAuthStatus('logged-in');
    setAuthNickname(nickname);
    void getUserPlaylists(userId).catch(() => {});
  }, [resetPlayerToStoppedDisplay]);

  const syncPendingNetEaseFavorites = useCallback(async (uid: number) => {
    if (syncingNetEaseRef.current) return;
    syncingNetEaseRef.current = true;

    try {
      const pending = pendingNetEaseSyncRef.current;
      for (const item of playlistRef.current) {
        if (item.liked && !pending.has(item.song.id)) {
          pending.set(item.song.id, true);
        }
      }

      for (const [songId, liked] of [...pending.entries()]) {
        try {
          await syncMoodioPlaylistTrack(songId, uid, liked);
          pending.delete(songId);
        } catch (err) {
          console.warn('[NetEase] Failed to sync queued MooDio playlist track:', err);
        }
      }
    } finally {
      syncingNetEaseRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!currentUserId) return;
    void syncPendingNetEaseFavorites(currentUserId);
  }, [currentUserId, syncPendingNetEaseFavorites]);

  const resolveCurrentUserId = useCallback(async (): Promise<number | null> => {
    if (currentUserId) return currentUserId;

    try {
      const accountData = await getUserAccount();
      if (accountData.code === 200 && accountData.profile) {
        applyLoggedInUser(accountData.profile.userId, accountData.profile.nickname || '');
        return accountData.profile.userId;
      }
    } catch (err) {
      console.warn('[NetEase] Failed to resolve logged-in account:', err);
    }

    try {
      const status = await getAuthStatus();
      console.log('[NetEase] Auth status:', status);
      if (status.loggedIn && status.userId) {
        applyLoggedInUser(status.userId, status.nickname || '');
        return status.userId;
      }
    } catch (err) {
      console.warn('[NetEase] Failed to read auth status:', err);
    }

    return null;
  }, [applyLoggedInUser, currentUserId]);

  /* ── Playlist helpers ── */
  const toggleLike = useCallback((index: number) => {
    const item = playlist[index];
    if (!item) return;

    const willLike = !item.liked;
    if (willLike) {
      recordTrackFeedback(item.song, 'liked');
    } else {
      removeTrackFeedback(item.song, 'liked');
    }

    setPlaylist(prev => prev.map((item, i) =>
      i === index ? { ...item, liked: !item.liked } : item
    ));

    pendingNetEaseSyncRef.current.set(item.song.id, willLike);

    void (async () => {
      const uid = await resolveCurrentUserId();
      if (!uid) {
        addMDMessage('已先在 MooDio 收藏；但现在没读到网易云登录态，点左上 MooDio 重新扫码后会补同步。');
        return;
      }

      try {
        await syncMoodioPlaylistTrack(item.song.id, uid, willLike);
        pendingNetEaseSyncRef.current.delete(item.song.id);
      } catch (err) {
        console.warn('[NetEase] Failed to sync MooDio playlist:', err);
        addMDMessage(willLike
          ? '已在 MooDio 收藏，但同步到网易云「你的MooDio」歌单失败，可能需要重新登录。'
          : '已在 MooDio 取消收藏，但同步移出网易云「你的MooDio」歌单失败，可能需要重新登录。');
      }
    })();
  }, [playlist, resolveCurrentUserId]);

  const clearUnliked = useCallback(() => {
    const kept = playlist.filter(item => item.liked);
    const removed = playlist.filter(item => !item.liked);

    recordTrackFeedbackBatch(removed.map(item => item.song), 'disliked');
    recordTrackFeedbackBatch(kept.map(item => item.song), 'liked');

    const currentId = currentSong?.id;
    let newIdx = -1;
    if (currentId) {
      newIdx = kept.findIndex(item => item.song.id === currentId);
    }
    setPlaylist(kept);
    setPlaylistIndex(newIdx);
    if (kept.length === 0) {
      console.log('Playlist cleared');
    } else {
      console.log(`Playlist cleaned, kept ${kept.length} liked songs`);
    }
  }, [playlist, currentSong]);


  /** Handle song selection from chat — add to playlist and play */
  function handleSongSelect(song: SearchSong) {
    // Check if song is already in playlist
    const existingIdx = playlist.findIndex(item => item.song.id === song.id);
    if (existingIdx >= 0) {
      // Already in playlist — just jump to it
      setPlaylistIndex(existingIdx);
      playSong(song);
    } else {
      // Add to playlist right after current song, then play
      const insertIdx = playlistIndex >= 0 ? playlistIndex + 1 : playlist.length;
      const newItem: PlaylistItem = { song, liked: false };
      setPlaylist(prev => {
        const updated = [...prev];
        updated.splice(insertIdx, 0, newItem);
        return updated;
      });
      setPlaylistIndex(insertIdx);
      playSong(song);
    }
  }

  function playFromPlaylist(index: number) {
    if (index < 0 || index >= playlist.length) return;
    setPlaylistIndex(index);
    playSong(playlist[index].song);
  }
  function addMDMessage(text: string, songChoices?: SearchSong[]) {
    const t = new Date();
    setChatMessages(prev => [
      ...prev,
      { id: nextMessageId(), sender: 'md' as const, text, time: `${pad2(t.getHours())}:${pad2(t.getMinutes())}`, songChoices }
    ]);
  }

  const refreshMoodioAlarms = useCallback(async () => {
    const payload = await getMoodioAlarms();
    setMorningAlarm(payload.alarms.find((alarm) => alarm.id === 'morning') ?? null);
  }, []);

  const handleConversationAlarmCommand = useCallback(async (text: string): Promise<boolean> => {
    const command = parseAlarmCommand(text);
    if (!command) return false;

    if (command.action === 'needs_time') {
      addMDMessage('可以，几点？比如“晚上 9 点叫我”或“半小时后提醒我”。');
      return true;
    }

    try {
      if (command.action === 'disable') {
        if (!morningAlarm) {
          addMDMessage('当前没读到已存在的 MooDio 闹铃。');
          return true;
        }
        const alarmId = morningAlarm.id;
        const payload = await setMoodioAlarmEnabled(alarmId, false);
        const nextAlarm = payload.alarms.find((alarm) => alarm.id === alarmId) ?? null;
        setMorningAlarm(nextAlarm);
        addMDMessage('MooDio 闹铃已关。');
        return true;
      }

      const nextBase: MoodioAlarm = morningAlarm ?? {
        id: 'morning',
        enabled: false,
        time: command.time,
        routine: 'alarm',
        days: DEFAULT_ALARM_DAYS,
      };
      const payload = await saveMoodioAlarm({
        ...nextBase,
        enabled: true,
        time: command.time,
        routine: nextBase.routine || 'alarm',
        days: nextBase.days?.length ? nextBase.days : DEFAULT_ALARM_DAYS,
      });
      const nextAlarm = payload.alarms.find((alarm) => alarm.id === nextBase.id) ?? null;
      setMorningAlarm(nextAlarm);
      addMDMessage(`好，MooDio 闹铃设到 ${command.time}。到点我会按当时的时间给你放歌。`);
      return true;
    } catch (err) {
      console.warn('[Agent] Failed to update alarm from conversation:', err);
      addMDMessage('闹铃没设成，agent 可能没连上。');
      return true;
    }
  }, [morningAlarm]);

  async function primeMainAudioPlayback(): Promise<void> {
    const audio = audioRef.current;
    if (!audio.paused && audio.src) return;

    const previousSrc = audio.currentSrc || audio.src;
    const previousTime = audio.currentTime;
    const previousMuted = audio.muted;
    const previousVolume = audio.volume;

    mainAudioPrimingRef.current = true;
    audio.muted = true;
    audio.volume = 0;
    audio.src = SILENT_AUDIO_DATA_URL;
    audio.currentTime = 0;

    try {
      await audio.play();
      audio.pause();
      audio.currentTime = 0;
    } finally {
      audio.muted = previousMuted;
      audio.volume = previousVolume;
      if (previousSrc) {
        audio.src = previousSrc;
        audio.load();
        try {
          audio.currentTime = Number.isFinite(previousTime) ? previousTime : 0;
        } catch {
          // Some streams do not allow seeking until metadata is loaded.
        }
      } else {
        audio.removeAttribute('src');
        audio.load();
      }
      mainAudioPrimingRef.current = false;
      setIsPlaying(false);
    }
  }

  async function primeMoodioAudio(): Promise<void> {
    if (audioPrimedRef.current) return;

    await Promise.all([
      primeMainAudioPlayback(),
      primeSpeechPlayback(),
    ]);
    audioPrimedRef.current = true;
    console.log('[Audio] Playback primed for alarm routines');
  }

  useEffect(() => {
    const primeFromInteraction = () => {
      void primeMoodioAudio().catch((err) => {
        console.warn('[Audio] Failed to prime playback:', err);
      });
    };

    document.addEventListener('pointerdown', primeFromInteraction, { capture: true, once: true });
    document.addEventListener('keydown', primeFromInteraction, { capture: true, once: true });
    document.addEventListener('touchstart', primeFromInteraction, { capture: true, once: true });

    return () => {
      document.removeEventListener('pointerdown', primeFromInteraction, { capture: true });
      document.removeEventListener('keydown', primeFromInteraction, { capture: true });
      document.removeEventListener('touchstart', primeFromInteraction, { capture: true });
    };
  }, []);

  /* ── Auto-login on mount ── */
  useEffect(() => {
    const controller = new AbortController();
    getUserAccount(controller.signal)
      .then(data => {
        if (data.code === 200 && data.profile) {
          applyLoggedInUser(data.profile.userId, data.profile.nickname || '');
          // Auto-analyze taste on login
          handleAnalyzeTaste(data.profile.userId);
        } else {
          setCurrentUserId(null);
          setAuthNickname('');
          setAuthStatus('logged-out');
          triggerQRLogin();
        }
      })
      .catch(err => {
        if (err instanceof DOMException && err.name === 'AbortError') return; // StrictMode unmount — ignore
        setCurrentUserId(null);
        setAuthNickname('');
        setAuthStatus('logged-out');
        triggerQRLogin();
      });
    return () => controller.abort(); // Cleanup: cancel in-flight requests on unmount
  }, [applyLoggedInUser]);

  /* ── Start QR login flow ── */
  const triggerQRLogin = useCallback(async () => {
    setShowQRLogin(true);
    setQrStatus('loading');
    setQrImg('');
    try {
      const key = await getQRKey();
      const img = await createQRCode(key);
      setQrImg(img);
      setQrStatus('waiting');

      if (qrPollRef.current) clearInterval(qrPollRef.current);
      qrPollRef.current = setInterval(async () => {
        try {
          const result = await checkQRStatus(key);
          if (result.code === 800) {
            setQrStatus('expired');
            if (qrPollRef.current) clearInterval(qrPollRef.current);
          } else if (result.code === 802) {
            setQrStatus('scanned');
          } else if (result.code === 803) {
            setQrStatus('success');
            if (qrPollRef.current) clearInterval(qrPollRef.current);
            window.setTimeout(() => setShowQRLogin(false), 800);
            for (let attempt = 0; attempt < 3; attempt += 1) {
              if (attempt > 0) await delay(700);
              try {
                const accountData = await getUserAccount();
                if (accountData.code === 200 && accountData.profile) {
                  applyLoggedInUser(accountData.profile.userId, accountData.profile.nickname || '');
                  handleAnalyzeTaste(accountData.profile.userId);
                  break;
                }
              } catch (err) {
                if (attempt === 2) {
                  console.warn('[NetEase] Login succeeded but account refresh failed:', err);
                }
              }
              try {
                const status = await getAuthStatus();
                console.log('[NetEase] Auth status after QR login:', status);
                if (status.loggedIn && status.userId) {
                  applyLoggedInUser(status.userId, status.nickname || '');
                  break;
                }
              } catch (err) {
                if (attempt === 2) {
                  console.warn('[NetEase] Login succeeded but auth status failed:', err);
                }
              }
            }
          }
        } catch { /* ignore poll errors */ }
      }, 3000);
    } catch {
      setQrStatus('expired');
    }
  }, [applyLoggedInUser]);

  /* ── Cleanup polling on unmount ── */
  useEffect(() => {
    return () => {
      if (qrPollRef.current) clearInterval(qrPollRef.current);
    };
  }, []);

  useEffect(() => {
    const subscription = subscribeToMoodioAgent(
      (event) => agentEventHandlerRef.current(event),
      (connected) => {
        if (connected) {
          void refreshMoodioAlarms().catch((err) => {
            console.warn('[Agent] Failed to load alarms:', err);
          });
        }
        console.log(`[Agent] ${connected ? 'connected' : 'disconnected'}`);
      },
    );

    return () => subscription.close();
  }, [refreshMoodioAlarms]);

  /* ── Analyze taste ── */
  const handleAnalyzeTaste = useCallback(async (uid: number) => {
    setIsAnalyzing(true);
    try {
      const profile = await analyzeMusicTaste(uid);
      setTasteProfile(profile);
      // Taste analysis completes silently — no chat message
    } catch (err) {
      console.error(err);
      // Taste analysis fails silently — no chat message
    } finally {
      setIsAnalyzing(false);
    }
  }, []);

  useEffect(() => {
    if (!isListening || !recognitionRef.current) return;

    const intervalId = window.setInterval(() => {
      if (!ttsIsSpeaking() || !recognitionRef.current) return;
      recognitionRef.current.stop();
      setIsListening(false);
    }, 150);

    return () => window.clearInterval(intervalId);
  }, [isListening]);

  useEffect(() => {
    voiceConversationActiveRef.current = voiceConversationActive;
  }, [voiceConversationActive]);

  /* ── Load & play song ── */
  const playSong = useCallback(async (song: SearchSong, options: PlaybackOptions = {}) => {
    const requestId = playbackRequestIdRef.current + 1;
    playbackRequestIdRef.current = requestId;
    const isCurrentPlaybackRequest = () => playbackRequestIdRef.current === requestId;
    const {
      stopSpeech = true,
      waitForSpeech = false,
      duckDuringSpeech = false,
    } = options;

    if (stopSpeech) {
      ttsStop();
    }
    if (waitForSpeech) {
      await waitForTTSFinish(30000);
    }
    if (!isCurrentPlaybackRequest()) return;

    setIsLoading(true);
    const playableSong = await enrichSongMetadata(song);
    if (!isCurrentPlaybackRequest()) return;
    setCurrentSong(playableSong);
    setPlaylist(prev => prev.map((item) =>
      item.song.id === playableSong.id ? { ...item, song: playableSong } : item
    ));
    setLyrics([]);
    setCurrentLyricIdx(-1);

    try {
      const [url, lyricLines] = await Promise.all([
        getSongUrl(playableSong.id),
        getLyric(playableSong.id).catch((err) => {
          console.warn('[Lyrics] Failed to load lyrics:', playableSong.name, err);
          return [] as LyricLine[];
        }),
      ]);
      if (!isCurrentPlaybackRequest()) return;

      if (!url) {
        console.warn('Song unavailable:', playableSong.name);
        addMDMessage(`"${playableSong.name}" 暂时无法播放，可能需要 VIP 或已下架`);
        setIsLoading(false);
        return;
      }

      const audio = audioRef.current;
      audio.src = url;
      audio.currentTime = 0;
      setLyrics(lyricLines);
      if (duckDuringSpeech && ttsIsSpeaking()) {
        duckMainAudioForSpeech();
      }
      await audio.play();
      if (!isCurrentPlaybackRequest()) return;
      recordPlayback(playableSong);
    } catch (err) {
      if (!isCurrentPlaybackRequest()) return;
      if (err instanceof DOMException && err.name === 'AbortError') {
        console.warn('[Audio] Playback request was interrupted:', playableSong.name, err);
        return;
      }
      console.error('playSong error:', err);
      // Common causes: expired URL (20min TTL), autoplay blocked, or network error
      // Try refreshing the URL once before giving up
      try {
        const freshUrl = await getSongUrl(playableSong.id);
        if (!isCurrentPlaybackRequest()) return;
        if (freshUrl) {
          const audio = audioRef.current;
          audio.src = freshUrl;
          audio.currentTime = 0;
          if (duckDuringSpeech && ttsIsSpeaking()) {
            duckMainAudioForSpeech();
          }
          await audio.play();
          if (!isCurrentPlaybackRequest()) return;
          recordPlayback(playableSong);
          return;
        }
      } catch (retryErr) {
        if (!isCurrentPlaybackRequest()) return;
        if (retryErr instanceof DOMException && retryErr.name === 'AbortError') {
          console.warn('[Audio] Retry playback request was interrupted:', playableSong.name, retryErr);
          return;
        }
        // Refresh also failed
      }
      addMDMessage(`"${playableSong.name}" 播放出错，换一首试试？`);
    } finally {
      if (isCurrentPlaybackRequest()) {
        setIsLoading(false);
      }
    }
  }, []);

  /* ── Audio event listeners ── */
  useEffect(() => {
    const audio = audioRef.current;

    const onTimeUpdate = () => {
      setCurrentTime(audio.currentTime);
      setCurrentLyricIdx(findCurrentLyricIndex(lyrics, audio.currentTime));
    };
    const onDurationChange = () => setDuration(audio.duration || 0);
    const onPlay = () => {
      if (mainAudioPrimingRef.current || audio.currentSrc === SILENT_AUDIO_DATA_URL || audio.src === SILENT_AUDIO_DATA_URL) {
        return;
      }
      setIsPlaying(true);
    };
    const onPause = () => {
      if (mainAudioPrimingRef.current || audio.currentSrc === SILENT_AUDIO_DATA_URL || audio.src === SILENT_AUDIO_DATA_URL) {
        return;
      }
      setIsPlaying(false);
    };
    const onEnded = () => {
      // Auto-play next in playlist
      if (playlistIndex >= 0 && playlistIndex < playlist.length - 1) {
        const nextIdx = playlistIndex + 1;
        const nextSong = playlist[nextIdx].song;
        const prevSong = playlistIndex >= 0 ? playlist[playlistIndex].song : null;

        if (isRadioMode && prevSong) {
          // 电台模式：先播串词，再切歌
          playTransitionThenNext(prevSong, nextSong, nextIdx);
        } else {
          // 非电台模式：直接切歌
          setPlaylistIndex(nextIdx);
          playSong(nextSong);
        }

        // Smart Radio: if approaching end, append more songs in the background.
        if (isRadioMode && nextIdx >= playlist.length - 2 && !isRefilling.current) {
          radioRefillRef.current({ playWhenAppended: false });
        }
      } else if (isRadioMode && !isRefilling.current) {
        // End of playlist + radio mode on → refill and play the appended song.
        radioRefillRef.current({ playWhenAppended: true });
      } else {
        // End of playlist — stop and wait
        setIsPlaying(false);
        setCurrentTime(0);
      }
    };

    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('durationchange', onDurationChange);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnded);

    return () => {
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('durationchange', onDurationChange);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEnded);
    };
  }, [lyrics, playlist, playlistIndex, playSong, isRadioMode]);

  /* ── Auto-scroll chat ── */
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatMessages]);

  /* ── Play / Pause toggle ── */
  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio.src) return;
    audio.paused ? audio.play() : audio.pause();
  }, []);

  /* ── Seek ── */
  const handleSeek = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const audio = audioRef.current;
    if (!audio.src || !duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    audio.currentTime = ((e.clientX - rect.left) / rect.width) * duration;
  }, [duration]);

  /* ── Previous / Next (based on playlist) ── */
  const playPrev = useCallback(() => {
    if (playlist.length === 0 || playlistIndex < 0) return;
    const prevIdx = playlistIndex <= 0 ? playlist.length - 1 : playlistIndex - 1;
    setPlaylistIndex(prevIdx);
    playSong(playlist[prevIdx].song);
  }, [playlist, playlistIndex, playSong]);

  const playNext = useCallback(() => {
    if (playlist.length === 0 || playlistIndex < 0) return;
    // Wrap to first song when at the end
    const nextIdx = playlistIndex >= playlist.length - 1 ? 0 : playlistIndex + 1;
    setPlaylistIndex(nextIdx);
    playSong(playlist[nextIdx].song);
  }, [playlist, playlistIndex, playSong]);

  const handleLoginSwitch = useCallback(() => {
    triggerQRLogin();
  }, [triggerQRLogin]);

  const handleLogout = useCallback(() => {
    setCurrentUserId(null);
    setAuthNickname('');
    setAuthStatus('logged-out');
    clearCookie();
  }, []);

  const handleRelogin = useCallback(() => {
    setCurrentUserId(null);
    setAuthNickname('');
    setAuthStatus('checking');
    triggerQRLogin();
  }, [triggerQRLogin]);

  /* ── Chat: intelligent message handling ── */
  function handleSendMessage() {
    const trimmed = chatInput.trim();
    if (!trimmed) return;
    if (isListening || recognitionRef.current) {
      voiceConversationActiveRef.current = false;
      setVoiceConversationActive(false);
      voiceInputStopRef.current();
    }
    const t = new Date();
    setChatMessages(prev => [
      ...prev,
      { id: nextMessageId(), sender: 'user' as const, text: trimmed, time: `${pad2(t.getHours())}:${pad2(t.getMinutes())}` }
    ]);

    // All input goes to LLM — MD decides intent and outputs [SEARCH:] if needed
    handleLLMChat(trimmed);
    setChatInput('');
  }

  /** Handle LLM-based chat with streaming */
  async function handleLLMChat(userText: string) {
    const handledAlarm = await handleConversationAlarmCommand(userText);
    if (handledAlarm) return;

    // Create a placeholder MD message for streaming
    const streamMsgId = nextMessageId();
    const t = new Date();
    setChatMessages(prev => [
      ...prev,
      { id: streamMsgId, sender: 'md' as const, text: '', time: `${pad2(t.getHours())}:${pad2(t.getMinutes())}`, isStreaming: true },
    ]);

    // Build chat history for LLM (exclude the streaming placeholder)
    const history = chatMessages
      .filter(m => !m.isStreaming && m.text.trim().length > 0)
      .map(m => ({ sender: m.sender, text: m.text }));
    history.push({ sender: 'user', text: userText });

    const llmHistory = formatChatHistory(history);
    const currentSongName = currentSong
      ? `${currentSong.name} — ${currentSong.artists.map(a => a.name).join(', ')}`
      : null;

    let accumulatedText = '';
    let speechStream: SpeechStreamController | null = null;
    let spokenPrefix = '';

    const stripStreamingCommands = (text: string) => text
      .replace(/\[SEARCH:[^\]]*(?:\]|$)/gi, '')
      .replace(/\[CLEAR(?:\]|$)/gi, '')
      .replace(/\[SKIP(?:\]|$)/gi, '')
      .trim();

    const pickEarlySpeechChunk = (text: string): string | null => {
      const normalized = text.replace(/\s+/g, ' ').trim();
      if (!normalized) return null;

      const sentence = normalized.match(/^(.{8,}?[。！？!?；;])/);
      if (sentence?.[1]) return sentence[1].trim();

      if (normalized.length >= 36) {
        return normalized.slice(0, 36).replace(/[，,、：:\s]+$/g, '').trim();
      }

      return null;
    };

    const playlistInfo = playlist.length > 0 ? {
      total: playlist.length,
      currentIndex: playlistIndex,
      upcoming: playlist.slice(playlistIndex + 1, playlistIndex + 4).map(item => `${item.song.name} — ${item.song.artists.map(a => a.name).join(', ')}`),
      radioMode: isRadioMode,
    } : undefined;

    await streamChat(
      llmHistory,
      tasteProfile,
      currentSongName,
      {
        onToken: (token) => {
          accumulatedText += token;
          // Filter out command tags in real-time so user never sees them flash
          const displayText = accumulatedText
            .replace(/\[SEARCH:[^\]]*\]/g, '')
            .replace(/\[CLEAR\]/gi, '')
            .replace(/\[SKIP\]/gi, '')
            .trim();
          // Update the streaming message in place
          setChatMessages(prev => prev.map(m =>
            m.id === streamMsgId ? { ...m, text: displayText } : m
          ));

          if (!spokenPrefix) {
            const earlyChunk = pickEarlySpeechChunk(stripStreamingCommands(accumulatedText));
            if (earlyChunk) {
              speechStream = startSpeechStream();
              speechStream.enqueue(earlyChunk);
              spokenPrefix = earlyChunk;
            }
          }
        },
        onDone: (fullText) => {
          // Extract [SEARCH:], [CLEAR], [SKIP] commands
          const { cleanText, searches, hasClear, hasSkip } = extractSearchCommands(fullText);
          const localCommand = inferLocalMusicCommand(userText);
          const effectiveSearches = searches.length > 0 ? searches : (localCommand?.searches ?? []);
          const effectiveHasClear = hasClear || !!localCommand?.hasClear;
          const effectiveHasSkip = hasSkip || !!localCommand?.hasSkip;

          if (localCommand?.markCurrentDisliked && currentSong) {
            recordTrackFeedback(currentSong, 'disliked');
          }

          // If cleanText is empty (only commands with no chat text), remove the placeholder
          if (!cleanText) {
            setChatMessages(prev => prev.filter(m => m.id !== streamMsgId));
            speechStream?.cancel();
          } else {
            // Finalize the message
            setChatMessages(prev => prev.map(m =>
              m.id === streamMsgId ? { ...m, text: cleanText, isStreaming: false } : m
            ));
            // TTS: speak the first complete sentence while the rest is still streaming.
            if (!speechStream) {
              speechStream = startSpeechStream();
            }
            const finalText = cleanText.trim();
            const remainingText = spokenPrefix && finalText.startsWith(spokenPrefix)
              ? finalText.slice(spokenPrefix.length).trim()
              : (spokenPrefix ? '' : finalText);
            if (remainingText) {
              speechStream.enqueue(remainingText);
            }
            speechStream.finish();

            // Only auto-play if there are no [SEARCH:] commands
            // (handleSearchFromLLM will handle playing when searches are present)
            if (effectiveSearches.length === 0) {
              // After TTS finishes, if nothing is playing and playlist has songs, auto-play
              const checkAndAutoPlay = async () => {
                await waitForTTSFinish(30000);
                // If still not playing and we have a playlist, start it
                const audio = audioRef.current;
                if (audio.paused && playlist.length > 0) {
                  const idx = playlistIndex >= 0 ? playlistIndex : 0;
                  if (idx < playlist.length) {
                    console.log('[AutoPlay] TTS done, nothing playing — auto-starting playlist');
                    setPlaylistIndex(idx);
                    playSong(playlist[idx].song, {
                      stopSpeech: false,
                      waitForSpeech: true,
                    });
                  }
                }
              };
              checkAndAutoPlay();
            }
          }

          // Execute playlist commands
          if (effectiveHasClear) clearUnliked();
          if (effectiveSearches.length > 0) {
            // Start searching/loading immediately. If speech is still playing,
            // the music starts ducked and TTS restores volume when done.
            void handleSearchFromLLM(effectiveSearches, {
              waitForSpeech: false,
              duckDuringSpeech: true,
            }).then((startedPlayback) => {
              if (!startedPlayback && effectiveHasSkip) {
                playNext();
              }
            });
          } else if (effectiveHasSkip) {
            // Wait for TTS to finish before skipping
            (async () => {
              await waitForTTSFinish(30000);
              playNext();
            })();
          }
        },
        onError: (err) => {
          speechStream?.cancel();
          console.error('LLM error:', err);
          setChatMessages(prev => prev.map(m =>
            m.id === streamMsgId
              ? { ...m, text: '啊，脑子短路了，再说一次？😅', isStreaming: false }
              : m
          ));
        },
      },
      playlistInfo,
      getUserLocalTimeContext(),
    );
  }

  /** DJ Transition: 播报串词后播放下一首 */
  async function playTransitionThenNext(
    prevSong: SearchSong,
    nextSong: SearchSong,
    nextIdx: number,
  ) {
    const prevInfo = {
      name: prevSong.name,
      artist: prevSong.artists.map(a => a.name).join(', '),
    };
    const nextInfo = {
      name: nextSong.name,
      artist: nextSong.artists.map(a => a.name).join(', '),
    };

    try {
      // 生成串词（LLM 或 fallback 模板）
      const transitionText = await generateTransition(prevInfo, nextInfo, tasteProfile);

      // 在聊天区显示串词
      const msgId = nextMessageId();
      const now = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
      setChatMessages(prev => [...prev, {
        id: msgId,
        sender: 'md' as const,
        text: `🎵 ${transitionText}`,
        time: now,
        isStreaming: false,
      }]);

      // TTS 播报串词，同时预取并低音量启动下一首。
      void ttsSpeak(transitionText).catch(err => {
        console.warn('[DJ Transition] TTS failed:', err);
      });
      setPlaylistIndex(nextIdx);
      void playSong(nextSong, {
        stopSpeech: false,
        waitForSpeech: false,
        duckDuringSpeech: true,
      });
    } catch (err) {
      console.error('[DJ Transition] Error, playing next directly:', err);
      // 出错直接切歌
      setPlaylistIndex(nextIdx);
      playSong(nextSong);
    }
  }

  /** 等待 TTS 播报结束 */
  function waitForTTSFinish(maxWaitMs: number): Promise<void> {
    return new Promise((resolve) => {
      const start = Date.now();
      const check = () => {
        if (!ttsIsSpeaking() || Date.now() - start > maxWaitMs) {
          resolve();
        } else {
          setTimeout(check, 200);
        }
      };
      check();
    });
  }

  /** Smart Radio: auto-refill playlist when running low */
  async function handleRadioRefill(options: { playWhenAppended?: boolean } = {}) {
    if (isRefilling.current) return;
    isRefilling.current = true;
    const { playWhenAppended = false } = options;

    try {
      const playedIds = new Set(playlist.map(p => p.song.id));
      // Collect recent song IDs (last 10 played) for simi-song strategy
      const recentSongIds = playlist.slice(-10).map(p => p.song.id);
      const result = await refillQueue(3, playedIds, tasteProfile, recentSongIds);

      const uniqueSongs = filterUniqueSongs(result.songs, playlist);

      if (uniqueSongs.length > 0) {
        const newItems = uniqueSongs.map(s => ({ song: s, liked: false }));
        // Append to playlist. Do not interrupt the next queued song when this is
        // only a background refill near the end of the queue.
        setPlaylist(prev => [...prev, ...newItems]);
        if (playWhenAppended) {
          const firstNewIdx = playlist.length;
          const prevSong = playlistIndex >= 0 ? playlist[playlistIndex].song : null;
          if (prevSong) {
            playTransitionThenNext(prevSong, uniqueSongs[0], firstNewIdx);
          } else {
            setPlaylistIndex(firstNewIdx);
            playSongWithFallback([...playlist, ...newItems], firstNewIdx);
          }
        }
        console.log('[Radio] Refilled with', uniqueSongs.length, 'songs, keyword:', result.keyword);
      } else {
        if (playWhenAppended) {
          // Nothing found at the real end of the queue — stop.
          setIsPlaying(false);
          setCurrentTime(0);
        }
      }
    } catch (err) {
      console.error('[Radio] Refill failed:', err);
      if (playWhenAppended) {
        setIsPlaying(false);
        setCurrentTime(0);
      }
    } finally {
      isRefilling.current = false;
    }
  }

  // Keep ref in sync so onEnded can call the latest version
  radioRefillRef.current = handleRadioRefill;

  /** Handle search triggered by LLM's [SEARCH:xxx] commands */
  async function handleSearchFromLLM(queries: string[], playbackOptions: SearchPlaybackOptions = {}): Promise<boolean> {
    if (queries.length === 0) return false;

    const allFound: SearchSong[] = [];
    const searchPlans = expandSearchPlans(queries);
    const { randomizeResults = false, ...playbackOnlyOptions } = playbackOptions;

    for (const plan of searchPlans) {
      try {
        const songs = (await searchSongs(plan.query, 15)).filter(song => !isCompilationLikeSong(song));
        const picked = randomizeResults
          ? pickRandomSongForSearchPlan(songs, plan)
          : pickSongForSearchPlan(songs, plan);
        if (picked) {
          allFound.push(picked);
        } else if (plan.mode === 'song') {
          // If "歌手名 歌名" search found nothing, try just the song name
          const parts = plan.query.trim().split(/\s+/);
          if (parts.length >= 2) {
            const songNameOnly = parts.slice(1).join(' ');
            const retrySongs = (await searchSongs(songNameOnly, 5)).filter(song => !isCompilationLikeSong(song));
            const retryPicked = pickSongForSearchPlan(retrySongs, plan);
            if (retryPicked) allFound.push(retryPicked);
          }
        }
      } catch (err) {
        console.error('Search failed for query:', plan.query, err);
      }
    }

    if (allFound.length === 0) {
      console.warn('No songs found for queries:', searchPlans.map(plan => plan.query));
      return false;
    }

    // Add songs to playlist — insert after current position, not append to end
    const uniqueSongs = filterUniqueSongs(allFound, playlist);
    if (uniqueSongs.length === 0) {
      console.warn('No new songs left after removing duplicates for queries:', queries);
      return false;
    }

    const newItems: PlaylistItem[] = uniqueSongs.map(song => ({ song, liked: false }));
    const insertStart = playlistIndex >= 0 ? playlistIndex + 1 : playlist.length;

    // Build the new list BEFORE setState (use current state + new items)
    // so playSongWithFallback gets the correct list immediately
    const newList = [...playlist];
    newList.splice(insertStart, 0, ...newItems);

    setPlaylist(newList);
    setPlaylistIndex(insertStart);
    playSongWithFallback(newList, insertStart, playbackOnlyOptions);

    console.log(`Added ${uniqueSongs.length} songs to playlist`);
    return true;
  }

  agentEventHandlerRef.current = (event: MoodioAgentEvent) => {
    const eventKey = `${event.type}:${event.id || event.createdAt}`;
    if (handledAgentEventsRef.current.has(eventKey)) return;
    handledAgentEventsRef.current.add(eventKey);

    if (event.type === 'alarm_updated') {
      const payload = event.payload as Partial<AlarmUpdatedPayload>;
      const updatedMorningAlarm = payload.alarms?.find((alarm) => alarm.id === 'morning')
        ?? (payload.alarm?.id === 'morning' ? payload.alarm : null);
      if (updatedMorningAlarm) {
        setMorningAlarm(updatedMorningAlarm);
      }
      return;
    }

    if (event.type === 'alarm_fired') {
      const payload = event.payload as Partial<AlarmFiredPayload>;
      const alarmDate = getAgentEventDate(payload.time);
      const text = pickAlarmGreeting(alarmDate);
      const alarmQueries = getAlarmSearchQueries(alarmDate);
      addMDMessage(text);
      if (!audioPrimedRef.current) {
        addMDMessage('浏览器还没放行自动播放；如果没响，点一下播放键，后面闹铃就顺了。');
        void primeMoodioAudio().catch((err) => {
          console.warn('[Agent] Alarm playback was not primed:', err);
        });
      }
      void handleSearchFromLLM(alarmQueries, {
        stopSpeech: false,
        waitForSpeech: false,
        duckDuringSpeech: true,
        randomizeResults: true,
      });
      window.setTimeout(() => {
        void ttsSpeak(text).catch((err) => {
          console.warn('[Agent] Failed to speak alarm greeting:', err);
        });
      }, 250);
      return;
    }

    if (event.type === 'wake_word') {
      const payload = event.payload as Partial<WakeWordPayload>;
      const transcript = payload.transcript || '在么在么';
      const text = '在呢，说。';
      addMDMessage(text);
      void (async () => {
        try {
          await ttsSpeak(text);
          await waitForTTSFinish(4000);
        } catch (err) {
          console.warn('[Agent] Failed to speak wake-word prompt:', err);
        } finally {
          beginVoiceConversationRef.current();
        }
      })();
      console.log('[Agent] Wake word transcript:', transcript);
    }
  };

  /** Play a song from playlist, auto-fallback to next on failure */
  async function playSongWithFallback(
    items: PlaylistItem[],
    startIndex: number,
    options: PlaybackOptions = {},
  ) {
    const requestId = playbackRequestIdRef.current + 1;
    playbackRequestIdRef.current = requestId;
    const isCurrentPlaybackRequest = () => playbackRequestIdRef.current === requestId;
    const {
      stopSpeech = false,
      waitForSpeech = true,
      duckDuringSpeech = false,
    } = options;

    if (stopSpeech) {
      ttsStop();
    }
    if (waitForSpeech) {
      await waitForTTSFinish(30000);
    }
    if (!isCurrentPlaybackRequest()) return;

    for (let i = startIndex; i < items.length; i++) {
      const song = await enrichSongMetadata(items[i].song);
      if (!isCurrentPlaybackRequest()) return;
      setIsLoading(true);
      setCurrentSong(song);
      setPlaylist(prev => prev.map((item) =>
        item.song.id === song.id ? { ...item, song } : item
      ));
      setLyrics([]);
      setCurrentLyricIdx(-1);

      try {
        const [url, lyricLines] = await Promise.all([
          getSongUrl(song.id),
          getLyric(song.id).catch((err) => {
            console.warn('[Lyrics] Failed to load lyrics:', song.name, err);
            return [] as LyricLine[];
          }),
        ]);
        if (!isCurrentPlaybackRequest()) return;

        if (!url) {
          if (i < items.length - 1) {
            console.warn('Song unavailable, skipping:', song.name);
            continue;
          } else {
            console.warn('All found songs unavailable');
            addMDMessage('搜到的歌都播不了 😢 可能需要 VIP，稍后再试吧');
            setIsLoading(false);
            return;
          }
        }

        const audio = audioRef.current;
        audio.src = url;
        audio.currentTime = 0;
        setLyrics(lyricLines);
        setPlaylistIndex(i);
        if (duckDuringSpeech && ttsIsSpeaking()) {
          duckMainAudioForSpeech();
        }
        await audio.play();
        if (!isCurrentPlaybackRequest()) return;
        recordPlayback(song);
        setIsLoading(false);
        return;
      } catch (err) {
        if (!isCurrentPlaybackRequest()) return;
        if (err instanceof DOMException && err.name === 'AbortError') {
          console.warn('[Audio] Playback request was interrupted:', song.name, err);
          return;
        }
        console.error('playSongWithFallback error:', err);
        // Try refreshing the URL once (may have expired — 20min TTL)
        try {
          const freshUrl = await getSongUrl(song.id);
          if (!isCurrentPlaybackRequest()) return;
          if (freshUrl) {
            const audio = audioRef.current;
            audio.src = freshUrl;
            audio.currentTime = 0;
            setPlaylistIndex(i);
            if (duckDuringSpeech && ttsIsSpeaking()) {
              duckMainAudioForSpeech();
            }
            await audio.play();
            if (!isCurrentPlaybackRequest()) return;
            recordPlayback(song);
            setIsLoading(false);
            return;
          }
        } catch (retryErr) {
          if (!isCurrentPlaybackRequest()) return;
          if (retryErr instanceof DOMException && retryErr.name === 'AbortError') {
            console.warn('[Audio] Retry playback request was interrupted:', song.name, retryErr);
            return;
          }
          // Refresh also failed, fall through to skip
        }
        if (i < items.length - 1) {
          addMDMessage(`"${song.name}" 播放出错，试试下一首...`);
          continue;
        } else {
          addMDMessage('播放都出错了 😢 稍后再试吧');
          setIsLoading(false);
          return;
        }
      }
    }
  }

  function handleChatKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') handleSendMessage();
  }

  const voiceInput = useVoiceInput({
    isListening,
    setIsListening,
    setChatInput,
    recognitionRef,
    onPhaseChange: setVoiceInputPhase,
    onUnsupported: () => {
      voiceConversationActiveRef.current = false;
      setVoiceConversationActive(false);
      const text = '你的浏览器不支持语音输入 😅';
      addMDMessage(text);
      void speakScene({
        scene: 'system.voice_input_unsupported',
        fallbackText: text,
      }).catch((err) => {
        console.warn('[VoiceScene] Failed to play unsupported-voice-input prompt:', err);
      });
    },
    onDenied: () => {
      voiceConversationActiveRef.current = false;
      setVoiceConversationActive(false);
      const text = '麦克风权限被拒绝了，去浏览器设置里开一下';
      addMDMessage(text);
      void speakScene({
        scene: 'system.microphone_denied',
        fallbackText: text,
      }).catch((err) => {
        console.warn('[VoiceScene] Failed to play microphone-denied prompt:', err);
      });
    },
    onTranscriptionError: (err) => {
      console.warn('[VoiceInput] Transcription failed:', err);
      voiceConversationActiveRef.current = false;
      setVoiceConversationActive(false);
      addMDMessage('语音转文字这边还没接稳，先打字也行。');
    },
  });
  voiceInputStartRef.current = voiceInput.start;
  voiceInputStopRef.current = voiceInput.stop;
  beginVoiceConversationRef.current = () => {
    voiceConversationActiveRef.current = true;
    setVoiceConversationActive(true);
    voiceInputStartRef.current();
  };

  const toggleVoiceInput = useCallback(() => {
    if ((isListening || voiceConversationActiveRef.current) && chatInput.trim()) {
      handleSendMessage();
      return;
    }

    if (voiceConversationActiveRef.current) {
      voiceConversationActiveRef.current = false;
      setVoiceConversationActive(false);
      if (isListening) voiceInput.stop();
      return;
    }

    if (voiceInputPhase === 'transcribing') return;
    voiceInput.toggle();
  }, [chatInput, isListening, voiceInput, voiceInputPhase]);

  useEffect(() => {
    const handleGlobalVoiceShortcut = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'm') return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      const target = event.target;
      if (target instanceof HTMLElement) {
        const tagName = target.tagName.toLowerCase();
        if (tagName === 'input' || tagName === 'textarea' || target.isContentEditable) return;
      }

      event.preventDefault();
      toggleVoiceInput();
    };

    window.addEventListener('keydown', handleGlobalVoiceShortcut);
    return () => window.removeEventListener('keydown', handleGlobalVoiceShortcut);
  }, [toggleVoiceInput]);

  /* ─── Render ─── */
  const shouldShowSongVisuals = isPlaying && duration > 0 && !appSpeechMetrics.speaking;
  const coverBackgroundUrl = shouldShowSongVisuals && currentSong?.album?.picUrl
    ? currentSong.album.picUrl
    : '/images/moodio-idle-logo.png';

  return (
    <div className="relative h-screen bg-black flex justify-center overflow-hidden">
      {coverBackgroundUrl ? (
        <div
          className="album-backdrop"
          style={{ backgroundImage: `url(${coverBackgroundUrl})` }}
        />
      ) : (
        <div className="absolute inset-0 dot-pattern" />
      )}
      <div className="album-backdrop-shade" />

      <div className="relative z-10 moodio-shell">

        <PlayerCardView
          isPlaying={isPlaying}
          authStatus={authStatus}
          authNickname={authNickname}
          authUserId={currentUserId}
          authPlaylistName={MOODIO_PLAYLIST_NAME}
          currentSong={currentSong}
          lyrics={lyrics}
          currentLyricIdx={currentLyricIdx}
          playlist={playlist}
          playlistIndex={playlistIndex}
          currentTime={currentTime}
          duration={duration}
          onLoginSwitch={handleLoginSwitch}
          onLogout={handleLogout}
          onRelogin={handleRelogin}
          onPlayPrev={playPrev}
          onTogglePlay={togglePlay}
          onPlayNext={playNext}
          onToggleLike={toggleLike}
          onClearUnliked={clearUnliked}
          onPlayFromPlaylist={playFromPlaylist}
          onSeek={handleSeek}
        />

        <ChatPanelView
          chatMessages={chatMessages}
          chatEndRef={chatEndRef}
          tasteProfile={tasteProfile}
          chatInput={chatInput}
          isListening={isListening}
          voiceConversationActive={voiceConversationActive}
          onSongSelect={handleSongSelect}
          onOpenTaste={() => setShowTaste(true)}
          onInputChange={setChatInput}
          onInputKeyDown={handleChatKeyDown}
          onToggleVoiceInput={toggleVoiceInput}
        />

        {/* ── QR login modal (only when cookie expired) ── */}
        <QRLoginModalView
          show={showQRLogin}
          qrImg={qrImg}
          qrStatus={qrStatus}
          onClose={() => setShowQRLogin(false)}
          onRefresh={triggerQRLogin}
        />

        <TasteProfileModalView
          show={showTaste}
          onClose={() => setShowTaste(false)}
          profile={tasteProfile}
          isLoading={isAnalyzing}
        />
      </div>
    </div>
  );
}
