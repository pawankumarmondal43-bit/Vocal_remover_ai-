import { useCallback, useEffect, useRef, useState } from 'react';
import { StemMixerState, TrackJob } from '../types/audio';
import { computeEffectiveStemGain } from '../utils/batchQueue';

export interface StemAudioPlayerState {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  loop: boolean;
  stemLevels: Record<string, number>;
  play: () => void;
  pause: () => void;
  togglePlay: () => void;
  stop: () => void;
  seek: (seconds: number) => void;
  skip: (deltaSeconds: number) => void;
  setLoop: (val: boolean) => void;
}

export function useStemAudioPlayer(
  activeTrack: TrackJob | null,
  mixer: Record<string, StemMixerState>
): StemAudioPlayerState {
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [loop, setLoopState] = useState(true);
  const [stemLevels, setStemLevels] = useState<Record<string, number>>({});

  const ctxRef = useRef<AudioContext | null>(null);
  const buffersRef = useRef<Map<string, AudioBuffer>>(new Map());
  const sourcesRef = useRef<Map<string, AudioBufferSourceNode>>(new Map());
  const gainsRef = useRef<Map<string, GainNode>>(new Map());
  const analysersRef = useRef<Map<string, AnalyserNode>>(new Map());

  const isPlayingRef = useRef(false);
  const loopRef = useRef(true);
  const mixerRef = useRef(mixer);
  const startCtxTimeRef = useRef(0);
  const pauseOffsetRef = useRef(0);
  const durationRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const lastMeterUpdateRef = useRef(0);

  mixerRef.current = mixer;
  loopRef.current = loop;

  const stopSources = useCallback(() => {
    sourcesRef.current.forEach((src) => {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // already stopped
      }
    });
    sourcesRef.current.clear();
    gainsRef.current.forEach((g) => {
      try {
        g.disconnect();
      } catch {
        // ignore
      }
    });
    gainsRef.current.clear();
    analysersRef.current.forEach((a) => {
      try {
        a.disconnect();
      } catch {
        // ignore
      }
    });
    analysersRef.current.clear();

    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const ensureContext = useCallback((): AudioContext => {
    if (!ctxRef.current || ctxRef.current.state === 'closed') {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctxRef.current = new AudioCtx();
    }
    if (ctxRef.current.state === 'suspended') {
      ctxRef.current.resume().catch(() => {});
    }
    return ctxRef.current;
  }, []);

  // Build AudioBuffers whenever the active track or its completed stems change
  useEffect(() => {
    stopSources();
    isPlayingRef.current = false;
    setIsPlaying(false);
    pauseOffsetRef.current = 0;
    setCurrentTime(0);
    setStemLevels({});
    buffersRef.current.clear();

    if (!activeTrack || activeTrack.stage !== 'ready' || activeTrack.stems.length === 0) {
      durationRef.current = 0;
      return;
    }

    durationRef.current = activeTrack.duration;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!ctxRef.current || ctxRef.current.state === 'closed') {
      ctxRef.current = new AudioCtx();
    }
    const ctx = ctxRef.current;

    for (const stem of activeTrack.stems) {
      if (stem.leftChannel && stem.rightChannel && stem.leftChannel.length > 0) {
        const audioBuf = ctx.createBuffer(2, stem.leftChannel.length, activeTrack.sampleRate);
        audioBuf.copyToChannel(new Float32Array(stem.leftChannel), 0);
        audioBuf.copyToChannel(new Float32Array(stem.rightChannel), 1);
        buffersRef.current.set(stem.id, audioBuf);
      }
    }

    return () => {
      stopSources();
    };
  }, [activeTrack?.id, activeTrack?.stage, activeTrack?.stems.length, stopSources]);

  // Live gain updates whenever mixer solo/mute/volume changes
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    gainsRef.current.forEach((gainNode, stemId) => {
      const target = computeEffectiveStemGain(stemId, mixer);
      gainNode.gain.setTargetAtTime(target, ctx.currentTime, 0.015);
    });
  }, [mixer]);

  const startPlaybackFrom = useCallback(
    (offsetSec: number) => {
      if (!activeTrack || activeTrack.stage !== 'ready' || buffersRef.current.size === 0) {
        return;
      }

      stopSources();
      const ctx = ensureContext();
      const dur = durationRef.current || activeTrack.duration;
      const clampedOffset = Math.max(0, Math.min(offsetSec, Math.max(0, dur - 0.01)));

      const timeData = new Float32Array(256);

      buffersRef.current.forEach((audioBuffer, stemId) => {
        const src = ctx.createBufferSource();
        src.buffer = audioBuffer;
        src.loop = loopRef.current;

        const gain = ctx.createGain();
        gain.gain.value = computeEffectiveStemGain(stemId, mixerRef.current);

        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.65;

        src.connect(gain);
        gain.connect(analyser);
        analyser.connect(ctx.destination);

        src.start(0, clampedOffset);
        sourcesRef.current.set(stemId, src);
        gainsRef.current.set(stemId, gain);
        analysersRef.current.set(stemId, analyser);
      });

      startCtxTimeRef.current = ctx.currentTime - clampedOffset;
      pauseOffsetRef.current = clampedOffset;
      isPlayingRef.current = true;
      setIsPlaying(true);

      const tick = (now: number) => {
        if (!isPlayingRef.current || !ctxRef.current) return;
        const elapsed = ctxRef.current.currentTime - startCtxTimeRef.current;

        if (elapsed >= dur) {
          if (loopRef.current) {
            const wrapped = elapsed % dur;
            setCurrentTime(wrapped);
          } else {
            stopSources();
            isPlayingRef.current = false;
            setIsPlaying(false);
            pauseOffsetRef.current = 0;
            setCurrentTime(0);
            setStemLevels({});
            return;
          }
        } else {
          setCurrentTime(elapsed);
        }

        // Throttle meter level updates to ~20fps for smooth React performance
        if (now - lastMeterUpdateRef.current > 50) {
          lastMeterUpdateRef.current = now;
          const nextLevels: Record<string, number> = {};
          analysersRef.current.forEach((analyser, stemId) => {
            analyser.getFloatTimeDomainData(timeData);
            let peak = 0;
            for (let i = 0; i < timeData.length; i++) {
              const abs = Math.abs(timeData[i]);
              if (abs > peak) peak = abs;
            }
            nextLevels[stemId] = Math.min(1, peak * 1.4);
          });
          setStemLevels(nextLevels);
        }

        rafRef.current = requestAnimationFrame(tick);
      };

      rafRef.current = requestAnimationFrame(tick);
    },
    [activeTrack, ensureContext, stopSources]
  );

  const play = useCallback(() => {
    if (isPlayingRef.current) return;
    startPlaybackFrom(pauseOffsetRef.current);
  }, [startPlaybackFrom]);

  const pause = useCallback(() => {
    if (!isPlayingRef.current || !ctxRef.current) return;
    const dur = durationRef.current || 1;
    const elapsed = ctxRef.current.currentTime - startCtxTimeRef.current;
    pauseOffsetRef.current = loopRef.current ? elapsed % dur : Math.min(dur, elapsed);
    stopSources();
    isPlayingRef.current = false;
    setIsPlaying(false);
    setCurrentTime(pauseOffsetRef.current);
    setStemLevels({});
  }, [stopSources]);

  const togglePlay = useCallback(() => {
    if (isPlayingRef.current) pause();
    else play();
  }, [pause, play]);

  const stop = useCallback(() => {
    stopSources();
    isPlayingRef.current = false;
    setIsPlaying(false);
    pauseOffsetRef.current = 0;
    setCurrentTime(0);
    setStemLevels({});
  }, [stopSources]);

  const seek = useCallback(
    (seconds: number) => {
      const dur = durationRef.current || activeTrack?.duration || 0;
      const clamped = Math.max(0, Math.min(seconds, dur));
      pauseOffsetRef.current = clamped;
      setCurrentTime(clamped);
      if (isPlayingRef.current) {
        startPlaybackFrom(clamped);
      }
    },
    [activeTrack?.duration, startPlaybackFrom]
  );

  const skip = useCallback(
    (deltaSeconds: number) => {
      const base =
        isPlayingRef.current && ctxRef.current
          ? (ctxRef.current.currentTime - startCtxTimeRef.current) %
            Math.max(0.1, durationRef.current || 1)
          : pauseOffsetRef.current;
      seek(base + deltaSeconds);
    },
    [seek]
  );

  const setLoop = useCallback((val: boolean) => {
    setLoopState(val);
    loopRef.current = val;
    sourcesRef.current.forEach((src) => {
      src.loop = val;
    });
  }, []);

  useEffect(() => {
    return () => {
      stopSources();
      if (ctxRef.current && ctxRef.current.state !== 'closed') {
        ctxRef.current.close().catch(() => {});
      }
    };
  }, [stopSources]);

  return {
    isPlaying,
    currentTime,
    duration: activeTrack?.duration ?? 0,
    loop,
    stemLevels,
    play,
    pause,
    togglePlay,
    stop,
    seek,
    skip,
    setLoop,
  };
}
