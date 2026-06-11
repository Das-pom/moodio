import type { SearchSong } from '../services/netease';

export interface PlaylistItem {
  song: SearchSong;
  liked: boolean;
}

export interface PlaybackOptions {
  stopSpeech?: boolean;
  waitForSpeech?: boolean;
  duckDuringSpeech?: boolean;
}

export interface ChatMessage {
  id: number;
  sender: 'md' | 'user';
  text: string;
  time: string;
  songChoices?: SearchSong[];
  isStreaming?: boolean;
}
