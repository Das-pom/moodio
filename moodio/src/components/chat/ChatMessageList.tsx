import type { RefObject } from 'react';
import type { MusicTasteProfile } from '../../services/tasteAnalyzer';
import type { SearchSong } from '../../services/netease';
import type { ChatMessage } from '../../types/ui';
import { ChatBubble } from './ChatBubble';

interface ChatMessageListProps {
  chatMessages: ChatMessage[];
  chatEndRef: RefObject<HTMLDivElement>;
  tasteProfile: MusicTasteProfile | null;
  onSongSelect: (song: SearchSong) => void;
  onOpenTaste: () => void;
}

export function ChatMessageList({
  chatMessages,
  chatEndRef,
  tasteProfile,
  onSongSelect,
  onOpenTaste,
}: ChatMessageListProps) {
  return (
    <div className="flex-1 overflow-y-auto px-3 py-3 flex flex-col gap-3 min-h-0">
      {chatMessages.map((message) => (
        <ChatBubble
          key={message.id}
          message={message}
          onSongSelect={onSongSelect}
          onAvatarClick={() => { if (tasteProfile) onOpenTaste(); }}
        />
      ))}
      <div ref={chatEndRef} />
    </div>
  );
}
