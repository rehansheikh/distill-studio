'use client';

import React, { useEffect, useState } from 'react';
import { AlertCircle, Check, Copy, ExternalLink, Loader2, Sparkles, X } from 'lucide-react';
import { CATEGORY_BLUEPRINTS, CATEGORY_LIST } from '@/engine/categories';
import { LANGUAGES } from '@/engine/languages';
import {
  buildDirectorPrompt,
  DEFAULT_LENGTH,
  STORYBOARD_LENGTHS,
  StoryboardLength,
} from '@/engine/storyboard';
import { STYLE_PACKS } from '@/engine/themes';
import { CategoryId, LanguageId, StylePackId } from '@/engine/types';
import { UserSettings, useStudioStore } from '@/store/studioStore';

/** free: AI hosted by this site. chat: the user's own chat app. advanced: Ollama or an API key. */
export type GenerateMode = 'free' | 'chat' | 'advanced';

export interface GenerateRequest {
  mode: GenerateMode;
  topic: string;
  category: CategoryId;
  stylePack: StylePackId;
  length: StoryboardLength;
  language: LanguageId;
  withVoices: boolean;
  /** The pasted AI reply, used by chat mode. */
  reply: string;
}

export interface GenerateError {
  mode: GenerateMode;
  message: string;
  /** Set by the API, e.g. FREE_QUOTA_EXCEEDED. */
  code?: string;
}

interface FreeAiStatus {
  freeAiAvailable: boolean;
  remaining: number;
  limit: number;
}

interface GenerateModalProps {
  open: boolean;
  /** Another task, or this one, is running. */
  busy: boolean;
  /** Current step, e.g. "Drafting 6 beats...", or null when not generating. */
  progress: string | null;
  error: GenerateError | null;
  onGenerate: (request: GenerateRequest) => void;
  /** Stops a draft in progress, or hides the modal while voices finish. */
  onClose: () => void;
}

const MODES: { id: GenerateMode; label: string; detail: string }[] = [
  { id: 'free', label: 'Instant AI', detail: 'Free, 1 click' },
  { id: 'chat', label: 'Use ChatGPT / Claude', detail: 'Free, no API key' },
  { id: 'advanced', label: 'Advanced', detail: 'Local / API key' },
];

const CHAT_APPS = [
  { label: 'Open ChatGPT', url: 'https://chatgpt.com/' },
  { label: 'Open Claude', url: 'https://claude.ai/new' },
  { label: 'Open Gemini', url: 'https://gemini.google.com/app' },
];

/** The category for each of a language's example topics, in the order languages.ts lists them. */
const EXAMPLE_CATEGORIES: CategoryId[] = ['science', 'finance', 'psychology'];

const PROVIDERS: { id: UserSettings['aiProvider']; label: string }[] = [
  { id: 'openai', label: 'OpenAI (your API key)' },
  { id: 'gemini', label: 'Google Gemini (your API key)' },
  { id: 'anthropic', label: 'Anthropic Claude (your API key)' },
  { id: 'ollama', label: 'Local Ollama ($0, offline, local installs only)' },
];

const KEY_FIELDS = {
  openai: { setting: 'openaiKey', placeholder: 'sk-...' },
  gemini: { setting: 'geminiKey', placeholder: 'AIza...' },
  anthropic: { setting: 'anthropicKey', placeholder: 'sk-ant-...' },
} as const;

const LABEL = 'text-[11px] font-bold uppercase tracking-wider text-slate-400';
const FIELD =
  'w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-200 focus:outline-none focus:border-amber-500';
const choice = (active: boolean) =>
  `rounded-xl border text-left transition ${
    active
      ? 'bg-amber-500/15 border-amber-500/60 text-amber-200'
      : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-600'
  }`;

