import { useRef } from 'react';
import type { LyricLine } from '../../services/netease';
import type { SpeechMetrics } from '../../services/tts';

function pad2(n: number): string { return n.toString().padStart(2, '0'); }
function getDayShort(d: Date): string { return ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][d.getDay()]; }
function getMonthShort(d: Date): string { return ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][d.getMonth()]; }

function WaveformBars({ playing, metrics }: { playing: boolean; metrics?: SpeechMetrics }) {
  const bars = useRef(
    Array.from({ length: 40 }, (_, i) => {
      const base = Math.sin(i * 0.5) * 0.5 + 0.5;
      return base * (Math.random() * 0.4 + 0.6);
    }),
  );

  return (
    <div className="flex items-end gap-[1px] h-8 w-full px-1">
      {bars.current.map((h, i) => {
        const bandIndex = metrics
          ? Math.min(metrics.spectrum.length - 1, Math.round((i / Math.max(1, bars.current.length - 1)) * (metrics.spectrum.length - 1)))
          : -1;
        const band = bandIndex >= 0 ? metrics?.spectrum[bandIndex] ?? 0 : 0;
        const speechHeight = metrics ? (6 + band * 26 + metrics.energy * 10 + metrics.brightness * (i / bars.current.length) * 8) : h * 28;
        const height = Math.max(2, playing ? speechHeight : h * 10);

        return (
          <div
            key={i}
            className={`flex-1 bg-white rounded-[1px] ${playing && !metrics ? 'wave-bar' : ''}`}
            style={{
              height: `${height}px`,
              minHeight: '2px',
              transition: metrics ? 'height 120ms ease-out, opacity 120ms ease-out' : undefined,
              animationDelay: `${(i % 8) * 0.1}s`,
              opacity: playing ? 0.68 + Math.min(0.32, h * 0.18 + band * 0.2) : 0.3,
            }}
          />
        );
      })}
    </div>
  );
}

function LyricsDisplay({ lyrics, currentIdx, playing }: {
  lyrics: LyricLine[];
  currentIdx: number;
  playing: boolean;
}) {
  const prev = Math.max(0, currentIdx - 1);
  const next = Math.min(lyrics.length - 1, currentIdx + 1);
  const visible = [...new Set([prev, currentIdx, next])].filter((i) => i >= 0);

  return (
    <div className="relative flex h-full min-h-0 flex-col items-center justify-center py-2 gap-1.5 overflow-hidden rounded-lg">
      <div className="absolute inset-0 flex items-end opacity-20 pointer-events-none">
        <WaveformBars playing={playing} />
      </div>
      {lyrics.length === 0 ? (
        <span className="font-dot text-white/20 text-xs relative z-10">♪</span>
      ) : (
        <div className="relative z-10 flex h-full min-h-0 flex-col items-center justify-center gap-1 overflow-hidden px-1">
          {visible.map((idx) => (
            <p
              key={idx}
              className={`font-dot text-center transition-all duration-500 ${
                idx === currentIdx ? 'text-white text-[11px] leading-tight opacity-100' : 'text-white/30 text-[9px] leading-tight opacity-40'
              }`}
            >
              {lyrics[idx].text}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

function SpeechMooDioDisplay({ metrics }: { metrics: SpeechMetrics }) {
  const barCount = 11;
  const center = (barCount - 1) / 2;
  const bars = Array.from({ length: barCount }, (_, index) => {
    const distance = Math.abs(index - center);
    const centerRatio = 1 - distance / center;
    const mirroredRatio = center === 0 ? 1 : centerRatio;
    const centerFocus = mirroredRatio ** 1.7;
    const edgeGuard = centerFocus ** 1.35;
    const highBandIndex = Math.min(
      metrics.spectrum.length - 1,
      Math.round((0.62 + centerFocus * 0.32) * (metrics.spectrum.length - 1)),
    );
    const midBandIndex = Math.min(
      metrics.spectrum.length - 1,
      Math.round((0.24 + centerFocus * 0.18) * (metrics.spectrum.length - 1)),
    );
    const high = metrics.spectrum[highBandIndex] ?? 0;
    const mid = metrics.spectrum[midBandIndex] ?? 0;
    const base = 12 + centerFocus * 26;
    const speechLift =
      high * edgeGuard * 58 +
      mid * edgeGuard * 18 +
      metrics.energy * (3 + edgeGuard * 14);
    const height = Math.min(74, Math.max(10, base + speechLift));
    const width = 6 + centerFocus * 4;
    const opacity = 0.22 + centerFocus * 0.38 + high * edgeGuard * 0.18 + metrics.energy * 0.08;
    const highlightHeight = Math.max(18, height * (0.36 + high * 0.22));

    return {
      index,
      height,
      width,
      opacity: Math.min(0.82, opacity),
      highlightHeight,
      delay: Math.abs(index - center) * 90,
    };
  });
  const wordScale = 1 + Math.min(0.026, metrics.energy * 0.036 + metrics.brightness * 0.014);
  const wordOpacity = 0.74 + Math.min(0.22, metrics.energy * 0.18 + metrics.brightness * 0.14);

  return (
    <div className="moodio-speech-visual relative flex h-full min-h-0 flex-col items-center justify-center overflow-hidden rounded-lg px-2">
      <div className="moodio-speech-glow" />
      <div className="moodio-speech-bars" aria-hidden="true">
        {bars.map((bar) => (
          <div
            key={bar.index}
            className="moodio-speech-bar"
            style={{
              width: `${bar.width}px`,
              height: `${bar.height}px`,
              opacity: bar.opacity,
              transitionDelay: `${bar.delay * 0.25}ms`,
            }}
          >
            <span
              className="moodio-speech-bar-core"
              style={{
                height: `${bar.highlightHeight}px`,
              }}
            />
          </div>
        ))}
      </div>
      <span
        className="moodio-speech-word"
        style={{
          opacity: wordOpacity,
          transform: `scale(${wordScale})`,
        }}
      >
        MooDio
      </span>
    </div>
  );
}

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
  'D': [[1,1,1,0,0],[1,0,0,1,0],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,1,0],[1,1,1,0,0]],
  'I': [[0,1,1,1,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,1,1,1,0]],
  'M': [[1,0,0,0,1],[1,1,0,1,1],[1,0,1,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1]],
  'N': [[1,0,0,0,1],[1,1,0,0,1],[1,0,1,0,1],[1,0,0,1,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1]],
  'O': [[0,1,1,1,0],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[0,1,1,1,0]],
  'R': [[1,1,1,1,0],[1,0,0,0,1],[1,0,0,0,1],[1,1,1,1,0],[1,0,1,0,0],[1,0,0,1,0],[1,0,0,0,1]],
  'S': [[0,1,1,1,0],[1,0,0,0,1],[1,0,0,0,0],[0,1,1,1,0],[0,0,0,0,1],[1,0,0,0,1],[0,1,1,1,0]],
  'T': [[1,1,1,1,1],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0],[0,0,1,0,0]],
  'U': [[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[1,0,0,0,1],[0,1,1,1,0]],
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
        )),
      )}
    </svg>
  );
}

