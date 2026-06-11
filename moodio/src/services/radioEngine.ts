/**
 * MooDio Smart Radio Engine — Phase 2 (v2: 推荐驱动)
 * 智能编排引擎：基于网易云个性化推荐 API + 品味画像，自动续播歌单
 *
 * 策略优先级：
 * 1. 每日推荐 /recommend/songs（最精准，基于听歌历史）
 * 2. 相似歌曲 /simi/song（基于当前播放/最近播放）
 * 3. 相似歌手搜索 /simi/artist → searchSongs（扩展发现）
 * 4. 关键词搜索 fallback
 */

import {
  searchSongs,
  getRecommendSongs,
  getSimiSongs,
  getSimiArtists,
  type SearchSong,
  type SongDetail,
} from './netease';
import type { MusicTasteProfile } from './tasteAnalyzer';

/* ─── Types ─────────────────────────────────────────────── */

export interface RadioConfig {
  playedIds: Set<number>;
  tasteProfile: MusicTasteProfile | null;
  timeMood: TimeMood;
}

export type TimeMood = 'morning' | 'work' | 'afternoon' | 'evening' | 'night' | 'late_night';

export interface RadioResult {
  songs: SearchSong[];
  keyword: string;
}

interface PlaybackHistoryEntry {
  id: number;
  name: string;
  artists: string[];
  playedAt: number;
}

type TrackFeedbackSentiment = 'liked' | 'disliked';

interface TrackFeedbackEntry {
  id: number;
  name: string;
  artists: string[];
  sentiment: TrackFeedbackSentiment;
  updatedAt: number;
}

interface RecommendationFeedbackProfile {
  likedTrackKeys: Set<string>;
  dislikedTrackKeys: Set<string>;
  likedArtistWeights: Map<string, number>;
  dislikedArtistWeights: Map<string, number>;
  likedTitleTokenWeights: Map<string, number>;
  dislikedTitleTokenWeights: Map<string, number>;
  likedArtistsForSearch: string[];
}

interface RecommendationContext {
  playedIds: Set<number>;
  recentTrackKeys: Set<string>;
  recentTitleKeys: Set<string>;
  recentArtistKeys: Set<string>;
  knownTrackKeys: Set<string>;
  knownTitleKeys: Set<string>;
  knownArtistKeys: Set<string>;
  preferredArtists: Set<string>;
  preferredGenres: string[];
  preferredMoodTags: string[];
  preferredEraTags: string[];
  feedback: RecommendationFeedbackProfile;
}

const PLAYBACK_HISTORY_KEY = 'moodio_play_history';
const PLAYBACK_HISTORY_LIMIT = 240;
const RECENT_HISTORY_WINDOW = 120;
const TRACK_FEEDBACK_KEY = 'moodio_track_feedback';
const TRACK_FEEDBACK_LIMIT = 400;
const GENERIC_GENRES = new Set(['华语流行', '流行', '其他', '未知', '多元', '综合']);
const TITLE_TOKEN_STOPWORDS = new Set([
  'the', 'and', 'with', 'feat', 'ft', 'live', 'demo', 'remix', '伴奏', '纯音乐',
  '完整版', '现场版', '专辑版', '电台版', '片段', '翻唱',
]);
const COMPILATION_LIKE_RE = /(合集|串烧|联唱|连唱|集锦|精选合集|音乐合集|热歌合集|歌曲合集|歌单合集|车载合集|车载串烧|大串烧|连续播放|无缝串烧|non[-\s]?stop|mega\s?mix|continuous\s?mix|full\s?album|album\s?mix|mix\s?compilation|remix\s?compilation|dj\s?mix)/i;

/** 将 SongDetail 转换为 SearchSong 格式 */
function detailToSearchSong(detail: SongDetail): SearchSong {
  return {
    id: detail.id,
    name: detail.name,
    artists: (detail.ar ?? []).map(a => ({ id: a.id, name: a.name })),
    album: { id: detail.al?.id ?? 0, name: detail.al?.name ?? '', picUrl: detail.al?.picUrl },
    duration: detail.dt ?? 0,
  };
}

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9]+/gi, '')
    .trim();
}

