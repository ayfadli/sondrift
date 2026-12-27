import { useEffect, useRef } from 'react';
import type { Sound } from '../api';
import { useTheme } from '../appearance';
import { t } from '../i18n';

/** The outline of the sound, drawn relative to its own highest peak, in the colour of the text. */
export function Wave(props: {
  sound: Sound | null;
  width: number;
  height: number;
  duration: number;
  /** Pixels from one line to the next. */
  step?: number;
}) {
  const { sound, width, height, duration, step = 4 } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const theme = useTheme();

  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context || !width) return;
    const density = window.devicePixelRatio || 1;
    context.canvas.width = Math.round(width * density);
    context.canvas.height = Math.round(height * density);
    if (!sound || !duration) return;
    context.scale(density, density);
    context.fillStyle = getComputedStyle(context.canvas).color;
    const highest = Math.max(1e-4, ...sound.peaks);
    const [left, right] = [sound.delay, sound.delay + sound.duration].map(
      (t) => (t / duration) * width,
    ) as [number, number];
    for (let x = Math.max(0, left); x < right; x += step) {
      const share = (at: number) =>
        Math.floor(((at - left) / (right - left)) * sound.peaks.length);
      const part = sound.peaks.slice(share(x), Math.max(share(x) + 1, share(x + step)));
      const size = Math.max(1, (Math.max(0, ...part) / highest) * (height / 2 - 1));
      context.fillRect(x + 1, height / 2 - size, step / 2, size * 2);
    }
  }, [sound, width, height, duration, step, theme]);

  return (
    <canvas
      ref={canvas}
      className="wave"
      style={{ height }}
      role="img"
      aria-label={t('Sound wave')}
    />
  );
}
