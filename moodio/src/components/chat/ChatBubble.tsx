import type { SearchSong } from '../../services/netease';
import type { ChatMessage } from '../../types/ui';

function sanitizeEmoji(text: string): string {
  const DARK_EMOJI_MAP: Record<string, string> = {
    '🖤': '💜', '🌑': '🌙', '⛔': '🚫', '🏴': '🏳️', '🔚': '🏁', '💾': '💿', '🔌': '⚡', '🕳️': '🌀',
    '⬛': '🟪', '♠️': '♣️', '🪨': '💎', '🦨': '🐾', '📑': '📝', '⛓️': '🔗', '🛢️': '🛢️',
  };
  return text.replace(/[\u{1F000}-\u{1FAFF}]/gu, (emoji) => DARK_EMOJI_MAP[emoji] || emoji);
}

interface ChatBubbleProps {
  message: ChatMessage;
  onSongSelect: (song: SearchSong) => void;
  onAvatarClick?: () => void;
}

export function ChatBubble({ message, onSongSelect, onAvatarClick }: ChatBubbleProps) {
  const isMD = message.sender === 'md';
  return (
    <div className={`flex gap-2 ${isMD ? 'flex-row items-start' : 'flex-row-reverse items-start'}`}>
      {isMD ? (
        <button
          onClick={onAvatarClick}
          className="flex-shrink-0 w-6 h-6 rounded-full glass-control hover:bg-white/20 transition-all flex items-center justify-center mt-0.5"
          title="查看 MD 的音乐品味"
        >
          <span className="text-white font-pixel text-[5px]">MD</span>
        </button>
      ) : (
        <div className="flex-shrink-0 w-6 h-6 rounded-full glass-control flex items-center justify-center mt-0.5">
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" className="text-white/50">
            <circle cx="6" cy="4" r="2.5"/><path d="M1 11c0-2.5 2.2-4 5-4s5 1.5 5 4"/>
          </svg>
        </div>
      )}

      <div className={`flex flex-col ${isMD ? 'items-start' : 'items-end'} min-w-0 max-w-[calc(100%-34px)]`}>
        <div className={`px-2.5 py-1.5 rounded-xl font-dot text-[11px] glass-bubble ${isMD ? 'text-white rounded-bl-sm' : 'text-white rounded-br-sm'}`}>
          {isMD ? sanitizeEmoji(message.text) : message.text}
          {message.isStreaming && <span className="typing-cursor">▍</span>}
        </div>
        {message.songChoices && message.songChoices.length > 0 && (
          <div className={`flex flex-col gap-1 mt-1 ${isMD ? 'items-start' : 'items-end'}`}>
            {message.songChoices.map((song) => (
              <button
                key={song.id}
                onClick={() => onSongSelect(song)}
                className="text-left px-2.5 py-1 rounded-lg glass-control hover:bg-white/15 transition-all max-w-full"
              >
                <span className="font-dot text-white text-[10px] block truncate">{song.name}</span>
                <span className="font-dot text-white/40 text-[8px] block truncate">
                  {song.artists.map((artist) => artist.name).join(' / ')}
                </span>
              </button>
            ))}
          </div>
        )}
        <span className="font-pixel text-[7px] text-white/30 mt-0.5 px-1">{message.time}</span>
      </div>
    </div>
  );
}
