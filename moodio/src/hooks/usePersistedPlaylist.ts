import { useEffect, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { SearchSong } from '../services/netease';
import type { PlaylistItem } from '../types/ui';

const PLAYLIST_STORAGE_KEY = 'moodio_playlist';
const PLAYLIST_INDEX_STORAGE_KEY = 'moodio_playlist_index';

function normalizeTrackText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9]+/gi, '')
    .trim();
}

function buildSongKey(song: SearchSong): string {
  const artists = (song.artists ?? [])
    .map((artist) => normalizeTrackText(artist?.name ?? ''))
    .filter(Boolean)
    .sort()
    .join('|');
  return `${normalizeTrackText(song.name)}::${artists}`;
}

function dedupePlaylistItems(items: PlaylistItem[]): PlaylistItem[] {
  const seen = new Map<string, PlaylistItem>();

  for (const item of items) {
    if (!item?.song) continue;
    const key = buildSongKey(item.song);
    const existing = seen.get(key);
    if (existing) {
      existing.liked = existing.liked || item.liked;
      continue;
    }
    seen.set(key, { song: item.song, liked: item.liked });
  }

  return [...seen.values()];
}

function loadStoredPlaylistState(): { playlist: PlaylistItem[]; playlistIndex: number } {
  try {
    const saved = localStorage.getItem(PLAYLIST_STORAGE_KEY);
    const savedIndex = localStorage.getItem(PLAYLIST_INDEX_STORAGE_KEY);
    if (!saved) return { playlist: [], playlistIndex: -1 };

    const parsed = JSON.parse(saved);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return { playlist: [], playlistIndex: -1 };
    }

    const rawPlaylist = parsed.filter((item): item is PlaylistItem =>
      !!item?.song &&
      typeof item.song.id === 'number' &&
      typeof item.song.name === 'string' &&
      Array.isArray(item.song.artists) &&
      typeof item.liked === 'boolean',
    );
    const playlist = dedupePlaylistItems(rawPlaylist);

    let playlistIndex = savedIndex !== null ? parseInt(savedIndex, 10) : -1;
    if (Number.isNaN(playlistIndex)) playlistIndex = -1;
    if (playlist.length === 0) {
      playlistIndex = -1;
    } else if (playlistIndex >= playlist.length) {
      playlistIndex = playlist.length - 1;
    }

    if (playlistIndex >= 0 && playlistIndex < rawPlaylist.length) {
      const currentKey = buildSongKey(rawPlaylist[playlistIndex].song);
      const mappedIndex = playlist.findIndex((item) => buildSongKey(item.song) === currentKey);
      if (mappedIndex >= 0) playlistIndex = mappedIndex;
    }

    return { playlist, playlistIndex };
  } catch {
    return { playlist: [], playlistIndex: -1 };
  }
}

export function usePersistedPlaylist(): [
  PlaylistItem[],
  Dispatch<SetStateAction<PlaylistItem[]>>,
  number,
  Dispatch<SetStateAction<number>>,
] {
  const [playlist, setPlaylist] = useState<PlaylistItem[]>(() => loadStoredPlaylistState().playlist);
  const [playlistIndex, setPlaylistIndex] = useState<number>(() => loadStoredPlaylistState().playlistIndex);

  useEffect(() => {
    if (playlist.length > 0) {
      localStorage.setItem(PLAYLIST_STORAGE_KEY, JSON.stringify(playlist));
    } else {
      localStorage.removeItem(PLAYLIST_STORAGE_KEY);
    }
    localStorage.setItem(PLAYLIST_INDEX_STORAGE_KEY, String(playlistIndex));
  }, [playlist, playlistIndex]);

  return [playlist, setPlaylist, playlistIndex, setPlaylistIndex];
}
