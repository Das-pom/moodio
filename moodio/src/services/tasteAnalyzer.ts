/**
 * MooDio Taste Analyzer
 * Analyzes user's music preferences from NetEase Cloud Music data
 */

import {
  getLikelist,
  getSongDetails,
  getPlaylistTracks,
  getArtistDetail,
  getUserRecord,
  getUserPlaylists,
  type SongDetail,
  type PlaylistItem,
} from './netease';

/* ─── Types ─────────────────────────────────────────────── */

export interface GenreDistribution {
  label: string;
  count: number;
  percentage: number;
}

export interface EraDistribution {
  era: string;
  count: number;
  percentage: number;
}

export interface ArtistRanking {
  id: number;
  name: string;
  songCount: number;
  identify?: string;
}

export interface MoodTag {
  tag: string;
  weight: number;
}

export interface MusicTasteProfile {
  /** Total songs analyzed */
  totalSongs: number;
  /** Top genres/styles */
  genres: GenreDistribution[];
  /** Era distribution */
  eras: EraDistribution[];
  /** Top artists */
  topArtists: ArtistRanking[];
  /** Mood/emotion tags */
  moods: MoodTag[];
  /** One-line personality description */
  personality: string;
  /** Tag cloud items */
  tagCloud: string[];
  /** Song names the user has already heard (for exclusion in recommendations) */
  knownSongs: string[];
  /** Stronger song identity keys in the form `title::artist1|artist2` */
  knownSongKeys: string[];
  /** Artists that appear frequently in the user's history */
  knownArtists: string[];
  /** Analysis timestamp */
  analyzedAt: number;
}

/* ─── Genre mapping ─────────────────────────────────────── */

/** Map artist identify descriptions to genre labels */
const GENRE_KEYWORDS: Record<string, string[]> = {
  '华语流行': ['歌手', '流行', '偶像'],
  '摇滚': ['摇滚', '乐队', '吉他', '朋克', '金属'],
  '民谣': ['民谣', '独立', '唱作'],
  '电子': ['电子', 'DJ', '制作人', '电音'],
  'R&B/Soul': ['R&B', 'Soul', '嘻哈', '说唱', 'Rapper'],
  '古典': ['古典', '钢琴', '管弦', '指挥', '小提琴'],
  '爵士': ['爵士', '蓝调', 'Blues'],
  '说唱': ['说唱', 'Rapper', '嘻哈', 'Hip-Hop'],
  '国风': ['国风', '古风', '民族', '戏曲', '传统'],
};

/** Map artist name patterns to genres (common Chinese artists) */
const ARTIST_GENRE_HINTS: Record<string, string> = {
  '周杰伦': '华语流行', '陈奕迅': '华语流行', '林俊杰': '华语流行', '薛之谦': '华语流行',
  '李荣浩': '华语流行', '毛不易': '民谣', '赵雷': '民谣', '陈粒': '民谣',
  '房东的猫': '民谣', '宋冬野': '民谣', '花粥': '民谣', '陈鸿宇': '民谣',
  '五月天': '摇滚', 'Beyond': '摇滚', '崔健': '摇滚', '万能青年旅店': '摇滚',
  '新裤子': '摇滚', '草东没有派对': '摇滚', '痛仰': '摇滚',
  'GAI': '说唱', 'PG One': '说唱', '法老': '说唱', '马思唯': '说唱',
  '尚雯婕': '电子', '蔡徐坤': '华语流行', '华晨宇': '华语流行',
  '许嵩': '华语流行', '汪苏泷': '华语流行', '徐良': '华语流行',
  '邓紫棋': '华语流行', '张惠妹': '华语流行', '孙燕姿': '华语流行',
  '田馥甄': '华语流行', '梁静茹': '华语流行', '蔡依林': '华语流行',
  '萧敬腾': '摇滚', '张震岳': '摇滚', '李宗盛': '华语流行',
  '罗大佑': '华语流行', '朴树': '民谣', '李健': '民谣',
};

/* ─── Song name mood keywords ──────────────────────────── */

