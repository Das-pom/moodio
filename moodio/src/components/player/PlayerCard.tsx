import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { SearchSong, LyricLine } from '../../services/netease';
import type { PlaylistItem } from '../../types/ui';
import { useClock } from '../../hooks/useClock';
import { useSpeechMetricsLoop } from '../../hooks/useSpeechMetricsLoop';
import { PlaylistPanel } from './PlaylistPanel';
import { SpeechDisplay } from './SpeechDisplay';

function formatTime(s: number): string {
  return `${Math.floor(s / 60)}:${Math.floor(s % 60).toString().padStart(2, '0')}`;
}

function MarqueeText({ text, className = '' }: { text: string; className?: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLSpanElement>(null);
  const [shouldScroll, setShouldScroll] = useState(false);

  React.useEffect(() => {
    const check = () => {
      if (containerRef.current && contentRef.current) {
        setShouldScroll(contentRef.current.scrollWidth > containerRef.current.clientWidth);
      }
    };
    check();
    const observer = new ResizeObserver(check);
    if (containerRef.current) observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [text]);

  return (
    <div ref={containerRef} className="marquee-container">
      <span ref={contentRef} className={`marquee-content ${shouldScroll ? 'scrolling' : ''} ${className}`}>
        {shouldScroll ? `${text}    ·    ${text}    ·    ` : text}
      </span>
    </div>
  );
}

const ControlButton = React.forwardRef<HTMLButtonElement, {
  label: string;
  icon: React.ReactNode;
  active?: boolean;
  onClick?: () => void;
}>(function ControlButton({ label, icon, active = false, onClick }, ref) {
  return (
    <button
      ref={ref}
      onClick={onClick}
      title={label}
      className={`moodio-control-button flex items-center justify-center w-9 h-9 rounded-md transition-all ${
        active ? 'bg-white/15 text-white border border-white/30' : 'bg-transparent text-white/60 border border-transparent hover:text-white hover:bg-white/10'
      }`}
    >
      {icon}
    </button>
  );
});

function PlayPauseButton({ isPlaying, onClick }: { isPlaying: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} className="moodio-play-button flex items-center justify-center w-12 h-12 rounded-full bg-white/10 border-2 border-white text-white hover:bg-white/20 transition-all">
      {isPlaying
        ? <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><rect x="3" y="2" width="3.5" height="12" rx="1"/><rect x="9.5" y="2" width="3.5" height="12" rx="1"/></svg>
        : <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><polygon points="4,2 14,8 4,14"/></svg>}
    </button>
  );
}

function keepPlaylistOpen() {}

interface PlayerCardProps {
  isPlaying: boolean;
  authStatus: 'checking' | 'logged-in' | 'logged-out' | 'expired';
  authNickname?: string;
  authUserId?: number | null;
  authPlaylistName: string;
  currentSong: SearchSong | null;
  lyrics: LyricLine[];
  currentLyricIdx: number;
  playlist: PlaylistItem[];
  playlistIndex: number;
  currentTime: number;
  duration: number;
  onLoginSwitch: () => void;
  onLogout: () => void;
  onRelogin: () => void;
  onPlayPrev: () => void;
  onTogglePlay: () => void;
  onPlayNext: () => void;
  onToggleLike: (index: number) => void;
  onClearUnliked: () => void;
  onPlayFromPlaylist: (index: number) => void;
  onSeek: (event: React.MouseEvent<HTMLDivElement>) => void;
}

function PlayerCardInner(props: PlayerCardProps) {
  const {
    isPlaying,
    authStatus,
    authNickname,
    authUserId,
    authPlaylistName,
    currentSong,
    lyrics,
    currentLyricIdx,
    playlist,
    playlistIndex,
    currentTime,
    duration,
    onLoginSwitch,
    onLogout,
    onRelogin,
    onPlayPrev,
    onTogglePlay,
    onPlayNext,
    onToggleLike,
    onClearUnliked,
    onPlayFromPlaylist,
    onSeek,
  } = props;

  const now = useClock();
  const speechMetrics = useSpeechMetricsLoop();
  const [showAccountPanel, setShowAccountPanel] = useState(false);
  const accountTriggerRef = useRef<HTMLButtonElement | null>(null);
  const accountPanelRef = useRef<HTMLDivElement | null>(null);

  const progressPct = duration > 0 ? (currentTime / duration) * 100 : 0;
  const artistLine = currentSong?.artists.map((artist) => artist.name).join(' / ') ?? 'MooDio Radio';
  const coverUrl = currentSong?.album?.picUrl;
  const shouldShowAlbumCover = isPlaying && duration > 0 && !speechMetrics.speaking && !!coverUrl;
  const shouldShowSongMetadata = isPlaying && duration > 0 && !speechMetrics.speaking && !!currentSong;
  const accountStatusLabel = authStatus === 'logged-in'
    ? 'ON'
    : authStatus === 'checking'
      ? '...'
      : authStatus === 'expired'
        ? 'EX'
        : 'LOGIN';
  const accountTitle = authStatus === 'logged-in' ? '查看网易云账号状态' : '扫码登录网易云';
  const accountDotClass = authStatus === 'logged-in'
    ? 'bg-emerald-300'
    : authStatus === 'checking'
      ? 'bg-amber-200 animate-pulse'
      : authStatus === 'expired'
        ? 'bg-orange-300'
        : 'bg-white/28';

  const handleAccountClick = () => {
    if (authStatus === 'logged-in') {
      setShowAccountPanel((value) => !value);
      return;
    }
    setShowAccountPanel(false);
    onLoginSwitch();
  };

  useEffect(() => {
    if (!showAccountPanel) return;

    const closeOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (accountTriggerRef.current?.contains(target)) return;
      if (accountPanelRef.current?.contains(target)) return;
      setShowAccountPanel(false);
    };

    document.addEventListener('pointerdown', closeOnOutsidePointer, { capture: true });
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer, { capture: true });
    };
  }, [showAccountPanel]);

  return useMemo(() => (
    <section className="glass-panel moodio-player-panel rounded-[28px] p-5 flex flex-col gap-4 relative">
      <div className="flex items-center justify-between">
        <button
          ref={accountTriggerRef}
          onClick={handleAccountClick}
          className="moodio-account-trigger hover:text-white/85 transition-colors cursor-pointer"
          title={accountTitle}
        >
          <span className={`moodio-account-dot ${accountDotClass}`} />
          <span className="moodio-account-logo">MooDio</span>
          <span className="moodio-account-state">{accountStatusLabel}</span>
        </button>
      </div>

      {showAccountPanel && authStatus === 'logged-in' ? (
        <div ref={accountPanelRef} className="moodio-account-panel">
          <div className="moodio-account-panel-head">
            <span>NETEASE</span>
            <span>ONLINE</span>
          </div>
          <div className="moodio-account-row">
            <span className="moodio-account-label">账号</span>
            <span className="moodio-account-value" title={authNickname || '已登录账号'}>
              {authNickname || '已登录账号'}
            </span>
          </div>
          <div className="moodio-account-row">
            <span className="moodio-account-label">UID</span>
            <span className="moodio-account-value">{authUserId || '—'}</span>
          </div>
          <div className="moodio-account-row">
            <span className="moodio-account-label">歌单</span>
            <span className="moodio-account-value" title={authPlaylistName}>{authPlaylistName}</span>
          </div>
          <div className="moodio-account-actions">
            <button type="button" onClick={onRelogin} className="moodio-account-action">重新登录</button>
            <button type="button" onClick={onLogout} className="moodio-account-action moodio-account-action-danger">退出</button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-col items-center gap-4 pt-1">
        <div className="album-art-shell">
          {shouldShowAlbumCover ? (
            <img src={coverUrl} alt="" className="album-art-image" />
          ) : (
            <div className="album-art-fallback">
              <img
                src="/images/moodio-idle-logo.png"
                alt="MooDio"
                className="moodio-idle-cover-mark"
              />
            </div>
          )}
        </div>

        <div className="w-full flex flex-col items-center gap-1 text-center">
          <div className="w-full max-w-[280px]">
            {shouldShowSongMetadata && currentSong ? (
              <MarqueeText text={currentSong.name} className="moodio-track-title font-dot text-white text-[20px] leading-tight" />
            ) : (
              <span className="moodio-track-title font-dot text-white text-[20px] leading-tight">MooDio</span>
            )}
          </div>
          {shouldShowSongMetadata ? (
            <span className="moodio-track-artist font-dot text-white/58 text-xs truncate max-w-[260px]">{artistLine}</span>
          ) : null}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="progress-track h-[3px] cursor-pointer" onClick={onSeek}>
          <div className="progress-fill h-full transition-all duration-300" style={{ width: `${progressPct}%` }} />
        </div>
        <div className="flex justify-between font-dot text-white/38 text-[11px]">
          <span>{formatTime(currentTime)}</span>
          <span>{duration > 0 ? formatTime(duration) : '--:--'}</span>
        </div>
      </div>

      <div className="moodio-player-controls flex items-center gap-2">
        <div className="moodio-control-spacer flex-1 min-w-0 max-w-[35%]" />
        <div className="flex items-center gap-1 flex-shrink-0">
          <ControlButton label="Previous" onClick={onPlayPrev} icon={<svg width="14" height="14" viewBox="0 0 18 18" fill="currentColor"><rect x="2" y="3" width="2.5" height="12" rx="0.5"/><polygon points="15,3 7,9 15,15"/></svg>} />
          <PlayPauseButton isPlaying={isPlaying} onClick={onTogglePlay} />
          <ControlButton label="Next" onClick={onPlayNext} icon={<svg width="14" height="14" viewBox="0 0 18 18" fill="currentColor"><polygon points="3,3 11,9 3,15"/><rect x="13.5" y="3" width="2.5" height="12" rx="0.5"/></svg>} />
        </div>
      </div>

      <div className="moodio-lyric-stage">
        <SpeechDisplay
          speechMetrics={speechMetrics}
          currentSongName={currentSong?.name ?? null}
          isPlaying={isPlaying}
          lyrics={lyrics}
          currentLyricIdx={currentLyricIdx}
          now={now}
        />
      </div>

      {playlist.length > 0 && (
        <PlaylistPanel
          playlist={playlist}
          playlistIndex={playlistIndex}
          isPlaying={isPlaying}
          onPlayFromPlaylist={onPlayFromPlaylist}
          onToggleLike={onToggleLike}
          onClearUnliked={onClearUnliked}
          onClose={keepPlaylistOpen}
        />
      )}
    </section>
  ), [
    accountDotClass, accountStatusLabel, accountTitle, artistLine, authNickname, authPlaylistName, authStatus, authUserId, coverUrl,
    currentLyricIdx, currentSong, currentTime, duration, handleAccountClick, isPlaying, lyrics, now, onClearUnliked,
    onLogout, onPlayFromPlaylist, onPlayNext, onPlayPrev, onRelogin, onSeek, onToggleLike, onTogglePlay, playlist, playlistIndex,
    progressPct, showAccountPanel, speechMetrics,
  ]);
}

export const PlayerCard = React.memo(PlayerCardInner);
