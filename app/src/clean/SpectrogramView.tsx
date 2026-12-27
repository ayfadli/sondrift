import { useEffect, useMemo, useRef } from 'react';
import { clock, ticks } from '../format';
import { t } from '../i18n';
import { onFrames, useHeard, useSize, useTime } from '../hooks';
import type { Player } from '../player';
import type { Doc } from '../session';
import { Tiles, visibleWindow } from '../spectrogram';
import type { Sides } from './Workspace';

const LABELS: [number, string][] = [
  [10_000, '10k'],
  [5000, '5k'],
  [1000, '1k'],
  [500, '500'],
  [100, '100 Hz'],
];
/** The range drawn by `sondrift_core::preview`. */
const [LOW, HIGH] = [60, 20_000];

export function SpectrogramView(props: {
  doc: Doc;
  player: Player;
  sides: Sides;
  children: React.ReactNode;
}) {
  const { doc, player, sides } = props;
  const heard = useHeard(player);
  const [box, width, height] = useSize<HTMLDivElement>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const redraw = useRef(() => {});
  const { handle } = doc;
  const tiles = useMemo(
    () => (handle === null ? null : new Tiles(handle, () => redraw.current())),
    [handle],
  );

  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context || !width || !height || !tiles) return;
    const density = window.devicePixelRatio || 1;
    context.canvas.width = Math.round(width * density);
    context.canvas.height = Math.round(height * density);
    const { original, result, version } = sides;
    const before = original && { sound: original, version: 'original' as const };
    const after = result && { sound: result, version };
    const tried = version === 'trial';
    const shown =
      heard === 'original'
        ? { base: before, section: null, next: tried ? null : after }
        : tried
          ? { base: before, section: after, next: null }
          : { base: after, section: null, next: before };
    const draw = () => {
      const [from, to] = visibleWindow(player.time, player.duration);
      tiles.draw(context, shown, from, to, player.duration);
      if (head.current) {
        const x = to > from ? ((player.time - from) / (to - from)) * width : 0;
        head.current.style.transform = `translateX(${x}px)`;
      }
    };
    redraw.current = draw;
    return onFrames(player, draw);
  }, [player, tiles, sides, heard, width, height]);

  // The labels only have to move in steps that can be seen.
  const time = useTime(player, 0.02);
  const [from, to] = visibleWindow(time, player.duration);
  return (
    <main className="spectrogram">
      {props.children}
      <div className="plot">
        {LABELS.map(([f, label]) => (
          <span
            key={f}
            className="frequency"
            aria-hidden="true"
            style={{ top: `${(1 - Math.log(f / LOW) / Math.log(HIGH / LOW)) * 100}%` }}
          >
            {label}
          </span>
        ))}
        <div ref={box} className="canvas">
          <canvas
            ref={canvas}
            role="img"
            aria-label={
              heard === 'result'
                ? t('Frequencies over time in the cleaned-up audio')
                : t('Frequencies over time in the original audio')
            }
          />
          {!sides.original && !sides.result && !doc.failure && <p>{t('Reading the audio')}</p>}
          <div ref={head} className="head" />
        </div>
        {ticks(from, to, width)
          .filter((t) => ((t - from) / (to - from)) * width < width - 24)
          .map((t) => (
            <span
              key={t}
              className="tick"
              aria-hidden="true"
              style={{ left: `${((t - from) / (to - from)) * 100}%` }}
            >
              {clock(t, 0)}
            </span>
          ))}
      </div>
    </main>
  );
}