function buildTrackKey(name: string, artists: string[]): string {
  const normalizedArtists = artists
    .map(normalizeText)
    .filter(Boolean)
    .sort()
    .join('|');
  return `${normalizeText(name)}::${normalizedArtists}`;
}

export function isCompilationLikeSong(song: SearchSong): boolean {
  const rawText = [
    song.name,
    song.album?.name ?? '',
  ].join(' ');
  const normalizedText = normalizeText(rawText);

  return COMPILATION_LIKE_RE.test(rawText) || COMPILATION_LIKE_RE.test(normalizedText);
}

function songToFeedbackEntry(song: SearchSong, sentiment: TrackFeedbackSentiment): TrackFeedbackEntry {
  return {
    id: song.id,
    name: song.name,
    artists: (song.artists ?? []).map(a => a.name).filter(Boolean),
    sentiment,
    updatedAt: Date.now(),
  };
}

function isValidFeedbackEntry(item: unknown): item is TrackFeedbackEntry {
  if (!item || typeof item !== 'object') return false;
  const candidate = item as TrackFeedbackEntry;
  return (
    typeof candidate.id === 'number' &&
    typeof candidate.name === 'string' &&
    Array.isArray(candidate.artists) &&
    (candidate.sentiment === 'liked' || candidate.sentiment === 'disliked') &&
    typeof candidate.updatedAt === 'number'
  );
}

