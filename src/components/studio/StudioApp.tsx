'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Copy,
  Download,
  FileCode2,
  FilePlus2,
  FileText,
  Film,
  Image as ImageIcon,
  Layers,
  Mic,
  Plus,
  RotateCcw,
  Scissors,
  Settings2,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { CATEGORY_BLUEPRINTS } from '@/engine/categories';
import { LANGUAGES } from '@/engine/languages';
import {
  computeTimeline,
  generateSrtSubtitles,
  generateYouTubeChapters,
} from '@/engine/motion';
import { parseProjectFile } from '@/engine/projectImport';
import { PRIMITIVE_META } from '@/engine/primitives/Primitives';
import { StagePlayer } from '@/engine/StagePlayer';
import { resolveMotionStyle } from '@/engine/StageRenderer';
import { parseAndNormalizeStoryboard, STORYBOARD_LENGTHS } from '@/engine/storyboard';
import { STYLE_PACKS } from '@/engine/themes';
import {
  DistillProject,
  PrimitiveType,
  ProjectBeat,
  SfxType,
  StylePackId,
  TransitionType,
} from '@/engine/types';
import { loadSession, lostVoices, sessionSettings, startAutosave } from '@/lib/autosave';
import { currentVoice, hasOtherVoice, requestNarration } from '@/lib/narration';
import { useStudioStore } from '@/store/studioStore';
import { CategoryModal } from './CategoryModal';
import { EvidenceModal } from './EvidenceModal';
import { GenerateError, GenerateModal, GenerateRequest } from './GenerateModal';
import { RetentionBar } from './RetentionBar';
import { ThumbnailLab } from './ThumbnailLab';
import { VoiceCloneCard } from './VoiceCloneCard';
import { VoicePreviewButton } from './VoicePreviewButton';

/** The aspect being previewed can differ from the project's own. */
interface UndoSnapshot {
  project: DistillProject;
  aspect: DistillProject['aspect'];
}

interface RenderResult {
  ok: boolean;
  outputPath?: string;
  error?: string;
}

/** Beats whose last voice request failed, and why. */
interface VoiceFailures {
  projectId: string;
  beatIds: string[];
  reason: string;
}

type LeftTab = 'beats' | 'shorts' | 'thumbnail' | 'ai-export';

const needsVoice = (beat: ProjectBeat) => !beat.audioUrl && Boolean(beat.script.trim());

const SFX_OPTIONS: SfxType[] = [
  'none',
  'click',
  'clack',
  'tick',
  'chime',
  'marker',
  'crack',
  'glitch',
  'whoosh',
  'sub-drop',
  'choir-swell',
];

const TRANSITION_OPTIONS: { value: TransitionType; label: string }[] = [
  { value: 'auto', label: 'Auto (Dynamic)' },
  { value: 'whip-left', label: 'Whip Pan Left' },
  { value: 'whip-right', label: 'Whip Pan Right' },
  { value: 'zoom-through', label: 'Zoom Through' },
  { value: 'slide-up', label: 'Slide Push Up' },
  { value: 'wipe-push', label: 'Editorial Wipe' },
  { value: 'cut', label: 'Hard Cut' },
];

/** Hosted copies cannot render MP4s: that needs FFmpeg and a browser on the server. */
const IS_HOSTED = process.env.NEXT_PUBLIC_RUNTIME_MODE === 'vercel';

