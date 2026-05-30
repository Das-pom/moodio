const BASE_URL = '/api';

/** Search result song item */
export interface SearchSong {
  id: number;
  name: string;
  artists: { id: number; name: string }[];
  album: { id: number; name: string; picUrl?: string };
  duration: number;
}

/** Search API response */
interface SearchResponse {
  result: {
    songs?: SearchSong[];
    songCount?: number;
  };
  code: number;
}

/** Song URL response */
interface SongUrlResponse {
  data: { url: string; id: number }[];
  code: number;
}

/** Lyric response */
interface LyricResponse {
  lrc?: { lyric: string };
  tlyric?: { lyric: string };
  code: number;
}

/** Parsed lyric line */
export interface LyricLine {
  time: number; // seconds
  text: string;
}

/** Generic fetch wrapper — includes login cookie as query param for authentication */
async function apiFetch<T>(endpoint: string, params: Record<string, string> = {}, signal?: AbortSignal): Promise<T> {
  const url = new URL(`${BASE_URL}${endpoint}`, window.location.origin);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));

  // Attach login cookie from localStorage so the backend can authenticate
  // NeteaseCloudMusicApi reads ?cookie=xxx and uses it for auth
  const cookie = loadCookie();
  if (cookie) {
    url.searchParams.set('cookie', cookie);
  }

  const res = await fetch(url.toString(), { signal });
  if (!res.ok) throw new Error(`API error: ${res.status} ${res.statusText}`);
  return res.json() as Promise<T>;
}

/** Search songs by keyword */
export async function searchSongs(keywords: string, limit: number = 10): Promise<SearchSong[]> {
  const data = await apiFetch<SearchResponse>('/search', { keywords, limit: String(limit) });
  return data.result.songs ?? [];
}

/** Get song play URL by id */
export async function getSongUrl(id: number): Promise<string> {
  const data = await apiFetch<SongUrlResponse>('/song/url', { id: String(id) });
  const songData = data.data?.[0];
  return songData?.url ?? '';
}

/** Get and parse lyrics by song id */
export async function getLyric(id: number): Promise<LyricLine[]> {
  const data = await apiFetch<LyricResponse>('/lyric', { id: String(id) });
  const rawLrc = data.lrc?.lyric ?? '';
  return parseLrc(rawLrc);
}

/** Parse LRC format string into LyricLine array */
export function parseLrc(lrcString: string): LyricLine[] {
  const lines = lrcString.split('\n');
  const result: LyricLine[] = [];

  for (const line of lines) {
    const match = line.match(/\[(\d{2}):(\d{2})(?:\.(\d{2,3}))?\](.*)/);
    if (!match) continue;
    const minutes = parseInt(match[1], 10);
    const seconds = parseInt(match[2], 10);
    const ms = match[3] ? parseInt(match[3].padEnd(3, '0'), 10) : 0;
    const time = minutes * 60 + seconds + ms / 1000;
    const text = match[4].trim();
    if (text) {
      result.push({ time, text });
    }
  }

  // Sort by time ascending
  result.sort((a, b) => a.time - b.time);
  return result;
}

/* ─── QR Login types ────────────────────────────────────── */
interface QRKeyResponse { data: { unikey: string; code: number }; code: number }
interface QRCreateResponse { data: { qrimg: string; code: number }; code: number }
interface QRCheckResponse { code: number; cookie?: string; message?: string }

export interface UserProfile {
  userId: number;
  nickname: string;
  avatarUrl: string;
  vipType: number;
}

interface UserAccountResponse {
  code: number;
  account: { id: number; userName: string; avatarUrl: string; vipType: number };
  profile: UserProfile;
}

export interface PlaylistItem {
  id: number;
  name: string;
  coverImgUrl: string;
  trackCount: number;
  creator: { nickname: string };
}

interface PlaylistResponse { code: number; playlist: PlaylistItem[] }
interface LikelistResponse { code: number; ids: number[] }

/** Find the current lyric line index based on playback time (seconds) */
export function findCurrentLyricIndex(lyrics: LyricLine[], currentTime: number): number {
  if (lyrics.length === 0) return -1;
  // Find the last line whose time <= currentTime
  let idx = -1;
  for (let i = 0; i < lyrics.length; i++) {
    if (lyrics[i].time <= currentTime) {
      idx = i;
    } else {
      break;
    }
  }
  return idx;
}

/* ─── QR Login APIs ───────────────────────────────────── */

/** Get QR code key */
export async function getQRKey(): Promise<string> {
  const data = await apiFetch<QRKeyResponse>('/login/qr/key', { timestamp: String(Date.now()) });
  return data.data.unikey;
}

/** Create QR code image (returns base64 data URL) */
export async function createQRCode(key: string): Promise<string> {
  const data = await apiFetch<QRCreateResponse>('/login/qr/create', {
    key,
    qrimg: 'true',
    timestamp: String(Date.now()),
  });
  return data.data.qrimg;
}

/** Check QR code scan status */
export async function checkQRStatus(key: string): Promise<{ code: number; cookie?: string }> {
  const data = await apiFetch<QRCheckResponse>('/login/qr/check', {
    key,
    timestamp: String(Date.now()),
  });
  return { code: data.code, cookie: data.cookie };
}

/** Get current logged-in user account info */
export async function getUserAccount(signal?: AbortSignal): Promise<UserAccountResponse> {
  return apiFetch<UserAccountResponse>('/user/account', { timestamp: String(Date.now()) }, signal);
}

