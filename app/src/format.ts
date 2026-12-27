import type { AudioTrack, MediaInfo, Progress } from './api';
import { join, later, locale, number, plural, t, whole } from './i18n';

/** A level with a real minus sign, or "silent". */
export function level(value: number | null, unit: string): string {
  if (value === null) return t('silent');
  const sign = value.toFixed(1).startsWith('-') ? '−' : '';
  return whole(`${sign}${number(Math.abs(value), 1, true)} ${unit}`);
}

/** 75.32 as 1:15.3; with `digits` 0 as 1:15. */
export function clock(seconds: number, digits = 1): string {
  const unit = 10 ** digits;
  const whole = Math.floor(Math.max(0, seconds) * unit + 1e-6);
  const rest = (whole % (60 * unit)) / unit;
  const minutes = Math.floor(whole / (60 * unit));
  const hours = Math.floor(minutes / 60);
  const tail = rest.toFixed(digits).padStart(digits ? digits + 3 : 2, '0');
  return hours
    ? `${hours}:${String(minutes % 60).padStart(2, '0')}:${tail}`
    : `${minutes}:${tail}`;
}

export function length(seconds: number | null): string {
  if (seconds === null) return t('unknown length');
  const total = Math.round(seconds);
  if (total < 60) return plural(total, '{n} second', '{n} seconds');
  const minutes = Math.floor(total / 60);
  if (minutes >= 60) return t('{h} h {m} min', { h: Math.floor(minutes / 60), m: minutes % 60 });
  if (total % 60) return t('{m} min {s} s', { m: minutes, s: total % 60 });
  return t('{m} min', { m: minutes });
}

const SPEAKERS: Record<number, string> = { 1: later('Mono'), 2: later('Stereo'), 6: '5.1', 8: '7.1' };

export function trackDetails(track: AudioTrack): string {
  const known = SPEAKERS[track.channels];
  const speakers = known ? t(known) : plural(track.channels, '{n} channel', '{n} channels');
  return join(speakers, whole(`${number(track.sample_rate / 1000, 1)} kHz`));
}

/** The name in the file, else its language, else its number. */
export function trackName(track: AudioTrack, position: number): string {
  if (track.title) return track.title;
  const usual = t('Track {n}', { n: position + 1 });
  if (!track.language) return usual;
  try {
    const name = new Intl.DisplayNames([locale()], { type: 'language' }).of(track.language);
    return name && name !== track.language ? join(usual, name) : usual;
  } catch {
    return usual;
  }
}

export function describe(info: MediaInfo): string {
  return join(format(info), length(info.duration));
}

/** The part that distinguishes one file from another at a glance. */
export function format({ audio: [track], video }: MediaInfo): string {
  if (video) return dimensions(video);
  return track ? trackDetails(track) : '';
}

export const dimensions = ({ width, height }: { width: number; height: number }): string =>
  whole(`${width} × ${height}`);

export const percent = (fraction: number): string => t('{n}%', { n: Math.floor(fraction * 100) });

export type Task = 'load' | 'recall' | 'try' | 'clean' | 'export';

const STAGES: Record<Progress['stage'], string> = {
  Enhancing: later('Cleaning'),
  Exporting: later('Setting the loudness'),
  Verifying: later('Checking the result'),
  Combining: later('Writing the video'),
};

export function progressText(task: Task, progress: Progress | null): string {
  const what =
    task === 'load' || task === 'recall'
      ? t('Reading the audio')
      : progress
        ? t(STAGES[progress.stage])
        : t('Getting ready');
  const share = progress?.fraction;
  return share === null || share === undefined ? what : join(what, percent(share));
}

/** Times for the labels under a timeline: whole, round steps, at least `gap` pixels apart. */
export function ticks(from: number, to: number, width: number, gap = 90): number[] {
  const span = to - from;
  if (!(span > 0) || width < gap) return [];
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
  const step = steps.find((s) => (s / span) * width >= gap) ?? Math.ceil(span / 4);
  const found: number[] = [];
  for (let i = Math.ceil(from / step); i * step <= to; i++) found.push(i * step);
  return found;
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** The folder a file is in, without the last separator. */
export function folderOf(path: string): string {
  const end = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return end > 0 ? path.slice(0, end) : path.slice(0, end + 1);
}

const UNITS = [later('{size} KB'), later('{size} MB'), later('{size} GB'), later('{size} TB')];

/** Sizes as Finder writes them: 1 KB is 1000 bytes. */
export function bytes(count: number): string {
  if (count < 999.5) return plural(Math.round(count), '{n} byte', '{n} bytes');
  let unit = -1;
  while (count >= 999.5 && unit < UNITS.length - 1) {
    count /= 1000;
    unit++;
  }
  return t(UNITS[unit]!, { size: number(count, unit > 0 && count < 99.95 ? 1 : 0) });
}

/** "Today, 14:05", "Yesterday, 9:30" or a date. */
export function when(seconds: number, now = new Date()): string {
  const date = new Date(seconds * 1000);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(date)) / 86_400_000);
  const time = `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (days === 0) return t('Today, {time}', { time });
  if (days === 1) return t('Yesterday, {time}', { time });
  const year = date.getFullYear() === now.getFullYear() ? undefined : 'numeric';
  return date.toLocaleDateString(locale(), { day: 'numeric', month: 'short', year });
}