export const GenerateModal: React.FC<GenerateModalProps> = ({
  open,
  busy,
  progress,
  error,
  onGenerate,
  onClose,
}) => {
  const { project, settings, updateSettings } = useStudioStore();
  const [topic, setTopic] = useState('');
  const [length, setLength] = useState<StoryboardLength>(DEFAULT_LENGTH);
  const [withVoices, setWithVoices] = useState(true);
  // Until the user picks, follow the open project (or the picked category's own style).
  const [pickedCategory, setPickedCategory] = useState<CategoryId | null>(null);
  const [pickedStyle, setPickedStyle] = useState<StylePackId | null>(null);
  const { language } = settings;
  const category = pickedCategory ?? project.category;
  const stylePack =
    pickedStyle ??
    (pickedCategory ? CATEGORY_BLUEPRINTS[pickedCategory].defaultStylePack : project.stylePack);

  const [pickedMode, setPickedMode] = useState<GenerateMode | null>(null);
  const [status, setStatus] = useState<FreeAiStatus | null>(null);
  const [reply, setReply] = useState('');
  const [lastCopy, setLastCopy] = useState<{ prompt: string; result: 'copied' | 'failed' } | null>(null);
  const mode = pickedMode ?? (status && !status.freeAiAvailable ? 'chat' : 'free');
  const generating = progress !== null;

  // Checked on page load so the right tab is ready, then whenever the count may have changed.
  useEffect(() => {
    if (generating) return;
    let stale = false;
    fetch('/api/ai/storyboard')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .catch(() => ({ freeAiAvailable: false, remaining: 0, limit: 0 }))
      .then((next: FreeAiStatus) => !stale && setStatus(next));
    return () => {
      stale = true;
    };
  }, [open, generating]);

  const directorPrompt = buildDirectorPrompt({ topic, category, length, language, forChat: true });
  // The copied prompt no longer matches once any of its inputs change.
  const copyState = lastCopy?.prompt === directorPrompt ? lastCopy.result : 'idle';

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const keyField =
    settings.aiProvider === 'ollama' ? null : KEY_FIELDS[settings.aiProvider];

  const englishOnlyVoice = {
    kokoro: 'Kokoro voices',
    'clone-local': 'Local voice clones',
  }[settings.ttsProvider as string];

  const modeError = error?.mode === mode ? error : null;
  const outOfRuns =
    status?.freeAiAvailable === true &&
    (status.remaining <= 0 || modeError?.code === 'FREE_QUOTA_EXCEEDED');
  let freeNotice: string | null = null;
  if (mode === 'free') {
    if (status && !status.freeAiAvailable) {
      freeNotice =
        'Instant AI is not set up on this site. Your own ChatGPT, Claude, or Gemini works just as well, with no API key.';
    } else if (outOfRuns) {
      freeNotice =
        "You've used today's free videos. Keep going with ChatGPT, Claude, or Gemini: it's free and unlimited.";
    } else if (modeError?.code) {
      freeNotice = modeError.message;
    }
  }
  const ready =
    mode === 'chat'
      ? reply.trim() !== ''
      : topic.trim() !== '' &&
        (mode === 'advanced' || (status?.freeAiAvailable === true && !outOfRuns));

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(directorPrompt);
      setLastCopy({ prompt: directorPrompt, result: 'copied' });
    } catch {
      setLastCopy({ prompt: directorPrompt, result: 'failed' });
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="generate-title"
        onSubmit={(e) => {
          e.preventDefault();
          onGenerate({
            mode,
            topic: topic.trim(),
            category,
            stylePack,
            length,
            language,
            withVoices,
            reply,
          });
        }}
        className="w-full max-w-4xl max-h-[calc(100vh-2rem)] bg-[#0D111A] border border-slate-700/80 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 shrink-0">
          <div>
            <h2
              id="generate-title"
              className="text-lg font-extrabold text-white flex items-center gap-2"
            >
              <Sparkles className="w-4 h-4 text-amber-400" /> Generate a video
            </h2>
            <p className="text-xs text-slate-400">
              Turn an idea or rough script into a finished storyboard you can edit.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto">
          <fieldset
            disabled={progress !== null}
            className="min-w-0 px-6 py-5 grid grid-cols-1 lg:grid-cols-2 gap-x-8 gap-y-5 items-start disabled:opacity-60"
          >
            <div className="min-w-0 flex flex-col gap-5">
            <div className="flex flex-col gap-2">
              <label htmlFor="generate-topic" className={LABEL}>
                Idea, topic, or script
              </label>
              <textarea
                id="generate-topic"
                autoFocus
                rows={4}
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="Type a topic, or paste an article or rough script..."
                className={`${FIELD} text-sm leading-relaxed`}
              />
              <div className="flex flex-wrap gap-1.5">
                {LANGUAGES[language].exampleTopics.map((example, i) => (
                  <button
                    key={example}
                    data-testid="example-topic"
                    type="button"
                    onClick={() => {
                      setTopic(example);
                      setPickedCategory(EXAMPLE_CATEGORIES[i]);
                    }}
                    className="px-2.5 py-1 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-300 transition"
                  >
                    {example}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <span className={LABEL}>Language</span>
              <div className="flex flex-wrap gap-1.5">
                {Object.values(LANGUAGES).map((l) => (
                  <button
                    key={l.id}
                    data-testid={`language-${l.id}`}
                    type="button"
                    lang={l.id === 'hinglish' ? undefined : l.id}
                    title={l.label}
                    aria-pressed={language === l.id}
                    onClick={() => {
                      // Clicking the current language must not undo a voice the user picked.
                      if (language !== l.id) {
                        updateSettings({ language: l.id, ttsVoice: l.defaultVoice });
                      }
                    }}
                    className={`px-3 py-1.5 text-xs font-semibold ${choice(language === l.id)}`}
                  >
                    {l.nativeLabel}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <span className={LABEL}>Video length</span>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {(Object.keys(STORYBOARD_LENGTHS) as StoryboardLength[]).map((id) => (
                  <button
                    key={id}
                    data-testid={`length-${id}`}
                    type="button"
                    aria-pressed={length === id}
                    onClick={() => setLength(id)}
                    className={`px-3 py-2.5 ${choice(length === id)}`}
                  >
                    <div className="text-xs font-bold">{STORYBOARD_LENGTHS[id].label}</div>
                    <div className="text-[11px] text-slate-400">{STORYBOARD_LENGTHS[id].detail}</div>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <span className={LABEL}>Category</span>
              <div className="flex flex-wrap gap-1.5">
                {CATEGORY_LIST.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={category === c.id}
                    onClick={() => setPickedCategory(c.id)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold ${choice(category === c.id)}`}
                  >
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: c.accentHex }}
                    />
                    {c.shortName}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <span className={LABEL}>Style pack</span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {Object.values(STYLE_PACKS).map((pack) => (
                  <button
                    key={pack.id}
                    type="button"
                    aria-pressed={stylePack === pack.id}
                    onClick={() => setPickedStyle(pack.id)}
                    className={`p-1.5 ${choice(stylePack === pack.id)}`}
                  >
                    <div
                      className="h-14 rounded-lg p-2 flex flex-col justify-between"
                      style={{ backgroundColor: pack.bg, border: `1px solid ${pack.border}` }}
                    >
                      <span
                        className="text-sm font-extrabold leading-none"
                        style={{ color: pack.text, fontFamily: pack.displayFont }}
                      >
                        Big <span style={{ color: pack.accent }}>idea</span>
                      </span>
                      <span className="flex gap-1">
                        {[pack.accent, pack.accentSecondary, pack.success].map((color) => (
                          <span
                            key={color}
                            className="h-1.5 flex-1 rounded-full"
                            style={{ backgroundColor: color }}
                          />
                        ))}
                      </span>
                    </div>
                    <div className="text-[11px] font-semibold px-1 pt-1.5">{pack.name}</div>
                  </button>
                ))}
              </div>
            </div>
            </div>

            <div className="min-w-0 flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <span className={LABEL}>How to generate</span>
                <div className="grid grid-cols-3 gap-2">
                  {MODES.map((m) => (
                    <button
                      key={m.id}
                      data-testid={`generate-mode-${m.id}`}
                      type="button"
                      aria-pressed={mode === m.id}
                      onClick={() => setPickedMode(m.id)}
                      className={`h-full px-2.5 py-2 ${choice(mode === m.id)}`}
                    >
                      <div className="text-xs font-bold">{m.label}</div>
                      <div className="text-[11px] text-slate-400">{m.detail}</div>
                    </button>
                  ))}
                </div>
              </div>

              {mode === 'free' &&
                (freeNotice ? (
                  <div
                    role="status"
                    data-testid="free-notice"
                    className="flex flex-col gap-3 text-xs text-amber-100 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3.5 py-3"
                  >
                    {freeNotice}
                    <button
                      type="button"
                      data-testid="switch-to-chat"
                      onClick={() => setPickedMode('chat')}
                      className="self-start px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold transition"
                    >
                      Use ChatGPT / Claude (Free)
                    </button>
                  </div>
                ) : (
                  <div className="text-xs text-slate-300 bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-3">
                    <div data-testid="free-quota" className="font-bold text-emerald-300">
                      {status
                        ? `${status.remaining}/${status.limit} free left today`
                        : 'Checking free runs...'}
                    </div>
                    <p className="mt-1 text-slate-400">
                      No account or API key needed. Type an idea and generate.
                    </p>
                  </div>
                ))}

              {mode === 'chat' && (
                <>
                  <div className="flex flex-col gap-2">
                    <span className={LABEL}>Step 1: Get your storyboard</span>
                    <button
                      type="button"
                      data-testid="copy-prompt"
                      onClick={copyPrompt}
                      disabled={!topic.trim()}
                      className="flex items-center justify-center gap-2 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-white transition disabled:opacity-50"
                    >
                      {copyState === 'copied' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span aria-live="polite">
                        {copyState === 'copied' ? 'Prompt Copied' : 'Copy Director Prompt'}
                      </span>
                    </button>
                    {copyState === 'failed' && (
                      <textarea
                        readOnly
                        rows={3}
                        aria-label="Director prompt"
                        value={directorPrompt}
                        onFocus={(e) => e.target.select()}
                        className={`${FIELD} font-mono`}
                      />
                    )}
                    <p className="text-[11px] text-slate-500">
                      {copyState === 'failed'
                        ? 'Your browser blocked copying. Click the prompt above and copy it yourself.'
                        : topic.trim()
                          ? 'Paste the prompt into any of these, then copy the whole reply.'
                          : 'Add an idea first. It becomes part of the prompt.'}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {CHAT_APPS.map((app) => (
                        <a
                          key={app.url}
                          href={app.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-300 transition"
                        >
                          {app.label} <ExternalLink className="w-3 h-3" />
                        </a>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-col gap-2">
                    <label htmlFor="generate-reply" className={LABEL}>
                      Step 2: Paste AI JSON reply
                    </label>
                    <textarea
                      id="generate-reply"
                      rows={6}
                      value={reply}
                      onChange={(e) => setReply(e.target.value)}
                      placeholder='{ "title": "...", "beats": [ ... ] }'
                      className={`${FIELD} font-mono`}
                    />
                  </div>
                </>
              )}

              {mode === 'advanced' && (
                <div className="flex flex-col gap-2">
                  <label htmlFor="generate-provider" className={LABEL}>
                    AI provider
                  </label>
                  <div className="flex flex-col gap-2">
                    <select
                      id="generate-provider"
                      value={settings.aiProvider}
                      onChange={(e) =>
                        updateSettings({ aiProvider: e.target.value as UserSettings['aiProvider'] })
                      }
                      className={FIELD}
                    >
                      {PROVIDERS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                    {keyField ? (
                      <input
                        type="password"
                        autoComplete="off"
                        aria-label="API key"
                        placeholder={keyField.placeholder}
                        value={settings[keyField.setting]}
                        onChange={(e) => updateSettings({ [keyField.setting]: e.target.value })}
                        className={`${FIELD} font-mono`}
                      />
                    ) : (
                      <input
                        aria-label="Ollama model"
                        placeholder="llama3.1"
                        value={settings.ollamaModel}
                        onChange={(e) => updateSettings({ ollamaModel: e.target.value })}
                        className={`${FIELD} font-mono`}
                      />
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500">
                    {keyField
                      ? 'Your key is kept until you reload the page. On a local install, leave it blank to use the key in your .env file.'
                      : 'Enter a model you have pulled in Ollama. Larger models follow the format more reliably.'}
                  </p>
                </div>
              )}
            </div>
          </fieldset>
        </div>

        <div className="px-6 py-4 border-t border-slate-800 flex flex-col gap-3 shrink-0">
          {modeError && !freeNotice && (
            <div
              role="alert"
              className="flex items-start gap-2 text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2"
            >
              <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" /> {modeError.message}
            </div>
          )}
          <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              data-testid="with-voices"
              checked={withVoices}
              disabled={progress !== null}
              onChange={(e) => setWithVoices(e.target.checked)}
              className="w-4 h-4 accent-amber-500"
            />
            Also generate narration voices automatically
          </label>
          {withVoices && englishOnlyVoice && language !== 'en' && (
            <p data-testid="voice-language-warning" className="text-[11px] text-amber-300">
              {englishOnlyVoice} speak English only. For {LANGUAGES[language].label}, choose Edge-TTS
              under AI / Export.
            </p>
          )}
          <button
            type="submit"
            data-testid="generate-submit"
            disabled={busy || !ready}
            className="flex items-center justify-center gap-2 py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-sm font-extrabold transition disabled:opacity-50"
          >
            {progress ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            <span aria-live="polite">{progress ?? (mode === 'chat' ? 'Build Video' : 'Generate Video')}</span>
          </button>
          <p className="text-[11px] text-slate-500 text-center">
            Replaces the current storyboard. You can undo this.
          </p>
        </div>
      </form>
    </div>
  );
};
