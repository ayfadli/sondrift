import type { AudioTrack, MediaInfo, Progress } from './api';

/** A level with a real minus sign, or "silent". */
export function level(value: number | null, unit: string): string {
  return value === null ? 'silent' : `${value.toFixed(1).replace('-', '−')} ${unit}`;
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
  if (seconds === null) return 'unknown length';
  const total = Math.round(seconds);
  if (total < 60) return total === 1 ? '1 second' : `${total} seconds`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return total % 60 ? `${minutes} min ${total % 60} s` : `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const SPEAKERS: Record<number, string> = { 1: 'Mono', 2: 'Stereo', 6: '5.1', 8: '7.1' };

export function trackDetails(track: AudioTrack): string {
  const speakers = SPEAKERS[track.channels] ?? `${track.channels} channels`;
  return `${speakers}, ${Number((track.sample_rate / 1000).toFixed(1))} kHz`;
}

/** The name in the file, else its language, else its number. */
export function trackName(track: AudioTrack, position: number): string {
  if (track.title) return track.title;
  const number = `Track ${position + 1}`;
  if (!track.language) return number;
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(track.language);
    return name && name !== track.language ? `${number}, ${name}` : number;
  } catch {
    return number;
  }
}

export function describe(info: MediaInfo): string {
  const first = info.audio[0];
  const kind = info.video
    ? `${info.video.width} × ${info.video.height}`
    : first
      ? trackDetails(first)
      : '';
  return `${kind}, ${length(info.duration)}`;
}

export type Task = 'load' | 'recall' | 'try' | 'clean' | 'export';

const STAGES: Record<Progress['stage'], string> = {
  Enhancing: 'Cleaning',
  Exporting: 'Setting the loudness',
  Verifying: 'Checking the result',
  Combining: 'Writing the video',
};

export function progressText(task: Task, progress: Progress | null): string {
  const what =
    task === 'load' || task === 'recall'
      ? 'Reading the audio'
      : progress
        ? STAGES[progress.stage]
        : 'Getting ready';
  const share = progress?.fraction;
  return share === null || share === undefined ? what : `${what}, ${Math.floor(share * 100)}%`;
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

/** Sizes as Finder writes them: 1 KB is 1000 bytes. */
export function bytes(count: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let unit = 0;
  while (count >= 999.5 && unit < units.length - 1) {
    count /= 1000;
    unit++;
  }
  return `${unit > 1 && count < 99.95 ? Number(count.toFixed(1)) : Math.round(count)} ${units[unit]}`;
}

/** "Today, 14:05", "Yesterday, 9:30" or a date. */
export function when(seconds: number, now = new Date()): string {
  const date = new Date(seconds * 1000);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(date)) / 86_400_000);
  const time = `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  const year = date.getFullYear() === now.getFullYear() ? undefined : 'numeric';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year });
}
