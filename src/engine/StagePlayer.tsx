'use client';

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  Smartphone,
  Monitor,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { computeTimeline, findWordOffsetMs } from './motion';
import { selectBeats } from './renderPlan';
import { ACTION_SFX_VOLUME, ENTER_SFX_VOLUME, playBrowserSfx } from './sfx';
import { StageRenderer } from './StageRenderer';
import { DistillProject } from './types';

interface StagePlayerProps {
  project: DistillProject;
  frame: number;
  onFrameChange: (frame: number) => void;
  aspect: '16:9' | '9:16';
  onAspectChange: (aspect: '16:9' | '9:16') => void;
  activeBeatIds?: string[];
  showSafeZone: boolean;
  onToggleSafeZone: () => void;
}

export const StagePlayer: React.FC<StagePlayerProps> = ({
  project,
  frame,
  onFrameChange,
  aspect,
  onAspectChange,
  activeBeatIds,
  showSafeZone,
  onToggleSafeZone,
}) => {
  const [isPlaying, setIsPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.45);
  const frameRef = useRef(frame);
  const firedEventsRef = useRef<Set<string>>(new Set());
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const playingBeatIdRef = useRef<string | null>(null);

  // Before the next animation frame, so playback continues from wherever the user scrubbed to.
  useLayoutEffect(() => {
    frameRef.current = frame;
  });

  const activeBeats = useMemo(
    () => selectBeats(project.beats, activeBeatIds),
    [project.beats, activeBeatIds]
  );

  const timeline = useMemo(
    () => computeTimeline(activeBeats, project.fps),
    [activeBeats, project.fps]
  );

  const stageW = aspect === '9:16' ? 1080 : 1920;
  const stageH = aspect === '9:16' ? 1920 : 1080;

  useEffect(() => {
    const updateScale = () => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const s = Math.min((rect.width - 24) / stageW, (rect.height - 24) / stageH, 1);
      setScale(Math.max(0.14, s));
    };
    updateScale();
    const obs = new ResizeObserver(updateScale);
    if (containerRef.current) obs.observe(containerRef.current);
    return () => obs.disconnect();
  }, [stageW, stageH]);

  // Stop any playing beat audio on pause/unmount
  useEffect(() => {
    if (!isPlaying && activeAudioRef.current) {
      activeAudioRef.current.pause();
      playingBeatIdRef.current = null;
    }
  }, [isPlaying]);

  useEffect(() => {
    return () => {
      if (activeAudioRef.current) {
        activeAudioRef.current.pause();
      }
    };
  }, []);

  // New narration also shifts the timeline, so drop the old audio. If the video is playing,
  // the loop below picks up the right beat's new audio at the current frame.
  const narrationRef = useRef(project.beats);
  useEffect(() => {
    const before = narrationRef.current;
    narrationRef.current = project.beats;
    const changed =
      before.length !== project.beats.length ||
      project.beats.some((b, i) => b.audioUrl !== before[i].audioUrl);
    if (!changed) return;
    activeAudioRef.current?.pause();
    activeAudioRef.current = null;
    playingBeatIdRef.current = null;
  }, [project.beats]);

  // Playback loop + Web Audio procedural SFX & narration trigger
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    let lastTs = performance.now();
    let acc = 0;
    const frameDur = 1000 / project.fps;

    const step = (now: number) => {
      const dt = Math.min(100, now - lastTs);
      lastTs = now;
      acc += dt;

      while (acc >= frameDur) {
        acc -= frameDur;
        const nextF = frameRef.current + 1;
        if (nextF >= timeline.totalFrames) {
          setIsPlaying(false);
          onFrameChange(0);
          firedEventsRef.current.clear();
          return;
        }
        frameRef.current = nextF;
        onFrameChange(nextF);

        if (!muted) {
          const span = timeline.spans.find(
            (s) => nextF >= s.startFrame && nextF < s.startFrame + s.durationFrames
          );
          if (span) {
            const localF = nextF - span.startFrame;
            if (localF === 1 && span.beat.enterSfx && span.beat.enterSfx !== 'none') {
              const key = `enter-${span.beat.id}`;
              if (!firedEventsRef.current.has(key)) {
                firedEventsRef.current.add(key);
                playBrowserSfx(span.beat.enterSfx, ENTER_SFX_VOLUME);
              }
            }
            if (span.beat.audioUrl && playingBeatIdRef.current !== span.beat.id) {
              if (activeAudioRef.current) activeAudioRef.current.pause();
              const audio = new Audio(span.beat.audioUrl);
              audio.currentTime = Math.max(0, localF / project.fps);
              audio.play().catch(() => {});
              activeAudioRef.current = audio;
              playingBeatIdRef.current = span.beat.id;
            }
            for (const act of span.beat.actions) {
              if (!act.sfx || act.sfx === 'none') continue;
              const offMs = findWordOffsetMs(span.words, act.atWord, span.startMs, -1);
              if (offMs < 0) continue;
              const triggerF = Math.round((offMs / 1000) * project.fps);
              if (Math.abs(localF - triggerF) <= 1) {
                const key = `act-${span.beat.id}-${act.id}`;
                if (!firedEventsRef.current.has(key)) {
                  firedEventsRef.current.add(key);
                  playBrowserSfx(act.sfx, ACTION_SFX_VOLUME);
                }
              }
            }
          }
        }
      }

      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, muted, project.fps, timeline, onFrameChange]);

  const fmtTime = (f: number) => {
    const s = f / project.fps;
    const mins = Math.floor(s / 60);
    const secs = (s % 60).toFixed(1).padStart(4, '0');
    return `${mins}:${secs}`;
  };

  return (
    <div className="flex flex-col h-full bg-[#090C12] rounded-2xl border border-slate-800/80 overflow-hidden">
      {/* Top toolbar */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-800/80 bg-[#0D111A]">
        <div className="flex items-center gap-2">
          <button
            onClick={() => onAspectChange('16:9')}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
              aspect === '16:9'
                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            <Monitor className="w-3.5 h-3.5" /> 16:9 YouTube
          </button>
          <button
            onClick={() => onAspectChange('9:16')}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
              aspect === '9:16'
                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5" /> 9:16 Short
          </button>
          {aspect === '9:16' && (
            <button
              data-testid="toggle-safe-zone"
              onClick={onToggleSafeZone}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
                showSafeZone
                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                  : 'text-slate-400 hover:text-slate-200 border border-slate-700/60'
              }`}
            >
              <ShieldAlert className="w-3.5 h-3.5" /> Safe Zone
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 text-xs font-mono text-slate-400">
          <span>
            {fmtTime(frame)} / {fmtTime(timeline.totalFrames)}
          </span>
          <span className="text-slate-600">•</span>
          <span>{project.fps}fps</span>
        </div>
      </div>

      {/* Scaled deterministic viewport */}
      <div
        ref={containerRef}
        className="flex-1 relative flex items-center justify-center overflow-hidden bg-[#06080D]"
      >
        <div
          style={{
            width: stageW * scale,
            height: stageH * scale,
            position: 'relative',
            borderRadius: 10,
            overflow: 'hidden',
            boxShadow: '0 20px 60px rgba(0, 0, 0, 0.7)',
            border: '1px solid rgba(148, 163, 184, 0.16)',
          }}
        >
          <div
            style={{
              width: stageW,
              height: stageH,
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
            }}
          >
            <StageRenderer
              project={project}
              frame={frame}
              aspect={aspect}
              beatIds={activeBeatIds}
              showSafeZone={showSafeZone}
            />
          </div>
        </div>
      </div>

      {/* Bottom playback scrubber */}
      <div className="px-4 py-3 border-t border-slate-800/80 bg-[#0D111A] flex items-center gap-3">
        <button
          data-testid="play-toggle"
          onClick={() => {
            if (!isPlaying) firedEventsRef.current.clear();
            setIsPlaying((p) => !p);
          }}
          className="w-9 h-9 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 flex items-center justify-center transition shadow-lg shadow-amber-500/20"
          title={isPlaying ? 'Pause' : 'Play'}
        >
          {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
        </button>

        <button
          onClick={() => {
            setIsPlaying(false);
            firedEventsRef.current.clear();
            onFrameChange(0);
          }}
          className="w-8 h-8 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 flex items-center justify-center transition"
          title="Restart"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>

        <input
          type="range"
          data-testid="scrubber"
          min={0}
          max={Math.max(1, timeline.totalFrames - 1)}
          value={Math.min(frame, Math.max(1, timeline.totalFrames - 1))}
          onChange={(e) => {
            firedEventsRef.current.clear();
            onFrameChange(Number(e.target.value));
          }}
          className="flex-1 accent-amber-500 cursor-pointer"
        />

        <button
          onClick={() => setMuted((m) => !m)}
          className="w-8 h-8 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 flex items-center justify-center transition"
          title={muted ? 'Unmute SFX & Audio' : 'Mute'}
        >
          {muted ? <VolumeX className="w-4 h-4 text-rose-400" /> : <Volume2 className="w-4 h-4" />}
        </button>

        <div className="hidden sm:flex items-center gap-1 text-[11px] font-mono text-slate-500">
          <Maximize2 className="w-3 h-3" /> {stageW}×{stageH}
        </div>
      </div>
    </div>
  );
};
