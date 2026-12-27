/** Which files of the project are listed, and in which order. */

import type { Doc } from '../session';

export type Kind = 'all' | 'audio' | 'video' | 'missing';
export type Column = 'name' | 'length' | 'format' | 'size' | 'added';
export interface Order {
  column: Column;
  /** From large to small, or from Z to A. */
  down: boolean;
}
export interface Browsing {
  search: string;
  kind: Kind;
  order: Order;
  layout: 'list' | 'pictures';
}

export const BROWSING: Browsing = {
  search: '',
  kind: 'all',
  order: { column: 'added', down: false },
  layout: 'list',
};

const is: Record<Kind, (doc: Doc) => boolean> = {
  all: () => true,
  audio: (doc) => doc.info.video === null,
  video: (doc) => doc.info.video !== null,
  missing: (doc) => doc.missing,
};

export function counts(docs: Doc[]): Record<Kind, number> {
  const count = (kind: Kind) => docs.filter(is[kind]).length;
  return { all: docs.length, audio: count('audio'), video: count('video'), missing: count('missing') };
}

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
/** The picture's points, then the audio's sample rate, so that similar files stand together. */
const quality = ({ info }: Doc) =>
  info.video ? info.video.width * info.video.height : (info.audio[0]?.sample_rate ?? 0) / 1e6;

const compare: Record<Column, (a: Doc, b: Doc) => number> = {
  name: (a, b) => names.compare(a.name, b.name),
  length: (a, b) => (a.info.duration ?? 0) - (b.info.duration ?? 0),
  format: (a, b) => quality(a) - quality(b),
  size: (a, b) => a.size - b.size,
  added: (a, b) => a.added - b.added,
};

/** Every word has to be somewhere in the path. */
export function listed(docs: Doc[], { search, kind, order }: Browsing): Doc[] {
  const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const words = plain(search).split(/\s+/).filter(Boolean);
  const found = docs.filter((doc) => {
    const path = plain(doc.path);
    return is[kind](doc) && words.every((word) => path.includes(word));
  });
  // Files that are equal keep the order in which they were added.
  const direction = order.down ? -1 : 1;
  return found.sort((a, b) => compare[order.column](a, b) * direction);
}

/** What a click selects: one file, one more with Cmd or Ctrl, or all up to it with Shift. */
export function select(
  shown: number[],
  selection: number[],
  id: number,
  keys: { more: boolean; range: boolean },
): number[] {
  const from = shown.indexOf(selection.at(-1) ?? -1);
  if (keys.range && from >= 0) {
    const to = shown.indexOf(id);
    const range = shown.slice(Math.min(from, to), Math.max(from, to) + 1);
    // The file the range started from stays the last one, so that it can still be changed.
    const anchor = selection.at(-1)!;
    return [...range.filter((other) => other !== anchor), anchor];
  }
  if (!keys.more) return [id];
  return selection.includes(id) ? selection.filter((other) => other !== id) : [...selection, id];
}
