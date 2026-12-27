import { useCallback, useEffect, useRef } from 'react';
import type { Sound } from '../api';
import { RAW, REFINED } from './example';

/** From the middle of the horizon to its ends. */
const COLORS = ['#d3f561', '#7fb24c', '#2c6a4a', 'rgba(24, 62, 48, 0)'];
const GROUND = '#0b0f0d';
const PITCH = 4;
const PARTS = RAW.length;

/** Heights from 0 to 1. The curve lifts quiet parts, as hearing does. */
function levels(peaks: number[]): number[] {
  const highest = Math.max(1e-4, ...peaks);
  return peaks.map((peak) => (peak / highest) ** 0.7);
}

const BEFORE = levels(RAW);
const AFTER = levels(REFINED);

/** An opened file, brought to as many parts as the example has. */
function levelsOf(sound: Sound, duration: number): number[] {
  const parts = Array.from({ length: PARTS }, (_, i) => {
    const at = (time: number) => ((time - sound.delay) / sound.duration) * sound.peaks.length;
    const [from, to] = [at((i / PARTS) * duration), at(((i + 1) / PARTS) * duration)];
    return Math.max(0, ...sound.peaks.slice(Math.max(0, from), Math.max(0, Math.ceil(to))));
  });
  return levels(parts);
}

interface Scene {
  /** Highest point of the ground, its radius, and how far the light reaches, in pixels. */
  rim: number;
  curve: number;
  tall: number;
  /** From 0, the example as recorded, to 1, cleaned up. */
  calm: number;
  /** From 0, only as wide as the tracks, to 1, the whole window. */
  wide: number;
}

/**
 * The ground on which the introduction stands, with the light behind it. The light is a sound wave:
 * the example, or the file that was opened. The style sheet decides where everything is and how it
 * moves; this only draws what it says.
 */
export function Horizon(props: {
  main: React.RefObject<HTMLElement | null>;
  tracks: React.RefObject<HTMLElement | null>;
  /** Whether the tracks are divided into before and after. */
  divided: boolean;
  opened: { sound: Sound; duration: number } | null;
}) {
  const { main, tracks, divided, opened } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const light = useRef<HTMLCanvasElement>(null);

  const paint = useCallback(() => {
    const context = canvas.current?.getContext('2d');
    if (!context || !main.current || !tracks.current) return;
    light.current ??= document.createElement('canvas');
    const style = getComputedStyle(main.current);
    const read = (name: string) => parseFloat(style.getPropertyValue(name));
    const box = tracks.current.getBoundingClientRect();
    const file = opened && levelsOf(opened.sound, opened.duration);
    const split = box.left + (box.width * read('--line')) / 100;
    const scene = {
      rim: read('--rim'),
      curve: read('--curve'),
      tall: read('--tall'),
      calm: read('--calm'),
      wide: read('--wide'),
    };
    const left = box.left * (1 - scene.wide);
    const width = box.width + (innerWidth - box.width) * scene.wide;
    draw(context, light.current, scene, (x) => {
      const part = Math.floor(((x - left) / width) * PARTS);
      if (part < 0 || part >= PARTS) return 0;
      if (file) return file[part]!;
      const calm = divided ? Number(x >= split) : scene.calm;
      return BEFORE[part]! + (AFTER[part]! - BEFORE[part]!) * calm;
    });
  }, [main, tracks, divided, opened]);

  // After every change, and then for as long as something is moving.
  useEffect(() => {
    let frame = 0;
    const next = () => {
      paint();
      if (main.current?.getAnimations().length) frame = requestAnimationFrame(next);
    };
    next();
    return () => cancelAnimationFrame(frame);
  });

  useEffect(() => {
    window.addEventListener('resize', paint);
    return () => window.removeEventListener('resize', paint);
  }, [paint]);

  return <canvas ref={canvas} className="horizon" aria-hidden="true" />;
}

function draw(
  context: CanvasRenderingContext2D,
  buffer: HTMLCanvasElement,
  { rim, curve, tall }: Scene,
  level: (x: number) => number,
) {
  const [width, height, density] = [innerWidth, innerHeight, window.devicePixelRatio || 1];
  const middle = { x: width / 2, y: rim + curve };
  const light = buffer.getContext('2d')!;
  for (const surface of [context, light]) {
    const size = [Math.round(width * density), Math.round(height * density)] as const;
    if (surface.canvas.width !== size[0]) surface.canvas.width = size[0];
    if (surface.canvas.height !== size[1]) surface.canvas.height = size[1];
    surface.setTransform(density, 0, 0, density, 0, 0);
    surface.clearRect(0, 0, width, height);
  }

  // Light reaches from here to where the ground meets the sides of the window.
  const from = Math.max(0, Math.floor(rim - tall * 1.05));
  const drop = curve - Math.sqrt(Math.max(0, curve ** 2 - middle.x ** 2));
  const band = Math.min(height, Math.ceil(rim + drop)) - from;
  const across = light.createRadialGradient(middle.x, rim, 0, middle.x, rim, width * 0.56);
  COLORS.forEach((color, i) => across.addColorStop([0, 0.34, 0.72, 1][i]!, color));
  /** Keeps what was drawn so far near the ground and lets it fade out above. */
  const fade = (reach: number, stops: [number, number][]) => {
    const up = light.createRadialGradient(middle.x, middle.y, curve, middle.x, middle.y, curve + reach);
    for (const [at, alpha] of stops) up.addColorStop(at, `rgba(0, 0, 0, ${alpha})`);
    light.globalCompositeOperation = 'destination-in';
    light.fillStyle = up;
    light.fillRect(0, from, width, band);
    light.globalCompositeOperation = 'source-over';
  };
  const show = () => {
    const [y, size] = [from * density, band * density];
    context.drawImage(buffer, 0, y, buffer.width, size, 0, from, width, band);
    light.clearRect(0, from, width, band);
  };

  if (tall > 1 && band > 0) {
    light.fillStyle = across;
    light.fillRect(0, from, width, band);
    fade(tall * 0.9, [
      [0, 0.7],
      [0.2, 0.3],
      [0.55, 0.08],
      [1, 0],
    ]);
    show();

    light.beginPath();
    for (let x = (middle.x % PITCH) - PITCH; x < width + PITCH; x += PITCH) {
      const aside = x - middle.x;
      if (Math.abs(aside) >= curve) continue;
      const up = Math.sqrt(curve * curve - aside * aside);
      const size = tall * level(x);
      light.moveTo(x, middle.y - up);
      light.lineTo(x + (aside / curve) * size, middle.y - up - (up / curve) * size);
    }
    light.lineWidth = 2;
    light.strokeStyle = across;
    light.stroke();
    fade(tall * 1.02, [
      [0, 1],
      [0.5, 0.55],
      [1, 0.08],
    ]);
    show();
  }

  context.beginPath();
  context.arc(middle.x, middle.y, curve, 0, Math.PI * 2);
  context.fillStyle = GROUND;
  context.fill();
  context.lineWidth = 1.5;
  context.strokeStyle = across;
  context.stroke();
}
