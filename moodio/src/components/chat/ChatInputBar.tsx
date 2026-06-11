import React from 'react';

interface ChatInputBarProps {
  chatInput: string;
  isListening: boolean;
  voiceConversationActive: boolean;
  onChange: (value: string) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onToggleVoiceInput: () => void;
}

export function ChatInputBar({
  chatInput,
  isListening,
  voiceConversationActive,
  onChange,
  onKeyDown,
  onToggleVoiceInput,
}: ChatInputBarProps) {
  return (
    <div className="px-3 py-2.5 border-t border-white/10">
      <div className="flex items-center gap-2 glass-input rounded-full px-2.5 py-2">
        <button
          onClick={onToggleVoiceInput}
          className={`moodio-mic-button flex items-center justify-center w-10 h-10 rounded-full transition-all flex-shrink-0 ${voiceConversationActive || isListening ? 'bg-red-500/45 border border-red-300/70 animate-pulse' : 'glass-control hover:bg-white/18'}`}
          title={voiceConversationActive || isListening ? '停止语音输入' : '开始语音输入'}
          aria-label={voiceConversationActive || isListening ? '停止语音输入' : '开始语音输入'}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={voiceConversationActive || isListening ? 'text-red-100' : 'text-white/85'}
          >
            <rect x="5.5" y="2" width="5" height="7" rx="2.5" />
            <path d="M3 7a5 5 0 0 0 10 0" />
            <line x1="8" y1="12" x2="8" y2="14.5" />
            <line x1="5.5" y1="14.5" x2="10.5" y2="14.5" />
          </svg>
        </button>
        <input
          type="text"
          value={chatInput}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder="干啥呢，跟我bb两句？"
          className="flex-1 bg-transparent outline-none font-dot text-sm text-white placeholder:text-white/30"
        />
      </div>
    </div>
  );
}