const SONG_NAME_MOOD: Record<string, string[]> = {
  '治愈': ['温柔', '暖', '阳光', '微笑', '甜', '晚安', '好梦', '拥抱', '小幸运'],
  '伤感': ['分手', '离', '别', '泪', '痛', '遗憾', '可惜', '错过', '不再', '说散', '失去', '想念', '难过'],
  '燃': ['战', '飞', '冲', '奔跑', '勇敢', '热血', '荣耀', '无敌', '力量'],
  '放松': ['慢', '静', '夜', '风', '海', '云', '飘', '梦', '闲', '自由', '散步', 'chill'],
  '浪漫': ['爱', '恋', '情', '心', '吻', '玫瑰', 'baby', '亲爱', '甜蜜', '婚礼'],
  '怀旧': ['曾经', '回忆', '那年', '青春', '从前', '时光', '岁月', '旧'],
  '孤独': ['孤独', '一个人', '独自', '深夜', '空', '寂寞'],
  '快乐': ['快乐', '开心', '笑', 'party', '嗨', '浪', 'happy', '嗨翻'],
};

/* ─── Era helper ────────────────────────────────────────── */

function timestampToEra(ts: number): string {
  if (!ts) return '未知';
  const year = new Date(ts).getFullYear();
  if (year < 1990) return '90前';
  if (year < 2000) return '90年代';
  if (year < 2010) return '00年代';
  if (year < 2015) return '10年代初';
  if (year < 2020) return '10年代末';
  return '20年代';
}

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9]+/gi, '')
    .trim();
}

function buildSongKey(name: string, artists: string[]): string {
  const normalizedArtists = artists
    .map(normalizeText)
    .filter(Boolean)
    .sort()
    .join('|');
  return `${normalizeText(name)}::${normalizedArtists}`;
}

/* ─── Analysis Engine ──────────────────────────────────── */