function loadTrackFeedback(): TrackFeedbackEntry[] {
  if (typeof window === 'undefined') return [];

  try {
    const raw = window.localStorage.getItem(TRACK_FEEDBACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    return parsed
      .filter(isValidFeedbackEntry)
      .map(item => ({
        id: item.id,
        name: item.name,
        artists: item.artists.filter((artist: unknown) => typeof artist === 'string'),
        sentiment: item.sentiment,
        updatedAt: item.updatedAt,
      }));
  } catch {
    return [];
  }
}

function saveTrackFeedback(entries: TrackFeedbackEntry[]): void {
  if (typeof window === 'undefined') return;

  try {
    const byTrack = new Map<string, TrackFeedbackEntry>();
    for (const entry of entries) {
      byTrack.set(buildTrackKey(entry.name, entry.artists), entry);
    }

    const compacted = [...byTrack.values()]
      .sort((a, b) => a.updatedAt - b.updatedAt)
      .slice(-TRACK_FEEDBACK_LIMIT);

    window.localStorage.setItem(TRACK_FEEDBACK_KEY, JSON.stringify(compacted));
  } catch {
    // Feedback is advisory; ignore storage failures.
  }
}

export function recordTrackFeedback(song: SearchSong, sentiment: TrackFeedbackSentiment): void {
  const entry = songToFeedbackEntry(song, sentiment);
  const trackKey = buildTrackKey(entry.name, entry.artists);
  const current = loadTrackFeedback().filter(item => buildTrackKey(item.name, item.artists) !== trackKey);

  saveTrackFeedback([...current, entry]);
}

export function removeTrackFeedback(song: SearchSong, sentiment?: TrackFeedbackSentiment): void {
  const target = songToFeedbackEntry(song, 'liked');
  const trackKey = buildTrackKey(target.name, target.artists);
  const current = loadTrackFeedback().filter(item => {
    if (buildTrackKey(item.name, item.artists) !== trackKey) return true;
    return sentiment ? item.sentiment !== sentiment : false;
  });

  saveTrackFeedback(current);
}

export function recordTrackFeedbackBatch(songs: SearchSong[], sentiment: TrackFeedbackSentiment): void {
  if (songs.length === 0) return;

  const current = loadTrackFeedback();
  const byTrack = new Map<string, TrackFeedbackEntry>();

  for (const item of current) {
    byTrack.set(buildTrackKey(item.name, item.artists), item);
  }

  for (const song of songs) {
    const entry = songToFeedbackEntry(song, sentiment);
    byTrack.set(buildTrackKey(entry.name, entry.artists), entry);
  }

  saveTrackFeedback([...byTrack.values()]);
}

function tokenizeTitle(title: string): string[] {
  const normalized = normalizeText(title);
  if (!normalized) return [];

  const tokens = new Set<string>();
  const asciiParts = title
    .toLowerCase()
    .match(/[a-z0-9]{3,}/g) ?? [];

  for (const part of asciiParts) {
    if (!TITLE_TOKEN_STOPWORDS.has(part)) tokens.add(part);
  }

  const chineseParts = title.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
  for (const part of chineseParts) {
    const clean = normalizeText(part);
    if (clean.length >= 2 && !TITLE_TOKEN_STOPWORDS.has(clean)) tokens.add(clean);
  }

  return [...tokens].slice(0, 5);
}

function incrementWeight(weights: Map<string, number>, key: string, delta: number): void {
  if (!key) return;
  weights.set(key, (weights.get(key) ?? 0) + delta);
}

function buildFeedbackProfile(): RecommendationFeedbackProfile {
  const entries = loadTrackFeedback();
  const likedTrackKeys = new Set<string>();
  const dislikedTrackKeys = new Set<string>();
  const likedArtistWeights = new Map<string, number>();
  const dislikedArtistWeights = new Map<string, number>();
  const likedTitleTokenWeights = new Map<string, number>();
  const dislikedTitleTokenWeights = new Map<string, number>();
  const likedArtistDisplay = new Map<string, { name: string; weight: number }>();

  for (const entry of entries) {
    const trackKey = buildTrackKey(entry.name, entry.artists);
    const targetTrackSet = entry.sentiment === 'liked' ? likedTrackKeys : dislikedTrackKeys;
    const oppositeTrackSet = entry.sentiment === 'liked' ? dislikedTrackKeys : likedTrackKeys;
    targetTrackSet.add(trackKey);
    oppositeTrackSet.delete(trackKey);

    const artistWeights = entry.sentiment === 'liked' ? likedArtistWeights : dislikedArtistWeights;
    const titleWeights = entry.sentiment === 'liked' ? likedTitleTokenWeights : dislikedTitleTokenWeights;

    for (const artist of entry.artists) {
      const artistKey = normalizeText(artist);
      incrementWeight(artistWeights, artistKey, 1);
      if (entry.sentiment === 'liked') {
        const display = likedArtistDisplay.get(artistKey);
        likedArtistDisplay.set(artistKey, {
          name: display?.name ?? artist,
          weight: (display?.weight ?? 0) + 1,
        });
      }
    }

    for (const token of tokenizeTitle(entry.name)) {
      incrementWeight(titleWeights, normalizeText(token), 1);
    }
  }

  return {
    likedTrackKeys,
    dislikedTrackKeys,
    likedArtistWeights,
    dislikedArtistWeights,
    likedTitleTokenWeights,
    dislikedTitleTokenWeights,
    likedArtistsForSearch: [...likedArtistDisplay.values()]
      .sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name))
      .map(item => item.name)
      .slice(0, 4),
  };
}

