/** The commands of the Rust side, see `src-tauri/src/commands.rs`. */

import { Channel, convertFileSrc, invoke } from '@tauri-apps/api/core';
import { later } from './i18n';
import type { Preferences } from './preferences';
import type { Choice, Settings } from './settings';

export interface AudioTrack {
  /** Index among all streams of the file. */
  index: number;
  codec: string;
  sample_rate: number;
  channels: number;
  title: string | null;
  language: string | null;
}

export interface MediaInfo {
  container: string;
  start_time: number;
  duration: number | null;
  video: { codec: string; width: number; height: number } | null;
  audio: AudioTrack[];
}

export interface Opened {
  id: number;
  path: string;
  name: string;
  size: number;
  /** Seconds since 1970, as all dates here. */
  modified: number;
  info: MediaInfo;
}

/** Levels are null for silence. */
export interface Loudness {
  integrated: number | null;
  true_peak: number | null;
}

export interface Sound {
  wav: string;
  delay: number;
  duration: number;
  loudness: Loudness;
  peaks: number[];
  warnings: string[];
}

export interface Exported {
  output: string;
  loudness: Loudness;
  warnings: string[];
}

export interface Progress {
  stage: 'Enhancing' | 'Exporting' | 'Verifying' | 'Combining';
  fraction: number | null;
}

export interface Failure {
  kind: 'cancelled' | 'missing' | 'unreadable' | 'denied' | 'full' | 'other';
  message: string;
  /** What to do next. */
  advice: string | null;
  detail: string | null;
}

/** A file in a project, as it is stored. */
export interface Media {
  path: string;
  size: number;
  modified: number;
  added: number;
  info: MediaInfo;
  track: number;
  choice: Choice;
}

export interface Draft {
  path: string | null;
  changed: boolean;
  media: (Omit<Media, 'choice'> & { choice: unknown })[];
}

export interface Recent {
  projects: { path: string; used: number; missing: boolean }[];
  media: { path: string; used: number; info: MediaInfo; missing: boolean }[];
}

export interface System {
  mac: boolean;
  cores: number;
  most_jobs: number;
  mp3: boolean;
}

export interface Startup {
  /** Why the app cannot work at all, if so. */
  problem: string | null;
  /** What went differently from the settings while starting. */
  /** What happened, and why. */
  notices: [text: string, reason: Failure][];
  /** Whether the introduction was never finished or skipped on this computer. */
  introduce: boolean;
  preferences: Preferences;
  draft: Draft | null;
  recent: Recent;
  system: System;
}

export interface Usage {
  files: number;
  bytes: number;
}

export interface Storage {
  session: Usage;
  results: Usage;
  records: Usage;
  root: string;
  data: string;
  free: number | null;
}

export interface HistoryEvent {
  at: number;
  action: 'clean' | 'export';
  file: string;
  output: string | null;
  length: number | null;
  took: number;
  failure: string | null;
}

export interface About {
  version: string;
  commit: string | null;
  committed: string | null;
  debug: boolean;
  system: string;
  architecture: string;
  web_view: string | null;
  tauri: string;
  rust: string | null;
  ffmpeg: { version: string; path: string; license: string } | null;
}

export interface MenuItem {
  action: string;
  label: string;
  keys: string | null;
  enabled: boolean;
}
export interface MenuSection {
  /** Two of them get items of the system. */
  id: 'app' | 'file' | 'edit' | 'sound' | 'view';
  title: string;
  groups: MenuItem[][];
}

export type Version = 'original' | 'cleaned' | 'trial';
/** Ask with a dialog, use the folder in the settings, or a certain one. */
export type Place = 'ask' | 'usual' | { folder: string };
export type OnProgress = (progress: Progress) => void;

function channel(onProgress: OnProgress): Channel<Progress> {
  const channel = new Channel<Progress>();
  channel.onmessage = onProgress;
  return channel;
}

