import React, { useState, useEffect, useRef, useCallback } from 'react';

/* ─── Web Speech API type stubs (Chrome: webkitSpeechRecognition) ─── */
type SpeechRecognitionInstance = any;
import {
  searchSongs,
  getSongUrl,
  getLyric,
  getQRKey,
  createQRCode,
  checkQRStatus,
  getUserAccount,
  getUserPlaylists,
  getLikelist as _getLikelist,
  saveCookie,
  loadCookie,
  clearCookie,
  type SearchSong,
  type LyricLine,
  type UserProfile as _UserProfile,
  type PlaylistItem as _PlaylistItem,
  findCurrentLyricIndex,
} from './services/netease';
import { speak as ttsSpeak, stop as ttsStop, registerMainAudio, isSpeaking as ttsIsSpeaking, preloadToken } from './services/tts';
import { generateTransition } from './services/djTransition';
import {
  analyzeMusicTaste,
  type MusicTasteProfile,
} from './services/tasteAnalyzer';
import {
  streamChat,
  formatChatHistory,
  extractSearchCommands,
} from './services/llm';
import { refillQueue } from './services/radioEngine';

/* ─── Helpers ─────────────────────────────────────────── */
function pad2(n: number): string { return n.toString().padStart(2, '0'); }
function getDayShort(d: Date): string { return ['SUN','MON','TUE','WED','THU','FRI','SAT'][d.getDay()]; }
function getMonthShort(d: Date): string { return ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'][d.getMonth()]; }
function formatTime(s: number): string { return `${Math.floor(s/60)}:${pad2(Math.floor(s%60))}`; }

/** Replace dark/invisible emoji on black background with bright alternatives */
function sanitizeEmoji(text: string): string {
  const DARK_EMOJI_MAP: Record<string, string> = {
    '🖤': '💜', '🌑': '🌙', '⛔': '🚫', '🏴': '🏳️',
    '🔚': '🏁', '💾': '💿', '🔌': '⚡', '🕳️': '🌀',
    '⬛': '🟪', '♠️': '♣️', '🪨': '💎', '🦨': '🐾',
    '📑': '📝', '⛓️': '🔗', '🛢️': '🛢️',
  };
  return text.replace(/[\u{1F000}-\u{1FAFF}]/gu, (emoji) => {
    return DARK_EMOJI_MAP[emoji] || emoji;
  });
}

/* ─── Playlist types ───────────────────────────────────── */
interface PlaylistItem {
  song: SearchSong;
  liked: boolean; // ❤️ favorited — protected from clear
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
  { id: 0, sender: 'md' as const, text: '来了您内，今儿咋样？', time: '' },
];

/* ─── Waveform ────────────────────────────────────────── */
function WaveformBars({ playing }: { playing: boolean }) {
  const bars = useRef(
    Array.from({ length: 40 }, (_, i) => {
      const base = Math.sin(i * 0.5) * 0.5 + 0.5;
      return base * (Math.random() * 0.4 + 0.6);
    })
  );
  return (
    <div className="flex items-end gap-[1px] h-8 w-full px-1">
      {bars.current.map((h, i) => (
        <div
          key={i}
          className={`flex-1 bg-white rounded-[1px] ${playing ? 'wave-bar' : ''}`}
          style={{
            height: `${Math.max(2, h * 28)}px`,
            minHeight: '2px',
            animationDelay: `${(i % 8) * 0.1}s`,
            opacity: playing ? 0.7 + h * 0.3 : 0.3,
          }}
        />
      ))}
    </div>
  );
}

/* ─── Marquee text for long song names ──────────────── */
function MarqueeText({ text, className = '' }: { text: string; className?: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLSpanElement>(null);
  const [shouldScroll, setShouldScroll] = useState(false);

  useEffect(() => {
    const check = () => {
      if (containerRef.current && contentRef.current) {
        setShouldScroll(contentRef.current.scrollWidth > containerRef.current.clientWidth);
      }
    };
    check();
    // Re-check when text changes
    const observer = new ResizeObserver(check);
    if (containerRef.current) observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [text]);

  return (
    <div ref={containerRef} className="marquee-container">
      <span
        ref={contentRef}
        className={`marquee-content ${shouldScroll ? 'scrolling' : ''} ${className}`}
      >
        {shouldScroll ? `${text}    ·    ${text}    ·    ` : text}
      </span>
    </div>
  );
}

/* ─── Control buttons ─────────────────────────────────── */
const ControlButton = React.forwardRef<HTMLButtonElement, {
  label: string; icon: React.ReactNode; active?: boolean; onClick?: () => void;
}>(function ControlButton({ label, icon, active = false, onClick }, ref) {
  return (
    <button ref={ref} onClick={onClick} title={label}
      className={`flex items-center justify-center w-9 h-9 rounded-md transition-all
        ${active
          ? 'bg-white/15 text-white border border-white/30'
          : 'bg-transparent text-white/60 border border-transparent hover:text-white hover:bg-white/10'
        }`}>
      {icon}
    </button>
  );
});

function PlayPauseButton({ isPlaying, onClick }: { isPlaying: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick}
      className="flex items-center justify-center w-12 h-12 rounded-full bg-white/10 border-2 border-white text-white hover:bg-white/20 transition-all">
      {isPlaying
        ? <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><rect x="3" y="2" width="3.5" height="12" rx="1"/><rect x="9.5" y="2" width="3.5" height="12" rx="1"/></svg>
        : <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><polygon points="4,2 14,8 4,14"/></svg>
      }
    </button>
  );
}

/* ─── Lyrics display with waveform background ───────── */
function LyricsDisplay({ lyrics, currentIdx, playing }: {
  lyrics: LyricLine[]; currentIdx: number; playing: boolean;
}) {
  const prev = Math.max(0, currentIdx - 1);
  const next = Math.min(lyrics.length - 1, currentIdx + 1);
  const visible = [...new Set([prev, currentIdx, next])].filter(i => i >= 0);

  return (
    <div className="relative flex flex-col items-center justify-center h-[150px] py-2 gap-1.5 overflow-hidden rounded-lg">
      {/* Waveform as semi-transparent background */}
      <div className="absolute inset-0 flex items-end opacity-20 pointer-events-none">
        <WaveformBars playing={playing} />
      </div>

      {/* Lyrics */}
      {lyrics.length === 0 ? (
        <span className="font-dot text-white/20 text-sm relative z-10">♪</span>
      ) : (
        <div className="relative z-10 flex flex-col items-center gap-1 overflow-hidden">
          {visible.map(idx => (
            <p key={idx}
              className={`font-dot text-center transition-all duration-500 ${
                idx === currentIdx ? 'text-white text-base opacity-100' : 'text-white/30 text-xs opacity-40'
              }`}>
              {lyrics[idx].text}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/* ─── LED Dot-Matrix font ─────────────────────────────── */
const DOT_MATRIX: Record<string, number[][]> = {
  '0': [[0,1,1,1,0],[1,0,0,0,1],[1,0,0,1,1],[1,0,1,0,1],[1,1,0,0,1],[1,0,0,0,1],[0,1,1,1,0]],
  '1': [[0,0,1,0,0],[0,1,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,1,1,1,0]],
  '2': [[0,1,1,1,0],[1,0,0,0,1],[0,0,0,0,1],[0,0,0,1,0],[0,0,1,0,0],[0,1,0,0,0],[1,1,1,1,1]],
  '3': [[1,1,1,1,0],[0,0,0,0,1],[0,0,0,0,1],[0,1,1,1,0],[0,0,0,0,1],[0,0,0,0,1],[1,1,1,1,0]],
  '4': [[0,0,0,1,0],[0,0,1,1,0],[0,1,0,1,0],[1,0,0,1,0],[1,1,1,1,1],[0,0,0,1,0],[0,0,0,1,0]],
  '5': [[1,1,1,1,1],[1,0,0,0,0],[1,1,1,1,0],[0,0,0,0,1],[0,0,0,0,1],[1,0,0,0,1],[0,1,1,1,0]],
  '6': [[0,0,1,1,0],[0,1,0,0,0],[1,0,0,0,0],[1,1,1,1,0],[1,0,0,0,1],[1,0,0,0,1],[0,1,1,1,0]],
  '7': [[1,1,1,1,1],[0,0,0,0,1],[0,0,0,1,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0]],
  '8': [[0,1,1,1,0],[1,0,0,0,1],[1,0,0,0,1],[0,1,1,1,0],[1,0,0,0,1],[1,0,0,0,1],[0,1,1,1,0]],
  '9': [[0,1,1,1,0],[1,0,0,0,1],[1,0,0,0,1],[0,1,1,1,1],[0,0,0,0,1],[0,0,0,1,0],[0,1,1,0,0]],
  ':': [[0,0,0,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,0,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,0,0,0]],
  ' ': [[0,0,0,0,0],[0,0,0,0,0],[0,0,0,0,0],[0,0,0,0,0],[0,0,0,0,0],[0,0,0,0,0],[0,0,0,0,0]],
  'A': [[0,1,1,1,0],[1,0,0,0,1],[1,0,0,0,1],[1,1,1,1,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1]],
  'B': [[1,1,1,1,0],[1,0,0,0,1],[1,0,0,0,1],[1,1,1,1,0],[1,0,0,0,1],[1,0,0,0,1],[1,1,1,1,0]],
  'C': [[0,1,1,1,0],[1,0,0,0,1],[1,0,0,0,0],[1,0,0,0,0],[1,0,0,0,0],[1,0,0,0,1],[0,1,1,1,0]],
  'D': [[1,1,1,0,0],[1,0,0,1,0],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,1,0],[1,1,1,0,0]],
  'E': [[1,1,1,1,1],[1,0,0,0,0],[1,0,0,0,0],[1,1,1,1,0],[1,0,0,0,0],[1,0,0,0,0],[1,1,1,1,1]],
  'F': [[1,1,1,1,1],[1,0,0,0,0],[1,0,0,0,0],[1,1,1,1,0],[1,0,0,0,0],[1,0,0,0,0],[1,0,0,0,0]],
  'G': [[0,1,1,1,0],[1,0,0,0,1],[1,0,0,0,0],[1,0,1,1,1],[1,0,0,0,1],[1,0,0,0,1],[0,1,1,1,0]],
  'H': [[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,1,1,1,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1]],
  'I': [[0,1,1,1,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,1,1,1,0]],
  'J': [[0,0,0,1,1],[0,0,0,0,1],[0,0,0,0,1],[0,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[0,1,1,1,0]],
  'L': [[1,0,0,0,0],[1,0,0,0,0],[1,0,0,0,0],[1,0,0,0,0],[1,0,0,0,0],[1,0,0,0,0],[1,1,1,1,1]],
  'M': [[1,0,0,0,1],[1,1,0,1,1],[1,0,1,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1]],
  'N': [[1,0,0,0,1],[1,1,0,0,1],[1,0,1,0,1],[1,0,0,1,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1]],
  'O': [[0,1,1,1,0],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[0,1,1,1,0]],
  'P': [[1,1,1,1,0],[1,0,0,0,1],[1,0,0,0,1],[1,1,1,1,0],[1,0,0,0,0],[1,0,0,0,0],[1,0,0,0,0]],
  'R': [[1,1,1,1,0],[1,0,0,0,1],[1,0,0,0,1],[1,1,1,1,0],[1,0,1,0,0],[1,0,0,1,0],[1,0,0,0,1]],
  'S': [[0,1,1,1,0],[1,0,0,0,1],[1,0,0,0,0],[0,1,1,1,0],[0,0,0,0,1],[1,0,0,0,1],[0,1,1,1,0]],
  'T': [[1,1,1,1,1],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0]],
  'U': [[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[0,1,1,1,0]],
  'V': [[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[0,1,0,1,0],[0,0,1,0,0]],
  'W': [[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,1,0,1],[1,0,1,0,1],[1,1,0,1,1],[1,0,0,0,1]],
  'Y': [[1,0,0,0,1],[1,0,0,0,1],[0,1,0,1,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0]],
  '|': [[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0]],
};

function DotChar({ char, dotSize = 4, gap = 1 }: { char: string; dotSize?: number; gap?: number }) {
  const bitmap = DOT_MATRIX[char.toUpperCase()] ?? DOT_MATRIX[' '];
  const cols = 5;
  const rows = 7;
  const w = cols * dotSize + (cols - 1) * gap;
  const h = rows * dotSize + (rows - 1) * gap;
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ display: 'block', flexShrink: 0 }}>
      {bitmap.map((row, r) =>
        row.map((lit, c) => (
          <rect
            key={`${r}-${c}`}
            x={c * (dotSize + gap)}
            y={r * (dotSize + gap)}
            width={dotSize}
            height={dotSize}
            rx={dotSize * 0.15}
            fill={lit ? '#ffffff' : 'rgba(255,255,255,0.06)'}
          />
        ))
      )}
    </svg>
  );
}

function DotText({ text, dotSize = 4, gap = 1, charGap = 3 }: {
  text: string; dotSize?: number; gap?: number; charGap?: number;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: `${charGap}px` }}>
      {text.split('').map((ch, i) => (
        <DotChar key={i} char={ch} dotSize={dotSize} gap={gap} />
      ))}
    </div>
  );
}

/* ─── Clock display ───────────────────────────────────── */
function ClockDisplay({ now }: { now: Date }) {
  const timeStr = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  const dayStr = getDayShort(now);
  const dateStr = `${getMonthShort(now)} ${pad2(now.getDate())}`;

  return (
    <div className="flex flex-col items-center justify-center h-[130px] py-3 gap-3">
      <DotText text={timeStr} dotSize={5} gap={1} charGap={4} />
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <DotText text={dayStr} dotSize={2.5} gap={0.8} charGap={2} />
        <DotText text="|" dotSize={2.5} gap={0.8} charGap={2} />
        <DotText text={dateStr} dotSize={2.5} gap={0.8} charGap={2} />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
        <div className="w-2 h-2 rounded-full bg-white on-air-blink" />
        <DotText text="ON AIR" dotSize={2} gap={0.7} charGap={1.5} />
      </div>
    </div>
  );
}

/* ─── Chat bubble (WeChat-style: avatar on left for MD) ── */
function ChatBubble({ message, onSongSelect, onAvatarClick }: {
  message: ChatMessage; onSongSelect: (song: SearchSong) => void; onAvatarClick?: () => void;
}) {
  const isMD = message.sender === 'md';
  return (
    <div className={`flex gap-2 ${isMD ? 'flex-row items-start' : 'flex-row-reverse items-start'}`}>
      {/* Avatar */}
      {isMD ? (
        <button
          onClick={onAvatarClick}
          className="flex-shrink-0 w-6 h-6 rounded-full bg-white/10 border border-white/20 hover:bg-white/20 transition-all flex items-center justify-center mt-0.5"
          title="查看 MD 的音乐品味">
          <span className="text-white font-pixel text-[5px]">MD</span>
        </button>
      ) : (
        <div className="flex-shrink-0 w-6 h-6 rounded-full bg-white/15 border border-white/20 flex items-center justify-center mt-0.5">
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" className="text-white/50">
            <circle cx="6" cy="4" r="2.5"/><path d="M1 11c0-2.5 2.2-4 5-4s5 1.5 5 4"/>
          </svg>
        </div>
      )}

      {/* Bubble content */}
      <div className={`flex flex-col ${isMD ? 'items-start' : 'items-end'} min-w-0 max-w-[calc(100%-34px)]`}>
        <div className={`px-2.5 py-1.5 rounded-xl font-dot text-[11px]
          ${isMD
            ? 'bg-white/10 border border-white/15 text-white rounded-bl-sm'
            : 'bg-white/20 border border-white/25 text-white rounded-br-sm'
          }`}>
          {isMD ? sanitizeEmoji(message.text) : message.text}
          {message.isStreaming && <span className="typing-cursor">▍</span>}
        </div>
        {/* Song choices */}
        {message.songChoices && message.songChoices.length > 0 && (
          <div className={`flex flex-col gap-1 mt-1 ${isMD ? 'items-start' : 'items-end'}`}>
            {message.songChoices.map(song => (
              <button key={song.id}
                onClick={() => onSongSelect(song)}
                className="text-left px-2.5 py-1 rounded-lg bg-white/5 border border-white/15 hover:bg-white/15 transition-all max-w-full">
                <span className="font-dot text-white text-[10px] block truncate">{song.name}</span>
                <span className="font-dot text-white/40 text-[8px] block truncate">
                  {song.artists.map(a => a.name).join(' / ')}
                </span>
              </button>
            ))}
          </div>
        )}
        <span className="font-pixel text-[7px] text-white/30 mt-0.5 px-1">
          {message.time}
        </span>
      </div>
    </div>
  );
}

/* ─── Taste Profile Modal (MD's profile) ─────────────── */
function TasteProfileModal({
  show,
  onClose,
  profile,
  isLoading,
}: {
  show: boolean;
  onClose: () => void;
  profile: MusicTasteProfile | null;
  isLoading: boolean;
}) {
  if (!show) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm"
      onClick={onClose}>
      <div className="bg-neutral-950 border border-white/15 rounded-2xl p-5 w-[340px] max-h-[85vh] overflow-y-auto flex flex-col gap-4"
        onClick={e => e.stopPropagation()}>

        {/* Header */}
        <div className="flex items-center justify-between">
          <span className="font-pixel text-white text-[10px] tracking-wider">MD&apos;S TASTE</span>
          <button onClick={onClose} className="text-white/30 hover:text-white/60 transition-all">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <line x1="3" y1="3" x2="13" y2="13"/><line x1="13" y1="3" x2="3" y2="13"/>
            </svg>
          </button>
        </div>

        {isLoading ? (
          <div className="flex flex-col items-center justify-center py-12 gap-3">
            <div className="w-8 h-8 border-2 border-white/30 border-t-white rounded-full animate-spin" />
            <span className="font-dot text-white/50 text-xs">Analyzing taste...</span>
          </div>
        ) : profile ? (
          <>
            {/* Personality */}
            <div className="bg-white/5 rounded-xl p-4 border border-white/10 text-center">
              <span className="font-pixel text-white/40 text-[8px] tracking-wider block mb-2">MUSIC PERSONA</span>
              <span className="font-dot text-white text-sm leading-relaxed">{profile.personality}</span>
            </div>

            {/* Tag Cloud */}
            <div className="flex flex-wrap gap-2 justify-center">
              {profile.tagCloud.map(tag => (
                <span key={tag} className="px-3 py-1 rounded-full bg-white/10 border border-white/15 font-dot text-white/70 text-xs">
                  #{tag}
                </span>
              ))}
            </div>

            {/* Genre Distribution */}
            <div className="flex flex-col gap-2">
              <span className="font-pixel text-white/40 text-[8px] tracking-wider">GENRE MAP</span>
              {profile.genres.map(g => (
                <div key={g.label} className="flex flex-col gap-1">
                  <div className="flex justify-between font-dot text-xs">
                    <span className="text-white/70">{g.label}</span>
                    <span className="text-white/40">{g.percentage}%</span>
                  </div>
                  <div className="w-full h-[3px] bg-white/5 rounded-full overflow-hidden">
                    <div className="h-full bg-white/60 rounded-full transition-all duration-500"
                      style={{ width: `${g.percentage}%` }} />
                  </div>
                </div>
              ))}
            </div>

            {/* Era Distribution */}
            <div className="flex flex-col gap-2">
              <span className="font-pixel text-white/40 text-[8px] tracking-wider">ERA SPECTRUM</span>
              <div className="flex items-end gap-1 h-16">
                {profile.eras.map(e => (
                  <div key={e.era} className="flex-1 flex flex-col items-center gap-1">
                    <div className="w-full bg-white/40 rounded-t"
                      style={{ height: `${Math.max(4, e.percentage * 1.5)}px` }} />
                    <span className="font-dot text-white/40 text-[7px]">{e.era.replace('年代', '').replace('前', '<')}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Mood Tags */}
            {profile.moods.length > 0 && (
              <div className="flex flex-col gap-2">
                <span className="font-pixel text-white/40 text-[8px] tracking-wider">MOOD PALETTE</span>
                <div className="flex flex-wrap gap-2">
                  {profile.moods.map(m => (
                    <span key={m.tag} className="px-3 py-1 rounded-full border border-white/20 font-dot text-xs"
                      style={{ opacity: 0.4 + m.weight * 0.006 }}>
                      {m.tag}
                      <span className="text-white/30 ml-1">{m.weight}%</span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Top Artists */}
            <div className="flex flex-col gap-2">
              <span className="font-pixel text-white/40 text-[8px] tracking-wider">TOP ARTISTS</span>
              {profile.topArtists.slice(0, 5).map((a, i) => (
                <div key={a.id} className="flex items-center gap-3 px-2 py-1.5 rounded-md bg-white/5">
                  <span className="font-pixel text-white/20 text-[8px] w-3">{i + 1}</span>
                  <span className="font-dot text-white text-xs flex-1">{a.name}</span>
                  <span className="font-dot text-white/30 text-[10px]">{a.songCount}首</span>
                </div>
              ))}
            </div>

            {/* Stats */}
            <div className="flex justify-between px-2 pt-1 border-t border-white/5">
              <span className="font-dot text-white/30 text-[10px]">分析了 {profile.totalSongs} 首歌</span>
              <span className="font-dot text-white/30 text-[10px]">{new Date(profile.analyzedAt).toLocaleDateString()}</span>
            </div>
          </>
        ) : (
          <div className="text-center py-8">
            <span className="font-dot text-white/40 text-xs">No taste data yet</span>
          </div>
        )}
      </div>
    </div>
  );
}

/* ─── QR Login Modal (only when cookie expired) ──────── */
function QRLoginModal({
  show,
  qrImg,
  qrStatus,
  onClose,
  onRefresh,
}: {
  show: boolean;
  qrImg: string;
  qrStatus: 'idle' | 'loading' | 'waiting' | 'scanned' | 'expired' | 'success';
  onClose: () => void;
  onRefresh: () => void;
}) {
  if (!show) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm"
      onClick={onClose}>
      <div className="bg-neutral-950 border border-white/15 rounded-2xl p-6 w-[300px] flex flex-col items-center gap-4"
        onClick={e => e.stopPropagation()}>

        <span className="font-pixel text-white text-[10px] tracking-wider">SCAN TO LOGIN</span>
        <div className="w-44 h-44 bg-white rounded-xl p-2 flex items-center justify-center">
          {qrStatus === 'loading' ? (
            <span className="font-dot text-black/40 text-xs">Loading...</span>
          ) : qrImg ? (
            <img src={qrImg} alt="QR Code" className="w-full h-full" />
          ) : (
            <span className="font-dot text-black/40 text-xs">No QR</span>
          )}
        </div>
        <div className="flex flex-col items-center gap-1.5">
          {qrStatus === 'waiting' && (
            <span className="font-dot text-white/60 text-xs">打开网易云APP扫码</span>
          )}
          {qrStatus === 'scanned' && (
            <span className="font-dot text-white text-xs animate-pulse">请在手机上确认登录</span>
          )}
          {qrStatus === 'expired' && (
            <button onClick={onRefresh}
              className="font-dot text-xs text-white/60 hover:text-white transition-all underline">
              二维码已过期，点击刷新
            </button>
          )}
          {qrStatus === 'success' && (
            <span className="font-dot text-white text-xs">登录成功 ✓</span>
          )}
        </div>
        <button onClick={onClose}
          className="font-dot text-white/30 hover:text-white/60 text-xs transition-all">
          关闭
        </button>
      </div>
    </div>
  );
}

/* ─── Main App ────────────────────────────────────────── */
export default function App() {
  const [now, setNow] = useState(new Date());

  // Player state
  const audioRef = useRef<HTMLAudioElement>(new Audio());
  // Register main player audio with TTS for ducking
  registerMainAudio(audioRef.current);
  preloadToken(); // Pre-fetch Baidu TTS token so first speak() is instant
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [currentSong, setCurrentSong] = useState<SearchSong | null>(null);
  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [currentLyricIdx, setCurrentLyricIdx] = useState(-1);
  const [isLoading, setIsLoading] = useState(false);
  const [isListening, setIsListening] = useState(false); // 语音输入状态

  // Playlist (queue with favorites) — persisted to localStorage
  const [playlist, setPlaylist] = useState<PlaylistItem[]>(() => {
    try {
      const saved = localStorage.getItem('moodio_playlist');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch { /* ignore corrupt data */ }
    return [];
  });
  const [playlistIndex, setPlaylistIndex] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('moodio_playlist_index');
      if (saved !== null) {
        const idx = Math.max(-1, parseInt(saved, 10));
        // Validate against playlist length — will be checked again after both states initialize
        const playlistSaved = localStorage.getItem('moodio_playlist');
        if (playlistSaved) {
          const parsed = JSON.parse(playlistSaved);
          if (Array.isArray(parsed) && idx >= parsed.length) return parsed.length - 1;
        }
        return idx;
      }
    } catch { /* ignore */ }
    return -1;
  });

  // Persist playlist to localStorage on every change
  useEffect(() => {
    if (playlist.length > 0) {
      localStorage.setItem('moodio_playlist', JSON.stringify(playlist));
    } else {
      localStorage.removeItem('moodio_playlist');
    }
    localStorage.setItem('moodio_playlist_index', String(playlistIndex));
  }, [playlist, playlistIndex]);

  // Playlist panel toggle
  const [showPlaylistPanel, setShowPlaylistPanel] = useState(false);
  const playlistPanelRef = useRef<HTMLDivElement>(null);

  // Click outside to close playlist panel (exclude the playlist toggle button itself)
  const playlistToggleRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!showPlaylistPanel) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      const insidePanel = playlistPanelRef.current?.contains(target);
      const insideToggle = playlistToggleRef.current?.contains(target);
      if (!insidePanel && !insideToggle) {
        setShowPlaylistPanel(false);
      }
    };
    // Delay to avoid the opening click itself
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside);
    }, 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showPlaylistPanel]);

  // Restore currentSong from playlist on page load
  useEffect(() => {
    if (!currentSong && playlist.length > 0 && playlistIndex >= 0 && playlistIndex < playlist.length) {
      const song = playlist[playlistIndex].song;
      setCurrentSong(song);
      // Pre-load audio src so play button works (don't auto-play)
      getSongUrl(song.id).then(url => {
        if (url) {
          const audio = audioRef.current;
          audio.src = url;
          audio.currentTime = 0;
          getLyric(song.id).then(l => { if (l.length > 0) setLyrics(l); });
        }
      }).catch(() => {});
    }
  }, []); // only on mount

  // Greeting: speak on first load (must wait for user interaction due to autoplay policy)
  const hasGreeted = useRef(false);
  useEffect(() => {
    if (hasGreeted.current) return;

    let cleanup = false;

    const speakGreeting = async () => {
      if (hasGreeted.current || cleanup) return;
      try {
        await ttsSpeak('来了您内，今儿咋样？');
        hasGreeted.current = true;
        // Success — remove listeners
        document.removeEventListener('click', speakGreeting);
        document.removeEventListener('keydown', speakGreeting);
        document.removeEventListener('touchstart', speakGreeting);
      } catch {
        // Autoplay blocked or other error — keep listeners, retry on next interaction
        console.log('[Greeting] TTS not ready yet, will retry on next interaction');
      }
    };

    // Try after a short delay — works if user already interacted
    const timer = setTimeout(speakGreeting, 1500);

    // Fallback: wait for first user interaction
    document.addEventListener('click', speakGreeting);
    document.addEventListener('keydown', speakGreeting);
    document.addEventListener('touchstart', speakGreeting);

    return () => {
      cleanup = true;
      clearTimeout(timer);
      document.removeEventListener('click', speakGreeting);
      document.removeEventListener('keydown', speakGreeting);
      document.removeEventListener('touchstart', speakGreeting);
    };
  }, []);

  // Chat state
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>(INITIAL_CHAT);
  const [chatInput, setChatInput] = useState('');
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Login state (silent — only shows QR when cookie expired)
  const [showQRLogin, setShowQRLogin] = useState(false);
  const [qrImg, setQrImg] = useState('');
  const [qrStatus, setQrStatus] = useState<'idle' | 'loading' | 'waiting' | 'scanned' | 'expired' | 'success'>('idle');
  const qrPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // MD taste profile
  const [tasteProfile, setTasteProfile] = useState<MusicTasteProfile | null>(null);
  const [showTaste, setShowTaste] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const isRadioMode = true; // 电台模式始终开启
  const isRefilling = useRef(false); // 防止重复续播
  const radioRefillRef = useRef<() => void>(() => {}); // 电台续播函数引用

  /* ── Playlist helpers ── */
  const toggleLike = (index: number) => {
    setPlaylist(prev => prev.map((item, i) =>
      i === index ? { ...item, liked: !item.liked } : item
    ));
  };

  const clearUnliked = () => {
    const kept = playlist.filter(item => item.liked);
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
  };


  /** Handle song selection from chat — add to playlist and play */
  const handleSongSelect = (song: SearchSong) => {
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
  };

  const playFromPlaylist = (index: number) => {
    if (index < 0 || index >= playlist.length) return;
    setPlaylistIndex(index);
    playSong(playlist[index].song);
  };
  function addMDMessage(text: string, songChoices?: SearchSong[]) {
    const t = new Date();
    setChatMessages(prev => [
      ...prev,
      { id: Date.now(), sender: 'md' as const, text, time: `${pad2(t.getHours())}:${pad2(t.getMinutes())}`, songChoices }
    ]);
  }

  /* ── Auto-login on mount ── */
  useEffect(() => {
    const controller = new AbortController();
    const cookie = loadCookie();
    if (!cookie) {
      // No cookie — trigger QR login
      triggerQRLogin();
      return;
    }
    getUserAccount(controller.signal)
      .then(data => {
        if (data.code === 200 && data.profile) {
          getUserPlaylists(data.profile.userId).then(() => {}).catch(() => {});
          // Auto-analyze taste on login
          handleAnalyzeTaste(data.profile.userId);
        } else {
          clearCookie();
          triggerQRLogin();
        }
      })
      .catch(err => {
        if (err instanceof DOMException && err.name === 'AbortError') return; // StrictMode unmount — ignore
        clearCookie();
        triggerQRLogin();
      });
    return () => controller.abort(); // Cleanup: cancel in-flight requests on unmount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
            if (result.cookie) saveCookie(result.cookie);
            const accountData = await getUserAccount();
            if (accountData.code === 200 && accountData.profile) {
              setTimeout(() => setShowQRLogin(false), 1200);
              handleAnalyzeTaste(accountData.profile.userId);
            }
          }
        } catch { /* ignore poll errors */ }
      }, 3000);
    } catch {
      setQrStatus('expired');
    }
  }, []);

  /* ── Cleanup polling on unmount ── */
  useEffect(() => {
    return () => {
      if (qrPollRef.current) clearInterval(qrPollRef.current);
    };
  }, []);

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

  /* ── Clock ── */
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  /* ── Load & play song ── */
  const playSong = useCallback(async (song: SearchSong) => {
    // Stop TTS when playing a new song
    ttsStop();
    setIsLoading(true);
    setCurrentSong(song);
    setLyrics([]);
    setCurrentLyricIdx(-1);

    try {
      const [url, lyricLines] = await Promise.all([
        getSongUrl(song.id),
        getLyric(song.id),
      ]);

      if (!url) {
        console.warn('Song unavailable:', song.name);
        addMDMessage(`"${song.name}" 暂时无法播放，可能需要 VIP 或已下架`);
        setIsLoading(false);
        return;
      }

      const audio = audioRef.current;
      audio.src = url;
      audio.currentTime = 0;
      setLyrics(lyricLines);
      await audio.play();
    } catch (err) {
      console.error('playSong error:', err);
      // Common causes: expired URL (20min TTL), autoplay blocked, or network error
      // Try refreshing the URL once before giving up
      try {
        const freshUrl = await getSongUrl(song.id);
        if (freshUrl) {
          const audio = audioRef.current;
          audio.src = freshUrl;
          audio.currentTime = 0;
          await audio.play();
          return;
        }
      } catch {
        // Refresh also failed
      }
      addMDMessage(`"${song.name}" 播放出错，换一首试试？`);
    } finally {
      setIsLoading(false);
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
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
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

        // Smart Radio: if approaching end, refill in background
        if (isRadioMode && nextIdx >= playlist.length - 2 && !isRefilling.current) {
          radioRefillRef.current();
        }
      } else if (isRadioMode && !isRefilling.current) {
        // End of playlist + radio mode on → auto-refill
        radioRefillRef.current();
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
  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio.src) return;
    isPlaying ? audio.pause() : audio.play();
  };

  /* ── Seek ── */
  const handleSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    const audio = audioRef.current;
    if (!audio.src || !duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    audio.currentTime = ((e.clientX - rect.left) / rect.width) * duration;
  };

  /* ── Previous / Next (based on playlist) ── */
  const playPrev = () => {
    if (playlist.length === 0 || playlistIndex < 0) return;
    const prevIdx = playlistIndex <= 0 ? playlist.length - 1 : playlistIndex - 1;
    setPlaylistIndex(prevIdx);
    playSong(playlist[prevIdx].song);
  };

  const playNext = () => {
    if (playlist.length === 0 || playlistIndex < 0) return;
    // Wrap to first song when at the end
    const nextIdx = playlistIndex >= playlist.length - 1 ? 0 : playlistIndex + 1;
    setPlaylistIndex(nextIdx);
    playSong(playlist[nextIdx].song);
  };

  /* ── Chat: intelligent message handling ── */
  function handleSendMessage() {
    const trimmed = chatInput.trim();
    if (!trimmed) return;
    const t = new Date();
    setChatMessages(prev => [
      ...prev,
      { id: Date.now(), sender: 'user' as const, text: trimmed, time: `${pad2(t.getHours())}:${pad2(t.getMinutes())}` }
    ]);
    setChatInput('');

    // All input goes to LLM — MD decides intent and outputs [SEARCH:] if needed
    handleLLMChat(trimmed);
  }

  /** Handle LLM-based chat with streaming */
  async function handleLLMChat(userText: string) {
    // Create a placeholder MD message for streaming
    const streamMsgId = Date.now();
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
        },
        onDone: (fullText) => {
          // Extract [SEARCH:], [CLEAR], [SKIP] commands
          const { cleanText, searches, hasClear, hasSkip } = extractSearchCommands(fullText);

          // If cleanText is empty (only commands with no chat text), remove the placeholder
          if (!cleanText) {
            setChatMessages(prev => prev.filter(m => m.id !== streamMsgId));
          } else {
            // Finalize the message
            setChatMessages(prev => prev.map(m =>
              m.id === streamMsgId ? { ...m, text: cleanText, isStreaming: false } : m
            ));
            // TTS: speak MD's reply
            ttsSpeak(cleanText);

            // Only auto-play if there are no [SEARCH:] commands
            // (handleSearchFromLLM will handle playing when searches are present)
            if (searches.length === 0) {
              // After TTS finishes, if nothing is playing and playlist has songs, auto-play
              const checkAndAutoPlay = async () => {
                // Give TTS time to start up (token fetch + audio buffer)
                await new Promise(r => setTimeout(r, 1000));
                // Wait for TTS to finish (poll every 300ms, max 15s)
                for (let i = 0; i < 50; i++) {
                  await new Promise(r => setTimeout(r, 300));
                  if (!ttsIsSpeaking()) break;
                }
                // If still not playing and we have a playlist, start it
                const audio = audioRef.current;
                if (audio.paused && playlist.length > 0) {
                  const idx = playlistIndex >= 0 ? playlistIndex : 0;
                  if (idx < playlist.length) {
                    console.log('[AutoPlay] TTS done, nothing playing — auto-starting playlist');
                    setPlaylistIndex(idx);
                    playSong(playlist[idx].song);
                  }
                }
              };
              checkAndAutoPlay();
            }
          }

          // Execute playlist commands
          if (hasClear) clearUnliked();
          if (searches.length > 0) {
            // Wait for TTS to finish before playing searched songs
            (async () => {
              await waitForTTSFinish(30000);
              handleSearchFromLLM(searches);
            })();
          } else if (hasSkip) {
            // Wait for TTS to finish before skipping
            (async () => {
              await waitForTTSFinish(30000);
              playNext();
            })();
          }
        },
        onError: (err) => {
          console.error('LLM error:', err);
          setChatMessages(prev => prev.map(m =>
            m.id === streamMsgId
              ? { ...m, text: '啊，脑子短路了，再说一次？😅', isStreaming: false }
              : m
          ));
        },
      },
      playlistInfo,
    );
  }

  /** DJ Transition: 播报串词后播放下一首 */
  async function playTransitionThenNext(
    prevSong: { name: string; artists: { name: string }[] },
    nextSong: { name: string; artists: { name: string }[] },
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
      const msgId = Date.now();
      const now = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
      setChatMessages(prev => [...prev, {
        id: msgId,
        sender: 'md' as const,
        text: `🎵 ${transitionText}`,
        time: now,
        isStreaming: false,
      }]);

      // TTS 播报串词
      ttsSpeak(transitionText);

      // 等串词播完再切歌（最多等 30 秒）
      await waitForTTSFinish(30000);

      // 播放下一首
      setPlaylistIndex(nextIdx);
      playSong(nextSong as any);
    } catch (err) {
      console.error('[DJ Transition] Error, playing next directly:', err);
      // 出错直接切歌
      setPlaylistIndex(nextIdx);
      playSong(nextSong as any);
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
      // 给 TTS 足够的启动时间（token获取 + 音频缓冲）
      setTimeout(check, 1000);
    });
  }

  /** Smart Radio: auto-refill playlist when running low */
  async function handleRadioRefill() {
    if (isRefilling.current) return;
    isRefilling.current = true;

    try {
      const playedIds = new Set(playlist.map(p => p.song.id));
      // Collect recent song IDs (last 10 played) for simi-song strategy
      const recentSongIds = playlist.slice(-10).map(p => p.song.id);
      const result = await refillQueue(3, playedIds, tasteProfile, recentSongIds);

      if (result.songs.length > 0) {
        const newItems = result.songs.map(s => ({ song: s, liked: false }));
        // Append to playlist
        setPlaylist(prev => [...prev, ...newItems]);
        // Auto-play first new song with transition
        const firstNewIdx = playlist.length;
        const prevSong = playlistIndex >= 0 ? playlist[playlistIndex].song : null;
        if (prevSong) {
          playTransitionThenNext(prevSong, result.songs[0], firstNewIdx);
        } else {
          setPlaylistIndex(firstNewIdx);
          playSongWithFallback([...playlist, ...newItems], firstNewIdx);
        }
        console.log('[Radio] Refilled with', result.songs.length, 'songs, keyword:', result.keyword);
      } else {
        // Nothing found — stop
        setIsPlaying(false);
        setCurrentTime(0);
      }
    } catch (err) {
      console.error('[Radio] Refill failed:', err);
      setIsPlaying(false);
      setCurrentTime(0);
    } finally {
      isRefilling.current = false;
    }
  }

  // Keep ref in sync so onEnded can call the latest version
  radioRefillRef.current = handleRadioRefill;

  /** Handle search triggered by LLM's [SEARCH:xxx] commands */
  async function handleSearchFromLLM(queries: string[]) {
    if (queries.length === 0) return;

    const allFound: SearchSong[] = [];

    for (const query of queries) {
      try {
        const songs = await searchSongs(query, 10);
        const parts = query.trim().split(/\s+/);
        const isArtistOnly = parts.length === 1; // e.g. [SEARCH:颜人中]

        if (songs.length > 0) {
          if (isArtistOnly) {
            // Search keyword is just an artist name — find results where artist matches
            const artistKeyword = parts[0].toLowerCase();
            const matched = songs.find(s =>
              s.artists.some(a => a.name.toLowerCase().includes(artistKeyword) || artistKeyword.includes(a.name.toLowerCase()))
            );
            allFound.push(matched || songs[0]);
          } else {
            // "歌手名 歌名" format — also verify artist match for top results
            const artistKeyword = parts[0].toLowerCase();
            const songKeyword = parts.slice(1).join(' ').toLowerCase();
            // Find best match: artist name matches AND song name is closest
            const ranked = [...songs].sort((a, b) => {
              const aArtistMatch = a.artists.some(ar => ar.name.toLowerCase().includes(artistKeyword)) ? 1 : 0;
              const bArtistMatch = b.artists.some(ar => ar.name.toLowerCase().includes(artistKeyword)) ? 1 : 0;
              if (aArtistMatch !== bArtistMatch) return bArtistMatch - aArtistMatch;
              const aNameMatch = a.name.toLowerCase().includes(songKeyword) ? 1 : 0;
              const bNameMatch = b.name.toLowerCase().includes(songKeyword) ? 1 : 0;
              return bNameMatch - aNameMatch;
            });
            allFound.push(ranked[0]);
          }
        } else {
          // If "歌手名 歌名" search found nothing, try just the song name
          if (parts.length >= 2) {
            const songNameOnly = parts.slice(1).join(' ');
            const retrySongs = await searchSongs(songNameOnly, 5);
            if (retrySongs.length > 0) {
              // Still try to match the original artist
              const artistKeyword = parts[0].toLowerCase();
              const matched = retrySongs.find(s =>
                s.artists.some(a => a.name.toLowerCase().includes(artistKeyword))
              );
              allFound.push(matched || retrySongs[0]);
            }
          }
        }
      } catch (err) {
        console.error('Search failed for query:', query, err);
      }
    }

    if (allFound.length === 0) {
      console.warn('No songs found for queries:', queries);
      return;
    }

    // Add songs to playlist — insert after current position, not append to end
    const newItems: PlaylistItem[] = allFound.map(song => ({ song, liked: false }));
    const insertStart = playlistIndex >= 0 ? playlistIndex + 1 : playlist.length;

    // Build the new list BEFORE setState (use current state + new items)
    // so playSongWithFallback gets the correct list immediately
    const newList = [...playlist];
    newList.splice(insertStart, 0, ...newItems);

    setPlaylist(newList);
    setPlaylistIndex(insertStart);
    playSongWithFallback(newList, insertStart);

    console.log(`Added ${allFound.length} songs to playlist`);
  }

  /** Play a song from playlist, auto-fallback to next on failure */
  async function playSongWithFallback(items: PlaylistItem[], startIndex: number) {
    // Wait for TTS to finish before starting music
    await waitForTTSFinish(30000);

    for (let i = startIndex; i < items.length; i++) {
      const song = items[i].song;
      setIsLoading(true);
      setCurrentSong(song);
      setLyrics([]);
      setCurrentLyricIdx(-1);

      try {
        const [url, lyricLines] = await Promise.all([
          getSongUrl(song.id),
          getLyric(song.id),
        ]);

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
        await audio.play();
        setIsLoading(false);
        return;
      } catch (err) {
        console.error('playSongWithFallback error:', err);
        // Try refreshing the URL once (may have expired — 20min TTL)
        try {
          const freshUrl = await getSongUrl(song.id);
          if (freshUrl) {
            const audio = audioRef.current;
            audio.src = freshUrl;
            audio.currentTime = 0;
            setPlaylistIndex(i);
            await audio.play();
            setIsLoading(false);
            return;
          }
        } catch {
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

  /* ── Voice input (Web Speech API) ── */
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);

  const toggleVoiceInput = useCallback(() => {
    // Stop if already listening
    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }

    const SpeechRecognitionAPI = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognitionAPI) {
      addMDMessage('你的浏览器不支持语音输入 😅');
      return;
    }

    const recognition = new SpeechRecognitionAPI();
    recognition.lang = 'zh-CN';
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      setIsListening(true);
    };

    recognition.onresult = (event: any) => {
      const result = event.results[event.results.length - 1];
      const transcript = result[0].transcript;
      setChatInput(transcript);

      // If final result, auto-send
      if (result.isFinal && transcript.trim()) {
        // Delay to allow state update
        setTimeout(() => {
          const t = new Date();
          setChatMessages(prev => [
            ...prev,
            { id: Date.now(), sender: 'user' as const, text: transcript.trim(), time: `${pad2(t.getHours())}:${pad2(t.getMinutes())}` }
          ]);
          setChatInput('');
          handleLLMChat(transcript.trim());
        }, 100);
      }
    };

    recognition.onerror = (event: any) => {
      console.warn('[VoiceInput] Error:', event.error);
      setIsListening(false);
      if (event.error === 'not-allowed') {
        addMDMessage('麦克风权限被拒绝了，去浏览器设置里开一下');
      }
    };

    recognition.onend = () => {
      setIsListening(false);
    };

    recognitionRef.current = recognition;
    recognition.start();
  }, [isListening]);

  const progressPct = duration > 0 ? (currentTime / duration) * 100 : 0;

  /* ─── Render ─── */
  return (
    <div className="h-screen bg-black dot-pattern flex justify-center overflow-hidden">
      <div className="w-full max-w-[400px] h-full flex flex-col px-4 pt-2 pb-2 gap-2">

        {/* ── Player card (compact) ── */}
        <section className="bg-white/5 rounded-xl border border-white/10 p-4 flex flex-col gap-2 relative">

          {/* Logo row */}
          <div className="flex items-center justify-between">
            <button
              onClick={() => {
                clearCookie();
                triggerQRLogin();
              }}
              className="font-pixel text-white text-xs tracking-wider hover:text-white/80 transition-colors cursor-pointer"
              title="Click to login / switch account">
              MooDio
            </button>
            <span className="font-pixel text-white/50 text-[7px] tracking-wider flex-shrink-0">
              {isLoading ? 'LOADING' : isPlaying ? 'PLAYING' : currentSong ? 'PAUSED' : ''}
            </span>
          </div>

          {/* Display area: lyrics when playing, clock when paused or no song */}
          {(currentSong && isPlaying)
            ? <LyricsDisplay
                lyrics={lyrics}
                currentIdx={currentLyricIdx}
                playing={isPlaying}
              />
            : <ClockDisplay now={now} />
          }

          {/* Controls: three-column centered layout */}
          <div className="flex items-center gap-2">
            {/* Left: Song info in one horizontal line with marquee */}
            <div className="flex-1 min-w-0 max-w-[35%] flex items-center">
              {currentSong ? (
                <div className="marquee-container w-full" style={{ lineHeight: '1.2' }}>
                  <MarqueeText
                    text={`${currentSong.name}  ·  ${currentSong.artists.map(a => a.name).join(' / ')}`}
                    className="font-dot text-white text-[10px]"
                  />
                </div>
              ) : (
                <span className="font-dot text-white/20 text-[10px]">MooDio Radio</span>
              )}
            </div>

            {/* Center: Main playback controls */}
            <div className="flex items-center gap-1 flex-shrink-0">
              <ControlButton label="Previous" onClick={playPrev}
                icon={<svg width="14" height="14" viewBox="0 0 18 18" fill="currentColor"><rect x="2" y="3" width="2.5" height="12" rx="0.5"/><polygon points="15,3 7,9 15,15"/></svg>}
              />
              <PlayPauseButton isPlaying={isPlaying} onClick={togglePlay} />
              <ControlButton label="Next" onClick={playNext}
                icon={<svg width="14" height="14" viewBox="0 0 18 18" fill="currentColor"><polygon points="3,3 11,9 3,15"/><rect x="13.5" y="3" width="2.5" height="12" rx="0.5"/></svg>}
              />
            </div>

            {/* Right: Like + Playlist buttons */}
            <div className="flex-1 min-w-0 max-w-[35%] flex items-center justify-end gap-1.5">
              {/* Like / Favorite button */}
              <ControlButton
                label={currentSong && playlist[playlistIndex]?.liked ? 'Unlike' : 'Like'}
                active={currentSong ? playlist[playlistIndex]?.liked : false}
                onClick={() => {
                  if (currentSong && playlistIndex >= 0 && playlistIndex < playlist.length) {
                    toggleLike(playlistIndex);
                  }
                }}
                icon={
                  <svg width="14" height="14" viewBox="0 0 16 16"
                    fill={currentSong && playlist[playlistIndex]?.liked ? 'currentColor' : 'none'}
                    stroke="currentColor" strokeWidth="1.5">
                    <path d="M8 13.5s-6-4-6-7.5C2 3.5 3.5 2 5 2c1 0 2 .5 3 1.5C9 2.5 10 2 11 2c1.5 0 3 1.5 3 4 0 3.5-6 7.5-6 7.5z"/>
                  </svg>
                }
              />
              {/* Playlist toggle button */}
              <ControlButton label="Playlist" active={showPlaylistPanel}
                ref={playlistToggleRef}
                onClick={() => setShowPlaylistPanel(prev => !prev)}
                icon={
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
                    <line x1="2" y1="3" x2="14" y2="3"/>
                    <line x1="2" y1="7" x2="10" y2="7"/>
                    <line x1="2" y1="11" x2="8" y2="11"/>
                    <circle cx="13" cy="10" r="2.5" fill="none"/>
                  </svg>
                }
              />
            </div>
          </div>

          {/* Progress bar */}
          <div className="flex flex-col gap-1">
            <div className="progress-track h-[2px] cursor-pointer" onClick={handleSeek}>
              <div className="progress-fill h-full transition-all duration-300" style={{ width: `${progressPct}%` }} />
            </div>
            <div className="flex justify-between font-dot text-white/30 text-[10px]">
              <span>{formatTime(currentTime)}</span>
              <span>{duration > 0 ? formatTime(duration) : '--:--'}</span>
            </div>
          </div>

          {/* ── Playlist floating panel (attached to player card) ── */}
          {showPlaylistPanel && playlist.length > 0 && (
            <div ref={playlistPanelRef} className="backdrop-blur-xl bg-black/70 rounded-xl border border-white/15 shadow-2xl max-h-[200px] flex flex-col animate-slide-up">
              <div className="flex items-center justify-between px-3 py-1.5 border-b border-white/10">
                <span className="font-pixel text-white/50 text-[7px] tracking-wider">PLAYLIST</span>
                <div className="flex items-center gap-2">
                  <span className="font-dot text-white/30 text-[8px]">{playlist.length} 首</span>
                  {playlist.some(item => !item.liked) && (
                    <button onClick={clearUnliked}
                      className="font-dot text-white/30 text-[8px] hover:text-white/70 transition-colors">
                      🧹 清理
                    </button>
                  )}
                </div>
              </div>
              <div className="flex-1 overflow-y-auto px-2 py-1">
                {playlist.map((item, idx) => (
                  <div key={`${item.song.id}-${idx}`}
                    className={`flex items-center gap-2 px-1.5 py-1 rounded-md group cursor-pointer transition-all
                      ${idx === playlistIndex ? 'bg-white/10' : 'hover:bg-white/5'}`}
                    onClick={() => { playFromPlaylist(idx); setShowPlaylistPanel(false); }}>
                    <span className="w-3 text-center flex-shrink-0">
                      {idx === playlistIndex && isPlaying
                        ? <span className="inline-block w-2 h-2 rounded-full bg-white on-air-blink" />
                        : <span className="font-dot text-white/20 text-[8px]">{idx + 1}</span>
                      }
                    </span>
                    <div className="flex-1 min-w-0">
                      <span className={`font-dot text-[10px] block truncate ${
                        idx === playlistIndex ? 'text-white' : 'text-white/50'
                      }`}>{item.song.name}</span>
                      <span className="font-dot text-white/25 text-[7px] block truncate">
                        {item.song.artists.map(a => a.name).join(' / ')}
                      </span>
                    </div>
                    <button
                      onClick={(e) => { e.stopPropagation(); toggleLike(idx); }}
                      className={`flex-shrink-0 transition-all opacity-60 hover:opacity-100
                        ${item.liked ? 'text-white' : 'text-white/20'}`}>
                      <svg width="10" height="10" viewBox="0 0 12 12"
                        fill={item.liked ? 'currentColor' : 'none'}
                        stroke="currentColor" strokeWidth="1.2">
                        <path d="M6 10s-4.5-3-4.5-5.5C1.5 2.5 3 1 4.5 1.5 5.3 1.8 6 2.5 6 2.5s.7-.7 1.5-1C9 1 10.5 2.5 10.5 4.5 10.5 7 6 10 6 10z"/>
                      </svg>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* ── Chat window (MD) — expanded with flex-1 ── */}
        <section className="bg-white/5 rounded-xl border border-white/10 flex flex-col overflow-hidden flex-1 min-h-0">
          <div className="flex-1 overflow-y-auto px-3 py-3 flex flex-col gap-3 min-h-0">
            {chatMessages.map(msg => (
              <ChatBubble
                key={msg.id}
                message={msg}
                onSongSelect={handleSongSelect}
                onAvatarClick={() => { if (tasteProfile) setShowTaste(true); }}
              />
            ))}
            <div ref={chatEndRef}/>
          </div>
          <div className="px-3 py-2.5 border-t border-white/10">
            <div className="flex items-center gap-2 bg-white/5 rounded-full px-4 py-2 border border-white/10">
              <input
                type="text"
                value={chatInput}
                onChange={e => setChatInput(e.target.value)}
                onKeyDown={handleChatKeyDown}
                placeholder="干啥呢，跟我bb两句？"
                className="flex-1 bg-transparent outline-none font-dot text-sm text-white placeholder:text-white/30"
              />
              {/* 🎤 Voice input button */}
              <button
                onClick={toggleVoiceInput}
                className={`flex items-center justify-center w-7 h-7 rounded-full transition-all flex-shrink-0
                  ${isListening ? 'bg-red-500/40 border border-red-400/60 animate-pulse' : 'bg-white/10 hover:bg-white/15 border border-transparent'}`}
                title={isListening ? '停止语音输入' : '语音输入'}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"
                  className={isListening ? 'text-red-300' : 'text-white/70'}>
                  <rect x="5.5" y="2" width="5" height="7" rx="2.5"/>
                  <path d="M3 7a5 5 0 0 0 10 0"/>
                  <line x1="8" y1="12" x2="8" y2="14.5"/>
                  <line x1="5.5" y1="14.5" x2="10.5" y2="14.5"/>
                </svg>
              </button>
            </div>
          </div>
        </section>

        <div className="h-1"/>

        {/* ── QR login modal (only when cookie expired) ── */}
        <QRLoginModal
          show={showQRLogin}
          qrImg={qrImg}
          qrStatus={qrStatus}
          onClose={() => setShowQRLogin(false)}
          onRefresh={triggerQRLogin}
        />

        {/* ── Taste profile modal (MD's taste) ── */}
        <TasteProfileModal
          show={showTaste}
          onClose={() => setShowTaste(false)}
          profile={tasteProfile}
          isLoading={isAnalyzing}
        />
      </div>
    </div>
  );
}
