import { expect, it } from 'vitest';
import type { Doc } from '../session';
import { BROWSING, counts, listed, select } from './list';

const doc = (id: number, path: string, change: object = {}) =>
  ({
    id, path, name: path.split('/').pop(), size: id * 10, added: 5, missing: false,
    info: { duration: 100 - id, video: path.endsWith('.mp4') ? { width: 1920, height: 1080 } : null, audio: [{ sample_rate: 48000 }] },
    ...change,
  }) as unknown as Doc;
const docs = [
  doc(1, '/talks/Part 10.wav'),
  doc(2, '/talks/part 2.wav', { missing: true }),
  doc(3, '/holiday/Málaga.mp4'),
];
const ids = (change: Partial<typeof BROWSING>) => listed(docs, { ...BROWSING, ...change }).map((d) => d.id);

it('finds words anywhere in the path, without accents or capitals', () => {
  expect(ids({ search: 'TALKS part' })).toEqual([1, 2]);
  expect(ids({ search: 'malaga' })).toEqual([3]);
  expect(ids({ search: 'nothing' })).toEqual([]);
});

it('filters by kind and counts them', () => {
  expect(counts(docs)).toEqual({ all: 3, audio: 2, video: 1, missing: 1 });
  expect(ids({ kind: 'video' })).toEqual([3]);
  expect(ids({ kind: 'missing', search: 'part' })).toEqual([2]);
});

it('sorts names as people count, and keeps equal files in place', () => {
  expect(ids({ order: { column: 'name', down: false } })).toEqual([3, 2, 1]);
  expect(ids({ order: { column: 'length', down: false } })).toEqual([3, 2, 1]);
  expect(ids({ order: { column: 'format', down: true } })).toEqual([3, 1, 2]);
  expect(ids({ order: { column: 'added', down: true } })).toEqual([1, 2, 3]);
});

it('selects like the system does', () => {
  const shown = [1, 2, 3, 4, 5];
  const plain = { more: false, range: false };
  expect(select(shown, [1, 2], 4, plain)).toEqual([4]);
  expect(select(shown, [4], 2, { more: true, range: false })).toEqual([4, 2]);
  expect(select(shown, [4, 2], 4, { more: true, range: false })).toEqual([2]);
  const range = select(shown, [2], 4, { more: false, range: true });
  expect([...range].sort()).toEqual([2, 3, 4]);
  expect([...select(shown, range, 1, { more: false, range: true })].sort()).toEqual([1, 2]);
});