export const api = {
  startup: () => invoke<Startup>('startup'),
  finishIntroduction: () => invoke<void>('finish_introduction'),
  launchFiles: () => invoke<string[]>('launch_files'),
  setPreferences: (preferences: Preferences) =>
    invoke<Preferences>('set_preferences', { preferences }),
  restart: () => invoke<void>('restart'),

  pickFiles: () => invoke<string[]>('pick_files'),
  pickFile: (name: string, folder: string) =>
    invoke<string | null>('pick_file', { name, folder }),
  pickFolder: (title: string) => invoke<string | null>('pick_folder', { title }),
  pickProject: () => invoke<string | null>('pick_project'),
  pickProjectName: (name: string) => invoke<string | null>('pick_project_name', { name }),

  openProject: (path: string) => invoke<Draft>('open_project', { path }),
  saveProject: (path: string, media: Media[]) => invoke<void>('save_project', { path, media }),
  saveDraft: (draft: Draft) => invoke<void>('save_draft', { draft }),
  recent: () => invoke<Recent>('recent'),
  clearRecent: () => invoke<Recent>('clear_recent'),
  check: (paths: string[]) => invoke<boolean[]>('check', { paths }),

  open: (path: string, remember: boolean) => invoke<Opened>('open', { path, remember }),
  close: (id: number) => invoke<void>('close', { id }),
  cancel: (id: number) => invoke<void>('cancel', { id }),
  release: (id: number) => invoke<void>('release', { id }),
  load: (id: number, track: number, onProgress: OnProgress) =>
    invoke<Sound>('load', { id, track, progress: channel(onProgress) }),
  recall: (id: number, track: number, settings: Settings) =>
    invoke<Sound | null>('recall', { id, track, settings }),
  clean: (id: number, track: number, settings: Settings, onProgress: OnProgress) =>
    invoke<Sound>('clean', { id, track, settings, progress: channel(onProgress) }),
  attempt: (
    id: number,
    settings: Settings,
    from: number,
    length: number,
    onProgress: OnProgress,
  ) => invoke<Sound>('attempt', { id, settings, from, length, progress: channel(onProgress) }),
  spectrogram: (
    id: number,
    version: Version,
    from: number,
    to: number,
    size: [number, number],
    gainDb: number,
  ) => invoke<ArrayBuffer>('spectrogram', { id, version, from, to, size, gainDb }),
  thumbnail: (id: number, at: number, height: number) =>
    invoke<ArrayBuffer>('thumbnail', { id, at, height }),
  playable: (id: number, onProgress: OnProgress) =>
    invoke<string>('playable', { id, progress: channel(onProgress) }),
  export: (id: number, video: boolean, place: Place, onProgress: OnProgress) =>
    invoke<Exported | null>('export', {
      id,
      video,
      place,
      today: today(),
      progress: channel(onProgress),
    }),

  storage: () => invoke<Storage>('storage'),
  clearResults: () => invoke<Storage>('clear_results'),
  history: () => invoke<HistoryEvent[]>('history'),
  clearHistory: () => invoke<void>('clear_history'),
  about: () => invoke<About>('about'),
  setWords: (words: Record<string, string>) => invoke<void>('set_words', { words }),
  setMenu: (sections: MenuSection[]) => invoke<void>('set_menu', { sections }),

  reveal: (path: string) => invoke<void>('reveal', { path }),
  browse: (url: string) => invoke<void>('browse', { url }),
  url: (path: string) => convertFileSrc(path),
};

export type Api = typeof api;

/** The local date as 2026-12-31. */
function today(now = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** Turns anything thrown into something that can be shown. */
export function failure(error: unknown): Failure {
  if (error && typeof error === 'object' && 'message' in error && 'kind' in error) {
    return error as Failure;
  }
  return {
    kind: 'other',
    message: later('Something went wrong in the app.'),
    advice: null,
    detail: String(error),
  };
}