function loadPlaybackHistory(): PlaybackHistoryEntry[] {
  if (typeof window === 'undefined') return [];

  try {
    const raw = window.localStorage.getItem(PLAYBACK_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    return parsed
      .filter(item =>
        item &&
        typeof item.id === 'number' &&
        typeof item.name === 'string' &&
        Array.isArray(item.artists) &&
        typeof item.playedAt === 'number'
      )
      .map(item => ({
        id: item.id,
        name: item.name,
        artists: item.artists.filter((artist: unknown) => typeof artist === 'string'),
        playedAt: item.playedAt,
      }));
  } catch {
    return [];
  }
}

export function recordPlayback(song: SearchSong): void {
  if (typeof window === 'undefined') return;

  try {
    const history = loadPlaybackHistory();
    const entry: PlaybackHistoryEntry = {
      id: song.id,
      name: song.name,
      artists: (song.artists ?? []).map(a => a.name).filter(Boolean),
      playedAt: Date.now(),
    };

    const last = history[history.length - 1];
    if (last && last.id === entry.id && buildTrackKey(last.name, last.artists) === buildTrackKey(entry.name, entry.artists) && entry.playedAt - last.playedAt < 5 * 60 * 1000) {
      return;
    }

    const nextHistory = [...history, entry].slice(-PLAYBACK_HISTORY_LIMIT);
    window.localStorage.setItem(PLAYBACK_HISTORY_KEY, JSON.stringify(nextHistory));
  } catch {
    // Ignore storage failures; recommendations still work from current playlist state.
  }
}

function isSpecificGenre(label: string): boolean {
  return !!label && !GENERIC_GENRES.has(label.trim());
}

function buildRecommendationContext(playedIds: Set<number>, tasteProfile: MusicTasteProfile | null): RecommendationContext {
  const playbackHistory = loadPlaybackHistory().slice(-RECENT_HISTORY_WINDOW);
  const feedback = buildFeedbackProfile();
  const recentTrackKeys = new Set(playbackHistory.map(item => buildTrackKey(item.name, item.artists)));
  const recentTitleKeys = new Set(playbackHistory.map(item => normalizeText(item.name)));
  const recentArtistKeys = new Set(
    playbackHistory.flatMap(item => item.artists.map(artist => normalizeText(artist))).filter(Boolean)
  );

  const knownTitleKeys = new Set((tasteProfile?.knownSongs ?? []).map(normalizeText).filter(Boolean));
  const knownTrackKeys = new Set((tasteProfile?.knownSongKeys ?? []).map(normalizeText).filter(Boolean));
  const knownArtistKeys = new Set((tasteProfile?.knownArtists ?? []).map(normalizeText).filter(Boolean));
  const preferredArtists = new Set((tasteProfile?.topArtists ?? []).slice(0, 6).map(artist => normalizeText(artist.name)).filter(Boolean));
  const preferredGenres = (tasteProfile?.genres ?? [])
    .map(genre => genre.label)
    .filter(isSpecificGenre)
    .slice(0, 3);
  const preferredMoodTags = (tasteProfile?.moods ?? []).map(mood => mood.tag).filter(Boolean).slice(0, 3);
  const preferredEraTags = (tasteProfile?.eras ?? [])
    .map(era => era.era)
    .filter(era => era !== '未知')
    .slice(0, 2);

  return {
    playedIds,
    recentTrackKeys,
    recentTitleKeys,
    recentArtistKeys,
    knownTrackKeys,
    knownTitleKeys,
    knownArtistKeys,
    preferredArtists,
    preferredGenres,
    preferredMoodTags,
    preferredEraTags,
    feedback,
  };
}

function isHardExcluded(song: SearchSong, ctx: RecommendationContext): boolean {
  const titleKey = normalizeText(song.name);
  const trackKey = buildTrackKey(song.name, song.artists.map(artist => artist.name));

  return (
    ctx.playedIds.has(song.id) ||
    isCompilationLikeSong(song) ||
    ctx.feedback.dislikedTrackKeys.has(trackKey) ||
    ctx.recentTrackKeys.has(trackKey) ||
    ctx.knownTrackKeys.has(trackKey) ||
    ctx.knownTitleKeys.has(titleKey)
  );
}

function getWeight(weights: Map<string, number>, key: string): number {
  return weights.get(key) ?? 0;
}

function scoreSong(song: SearchSong, ctx: RecommendationContext, tasteProfile: MusicTasteProfile | null, timeMood: TimeMood): number {
  const titleKey = normalizeText(song.name);
  const trackKey = buildTrackKey(song.name, song.artists.map(artist => artist.name));
  const artistKeys = (song.artists ?? []).map(artist => normalizeText(artist.name)).filter(Boolean);
  const titleTokens = tokenizeTitle(song.name).map(normalizeText).filter(Boolean);
  const moodWords = TIME_MOOD_KEYWORDS[timeMood].map(normalizeText);

  if (isCompilationLikeSong(song) || ctx.feedback.dislikedTrackKeys.has(trackKey) || ctx.recentTrackKeys.has(trackKey) || ctx.knownTrackKeys.has(trackKey)) {
    return Number.NEGATIVE_INFINITY;
  }

  let score = 0;

  if (ctx.feedback.likedTrackKeys.has(trackKey)) score += 10;
  if (ctx.knownTitleKeys.has(titleKey)) score -= 8;
  if (ctx.recentTitleKeys.has(titleKey)) score -= 6;

  if (artistKeys.some(artist => ctx.preferredArtists.has(artist))) score += 12;
  if (artistKeys.some(artist => ctx.recentArtistKeys.has(artist))) score -= 10;
  if (artistKeys.some(artist => ctx.knownArtistKeys.has(artist))) score -= 3;

  const likedArtistScore = artistKeys.reduce((sum, artist) => sum + getWeight(ctx.feedback.likedArtistWeights, artist), 0);
  const dislikedArtistScore = artistKeys.reduce((sum, artist) => sum + getWeight(ctx.feedback.dislikedArtistWeights, artist), 0);
  score += Math.min(18, likedArtistScore * 6);
  score -= Math.min(24, dislikedArtistScore * 8);

  const likedTitleScore = titleTokens.reduce((sum, token) => sum + getWeight(ctx.feedback.likedTitleTokenWeights, token), 0);
  const dislikedTitleScore = titleTokens.reduce((sum, token) => sum + getWeight(ctx.feedback.dislikedTitleTokenWeights, token), 0);
  score += Math.min(8, likedTitleScore * 2);
  score -= Math.min(12, dislikedTitleScore * 3);

  if (tasteProfile) {
    const tagWords = [
      ...ctx.preferredMoodTags,
      ...ctx.preferredGenres,
      ...ctx.preferredEraTags,
      ...(tasteProfile.tagCloud ?? []).slice(0, 4),
    ]
      .map(normalizeText)
      .filter(Boolean);

    if (tagWords.some(word => titleKey.includes(word))) score += 4;
  }

  if (moodWords.some(word => word && titleKey.includes(word))) score += 2;
  if (titleKey.length <= 2) score -= 1;
  if (/^(live|demo|inst|remix)$/i.test(titleKey)) score -= 2;

  return score;
}

function rankSongsByTaste(songs: SearchSong[], ctx: RecommendationContext, tasteProfile: MusicTasteProfile | null, timeMood: TimeMood, relaxed: boolean = false): SearchSong[] {
  const uniqueByTrack = new Map<string, SearchSong>();

  for (const song of songs) {
    const trackKey = buildTrackKey(song.name, song.artists.map(artist => artist.name));
    if (!uniqueByTrack.has(trackKey)) {
      uniqueByTrack.set(trackKey, song);
    }
  }

  const ranked = [...uniqueByTrack.values()]
    .filter(song => relaxed ? !ctx.playedIds.has(song.id) && !ctx.recentTrackKeys.has(buildTrackKey(song.name, song.artists.map(artist => artist.name))) : !isHardExcluded(song, ctx))
    .map(song => ({ song, score: scoreSong(song, ctx, tasteProfile, timeMood) }))
    .filter(item => item.score > Number.NEGATIVE_INFINITY)
    .sort((a, b) => b.score - a.score || a.song.id - b.song.id)
    .map(item => item.song);

  return ranked;
}

function getPreferredGenreWords(tasteProfile: MusicTasteProfile | null): string[] {
  if (!tasteProfile) return [];
  return tasteProfile.genres
    .map(genre => genre.label)
    .filter(isSpecificGenre)
    .slice(0, 3);
}

/* ─── Time mood from hour ───────────────────────────────── */

export function getTimeMood(hour?: number): TimeMood {
  const h = hour ?? new Date().getHours();
  if (h >= 6 && h < 9) return 'morning';
  if (h >= 9 && h < 12) return 'work';
  if (h >= 12 && h < 14) return 'afternoon';
  if (h >= 14 && h < 18) return 'work';
  if (h >= 18 && h < 21) return 'evening';
  if (h >= 21 && h < 24) return 'night';
  return 'late_night';
}

/** 时段 → 搜索关键词修饰 */
const TIME_MOOD_KEYWORDS: Record<TimeMood, string[]> = {
  morning: ['清新', '晨', '元气', '唤醒'],
  work: ['专注', '纯音乐', '轻音乐', '工作'],
  afternoon: ['放松', '午后', 'chill', '惬意'],
  evening: ['下班', '放松', '温暖', '晚餐'],
  night: ['夜', '安静', '治愈', '独处', '深夜'],
  late_night: ['助眠', '轻柔', '钢琴', '白噪音', '夜深'],
};

/* ─── Strategy 1: 每日推荐 ──────────────────────────────── */

async function refillFromDailyRecommend(
  count: number,
  ctx: RecommendationContext,
  tasteProfile: MusicTasteProfile | null,
  timeMood: TimeMood,
): Promise<RadioResult | null> {
  try {
    const dailySongs = await getRecommendSongs();
    if (dailySongs.length === 0) return null;

    const converted = dailySongs.map(detailToSearchSong);
    const strict = rankSongsByTaste(converted, ctx, tasteProfile, timeMood, false);
    const relaxed = strict.length >= count ? strict : rankSongsByTaste(converted, ctx, tasteProfile, timeMood, true);
    const candidates = [...strict, ...relaxed]
      .filter((song, index, arr) => arr.findIndex(item => item.id === song.id) === index)
      .slice(0, count);
    if (candidates.length === 0) return null;

    return {
      songs: candidates,
      keyword: '每日推荐',
    };
  } catch (err) {
    console.warn('[Radio] 每日推荐失败:', err);
    return null;
  }
}

/* ─── Strategy 2: 相似歌曲 ──────────────────────────────── */

async function refillFromSimiSongs(
  count: number,
  recentSongIds: number[],
  ctx: RecommendationContext,
  tasteProfile: MusicTasteProfile | null,
  timeMood: TimeMood,
): Promise<RadioResult | null> {
  if (recentSongIds.length === 0) return null;

  // 随机选一首最近播放的歌作为种子
  const seedId = recentSongIds[Math.floor(Math.random() * recentSongIds.length)];

  try {
    const simiSongs = await getSimiSongs(seedId);
    if (simiSongs.length === 0) return null;

    const converted = simiSongs.map(detailToSearchSong);
    const strict = rankSongsByTaste(converted, ctx, tasteProfile, timeMood, false);
    const relaxed = strict.length >= count ? strict : rankSongsByTaste(converted, ctx, tasteProfile, timeMood, true);
    const candidates = [...strict, ...relaxed]
      .filter((song, index, arr) => arr.findIndex(item => item.id === song.id) === index)
      .slice(0, count);
    if (candidates.length === 0) return null;

    return {
      songs: candidates,
      keyword: `相似推荐(种子:${seedId})`,
    };
  } catch (err) {
    console.warn('[Radio] 相似歌曲推荐失败:', err);
    return null;
  }
}

/* ─── Strategy 3: 相似歌手 → 搜索 ──────────────────────── */

async function refillFromSimiArtist(
  count: number,
  ctx: RecommendationContext,
  tasteProfile: MusicTasteProfile | null,
  timeMood: TimeMood,
): Promise<RadioResult | null> {
  if (!tasteProfile || tasteProfile.topArtists.length === 0) return null;

  // 随机选一个 top artist 找相似歌手
  const seedArtist = tasteProfile.topArtists[Math.floor(Math.random() * Math.min(tasteProfile.topArtists.length, 3))];

  try {
    const simiArtists = await getSimiArtists(seedArtist.id);
    if (simiArtists.length === 0) return null;

    // 从相似歌手中随机选一个搜索
    const targetArtist = simiArtists[Math.floor(Math.random() * Math.min(simiArtists.length, 5))];
    const songs = await searchSongs(targetArtist.name, 30);
    const candidates = [
      ...rankSongsByTaste(songs, ctx, tasteProfile, timeMood, false),
      ...rankSongsByTaste(songs, ctx, tasteProfile, timeMood, true),
    ]
      .filter((song, index, arr) => arr.findIndex(item => item.id === song.id) === index)
      .slice(0, count);
    if (candidates.length === 0) return null;

    return {
      songs: candidates,
      keyword: `${seedArtist.name}→${targetArtist.name}`,
    };
  } catch (err) {
    console.warn('[Radio] 相似歌手推荐失败:', err);
    return null;
  }
}

/* ─── Strategy 4: 关键词搜索 fallback ───────────────────── */

function buildSearchKeywords(tasteProfile: MusicTasteProfile | null, timeMood: TimeMood, ctx: RecommendationContext): string[] {
  const moodWords = TIME_MOOD_KEYWORDS[timeMood];
  const freshnessWords = ['新发现', '新歌', '宝藏', '小众'];
  const candidates: string[] = [];
  const add = (...parts: Array<string | undefined>) => {
    const keyword = parts.filter(Boolean).join(' ').trim();
    if (keyword && !candidates.includes(keyword)) {
      candidates.push(keyword);
    }
  };

  for (const artist of ctx.feedback.likedArtistsForSearch) {
    add(artist, moodWords[0], freshnessWords[0]);
    add(artist, freshnessWords[2] ?? freshnessWords[0]);
  }

  if (tasteProfile) {
    const genres = getPreferredGenreWords(tasteProfile);
    const artists = (tasteProfile.topArtists ?? []).slice(0, 4).map(artist => artist.name).filter(Boolean);
    const moodTags = (tasteProfile.moods ?? []).slice(0, 3).map(mood => mood.tag).filter(Boolean);
    const eraTags = (tasteProfile.eras ?? []).filter(era => era.era !== '未知').slice(0, 2).map(era => era.era).filter(Boolean);
    const tagCloud = (tasteProfile.tagCloud ?? []).slice(0, 4).filter(Boolean);

    const moodWord = moodWords[0];
    const freshWord = freshnessWords[0];
    const altMoodWord = moodWords[1] ?? moodWords[0];
    const altFreshWord = freshnessWords[1] ?? freshnessWords[0];

    if (artists[0] && genres[0]) add(artists[0], genres[0], freshWord);
    if (artists[0]) add(artists[0], moodWord, freshWord);
    if (artists[0]) add(artists[0], altMoodWord, altFreshWord);
    if (genres[0]) add(genres[0], moodWord, freshWord);
    if (genres[1]) add(genres[1], altMoodWord, altFreshWord);
    if (moodTags[0] && eraTags[0]) add(moodTags[0], eraTags[0], freshWord);
    if (tagCloud[0]) add(tagCloud[0], moodWord, altFreshWord);
    if (tagCloud[1]) add(tagCloud[1], freshWord);
  }

  add(moodWords[0], freshnessWords[0], freshnessWords[1]);
  add(moodWords[1] ?? moodWords[0], freshnessWords[0], '推荐');
  add(moodWords[moodWords.length - 1] ?? moodWords[0], freshnessWords[0], freshnessWords[1]);

  return candidates;
}

async function refillFromSearch(
  count: number,
  ctx: RecommendationContext,
  tasteProfile: MusicTasteProfile | null,
  timeMood: TimeMood,
): Promise<RadioResult> {
  const keywords = buildSearchKeywords(tasteProfile, timeMood, ctx);

  for (const keyword of keywords) {
    try {
      const songs = await searchSongs(keyword, 30);
      const candidates = [
        ...rankSongsByTaste(songs, ctx, tasteProfile, timeMood, false),
        ...rankSongsByTaste(songs, ctx, tasteProfile, timeMood, true),
      ]
        .filter((song, index, arr) => arr.findIndex(item => item.id === song.id) === index)
        .slice(0, count);
      if (candidates.length > 0) {
        return { songs: candidates, keyword };
      }
    } catch {
      continue;
    }
  }

  // 最终兜底
  try {
    const fallback = await searchSongs('新歌 小众 推荐', 30);
    const candidates = [
      ...rankSongsByTaste(fallback, ctx, tasteProfile, timeMood, false),
      ...rankSongsByTaste(fallback, ctx, tasteProfile, timeMood, true),
    ]
      .filter((song, index, arr) => arr.findIndex(item => item.id === song.id) === index)
      .slice(0, count);
    return { songs: candidates, keyword: '新歌 小众 推荐' };
  } catch {
    return { songs: [], keyword: '' };
  }
}

/* ─── Main engine ──────────────────────────────────────── */

export async function refillQueue(
  count: number = 3,
  playedIds: Set<number>,
  tasteProfile: MusicTasteProfile | null,
  recentSongIds: number[] = [],
): Promise<RadioResult> {
  const timeMood = getTimeMood();
  const ctx = buildRecommendationContext(playedIds, tasteProfile);

  console.log('[Radio] 开始推荐, count=', count, 'playedIds.size=', playedIds.size, 'recentSongs=', recentSongIds.length);

  // Strategy 1: 每日推荐（最精准）
  const daily = await refillFromDailyRecommend(count, ctx, tasteProfile, timeMood);
  if (daily && daily.songs.length >= count) {
    console.log('[Radio] ✓ 每日推荐命中', daily.songs.length, '首');
    return daily;
  }
  if (daily && daily.songs.length > 0) {
    console.log('[Radio] ✓ 每日推荐部分命中', daily.songs.length, '首');
    // 不够就继续补
    if (daily.songs.length < count) {
      const remaining = count - daily.songs.length;
      const extra = await refillFromSearch(remaining, ctx, tasteProfile, timeMood);
      return { songs: [...daily.songs, ...extra.songs], keyword: daily.keyword + '+' + extra.keyword };
    }
    return daily;
  }

  // Strategy 2: 相似歌曲
  const simiSong = await refillFromSimiSongs(count, recentSongIds, ctx, tasteProfile, timeMood);
  if (simiSong && simiSong.songs.length >= count) {
    console.log('[Radio] ✓ 相似歌曲命中', simiSong.songs.length, '首');
    return simiSong;
  }
  if (simiSong && simiSong.songs.length > 0) {
    console.log('[Radio] ✓ 相似歌曲部分命中', simiSong.songs.length, '首');
    if (simiSong.songs.length < count) {
      const remaining = count - simiSong.songs.length;
      const extra = await refillFromSearch(remaining, ctx, tasteProfile, timeMood);
      return { songs: [...simiSong.songs, ...extra.songs], keyword: simiSong.keyword + '+' + extra.keyword };
    }
    return simiSong;
  }

  // Strategy 3: 相似歌手 → 搜索
  const simiArtist = await refillFromSimiArtist(count, ctx, tasteProfile, timeMood);
  if (simiArtist && simiArtist.songs.length >= count) {
    console.log('[Radio] ✓ 相似歌手命中', simiArtist.songs.length, '首');
    return simiArtist;
  }

  // Strategy 4: 关键词搜索
  console.log('[Radio] → fallback 关键词搜索');
  return refillFromSearch(count, ctx, tasteProfile, timeMood);
}

export async function getNextSong(
  playedIds: Set<number>,
  tasteProfile: MusicTasteProfile | null,
  recentSongIds: number[] = [],
): Promise<RadioResult> {
  return refillQueue(1, playedIds, tasteProfile, recentSongIds);
}

export function getTimeMoodDescription(timeMood?: TimeMood): string {
  const mood = timeMood ?? getTimeMood();
  const descriptions: Record<TimeMood, string> = {
    morning: '清晨时光',
    work: '工作/学习时间',
    afternoon: '午后小憩',
    evening: '傍晚放松',
    night: '深夜独处',
    late_night: '夜深人静',
  };
  return descriptions[mood];
}