function DotText({ text, dotSize = 4, gap = 1, charGap = 3 }: {
  text: string;
  dotSize?: number;
  gap?: number;
  charGap?: number;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: `${charGap}px` }}>
      {text.split('').map((ch, i) => (
        <DotChar key={i} char={ch} dotSize={dotSize} gap={gap} />
      ))}
    </div>
  );
}

function ClockDisplay({ now }: { now: Date }) {
  const timeStr = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  const dayStr = getDayShort(now);
  const dateStr = `${getMonthShort(now)} ${pad2(now.getDate())}`;

  return (
    <div className="moodio-clock-display flex h-full min-h-0 flex-col items-center justify-center py-2 gap-2 overflow-hidden">
      <DotText text={timeStr} dotSize={4} gap={0.8} charGap={3} />
      <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
        <DotText text={dayStr} dotSize={1.7} gap={0.6} charGap={1.2} />
        <DotText text="|" dotSize={1.7} gap={0.6} charGap={1.2} />
        <DotText text={dateStr} dotSize={1.7} gap={0.6} charGap={1.2} />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
        <div className="w-1.5 h-1.5 rounded-full bg-white on-air-blink" />
        <DotText text="ON AIR" dotSize={1.6} gap={0.55} charGap={1.1} />
      </div>
    </div>
  );
}

interface SpeechDisplayProps {
  speechMetrics: SpeechMetrics;
  currentSongName: string | null;
  isPlaying: boolean;
  lyrics: LyricLine[];
  currentLyricIdx: number;
  now: Date;
}

export function SpeechDisplay({
  speechMetrics,
  currentSongName,
  isPlaying,
  lyrics,
  currentLyricIdx,
  now,
}: SpeechDisplayProps) {
  if (speechMetrics.speaking) return <SpeechMooDioDisplay metrics={speechMetrics} />;
  if (currentSongName && isPlaying) {
    return <LyricsDisplay lyrics={lyrics} currentIdx={currentLyricIdx} playing={isPlaying} />;
  }
  return <ClockDisplay now={now} />;
}
