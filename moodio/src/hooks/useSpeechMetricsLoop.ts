import { useEffect, useState } from 'react';
import { getSpeechMetrics, isSpeechPlaying, type SpeechMetrics } from '../services/tts';

const INITIAL_METRICS: SpeechMetrics = {
  speaking: false,
  energy: 0,
  presence: 0,
  brightness: 0,
  spectrum: Array.from({ length: 95 }, () => 0),
};

export function useSpeechMetricsLoop(): SpeechMetrics {
  const [speechMetrics, setSpeechMetrics] = useState<SpeechMetrics>(INITIAL_METRICS);

  useEffect(() => {
    const hasVisibleSignal = (metrics: SpeechMetrics): boolean =>
      metrics.speaking ||
      metrics.energy > 0.01 ||
      metrics.presence > 0.01 ||
      metrics.brightness > 0.01 ||
      metrics.spectrum.some((band) => band > 0.01);

    const intervalId = window.setInterval(() => {
      setSpeechMetrics((prev) => {
        const shouldSample = isSpeechPlaying() || hasVisibleSignal(prev);
        if (!shouldSample) return INITIAL_METRICS;

        const next = getSpeechMetrics();
        return hasVisibleSignal(next) ? next : INITIAL_METRICS;
      });
    }, 120);

    return () => window.clearInterval(intervalId);
  }, []);

  return speechMetrics;
}
