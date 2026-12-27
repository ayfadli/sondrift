import { expect, it } from 'vitest';
import { bytes, clock, folderOf, length, level, progressText, ticks, trackName, when } from './format';
import { COLORS, visibleWindow } from './spectrogram';

it('writes times', () => {
  expect([0, 9.96, 75.32, 59.999, 3725.5].map((t) => clock(t))).toEqual([
    '0:00.0', '0:09.9', '1:15.3', '0:59.9', '1:02:05.5',
  ]);
  expect([0, 59.6, 3600].map((t) => clock(t, 0))).toEqual(['0:00', '0:59', '1:00:00']);
  expect([1, 35, 59.7, 200, 180, 3725, null].map(length)).toEqual([
    '1 second', '35 seconds', '1 min', '3 min 20 s', '3 min', '1 h 2 min', 'unknown length',
  ]);
});

it('writes levels and progress', () => {
  expect(level(-16.04, 'LUFS')).toBe('−16.0 LUFS');
  expect(level(null, 'LUFS')).toBe('silent');
  expect(progressText('clean', { stage: 'Enhancing', fraction: 0.999 })).toBe('Cleaning, 99%');
  expect(progressText('load', { stage: 'Verifying', fraction: null })).toBe('Reading the audio');
});

it('names tracks by title, then language, then number', () => {
  const track = { index: 1, codec: '', sample_rate: 1, channels: 1, title: null, language: null };
  expect(trackName({ ...track, title: 'Lavalier', language: 'fra' }, 0)).toBe('Lavalier');
  expect(trackName({ ...track, language: 'fra' }, 1)).toBe('Track 2, French');
  expect(trackName({ ...track, language: 'not a language' }, 0)).toBe('Track 1');
});

it('spaces the ticks for any length', () => {
  expect(ticks(0, 35, 1392)).toEqual([0, 5, 10, 15, 20, 25, 30, 35]);
  expect(ticks(11.3, 23.3, 900)).toEqual([12, 14, 16, 18, 20, 22]);
  for (const span of [0.4, 7, 100, 5000, 40_000]) {
    expect(ticks(0, span, 1400).length).toBeLessThan(17);
  }
  // The labels show no parts of a second.
  expect(ticks(0, 3, 1400)).toEqual([0, 1, 2, 3]);
  expect(ticks(0, 0, 1400)).toEqual([]);
});

it('keeps the playhead in the middle of the view, except at the ends', () => {
  expect(visibleWindow(0, 60)).toEqual([0, 12]);
  expect(visibleWindow(30, 60)).toEqual([24, 36]);
  expect(visibleWindow(60, 60)).toEqual([48, 60]);
  expect(visibleWindow(2, 5)).toEqual([0, 5]);
});

it('colors silence like the ground and the loudest points almost white', () => {
  expect([...COLORS.slice(0, 4)]).toEqual([9, 13, 11, 255]);
  expect([...COLORS.slice(-4)]).toEqual([250, 246, 222, 255]);
});

it('writes sizes and dates', () => {
  expect([0, 999, 1000, 45_300, 1_249_000, 23_400_000_000].map(bytes)).toEqual([
    '0 bytes', '999 bytes', '1 KB', '45 KB', '1.2 MB', '23.4 GB',
  ]);
  const now = new Date(2026, 11, 27, 15, 0);
  const at = (...date: [number, number, number, number, number]) =>
    when(new Date(...date).getTime() / 1000, now);
  expect(at(2026, 11, 27, 9, 5)).toBe('Today, 9:05');
  expect(at(2026, 11, 26, 23, 59)).toBe('Yesterday, 23:59');
  expect(at(2026, 1, 3, 1, 1)).toBe('3 Feb');
  expect(at(2025, 1, 3, 1, 1)).toBe('3 Feb 2025');
});

it('finds the folder of a file on every system', () => {
  expect(['/a/b.wav', '/b.wav', 'C:\\x\\b.wav'].map(folderOf)).toEqual(['/a', '/', 'C:\\x']);
});
