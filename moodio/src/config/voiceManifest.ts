export type VoicePackId = 'default' | 'late-night' | 'daytime-drive';

export type VoiceScene =
  | 'greeting.morning'
  | 'greeting.day'
  | 'greeting.evening'
  | 'greeting.night'
  | 'system.voice_input_unsupported'
  | 'system.microphone_denied';

export interface VoiceAssetEntry {
  id: string;
  scene: VoiceScene;
  text: string;
  path: string;
  pack: VoicePackId;
  tags?: string[];
}

export const VOICE_ASSET_MANIFEST: VoiceAssetEntry[] = [
  {
    id: 'greeting-morning-default',
    scene: 'greeting.morning',
    text: '哈喽呀，早上好！感觉今天怎么样？',
    path: '/audio/md/greetings/greeting-morning-default.mp3',
    pack: 'default',
    tags: ['phase1', 'greeting'],
  },
  {
    id: 'greeting-day-default',
    scene: 'greeting.day',
    text: '哈喽呀，下午好！感觉今天怎么样？',
    path: '/audio/md/greetings/greeting-day-default.mp3',
    pack: 'default',
    tags: ['phase1', 'greeting'],
  },
  {
    id: 'greeting-evening-default',
    scene: 'greeting.evening',
    text: '哈喽呀，晚上好！感觉今天怎么样？',
    path: '/audio/md/greetings/greeting-evening-default.mp3',
    pack: 'default',
    tags: ['phase1', 'greeting'],
  },
  {
    id: 'greeting-night-default',
    scene: 'greeting.night',
    text: '哈喽呀，晚上好！感觉今天怎么样？',
    path: '/audio/md/greetings/greeting-night-default.mp3',
    pack: 'late-night',
    tags: ['phase1', 'greeting'],
  },
  {
    id: 'system-voice-input-unsupported-default',
    scene: 'system.voice_input_unsupported',
    text: '你的浏览器不支持语音输入，先打字也行。',
    path: '/audio/md/system/voice-input-unsupported-default.mp3',
    pack: 'default',
    tags: ['phase1', 'system'],
  },
  {
    id: 'system-microphone-denied-default',
    scene: 'system.microphone_denied',
    text: '麦克风权限没开，去浏览器设置里放个行。',
    path: '/audio/md/system/microphone-denied-default.mp3',
    pack: 'default',
    tags: ['phase1', 'system'],
  },
];

export function resolveGreetingScene(date: Date = new Date()): VoiceScene {
  const hour = date.getHours();
  if (hour >= 5 && hour < 11) return 'greeting.morning';
  if (hour >= 11 && hour < 18) return 'greeting.day';
  if (hour >= 18 && hour < 23) return 'greeting.evening';
  return 'greeting.night';
}

export function getGreetingText(date: Date = new Date()): string {
  return getVoiceAsset(resolveGreetingScene(date))?.text ?? '哈喽呀，早上好！感觉今天怎么样？';
}

export function getVoiceAsset(
  scene: VoiceScene,
  preferredPack: VoicePackId = 'default',
): VoiceAssetEntry | null {
  const exact = VOICE_ASSET_MANIFEST.find(entry => entry.scene === scene && entry.pack === preferredPack);
  if (exact) return exact;

  return VOICE_ASSET_MANIFEST.find(entry => entry.scene === scene) ?? null;
}
