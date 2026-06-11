import { useEffect, useRef } from 'react';
import { getGreetingText, resolveGreetingScene } from '../config/voiceManifest';
import { speakScene } from '../services/voiceOrchestrator';

export function useGreeting(): void {
  const hasGreeted = useRef(false);

  useEffect(() => {
    if (hasGreeted.current) return;

    let cleanup = false;

    const speakGreeting = async () => {
      if (hasGreeted.current || cleanup) return;
      try {
        const now = new Date();
        await speakScene({
          scene: resolveGreetingScene(now),
          fallbackText: getGreetingText(now),
          useAsset: false,
        });
        hasGreeted.current = true;
        document.removeEventListener('click', speakGreeting);
        document.removeEventListener('keydown', speakGreeting);
        document.removeEventListener('touchstart', speakGreeting);
      } catch {
        console.log('[Greeting] TTS not ready yet, will retry on next interaction');
      }
    };

    const timer = window.setTimeout(speakGreeting, 1500);
    document.addEventListener('click', speakGreeting);
    document.addEventListener('keydown', speakGreeting);
    document.addEventListener('touchstart', speakGreeting);

    return () => {
      cleanup = true;
      window.clearTimeout(timer);
      document.removeEventListener('click', speakGreeting);
      document.removeEventListener('keydown', speakGreeting);
      document.removeEventListener('touchstart', speakGreeting);
    };
  }, []);
}
