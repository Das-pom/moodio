import {
  getVoiceAsset,
  type VoiceAssetEntry,
  type VoicePackId,
  type VoiceScene,
} from '../config/voiceManifest';
import { playSpeechAsset, speak } from './tts';

const assetAvailabilityCache = new Map<string, boolean>();

interface SpeakSceneOptions {
  scene: VoiceScene;
  fallbackText?: string;
  preferredPack?: VoicePackId;
  useAsset?: boolean;
}

export interface SpeakSceneResult {
  mode: 'asset' | 'tts';
  asset: VoiceAssetEntry | null;
  text: string;
}

async function hasStaticAsset(path: string): Promise<boolean> {
  const cached = assetAvailabilityCache.get(path);
  if (typeof cached === 'boolean') return cached;

  try {
    const resp = await fetch(path, { method: 'HEAD' });
    const available = resp.ok;
    assetAvailabilityCache.set(path, available);
    return available;
  } catch {
    assetAvailabilityCache.set(path, false);
    return false;
  }
}

export async function speakScene({
  scene,
  fallbackText,
  preferredPack = 'default',
  useAsset = true,
}: SpeakSceneOptions): Promise<SpeakSceneResult> {
  const asset = getVoiceAsset(scene, preferredPack);
  const text = fallbackText ?? asset?.text ?? '';

  if (useAsset && asset && await hasStaticAsset(asset.path)) {
    await playSpeechAsset(asset.path);
    return { mode: 'asset', asset, text };
  }

  if (!text) {
    throw new Error(`No speech text configured for scene "${scene}"`);
  }

  await speak(text);
  return { mode: 'tts', asset, text };
}
