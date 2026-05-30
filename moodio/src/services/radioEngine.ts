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

/* ─── Dedup helper ──────────────────────────────────────── */

/** 从歌曲列表中过滤掉已播放的，返回前 count 首 */
function dedupAndSlice<T extends { id: number }>(songs: T[], playedIds: Set<number>, count: number): T[] {
  return songs.filter(s => !playedIds.has(s.id)).slice(0, count);
}

/** 从 knownSongs 中构建匹配集合（歌名模糊匹配） */
function buildKnownSongSet(tasteProfile: MusicTasteProfile | null): Set<string> {
  if (!tasteProfile) return new Set();
  return new Set(tasteProfile.knownSongs.map(s => s.toLowerCase().trim()));
}

/* ─── Strategy 1: 每日推荐 ──────────────────────────────── */

async function refillFromDailyRecommend(
  count: number,
  playedIds: Set<number>,
  knownSongNames: Set<string>,
): Promise<RadioResult | null> {
  try {
    const dailySongs = await getRecommendSongs();
    if (dailySongs.length === 0) return null;

    // 先过滤已播放 + 已知歌曲，尽量推没听过的
    const fresh = dailySongs.filter(s => {
      if (playedIds.has(s.id)) return false;
      if (knownSongNames.has(s.name.toLowerCase().trim())) return false;
      return true;
    });

    // 如果全过滤掉了，放宽条件：只排除已播放的
    const candidates = fresh.length >= count ? fresh : dailySongs.filter(s => !playedIds.has(s.id));
    if (candidates.length === 0) return null;

    return {
      songs: candidates.slice(0, count).map(detailToSearchSong),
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
  playedIds: Set<number>,
  recentSongIds: number[],
  knownSongNames: Set<string>,
): Promise<RadioResult | null> {
  if (recentSongIds.length === 0) return null;

  // 随机选一首最近播放的歌作为种子
  const seedId = recentSongIds[Math.floor(Math.random() * recentSongIds.length)];

  try {
    const simiSongs = await getSimiSongs(seedId);
    if (simiSongs.length === 0) return null;

    const fresh = simiSongs.filter(s => {
      if (playedIds.has(s.id)) return false;
      if (knownSongNames.has(s.name.toLowerCase().trim())) return false;
      return true;
    });

    const candidates = fresh.length >= count ? fresh : simiSongs.filter(s => !playedIds.has(s.id));
    if (candidates.length === 0) return null;

    return {
      songs: candidates.slice(0, count).map(detailToSearchSong),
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
  playedIds: Set<number>,
  tasteProfile: MusicTasteProfile | null,
): Promise<RadioResult | null> {
  if (!tasteProfile || tasteProfile.topArtists.length === 0) return null;

  // 随机选一个 top artist 找相似歌手
  const seedArtist = tasteProfile.topArtists[Math.floor(Math.random() * Math.min(tasteProfile.topArtists.length, 3))];

  try {
    const simiArtists = await getSimiArtists(seedArtist.id);
    if (simiArtists.length === 0) return null;

    // 从相似歌手中随机选一个搜索
    const targetArtist = simiArtists[Math.floor(Math.random() * Math.min(simiArtists.length, 5))];
    const songs = await searchSongs(targetArtist.name, 20);

    const candidates = dedupAndSlice(songs, playedIds, count);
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

function buildSearchKeywords(tasteProfile: MusicTasteProfile | null, timeMood: TimeMood): string[] {
  const moodWords = TIME_MOOD_KEYWORDS[timeMood];
  const candidates: string[] = [];

  if (tasteProfile) {
    // 品味标签 + mood
    const topGenre = tasteProfile.genres[0]?.label;
    if (topGenre) {
      candidates.push(`${topGenre} ${moodWords[0]} 小众 新发现`);
    }

    // top artist + mood
    const artists = tasteProfile.topArtists.slice(0, 3);
    if (artists.length > 0) {
      const randomArtist = artists[Math.floor(Math.random() * artists.length)];
      candidates.push(`${randomArtist.name} ${moodWords[Math.floor(Math.random() * moodWords.length)]} 小众`);
    }
  }

  // Fallback: 纯 mood
  candidates.push(`${moodWords[Math.floor(Math.random() * moodWords.length)]} 新发现 小众`);
  return candidates;
}

async function refillFromSearch(
  count: number,
  playedIds: Set<number>,
  tasteProfile: MusicTasteProfile | null,
  timeMood: TimeMood,
): Promise<RadioResult> {
  const keywords = buildSearchKeywords(tasteProfile, timeMood);

  for (const keyword of keywords) {
    try {
      const songs = await searchSongs(keyword, 20);
      const candidates = dedupAndSlice(songs, playedIds, count);
      if (candidates.length > 0) {
        return { songs: candidates, keyword };
      }
    } catch {
      continue;
    }
  }

  // 最终兜底
  try {
    const fallback = await searchSongs('新歌 小众 推荐', 20);
    const candidates = dedupAndSlice(fallback, playedIds, count);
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
  const knownSongNames = buildKnownSongSet(tasteProfile);

  console.log('[Radio] 开始推荐, count=', count, 'playedIds.size=', playedIds.size, 'recentSongs=', recentSongIds.length);

  // Strategy 1: 每日推荐（最精准）
  const daily = await refillFromDailyRecommend(count, playedIds, knownSongNames);
  if (daily && daily.songs.length >= count) {
    console.log('[Radio] ✓ 每日推荐命中', daily.songs.length, '首');
    return daily;
  }
  if (daily && daily.songs.length > 0) {
    console.log('[Radio] ✓ 每日推荐部分命中', daily.songs.length, '首');
    // 不够就继续补
    if (daily.songs.length < count) {
      const remaining = count - daily.songs.length;
      const extra = await refillFromSearch(remaining, playedIds, tasteProfile, timeMood);
      return { songs: [...daily.songs, ...extra.songs], keyword: daily.keyword + '+' + extra.keyword };
    }
    return daily;
  }

  // Strategy 2: 相似歌曲
  const simiSong = await refillFromSimiSongs(count, playedIds, recentSongIds, knownSongNames);
  if (simiSong && simiSong.songs.length >= count) {
    console.log('[Radio] ✓ 相似歌曲命中', simiSong.songs.length, '首');
    return simiSong;
  }
  if (simiSong && simiSong.songs.length > 0) {
    console.log('[Radio] ✓ 相似歌曲部分命中', simiSong.songs.length, '首');
    if (simiSong.songs.length < count) {
      const remaining = count - simiSong.songs.length;
      const extra = await refillFromSearch(remaining, playedIds, tasteProfile, timeMood);
      return { songs: [...simiSong.songs, ...extra.songs], keyword: simiSong.keyword + '+' + extra.keyword };
    }
    return simiSong;
  }

  // Strategy 3: 相似歌手 → 搜索
  const simiArtist = await refillFromSimiArtist(count, playedIds, tasteProfile);
  if (simiArtist && simiArtist.songs.length >= count) {
    console.log('[Radio] ✓ 相似歌手命中', simiArtist.songs.length, '首');
    return simiArtist;
  }

  // Strategy 4: 关键词搜索
  console.log('[Radio] → fallback 关键词搜索');
  return refillFromSearch(count, playedIds, tasteProfile, timeMood);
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
