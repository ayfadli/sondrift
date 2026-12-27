/** What the user has set for all projects. `src-tauri/src/preferences.rs` checks and stores it. */

import defaults from './defaults.json';
import type { Wish } from './i18n';

export interface Preferences {
  general: {
    language: Wish;
    startup: 'last' | 'empty';
    project_folder: string | null;
    confirm_remove: boolean;
    autosave: boolean;
    recent: number;
  };
  appearance: {
    theme: 'dark' | 'light' | 'system';
    scale: number;
    motion: 'system' | 'reduced';
    film: boolean;
    wave: 'small' | 'medium' | 'large';
  };
  /** The controls that new files start with, see `readChoice`. */
  enhance: unknown;
  audio: {
    format: 'wav' | 'flac' | 'm4a' | 'mp3';
    bits: number;
    kbps: number;
    sample_rate: number | null;
  };
  video: {
    format: 'same' | 'mp4' | 'mov' | 'mkv';
    sound: 'aac' | 'lossless';
    preview: number;
  };
  processing: {
    cores: 'all' | 'half' | 'one';
    jobs: number;
    scratch: string | null;
    /** Gigabytes. */
    keep: number;
    history: boolean;
  };
  export: {
    folder: string | null;
    ask: boolean;
    name: string;
    clash: 'number' | 'replace';
    reveal: boolean;
  };
  shortcuts: Record<string, string>;
}

/** The same as `Preferences::default()` in Rust, which a test there compares with this file. */
export const PREFERENCES = defaults as Preferences;
