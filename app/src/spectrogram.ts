/** Fetches, colors and draws the spectrogram in tiles, so that scrolling only fetches what is new. */

import { api, type Sound, type Version } from './api';

/** A sound and the name that the Rust side knows it by. */
export interface Shown {
  sound: Sound;
  version: Version;
}

/** Seconds of audio that are shown at once. */
export const VIEW = 12;
const TILE = 6;
const [COLUMNS, ROWS] = [640, 320];
const KEEP = 24;
/** Every recording is drawn as if it had this loudness, so that only the noise looks different. */
const LOUDNESS = -16;

const STOPS: [number, [number, number, number]][] = [
  [0, [9, 13, 11]],
  [0.22, [14, 30, 24]],
  [0.45, [27, 74, 56]],
  [0.66, [88, 140, 92]],
  [0.84, [196, 208, 150]],
  [1, [250, 246, 222]],
];

/** RGBA colors for the 256 levels. */
export const COLORS: Uint8ClampedArray = (() => {
  const colors = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const level = i / 255;
    const k = Math.max(1, STOPS.findIndex(([at]) => at >= level));
    const [a, b] = [STOPS[k - 1]!, STOPS[k]!];
    const part = (level - a[0]) / (b[0] - a[0]);
    for (let c = 0; c < 3; c++) colors[i * 4 + c] = a[1][c]! + (b[1][c]! - a[1][c]!) * part;
    colors[i * 4 + 3] = 255;
  }
  return colors;
})();

/** Start and end of what is shown: the playhead stays in the middle, except near both ends. */
export function visibleWindow(time: number, duration: number): [number, number] {
  const span = Math.min(VIEW, duration);
  const from = Math.max(0, Math.min(duration - span, time - span / 2));
  return [from, from + span];
}

type Tile = HTMLCanvasElement | 'loading' | 'failed';

export class Tiles {
  private tiles = new Map<string, Tile>();

  constructor(
    private handle: number,
    private onLoad: () => void,
  ) {}

  /** Draws `base`, over it a `section` of it that sounds different, and gets `next` ready. */
  draw(
    context: CanvasRenderingContext2D,
    { base, section, next }: { base: Shown | null; section: Shown | null; next: Shown | null },
    from: number,
    to: number,
    duration: number,
  ): void {
    const { width, height } = context.canvas;
    context.fillStyle = '#090d0b';
    context.fillRect(0, 0, width, height);
    if (!(to > from)) return;
    const [first, last] = [Math.floor(from / TILE), Math.floor((to - 1e-6) / TILE)];
    const x = (time: number) => Math.round(((time - from) / (to - from)) * width);
    for (const shown of [base, next]) {
      if (!shown) continue;
      // One more than is visible, so that it is there when playback reaches it.
      for (let index = first; index <= last + 1 && index * TILE < duration; index++) {
        const tile = this.tile(shown, index * TILE, TILE);
        if (shown === base && index <= last && tile instanceof HTMLCanvasElement) {
          const left = x(index * TILE);
          context.drawImage(tile, left, 0, x((index + 1) * TILE) - left, height);
        }
      }
    }
    if (!section) return;
    const { delay, duration: length } = section.sound;
    // Its file only holds the section, so it starts at zero.
    const tile = this.tile(section, 0, length);
    if (tile instanceof HTMLCanvasElement) {
      context.drawImage(tile, x(delay), 0, x(delay + length) - x(delay), height);
    }
  }

  private tile({ sound, version }: Shown, from: number, length: number): Tile {
    const key = `${sound.wav}:${from}`;
    const known = this.tiles.get(key);
    if (known) {
      // Moves it to the end, so that the first one is always the least recently used.
      this.tiles.delete(key);
      this.tiles.set(key, known);
      return known;
    }
    this.tiles.set(key, 'loading');
    for (const old of this.tiles.keys()) {
      if (this.tiles.size <= KEEP) break;
      this.tiles.delete(old);
    }
    const { integrated } = sound.loudness;
    const gain = integrated === null ? 0 : LOUDNESS - integrated;
    api.spectrogram(this.handle, version, from, from + length, [COLUMNS, ROWS], gain).then(
      (levels) => {
        if (this.tiles.has(key)) this.tiles.set(key, paint(new Uint8Array(levels)));
        this.onLoad();
      },
      () => this.tiles.has(key) && this.tiles.set(key, 'failed'),
    );
    return 'loading';
  }
}

function paint(levels: Uint8Array): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [COLUMNS, ROWS];
  const image = new ImageData(COLUMNS, ROWS);
  for (let i = 0; i < levels.length; i++) {
    const from = levels[i]! * 4;
    image.data.set(COLORS.subarray(from, from + 4), i * 4);
  }
  canvas.getContext('2d')?.putImageData(image, 0, 0);
  return canvas;
}