export async function analyzeMusicTaste(uid: number): Promise<MusicTasteProfile> {
  // Step 1: Collect song data from multiple sources
  const [likedIds, playlists, recordData] = await Promise.all([
    getLikelist(uid).catch(() => [] as number[]),
    getUserPlaylists(uid).catch(() => [] as PlaylistItem[]),
    getUserRecord(uid).catch(() => []),
  ]);

  // Collect all unique song IDs
  const songIdSet = new Set<number>(likedIds);

  // Add songs from play records
  const recordSongs: SongDetail[] = [];
  for (const item of recordData.slice(0, 100)) {
    if (item.song) {
      recordSongs.push(item.song);
      songIdSet.add(item.song.id);
    }
  }

  // Add songs from first 3 playlists
  const playlistSongMap = new Map<number, SongDetail>();
  for (const pl of playlists.slice(0, 3)) {
    if (pl.trackCount > 0 && pl.trackCount < 1000) {
      const tracks = await getPlaylistTracks(pl.id, 100).catch(() => [] as SongDetail[]);
      for (const t of tracks) {
        songIdSet.add(t.id);
        playlistSongMap.set(t.id, t);
      }
    }
  }

  // Fetch details for liked songs that we don't have yet
  const unknownIds = [...songIdSet].filter(id => !playlistSongMap.has(id) && !recordSongs.some(s => s.id === id));
  const likedSongs = unknownIds.length > 0 ? await getSongDetails(unknownIds.slice(0, 200)) : [];

  // Merge all songs, dedup by ID
  const allSongsMap = new Map<number, SongDetail>();
  for (const s of [...recordSongs, ...playlistSongMap.values(), ...likedSongs]) {
    if (s && s.id) allSongsMap.set(s.id, s);
  }
  const allSongs = [...allSongsMap.values()];

  // Step 2: Artist frequency
  const artistCount = new Map<number, { name: string; count: number; identify?: string }>();
  for (const song of allSongs) {
    for (const ar of song.ar ?? []) {
      const existing = artistCount.get(ar.id);
      if (existing) {
        existing.count++;
      } else {
        artistCount.set(ar.id, { name: ar.name, count: 1 });
      }
    }
  }

  // Sort by count, get top artists
  const topArtistEntries = [...artistCount.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 10);

  // Fetch identify info for top 5 artists
  const topArtists: ArtistRanking[] = [];
  for (const [id, info] of topArtistEntries) {
    let identify: string | undefined;
    const hint = ARTIST_GENRE_HINTS[info.name];
    if (!hint) {
      const detail = await getArtistDetail(id).catch(() => null);
      identify = detail?.identify?.imageDesc ?? undefined;
    }
    topArtists.push({ id, name: info.name, songCount: info.count, identify });
  }

  // Step 3: Genre distribution
  const genreCount = new Map<string, number>();
  for (const song of allSongs) {
    let genre = '其他';
    // Check artist genre hints first
    for (const ar of song.ar ?? []) {
      const hint = ARTIST_GENRE_HINTS[ar.name];
      if (hint) { genre = hint; break; }
    }
    // If no hint, check identify of matching top artist
    if (genre === '其他') {
      for (const ar of song.ar ?? []) {
        const topMatch = topArtists.find(ta => ta.id === ar.id);
        if (topMatch?.identify) {
          for (const [genreLabel, keywords] of Object.entries(GENRE_KEYWORDS)) {
            if (keywords.some(kw => topMatch.identify!.includes(kw))) {
              genre = genreLabel;
              break;
            }
          }
        }
        if (genre !== '其他') break;
      }
    }
    genreCount.set(genre, (genreCount.get(genre) ?? 0) + 1);
  }

  const totalForGenre = [...genreCount.values()].reduce((a, b) => a + b, 0);
  const genres: GenreDistribution[] = [...genreCount.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, count]) => ({ label, count, percentage: Math.round((count / totalForGenre) * 100) }));

  // Step 4: Era distribution
  const eraCount = new Map<string, number>();
  for (const song of allSongs) {
    const era = timestampToEra(song.publishTime);
    eraCount.set(era, (eraCount.get(era) ?? 0) + 1);
  }

  const totalForEra = [...eraCount.values()].reduce((a, b) => a + b, 0);
  const eraOrder = ['90前', '90年代', '00年代', '10年代初', '10年代末', '20年代', '未知'];
  const eras: EraDistribution[] = eraOrder
    .filter(e => eraCount.has(e))
    .map(e => ({ era: e, count: eraCount.get(e)!, percentage: Math.round((eraCount.get(e)! / totalForEra) * 100) }));

  // Step 5: Mood analysis from song names
  const moodCount = new Map<string, number>();
  for (const song of allSongs) {
    const name = song.name.toLowerCase();
    for (const [mood, keywords] of Object.entries(SONG_NAME_MOOD)) {
      if (keywords.some(kw => name.includes(kw.toLowerCase()))) {
        moodCount.set(mood, (moodCount.get(mood) ?? 0) + 1);
      }
    }
  }

  const totalForMood = [...moodCount.values()].reduce((a, b) => a + b, 0) || 1;
  const moods: MoodTag[] = [...moodCount.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([tag, weight]) => ({ tag, weight: Math.round((weight / totalForMood) * 100) }));

  // Step 6: Tag cloud
  const tagCloud: string[] = [];
  for (const g of genres.slice(0, 3)) tagCloud.push(g.label);
  for (const m of moods.slice(0, 3)) tagCloud.push(m.tag);
  for (const a of topArtists.slice(0, 3)) tagCloud.push(a.name);
  for (const e of eras.slice(0, 2)) tagCloud.push(e.era);

  // Step 7: Personality description
  const topGenre = genres[0]?.label ?? '流行';
  const topMood = moods[0]?.tag ?? '多元';
  const topArtistName = topArtists[0]?.name ?? '';
  const topEra = eras.reduce((a, b) => a.percentage > b.percentage ? a : b, eras[0])?.era ?? '';

  let personality = `${topGenre}爱好者`;
  if (topMood) personality += `，${topMood}基调`;
  if (topArtistName) personality += `，${topArtistName}忠实听众`;
  if (topEra && topEra !== '未知') personality += `，${topEra}记忆守护者`;

  const knownArtistNames = [...new Set(
    allSongs.flatMap(s => (s.ar ?? []).map(a => a.name)).filter(Boolean)
  )].slice(0, 120);

  const knownSongKeys = allSongs
    .map(s => buildSongKey(s.name, (s.ar ?? []).map(a => a.name)))
    .filter(Boolean)
    .slice(0, 200);

  // Collect known song names for recommendation exclusion
  const knownSongs = allSongs
    .map(s => s.name)
    .filter(Boolean)
    .slice(0, 200); // Cap at 200 to keep prompt manageable

  return {
    totalSongs: allSongs.length,
    genres,
    eras,
    topArtists,
    moods,
    personality,
    tagCloud,
    knownSongs,
    knownSongKeys,
    knownArtists: knownArtistNames,
    analyzedAt: Date.now(),
  };
}
