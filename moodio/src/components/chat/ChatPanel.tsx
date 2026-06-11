import React, { RefObject } from 'react';
import type { MusicTasteProfile } from '../../services/tasteAnalyzer';
import type { SearchSong } from '../../services/netease';
import type { ChatMessage } from '../../types/ui';
import { ChatInputBar } from './ChatInputBar';
import { ChatMessageList } from './ChatMessageList';

interface ChatPanelProps {
  chatMessages: ChatMessage[];
  chatEndRef: RefObject<HTMLDivElement>;
  tasteProfile: MusicTasteProfile | null;
  chatInput: string;
  isListening: boolean;
  voiceConversationActive: boolean;
  onSongSelect: (song: SearchSong) => void;
  onOpenTaste: () => void;
  onInputChange: (value: string) => void;
  onInputKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onToggleVoiceInput: () => void;
}

export function ChatPanel(props: ChatPanelProps) {
  const {
    chatMessages,
    chatEndRef,
    tasteProfile,
    chatInput,
    isListening,
    voiceConversationActive,
    onSongSelect,
    onOpenTaste,
    onInputChange,
    onInputKeyDown,
    onToggleVoiceInput,
  } = props;

  return (
    <section className="moodio-chat-flow flex flex-col overflow-hidden flex-1 min-h-0">
      <ChatMessageList
        chatMessages={chatMessages}
        chatEndRef={chatEndRef}
        tasteProfile={tasteProfile}
        onSongSelect={onSongSelect}
        onOpenTaste={onOpenTaste}
      />
      <ChatInputBar
        chatInput={chatInput}
        isListening={isListening}
        voiceConversationActive={voiceConversationActive}
        onChange={onInputChange}
        onKeyDown={onInputKeyDown}
        onToggleVoiceInput={onToggleVoiceInput}
      />
    </section>
  );
}