/** Get user playlists */
export async function getUserPlaylists(uid: number): Promise<PlaylistItem[]> {
  const data = await apiFetch<PlaylistResponse>('/user/playlist', { uid: String(uid), timestamp: String(Date.now()) });
  return data.playlist ?? [];
}

/** Get user liked song IDs */
export async function getLikelist(uid: number): Promise<number[]> {
  const data = await apiFetch<LikelistResponse>('/likelist', { uid: String(uid), timestamp: String(Date.now()) });
  return data.ids ?? [];
}

/* ─── Cookie helpers ──────────────────────────────────── */

const COOKIE_KEY = 'netease_cookie';

export function saveCookie(cookie: string) {
  localStorage.setItem(COOKIE_KEY, cookie);
}

export function loadCookie(): string {
  return localStorage.getItem(COOKIE_KEY) ?? '';
}

export function clearCookie() {
  localStorage.removeItem(COOKIE_KEY);
}

/* ─── Taste Analysis types ─────────────────────────────── */

/** Song detail from /song/detail */
export interface SongDetail {
  id: number;
  name: string;
  ar: { id: number; name: string }[];
  al: { id: number; name: string; picUrl?: string };
  dt: number; // duration ms
  publishTime: number; // timestamp ms
}

interface SongDetailResponse {
  code: number;
  songs: SongDetail[];
}

/** Playlist track ID list from /playlist/track/all */
interface PlaylistTrackResponse {
  code: number;
  songs: SongDetail[];
}

/** Artist identify info */
interface ArtistIdentify {
  imageUrl: string | null;
  imageDesc: string;
}

interface ArtistDetailData {
  artist: {
    id: number;
    name: string;
    alias: string[];
    cover: string;
  };
  identify: ArtistIdentify | null;
}

interface ArtistDetailResponse {
  code: number;
  data: ArtistDetailData;
}

/** User play record */
interface UserRecordResponse {
  code: number;
  allData?: { playCount: number; song: SongDetail }[];
  weekData?: { playCount: number; song: SongDetail }[];
}

/* ─── Taste Analysis APIs ─────────────────────────────── */

/** Get song details by IDs (max ~50 per call) */
export async function getSongDetails(ids: number[]): Promise<SongDetail[]> {
  if (ids.length === 0) return [];
  // Batch in groups of 50
  const results: SongDetail[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const data = await apiFetch<SongDetailResponse>('/song/detail', {
      ids: batch.join(','),
      timestamp: String(Date.now()),
    });
    if (data.songs) results.push(...data.songs);
  }
  return results;
}

/** Get all tracks from a playlist */
export async function getPlaylistTracks(playlistId: number, limit: number = 100): Promise<SongDetail[]> {
  const data = await apiFetch<PlaylistTrackResponse>('/playlist/track/all', {
    id: String(playlistId),
    limit: String(limit),
    timestamp: String(Date.now()),
  });
  return data.songs ?? [];
}

/** Get artist detail with identify info */
export async function getArtistDetail(artistId: number): Promise<ArtistDetailData | null> {
  try {
    const data = await apiFetch<ArtistDetailResponse>('/artist/detail', {
      id: String(artistId),
      timestamp: String(Date.now()),
    });
    return data.data ?? null;
  } catch {
    return null;
  }
}

/** Get user play record (recent songs) */
export async function getUserRecord(uid: number): Promise<{ playCount: number; song: SongDetail }[]> {
  const data = await apiFetch<UserRecordResponse>('/user/record', {
    uid: String(uid),
    type: '0', // all time
    timestamp: String(Date.now()),
  });
  return data.allData ?? data.weekData ?? [];
}

/* ─── Recommendation APIs ─────────────────────────────── */

/** 每日推荐歌曲 (requires login) */
interface RecommendSongsResponse {
  code: number;
  data: { dailySongs?: SongDetail[] };
}

export async function getRecommendSongs(): Promise<SongDetail[]> {
  const data = await apiFetch<RecommendSongsResponse>('/recommend/songs', {
    timestamp: String(Date.now()),
  });
  return data.data?.dailySongs ?? [];
}

/** 相似歌曲 (based on a specific song) */
interface SimiSongResponse {
  code: number;
  songs?: SongDetail[];
}

export async function getSimiSongs(songId: number): Promise<SongDetail[]> {
  const data = await apiFetch<SimiSongResponse>('/simi/song', {
    id: String(songId),
    timestamp: String(Date.now()),
  });
  return data.songs ?? [];
}

/** 相似歌手 (based on a specific artist) */
interface SimiArtistResponse {
  code: number;
  artists?: { id: number; name: string; picUrl?: string }[];
}

export async function getSimiArtists(artistId: number): Promise<{ id: number; name: string }[]> {
  const data = await apiFetch<SimiArtistResponse>('/simi/artist', {
    id: String(artistId),
    timestamp: String(Date.now()),
  });
  return data.artists ?? [];
}

/** 推荐歌单 (requires login) */
interface RecommendResourceResponse {
  code: number;
  recommend?: { id: number; name: string; picUrl?: string; trackCount?: number }[];
}

export async function getRecommendResource(): Promise<{ id: number; name: string }[]> {
  const data = await apiFetch<RecommendResourceResponse>('/recommend/resource', {
    timestamp: String(Date.now()),
  });
  return data.recommend ?? [];
}