export const StudioApp: React.FC = () => {
  const store = useStudioStore();
  const { project, selectedBeatId, activeShortId, frame, aspect, showSafeZone, settings } =
    store;

  const [tab, setTab] = useState<LeftTab>('beats');
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [generateOpen, setGenerateOpen] = useState(false);
  const [generateProgress, setGenerateProgress] = useState<string | null>(null);
  const [generateError, setGenerateError] = useState<GenerateError | null>(null);
  const draftRequest = useRef<AbortController | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  /** What the current status message offers to bring back. */
  const [undoSnapshot, setUndoSnapshot] = useState<UndoSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [batchProgress, setBatchProgress] = useState<string | null>(null);
  const [voiceFailures, setVoiceFailures] = useState<VoiceFailures | null>(null);
  const [lastRenderResult, setLastRenderResult] = useState<RenderResult | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const activeShort = project.shorts.find((s) => s.id === activeShortId) ?? null;
  const activeBeatIds = activeShort ? activeShort.beatIds : undefined;
  const selectedBeat =
    project.beats.find((b) => b.id === selectedBeatId) ?? project.beats[0];
  const categoryMeta = CATEGORY_BLUEPRINTS[project.category];
  const motionStyle = resolveMotionStyle(project);

  const timeline = useMemo(
    () => computeTimeline(project.beats, project.fps),
    [project.beats, project.fps]
  );

  const selectedSpan = timeline.spans.find((s) => s.beat.id === selectedBeat?.id);

  const notify = (msg: string, undo: UndoSnapshot | null = null) => {
    setStatusMsg(msg);
    setUndoSnapshot(undo);
    setTimeout(
      () => setStatusMsg((cur) => (cur === msg ? null : cur)),
      undo ? 15000 : 5000
    );
  };

  // After mount, because the server renders the starter and React needs the same first paint.
  useEffect(() => {
    const saved = loadSession();
    if (saved) {
      const { setProject, setAspect, updateSettings } = useStudioStore.getState();
      setProject(saved.project);
      setAspect(saved.aspect);
      updateSettings(sessionSettings(saved.project));
      if (lostVoices(saved.project).length > 0) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- runs once, after the first paint
        setStatusMsg('Restored your last session — click Generate All Voices to reload audio.');
      }
    }
    return startAutosave();
  }, []);

  /** Synthesizes one beat. Returns null if its script changed while the request was running. */
  const synthesizeBeat = async (beat: ProjectBeat) => {
    const narration = await requestNarration(beat.script, settings);

    const current = useStudioStore.getState().project.beats.find((b) => b.id === beat.id);
    if (current?.script !== beat.script) return null;
    store.updateBeat(beat.id, {
      audioUrl: narration.audioDataUrl,
      audioDurationMs: narration.durationMs,
      words: narration.words,
      ...currentVoice(settings),
    });
    setVoiceFailures(
      (cur) => cur && { ...cur, beatIds: cur.beatIds.filter((id) => id !== beat.id) }
    );
    return narration;
  };

  const handleGenerateBeatVoice = async (beatId: string) => {
    const beat = project.beats.find((b) => b.id === beatId);
    if (!beat) return;
    setBusy(true);
    notify(`Generating ${settings.ttsProvider.toUpperCase()} narration for "${beat.chapter}"...`);
    try {
      const result = await synthesizeBeat(beat);
      notify(
        result
          ? `Voice ready (${(result.durationMs / 1000).toFixed(1)}s, ${result.words.length} synced words)!`
          : 'Script changed during generation. Generate the voice again.'
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'TTS generation failed');
    } finally {
      setBusy(false);
    }
  };

  const beatsNeedingVoice = project.beats.filter(needsVoice);
  const voicedBeats = project.beats.filter((b) => b.audioUrl);
  const otherVoiceCount = project.beats.filter((b) => hasOtherVoice(b, settings)).length;
  const failedVoiceBeatIds =
    voiceFailures?.projectId === project.id
      ? voiceFailures.beatIds.filter((id) => project.beats.some((b) => b.id === id && b.script.trim()))
      : [];
  /** Filling in only the missing beats would leave a video that switches voices midway. */
  const offerRegenAll =
    otherVoiceCount > 0 || (voicedBeats.length > 0 && beatsNeedingVoice.length === 0);

  /**
   * Voices beats one at a time and returns a summary. Covers the unvoiced beats, all of them with
   * `force`, or just `only`. A beat that fails is remembered for a retry, and the rest still run.
   */
  const generateVoices = async (
    onStep: (position: number, total: number) => void,
    { force = false, only }: { force?: boolean; only?: string[] } = {}
  ) => {
    const isPending = (b: ProjectBeat) =>
      only || force ? (!only || only.includes(b.id)) && Boolean(b.script.trim()) : needsVoice(b);
    const { id: projectId, beats } = useStudioStore.getState().project;
    const ids = beats.filter(isPending).map((b) => b.id);
    const failed: string[] = [];
    let reason = '';
    let position = 0;
    let generated = 0;
    setVoiceFailures(null);
    for (const id of ids) {
      // Re-read the project: it may have been edited or replaced since the batch started.
      const current = useStudioStore.getState().project;
      if (current.id !== projectId) break;
      position++;
      const beat = current.beats.find((b) => b.id === id);
      if (!beat || !isPending(beat)) continue;
      onStep(position, ids.length);
      try {
        if (await synthesizeBeat(beat)) generated++;
      } catch (err) {
        failed.push(id);
        reason = err instanceof Error ? err.message : 'TTS generation failed';
      }
    }
    if (failed.length > 0) setVoiceFailures({ projectId, beatIds: failed, reason });
    const summary = `${force ? 'Updated' : 'Generated'} ${generated}/${ids.length} voices`;
    return failed.length > 0 ? `${summary} · ${failed.length} failed` : `${summary}.`;
  };

  const runVoiceBatch = async (options: { force?: boolean; only?: string[] }) => {
    setBusy(true);
    const summary = await generateVoices(
      (position, total) =>
        setBatchProgress(
          options.force
            ? `Updating voice ${position}/${total}...`
            : `Generating beat ${position}/${total}...`
        ),
      options
    );
    setBatchProgress(null);
    setBusy(false);
    notify(summary);
  };
  const handleGenerateAllVoices = (force: boolean) => runVoiceBatch({ force });

  const openGenerate = () => {
    if (!generateProgress) setGenerateError(null);
    setGenerateOpen(true);
  };

  const closeGenerate = useCallback(() => {
    draftRequest.current?.abort();
    setGenerateOpen(false);
  }, []);

  /** Gets a storyboard from the pasted reply, or from the API for every other mode. */
  const draftProject = async (
    { mode, reply, topic, category, stylePack, length, language }: GenerateRequest,
    signal: AbortSignal
  ): Promise<DistillProject> => {
    if (mode === 'chat') {
      const { brand } = useStudioStore.getState().project;
      return parseAndNormalizeStoryboard(reply, {
        category,
        stylePack,
        brand,
        length,
        keepExtraBeats: true,
        source: topic,
      });
    }
    const providerSettings =
      mode === 'free'
        ? { provider: 'free' }
        : {
            provider: settings.aiProvider,
            openaiKey: settings.openaiKey,
            geminiKey: settings.geminiKey,
            anthropicKey: settings.anthropicKey,
            ollamaUrl: settings.ollamaUrl,
            ollamaModel: settings.ollamaModel,
          };
    const res = await fetch('/api/ai/storyboard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic, category, stylePack, length, language, ...providerSettings }),
      signal,
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json) {
      throw Object.assign(
        new Error(json?.error || `Storyboard generation failed (HTTP ${res.status})`),
        { code: json?.code as string | undefined }
      );
    }
    return json.project;
  };

  const handleGenerateVideo = async (request: GenerateRequest) => {
    const controller = new AbortController();
    draftRequest.current = controller;
    setBusy(true);
    setGenerateError(null);
    setGenerateProgress(
      request.mode === 'chat'
        ? 'Building your video...'
        : `Drafting ${STORYBOARD_LENGTHS[request.length].beats} beats...`
    );
    try {
      const drafted = await draftProject(request, controller.signal);
      // From here on, closing the modal leaves the voices running instead of cancelling.
      draftRequest.current = null;

      const { project: previous, aspect: previousAspect } = useStudioStore.getState();
      const next: DistillProject = {
        ...drafted,
        brand: previous.brand,
        language: request.language,
      };
      store.setProject(next);
      store.setAspect(next.aspect);
      setTab('beats');

      let summary = `Generated ${next.beats.length} beats.`;
      if (request.withVoices) {
        summary += ` ${await generateVoices((position, total) => {
          setGenerateProgress(`Generating voice ${position}/${total}...`);
          setBatchProgress(`Generating beat ${position}/${total}...`);
        })}`;
      }
      setGenerateOpen(false);
      notify(summary, { project: previous, aspect: previousAspect });
    } catch (err) {
      if (!controller.signal.aborted) {
        setGenerateError({
          mode: request.mode,
          message: err instanceof Error ? err.message : 'Storyboard generation failed',
          code: (err as { code?: string }).code,
        });
      }
    } finally {
      draftRequest.current = null;
      setGenerateProgress(null);
      setBatchProgress(null);
      setBusy(false);
    }
  };

  const handleStartBlank = () => {
    store.startBlank();
    notify('Started a blank video.', { project, aspect });
  };

  const handleLocalMp4Render = async () => {
    setBusy(true);
    setLastRenderResult(null);
    notify('Starting local Playwright + FFmpeg H.264 MP4 render...');
    try {
      const res = await fetch('/api/render', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project,
          aspect,
          beatIds: activeBeatIds,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json) {
        throw new Error(json?.error || `Local render failed (HTTP ${res.status})`);
      }
      setLastRenderResult({ ok: true, outputPath: json.outputPath });
      notify('Your MP4 is ready.');
    } catch (err) {
      setLastRenderResult({
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Local render requires running locally with Playwright & FFmpeg.',
      });
      notify('The MP4 export failed. See the Export Center for details.');
    } finally {
      setBusy(false);
    }
  };

  const copyRenderPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
      notify('Copied the file path.');
    } catch {
      notify('Your browser blocked copying. Select the path and copy it instead.');
    }
  };

  const downloadTextFile = (filename: string, content: string, mime = 'text/plain') => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleIconUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        store.updateBrand({ iconDataUrl: reader.result });
      }
    };
    reader.readAsDataURL(file);
  };

  const handleProjectImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    const text = await file.text().catch(() => null);
    input.value = ''; // Lets the same file be chosen again after it is fixed
    const result =
      text === null
        ? { ok: false as const, error: 'This file could not be read.' }
        : parseProjectFile(text);
    if (!result.ok) {
      setImportError(`Could not import "${file.name}". ${result.error}`);
      return;
    }
    setImportError(null);
    const { project: previous, aspect: previousAspect } = useStudioStore.getState();
    store.setProject(result.project);
    store.setAspect(result.project.aspect);
    notify(`Loaded project "${result.project.title}"`, { project: previous, aspect: previousAspect });
  };

  /** Shown on both tabs that can start a voice batch. */
  const voiceRetry = failedVoiceBeatIds.length > 0 && !batchProgress && (
    <button
      disabled={busy}
      data-testid="retry-failed"
      onClick={() => runVoiceBatch({ only: failedVoiceBeatIds })}
      className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-300 text-xs font-bold transition disabled:opacity-50 shrink-0"
    >
      <RotateCcw className="w-3.5 h-3.5" /> Retry Failed ({failedVoiceBeatIds.length})
    </button>
  );
  const voiceFailureNote = failedVoiceBeatIds.length > 0 && !batchProgress && (
    <p data-testid="voice-failure" className="text-[11px] leading-relaxed text-rose-300">
      {voiceFailures?.reason}
    </p>
  );

  return (
    <div className="min-h-screen bg-[#07090F] text-slate-100 flex flex-col">
      {/* Top Header */}
      <header className="h-14 border-b border-slate-800/80 bg-[#0B0F17] px-4 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <div className="w-8 h-8 rounded-xl bg-amber-500/15 border border-amber-500/50 flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-amber-400" />
            </div>
            <div className="font-extrabold text-sm tracking-tight hidden sm:block">
              Distill<span className="text-amber-400">Studio</span>
              <span className="ml-1.5 text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                MIT
              </span>
            </div>
          </div>

          <span className="text-slate-700">/</span>

          <input
            data-testid="project-title"
            value={project.title}
            onChange={(e) => store.updateTitle(e.target.value)}
            className="bg-transparent text-sm font-bold text-slate-100 focus:outline-none focus:bg-slate-900 px-2 py-1 rounded-lg min-w-0 w-full sm:min-w-[80px] max-w-[240px] truncate"
          />

          <button
            data-testid="open-category"
            onClick={() => store.setShowCategoryPicker(true)}
            className="hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-xs font-semibold text-slate-200 transition shrink-0"
          >
            <span
              className="w-2 h-2 rounded-full"
              style={{ backgroundColor: categoryMeta.accentHex }}
            />
            {categoryMeta.shortName}
          </button>

          <button
            data-testid="open-generate"
            onClick={openGenerate}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold transition shadow-lg shadow-amber-500/20 shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5" /> Generate
          </button>
        </div>

        {/* Style Pack quick switcher + Export CTA */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="hidden 2xl:flex items-center bg-slate-900/90 border border-slate-800 rounded-xl p-0.5">
            {(Object.keys(STYLE_PACKS) as StylePackId[]).map((pid) => {
              const p = STYLE_PACKS[pid];
              const active = project.stylePack === pid;
              return (
                <button
                  key={pid}
                  onClick={() => store.setStylePack(pid)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition ${
                    active
                      ? 'bg-slate-700 text-white shadow'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {p.name}
                </button>
              );
            })}
          </div>

          <div className="hidden lg:flex items-center gap-1.5">
            <button
              onClick={() =>
                store.updateMotionStyle({ steppedMotion: !motionStyle.steppedMotion })
              }
              data-testid="toggle-twos"
              aria-pressed={motionStyle.steppedMotion}
              title='Vox-style "Motion on Twos": 12fps stepped primitives over smooth 30fps camera'
              className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold border transition ${
                motionStyle.steppedMotion
                  ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              12fps Twos
            </button>
            <button
              onClick={() => store.updateMotionStyle({ paperGrain: !motionStyle.paperGrain })}
              data-testid="toggle-grain"
              aria-pressed={motionStyle.paperGrain}
              title="Toggle tactile SVG paper & film grain overlay"
              className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold border transition ${
                motionStyle.paperGrain
                  ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              Grain
            </button>
          </div>

          <button
            onClick={() => setTab('ai-export')}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-bold transition"
          >
            <Film className="w-3.5 h-3.5" /> Export
          </button>
        </div>
      </header>

      {/* Status toast */}
      {statusMsg && (
        <div className="bg-amber-500/15 border-b border-amber-500/30 px-4 py-2 text-xs font-mono text-amber-200 flex items-center justify-between">
          <span data-testid="status-message">{statusMsg}</span>
          <div className="flex items-center gap-3 shrink-0">
            {undoSnapshot && (
              <button
                onClick={() => {
                  store.setProject(undoSnapshot.project);
                  store.setAspect(undoSnapshot.aspect);
                  notify(`Restored "${undoSnapshot.project.title}".`);
                }}
                className="font-bold underline underline-offset-2 hover:text-white"
              >
                Undo
              </button>
            )}
            <button
              onClick={() => setStatusMsg(null)}
              aria-label="Dismiss"
              className="text-amber-300 hover:text-white"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Main Split Workbench */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-4 p-4 max-w-[1800px] w-full mx-auto min-h-0">
        {/* LEFT PANE: Editor / Shorts / Thumbnail / AI & Export */}
        <div className="lg:col-span-5 xl:col-span-4 bg-[#0D111A] border border-slate-800/80 rounded-2xl flex flex-col overflow-hidden max-h-[calc(100vh-5.5rem)]">
          {/* 4 Studio Tabs */}
          <div className="grid grid-cols-4 border-b border-slate-800/80 bg-[#0A0E15] p-1.5 gap-1">
            {[
              { id: 'beats', label: 'Beats', icon: Layers },
              { id: 'shorts', label: 'Shorts', icon: Scissors },
              { id: 'thumbnail', label: 'Thumb', icon: ImageIcon },
              { id: 'ai-export', label: 'AI / Export', icon: Settings2 },
            ].map((t) => {
              const Icon = t.icon;
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  data-testid={`tab-${t.id}`}
                  onClick={() => setTab(t.id as LeftTab)}
                  className={`flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs font-bold transition ${
                    active
                      ? 'bg-slate-800 text-amber-300 shadow'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" /> {t.label}
                </button>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4">
            {/* TAB 1: BEATS & SCRIPT EDITOR */}
            {tab === 'beats' && selectedBeat && (
              <>
                {/* Beat Strip */}
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Story Beats ({project.beats.length})
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      disabled={busy}
                      data-testid="start-blank"
                      onClick={handleStartBlank}
                      title="Clear the storyboard and write from one empty beat"
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-bold transition disabled:opacity-50"
                    >
                      <FileText className="w-3.5 h-3.5" /> Start Blank
                    </button>
                    <button
                      data-testid="open-evidence"
                      onClick={() => setEvidenceOpen(true)}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-300 text-[11px] font-bold transition"
                    >
                      <FilePlus2 className="w-3.5 h-3.5" /> Paste Evidence
                    </button>
                    <button
                      data-testid="add-beat"
                      onClick={() => store.addBeat()}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-bold transition"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add
                    </button>
                  </div>
                </div>

                <div className="flex gap-1.5 overflow-x-auto pb-1 shrink-0">
                  {project.beats.map((b, idx) => {
                    const isSel = b.id === selectedBeat.id;
                    const sp = timeline.spans[idx];
                    return (
                      <button
                        key={b.id}
                        data-testid="beat-pill"
                        onClick={() => {
                          store.setActiveShortId(null);
                          store.selectBeat(b.id);
                          if (!sp) return;
                          // Lands just past the transition, which still shows the previous beat.
                          const settle = Math.min(
                            Math.round(project.fps * 0.5),
                            sp.durationFrames - 1
                          );
                          store.setFrame(sp.startFrame + (idx > 0 ? settle : 0));
                        }}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold border shrink-0 transition ${
                          isSel
                            ? 'bg-amber-500/20 border-amber-500/60 text-amber-300'
                            : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {idx + 1}. {b.chapter.slice(0, 16)}
                      </button>
                    );
                  })}
                </div>

                <div className="flex gap-1.5 shrink-0">
                  <button
                    disabled={busy || (!offerRegenAll && beatsNeedingVoice.length === 0)}
                    data-testid="voice-all"
                    onClick={() => handleGenerateAllVoices(offerRegenAll)}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-xs font-bold transition disabled:opacity-50 shrink-0"
                  >
                    <Mic className="w-3.5 h-3.5" />
                    {batchProgress ??
                      (offerRegenAll
                        ? 'Re-Gen All Voices'
                        : beatsNeedingVoice.length > 0
                          ? `Generate All Voices (${beatsNeedingVoice.length})`
                          : 'Generate All Voices')}
                  </button>
                  {voiceRetry}
                </div>
                {voiceFailureNote}

                {/* Selected Beat Fields */}
                <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <input
                      data-testid="beat-chapter"
                      value={selectedBeat.chapter}
                      onChange={(e) => store.updateBeat(selectedBeat.id, { chapter: e.target.value })}
                      className="bg-transparent text-sm font-bold text-white focus:outline-none flex-1"
                      placeholder="Chapter title"
                    />
                    {project.beats.length > 1 && (
                      <button
                        data-testid="delete-beat"
                        onClick={() => store.deleteBeat(selectedBeat.id)}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10"
                        title="Delete beat"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <textarea
                    rows={4}
                    data-testid="beat-script"
                    value={selectedBeat.script}
                    onChange={(e) =>
                      store.updateBeat(selectedBeat.id, {
                        script: e.target.value,
                        words: [],
                        audioUrl: undefined,
                      })
                    }
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-xs text-slate-100 leading-relaxed focus:outline-none focus:border-amber-500"
                    placeholder="Write spoken narration for this beat..."
                  />

                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-[11px] font-mono text-slate-400">
                      Pause:
                      <input
                        type="number"
                        step={100}
                        min={200}
                        max={2500}
                        value={selectedBeat.pauseAfterMs}
                        onChange={(e) =>
                          store.updateBeat(selectedBeat.id, {
                            pauseAfterMs: Number(e.target.value) || 650,
                          })
                        }
                        className="w-16 bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-slate-200"
                      />
                      ms
                    </label>

                    <button
                      disabled={busy}
                      data-testid="voice-beat"
                      onClick={() => handleGenerateBeatVoice(selectedBeat.id)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-xs font-bold transition disabled:opacity-50"
                    >
                      <Mic className="w-3.5 h-3.5" />
                      {selectedBeat.audioUrl ? 'Re-Gen Voice' : 'Generate Voice'}
                    </button>
                  </div>
                </div>

                {/* Visual Primitive Picker */}
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                      Visual Scene Primitive
                    </span>
                    <div className="flex items-center gap-1.5">
                      <select
                        data-testid="beat-transition"
                        value={selectedBeat.transition ?? 'auto'}
                        onChange={(e) =>
                          store.updateBeat(selectedBeat.id, {
                            transition: e.target.value as TransitionType,
                          })
                        }
                        title="Beat-to-beat camera transition into this beat"
                        className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-[11px] font-mono text-cyan-300"
                      >
                        {TRANSITION_OPTIONS.map((t) => (
                          <option key={t.value} value={t.value}>
                            In: {t.label}
                          </option>
                        ))}
                      </select>
                      <select
                        value={selectedBeat.enterSfx ?? 'none'}
                        onChange={(e) =>
                          store.updateBeat(selectedBeat.id, { enterSfx: e.target.value as SfxType })
                        }
                        className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-[11px] font-mono text-slate-300"
                      >
                        {SFX_OPTIONS.map((sfx) => (
                          <option key={sfx} value={sfx}>
                            SFX: {sfx}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {PRIMITIVE_META.map((pm) => {
                      const active = selectedBeat.primitive === pm.type;
                      const isRec = categoryMeta.recommendedPrimitives.includes(pm.type);
                      return (
                        <button
                          key={pm.type}
                          data-testid={`primitive-${pm.type}`}
                          aria-pressed={active}
                          onClick={() =>
                            store.updateBeat(selectedBeat.id, {
                              primitive: pm.type as PrimitiveType,
                            })
                          }
                          className={`flex items-center justify-between px-2.5 py-2 rounded-xl text-xs font-semibold border transition ${
                            active
                              ? 'bg-amber-500/20 border-amber-500/60 text-amber-300'
                              : 'bg-slate-900/70 border-slate-800 text-slate-300 hover:border-slate-700'
                          }`}
                        >
                          <span className="truncate">{pm.label}</span>
                          <span
                            className={`text-[9px] font-mono px-1.5 py-0.5 rounded ${
                              isRec
                                ? 'bg-cyan-500/15 text-cyan-300'
                                : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {pm.badge}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Word-Anchored Cue Binder */}
                {selectedSpan && selectedSpan.words.length > 0 && (
                  <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 flex flex-col gap-2">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                      Click Any Spoken Word → Bind Callout or Camera Push
                    </div>
                    <div className="flex flex-wrap gap-1 max-h-28 overflow-y-auto">
                      {selectedSpan.words.slice(0, 36).map((w, idx) => (
                        <button
                          key={`${w.startMs}-${idx}`}
                          data-testid="word-pill"
                          onClick={() => store.addWordAction(selectedBeat.id, w.word, 'tick')}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            store.addCameraPush(selectedBeat.id, w.word);
                            notify(`Added camera push-in on "${w.word}"`);
                          }}
                          title="Left-click: Add Callout + SFX | Right-click: Add Camera Push-In"
                          className="px-2 py-0.5 rounded-md bg-slate-900 hover:bg-amber-500/20 border border-slate-800 hover:border-amber-500/50 text-[11px] text-slate-300 hover:text-amber-200 transition"
                        >
                          {w.word}
                        </button>
                      ))}
                    </div>

                    {selectedBeat.actions.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-2 border-t border-slate-800/80">
                        {selectedBeat.actions.map((a) => (
                          <span
                            key={a.id}
                            data-testid="action-chip"
                            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 text-[11px] font-mono text-amber-200"
                          >
                            @{a.atWord} ({a.sfx ?? 'none'})
                            <button
                              onClick={() => store.removeAction(selectedBeat.id, a.id)}
                              className="text-amber-400 hover:text-white"
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                    )}

                    <button
                      onClick={() => {
                        const midWord =
                          selectedSpan.words[Math.floor(selectedSpan.words.length / 2)]?.word ?? '';
                        if (midWord) {
                          store.addCameraPush(selectedBeat.id, midWord);
                          notify(`Added smooth camera push-in at "${midWord}"`);
                        }
                      }}
                      className="mt-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-[11px] font-semibold text-slate-200 transition"
                    >
                      <Camera className="w-3.5 h-3.5 text-cyan-400" /> Add Mid-Beat Camera Push-In
                    </button>
                  </div>
                )}

                {/* Quick Visual Props Inspector (JSON) */}
                <div className="flex flex-col gap-1.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <FileCode2 className="w-3.5 h-3.5" /> Visual Data (JSON)
                  </span>
                  <textarea
                    rows={5}
                    data-testid="visual-data"
                    // Remounts whenever the data changes elsewhere, so a blur can't write back stale JSON.
                    key={`${selectedBeat.id}-${selectedBeat.primitive}-${JSON.stringify(selectedBeat.props)}`}
                    defaultValue={JSON.stringify(selectedBeat.props, null, 2)}
                    onBlur={(e) => {
                      try {
                        const parsed = JSON.parse(e.target.value);
                        store.updateBeat(selectedBeat.id, { props: parsed });
                      } catch {
                        notify('Invalid JSON in Visual Data — fix syntax to apply.');
                      }
                    }}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-[11px] font-mono text-cyan-200 focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </>
            )}

            {/* TAB 2: SHORTS SLICER */}
            {tab === 'shorts' && (
              <div className="flex flex-col gap-3.5">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-white">9:16 Shorts Slicer</h3>
                    <p className="text-xs text-slate-400">
                      Bundle beats into standalone vertical Shorts reusing the exact same voice takes.
                    </p>
                  </div>
                  <button
                    onClick={() => store.addShortSlice()}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold"
                  >
                    <Plus className="w-3.5 h-3.5" /> New Short
                  </button>
                </div>

                <button
                  onClick={() => {
                    store.setActiveShortId(null);
                    store.setAspect('16:9');
                  }}
                  className={`py-2 px-3 rounded-xl text-xs font-bold border text-left transition ${
                    !activeShortId
                      ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-300'
                      : 'bg-slate-900 border-slate-800 text-slate-400'
                  }`}
                >
                  Full 16:9 Long-Form Master ({project.beats.length} beats)
                </button>

                {project.shorts.map((sh) => {
                  const isActive = sh.id === activeShortId;
                  return (
                    <div
                      key={sh.id}
                      className={`p-3.5 rounded-xl border flex flex-col gap-3 transition ${
                        isActive
                          ? 'bg-amber-500/10 border-amber-500/60'
                          : 'bg-slate-900/70 border-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <input
                          value={sh.title}
                          onChange={(e) => store.updateShortSlice(sh.id, { title: e.target.value })}
                          className="bg-transparent text-xs font-bold text-white flex-1 focus:outline-none"
                        />
                        <button
                          data-testid="preview-short"
                          onClick={() => store.setActiveShortId(sh.id)}
                          className="px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 text-[11px] font-bold"
                        >
                          Preview 9:16
                        </button>
                        <button
                          onClick={() => store.deleteShortSlice(sh.id)}
                          className="p-1 text-slate-500 hover:text-rose-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {project.beats.map((b, idx) => {
                          const included = sh.beatIds.includes(b.id);
                          return (
                            <button
                              key={b.id}
                              onClick={() => {
                                const nextIds = included
                                  ? sh.beatIds.filter((x) => x !== b.id)
                                  : [...sh.beatIds, b.id];
                                if (nextIds.length > 0) {
                                  store.updateShortSlice(sh.id, { beatIds: nextIds });
                                }
                              }}
                              className={`px-2 py-1 rounded-lg text-[11px] font-mono border transition ${
                                included
                                  ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                                  : 'bg-slate-950 border-slate-800 text-slate-500'
                              }`}
                            >
                              {included ? '✓' : '+'} {idx + 1}. {b.chapter.slice(0, 14)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* TAB 3: THUMBNAIL A/B LAB */}
            {tab === 'thumbnail' && (
              <ThumbnailLab project={project} onUpdate={store.updateThumbnail} />
            )}

            {/* TAB 4: AI CO-DIRECTOR, BRAND KIT & EXPORT CENTER */}
            {tab === 'ai-export' && (
              <div className="flex flex-col gap-5">
                <button
                  onClick={openGenerate}
                  className="p-3.5 rounded-xl bg-slate-950 hover:bg-slate-900 border border-slate-800 hover:border-amber-500/50 flex items-center gap-3 text-left transition"
                >
                  <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>
                    <span className="block text-xs font-bold text-amber-300">
                      Generate a video with AI
                    </span>
                    <span className="block text-[11px] text-slate-400">
                      Choose a topic, length, and AI provider.
                    </span>
                  </span>
                </button>

                {/* Narration Provider */}
                <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-bold text-slate-200">Narration Voice Engine</div>
                    <VoicePreviewButton
                      key={[settings.language, ...Object.values(currentVoice(settings))].join()}
                      notify={notify}
                    />
                  </div>
                  <select
                    data-testid="voice-engine"
                    value={settings.ttsProvider}
                    onChange={(e) =>
                      store.updateSettings({
                        ttsProvider: e.target.value as typeof settings.ttsProvider,
                      })
                    }
                    className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <option value="edge">Edge-TTS (Free Neural Voice + Word Sync)</option>
                    <option value="kokoro">Kokoro-82M (100% Offline Local Worker)</option>
                    <option value="elevenlabs">ElevenLabs (BYO Key + Word Sync)</option>
                    <option value="clone-local">Clone Your Voice (Offline Local — Chatterbox)</option>
                  </select>
                  {settings.ttsProvider === 'edge' && (
                    <select
                      aria-label="Edge-TTS voice"
                      data-testid="edge-voice"
                      value={settings.ttsVoice}
                      onChange={(e) => store.updateSettings({ ttsVoice: e.target.value })}
                      className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                    >
                      {Object.values(LANGUAGES).map((l) => (
                        <optgroup key={l.id} label={l.nativeLabel}>
                          {l.voices.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.label}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  )}
                  {settings.ttsProvider === 'elevenlabs' && (
                    <input
                      type="password"
                      placeholder="ElevenLabs API Key"
                      value={settings.elevenlabsKey}
                      onChange={(e) => store.updateSettings({ elevenlabsKey: e.target.value })}
                      className="bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                    />
                  )}
                  {otherVoiceCount > 0 && !batchProgress && (
                    <div data-testid="voice-mismatch" className="text-[11px] text-amber-300">
                      {otherVoiceCount} of {project.beats.length} beats still{' '}
                      {otherVoiceCount === 1 ? 'uses' : 'use'} a different voice.
                    </div>
                  )}
                  <button
                    disabled={busy || !project.beats.some((b) => b.script.trim())}
                    data-testid="apply-voice"
                    onClick={() => handleGenerateAllVoices(true)}
                    title="Replaces the narration on every beat"
                    className={`flex items-center justify-center gap-1.5 py-2 rounded-lg border text-xs font-bold transition disabled:opacity-50 ${
                      otherVoiceCount > 0
                        ? 'bg-amber-500 hover:bg-amber-400 border-amber-400 text-slate-950'
                        : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                    }`}
                  >
                    <Mic className="w-3.5 h-3.5" />
                    {batchProgress ?? 'Apply Voice to All Beats'}
                  </button>
                  {voiceRetry}
                  {voiceFailureNote}
                </div>

                <VoiceCloneCard notify={notify} />

                {/* Brand Kit */}
                <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 flex flex-col gap-2.5">
                  <div className="text-xs font-bold text-slate-200">Brand Kit & Style Pack</div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      data-testid="brand-name-left"
                      value={project.brand.nameLeft}
                      onChange={(e) => store.updateBrand({ nameLeft: e.target.value })}
                      className="bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs"
                      placeholder="Name Left"
                    />
                    <input
                      value={project.brand.nameRight}
                      onChange={(e) => store.updateBrand({ nameRight: e.target.value })}
                      className="bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-amber-300"
                      placeholder="Name Right"
                    />
                  </div>
                  <label className="flex items-center justify-center gap-2 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-dashed border-slate-700 text-xs text-slate-300 cursor-pointer">
                    <Upload className="w-3.5 h-3.5" /> Upload Channel Icon (PNG/JPG)
                    <input type="file" accept="image/*" onChange={handleIconUpload} className="hidden" />
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(Object.keys(STYLE_PACKS) as StylePackId[]).map((pid) => (
                      <button
                        key={pid}
                        data-testid={`style-${pid}`}
                        onClick={() => store.setStylePack(pid)}
                        className={`py-1.5 px-2 rounded-lg text-[11px] font-bold border ${
                          project.stylePack === pid
                            ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
                            : 'bg-slate-900 border-slate-800 text-slate-400'
                        }`}
                      >
                        {STYLE_PACKS[pid].name}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-slate-800/80">
                    <button
                      onClick={() =>
                        store.updateMotionStyle({ steppedMotion: !motionStyle.steppedMotion })
                      }
                      className={`py-1.5 px-2 rounded-lg text-[11px] font-mono font-bold border ${
                        motionStyle.steppedMotion
                          ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
                          : 'bg-slate-900 border-slate-800 text-slate-400'
                      }`}
                    >
                      {motionStyle.steppedMotion ? '✓' : '○'} 12fps Motion on Twos
                    </button>
                    <button
                      onClick={() =>
                        store.updateMotionStyle({ paperGrain: !motionStyle.paperGrain })
                      }
                      className={`py-1.5 px-2 rounded-lg text-[11px] font-mono font-bold border ${
                        motionStyle.paperGrain
                          ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                          : 'bg-slate-900 border-slate-800 text-slate-400'
                      }`}
                    >
                      {motionStyle.paperGrain ? '✓' : '○'} Tactile Paper Grain
                    </button>
                  </div>
                </div>

                {/* Export Center */}
                <div className="p-3.5 rounded-xl bg-emerald-950/20 border border-emerald-500/30 flex flex-col gap-2.5">
                  <div className="text-xs font-bold text-emerald-300">Export Center</div>
                  {IS_HOSTED ? (
                    <p
                      data-testid="hosted-export-note"
                      className="text-xs leading-relaxed text-slate-300 bg-slate-900 border border-slate-700 rounded-lg px-3 py-2.5"
                    >
                      MP4 rendering runs locally for free ($0 server cost). Download your{' '}
                      <code className="font-mono text-emerald-300">project.json</code> below and run
                      locally with <code className="font-mono text-emerald-300">npm run dev</code> or
                      Docker — zero-install browser MP4 export is coming in v0.2.
                    </p>
                  ) : (
                    <button
                      data-testid="render-mp4"
                      disabled={busy}
                      onClick={handleLocalMp4Render}
                      className="flex items-center justify-center gap-2 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-extrabold transition disabled:opacity-50"
                    >
                      <Film className="w-4 h-4" /> Render {aspect} H.264 MP4 (Local Engine)
                    </button>
                  )}
                  {lastRenderResult && (
                    <div
                      data-testid="render-result"
                      role={lastRenderResult.ok ? 'status' : 'alert'}
                      className={`rounded-lg border px-3 py-2.5 flex flex-col gap-2 text-xs ${
                        lastRenderResult.ok
                          ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200'
                          : 'bg-rose-500/10 border-rose-500/40 text-rose-200'
                      }`}
                    >
                      <div className="font-bold">
                        {lastRenderResult.ok ? 'MP4 saved' : 'MP4 export failed'}
                      </div>
                      <div className="font-mono text-[11px] break-all whitespace-pre-wrap max-h-40 overflow-y-auto select-text">
                        {lastRenderResult.outputPath ?? lastRenderResult.error}
                      </div>
                      <div className="flex gap-3">
                        {lastRenderResult.outputPath && (
                          <button
                            data-testid="copy-render-path"
                            onClick={() => copyRenderPath(lastRenderResult.outputPath!)}
                            className="flex items-center gap-1 font-bold hover:text-white"
                          >
                            <Copy className="w-3 h-3" /> Copy Path
                          </button>
                        )}
                        <button
                          data-testid="dismiss-render"
                          onClick={() => setLastRenderResult(null)}
                          className="font-bold hover:text-white"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      data-testid="download-chapters"
                      onClick={() =>
                        downloadTextFile(`${project.id}-chapters.txt`, generateYouTubeChapters(project))
                      }
                      className="py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] font-semibold text-slate-200 flex items-center justify-center gap-1"
                    >
                      <Download className="w-3 h-3" /> Chapters
                    </button>
                    <button
                      data-testid="download-srt"
                      onClick={() =>
                        downloadTextFile(`${project.id}.srt`, generateSrtSubtitles(project))
                      }
                      className="py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] font-semibold text-slate-200 flex items-center justify-center gap-1"
                    >
                      <Download className="w-3 h-3" /> .SRT
                    </button>
                    <button
                      data-testid="download-json"
                      onClick={() =>
                        downloadTextFile(
                          `${project.id}.json`,
                          JSON.stringify(project, null, 2),
                          'application/json'
                        )
                      }
                      className="py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] font-semibold text-slate-200 flex items-center justify-center gap-1"
                    >
                      <Download className="w-3 h-3" /> JSON
                    </button>
                  </div>
                  <label className="flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-slate-900/70 hover:bg-slate-800 text-[11px] text-slate-400 cursor-pointer">
                    <Upload className="w-3 h-3" /> Import Project JSON
                    <input data-testid="import-json" type="file" accept=".json" onChange={handleProjectImport} className="hidden" />
                  </label>
                  {importError && (
                    <div
                      data-testid="import-error"
                      role="alert"
                      className="rounded-lg border bg-rose-500/10 border-rose-500/40 text-rose-200 px-3 py-2.5 text-xs flex items-start justify-between gap-3"
                    >
                      <span className="break-words min-w-0">{importError}</span>
                      <button
                        onClick={() => setImportError(null)}
                        aria-label="Dismiss import error"
                        className="hover:text-white"
                      >
                        ✕
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT PANE: Live Deterministic Player + Retention Pacing Heatmap */}
        <div className="lg:col-span-7 xl:col-span-8 flex flex-col gap-3.5 min-h-[560px] max-h-[calc(100vh-5.5rem)]">
          <div className="flex-1 min-h-0">
            <StagePlayer
              project={project}
              frame={frame}
              onFrameChange={store.setFrame}
              aspect={aspect}
              onAspectChange={store.setAspect}
              activeBeatIds={activeBeatIds}
              showSafeZone={showSafeZone}
              onToggleSafeZone={store.toggleSafeZone}
            />
          </div>

          <RetentionBar
            project={project}
            onJumpMs={(ms, beatId) => {
              store.selectBeat(beatId);
              store.setFrame(Math.round((ms / 1000) * project.fps));
            }}
            onAutoFix={() => {
              store.runAutoFixRetention();
              notify('Auto-fixed static stretches with camera push-ins & word callouts!');
            }}
          />
        </div>
      </div>

      {/* Modals */}
      <CategoryModal
        open={store.showCategoryPicker}
        activeCategory={project.category}
        onSelect={store.loadCategoryStarter}
        onClose={() => store.setShowCategoryPicker(false)}
      />

      <GenerateModal
        open={generateOpen}
        busy={busy}
        progress={generateProgress}
        error={generateError}
        onGenerate={handleGenerateVideo}
        onClose={closeGenerate}
      />

      <EvidenceModal
        open={evidenceOpen}
        onClose={() => setEvidenceOpen(false)}
        onApply={(primitive, props) => {
          if (!selectedBeat) return;
          store.updateBeat(selectedBeat.id, { primitive, props });
          notify(`Applied real evidence as ${primitive}!`);
        }}
      />
    </div>
  );
};
