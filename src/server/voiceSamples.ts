import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SAMPLES_DIR = path.join('out', 'voice-samples');

/** Saves a voice sample locally and returns its path relative to the project. */
export async function saveVoiceSample(name: string, wav: Uint8Array, cwd = process.cwd()) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  const sampleId = `${slug || 'voice'}-${randomUUID().slice(0, 8)}`;
  const samplePath = path.join(SAMPLES_DIR, `${sampleId}.wav`);
  await mkdir(path.join(cwd, SAMPLES_DIR), { recursive: true });
  await writeFile(path.join(cwd, samplePath), wav);
  return { sampleId, samplePath };
}

/** Resolves a client-supplied path, or returns null unless it is a saved sample. */
export function resolveVoiceSample(samplePath: string, cwd = process.cwd()): string | null {
  const resolved = path.resolve(cwd, samplePath);
  const isSample =
    path.dirname(resolved) === path.join(cwd, SAMPLES_DIR) &&
    /^[a-z0-9-]+\.wav$/.test(path.basename(resolved));
  // The path is already limited to one folder, so the build must not bundle the whole project for it.
  return isSample && existsSync(/* turbopackIgnore: true */ resolved) ? resolved : null;
}

export const isWav = (bytes: Uint8Array) => {
  const tag = (start: number) => String.fromCharCode(...bytes.subarray(start, start + 4));
  return bytes.length > 44 && tag(0) === 'RIFF' && tag(8) === 'WAVE';
};
