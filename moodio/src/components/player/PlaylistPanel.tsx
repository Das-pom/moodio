import React, { useEffect, useRef } from 'react';
import type { PlaylistItem } from '../../types/ui';

interface PlaylistPanelProps {
  playlist: PlaylistItem[];
  playlistIndex: number;
  isPlaying: boolean;
  onPlayFromPlaylist: (index: number) => void;
  onToggleLike: (index: number) => void;
  onClearUnliked: () => void;
  onClose: () => void;
}

export const PlaylistPanel = React.forwardRef<HTMLDivElement, PlaylistPanelProps>(function PlaylistPanel({
  playlist,
  playlistIndex,
  isPlaying,
  onPlayFromPlaylist,
  onToggleLike,
  onClearUnliked,
  onClose,
}, ref) {
  const itemRefs = useRef<Array<HTMLDivElement | null>>([]);
  const hasClearableSongs = playlist.some((item) => !item.liked);

  useEffect(() => {
    itemRefs.current[playlistIndex]?.scrollIntoView({
      block: 'nearest',
      behavior: 'smooth',
    });
  }, [playlistIndex]);

  return (
    <div ref={ref} className="glass-panel moodio-playlist-panel rounded-xl max-h-[200px] flex flex-col animate-slide-up">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-white/10">
        <div className="w-6 flex-shrink-0">
          <button
            onClick={hasClearableSongs ? onClearUnliked : undefined}
            disabled={!hasClearableSongs}
            className={`moodio-clear-button flex h-6 w-6 items-center justify-center rounded-full transition-colors ${
              hasClearableSongs
                ? 'text-white/48 hover:text-white/90 hover:bg-white/10'
                : 'text-white/20 cursor-default'
            }`}
            title={hasClearableSongs ? '清理未收藏歌曲' : '没有可清理歌曲'}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6 2.5h4" />
              <path d="M5.5 4.5h5" />
              <path d="M4 7.2c1.5-.6 2.4-.6 3.7 0 1.4.7 2.4.7 4.3 0" />
              <path d="M4.5 9.6c1.2-.4 2.2-.4 3.2.1 1.4.6 2.5.6 3.8-.1" />
              <path d="M5 13h6l1-8H4l1 8Z" />
            </svg>
          </button>
        </div>
        <div className="flex min-w-0 flex-1 flex-col items-end text-right leading-none">
          <span className="font-pixel text-white/56 text-[7px] tracking-wider">PLAYLIST</span>
          <span className="font-dot text-white/34 text-[8px] mt-1">{playlist.length} 首歌</span>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto px-2 py-1">
        {playlist.map((item, idx) => (
          <div
            key={`${item.song.id}-${idx}`}
            ref={(node) => {
              itemRefs.current[idx] = node;
            }}
            className={`flex items-center gap-2 px-1.5 py-1 rounded-md group cursor-pointer transition-all ${idx === playlistIndex ? 'bg-white/[0.14]' : 'hover:bg-white/[0.08]'}`}
            onClick={() => {
              onPlayFromPlaylist(idx);
              onClose();
            }}
          >
            <span className="w-3 text-center flex-shrink-0">
              {idx === playlistIndex && isPlaying
                ? <span className="inline-block w-2 h-2 rounded-full bg-white on-air-blink" />
                : <span className="font-dot text-white/20 text-[8px]">{idx + 1}</span>}
            </span>
            <div className="flex-1 min-w-0">
              <span className={`font-dot text-[10px] block truncate ${idx === playlistIndex ? 'text-white' : 'text-white/50'}`}>{item.song.name}</span>
              <span className="font-dot text-white/25 text-[7px] block truncate">
                {item.song.artists.map((artist) => artist.name).join(' / ')}
              </span>
            </div>
            <button
              onClick={(event) => {
                event.stopPropagation();
                onToggleLike(idx);
              }}
              className={`flex-shrink-0 transition-all opacity-60 hover:opacity-100 ${item.liked ? 'text-white' : 'text-white/20'}`}
            >
              <svg width="10" height="10" viewBox="0 0 12 12" fill={item.liked ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.2">
                <path d="M6 10s-4.5-3-4.5-5.5C1.5 2.5 3 1 4.5 1.5 5.3 1.8 6 2.5 6 2.5s.7-.7 1.5-1C9 1 10.5 2.5 10.5 4.5 10.5 7 6 10 6 10z"/>
              </svg>
            </button>
          </div>
        ))}
      </div>
    </div>
  );
});
