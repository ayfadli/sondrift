import { useEffect, useRef } from 'react';
import { Filmstrip } from '../components/Filmstrip';
import { Wave } from '../components/Wave';
import { clock, ticks } from '../format';
import { t } from '../i18n';
import { onFrames, useHeard, usePlaying, useSize, useTime } from '../hooks';
import type { Player } from '../player';
import type { Preferences } from '../preferences';
import type { Doc } from '../session';
import { VIEW, visibleWindow } from '../spectrogram';
import type { Sides } from './Workspace';

const WAVES = { small: 44, medium: 72, large: 120 };

export function Timeline(props: {
  doc: Doc;
  player: Player;
  sides: Sides;
  look: Preferences['appearance'];
  sameVolume: boolean;
  onSameVolume: (on: boolean) => void;
  bare: boolean;
  onBare: (bare: boolean) => void;
}) {
  const { doc, player, sides, look } = props;
  const { original, result, version } = sides;
  const tried = version === 'trial' ? result : null;
  const heard = useHeard(player);
  const playing = usePlaying(player);
  const time = useTime(player, 0.1);
  const { duration } = player;
  const [lanes, width] = useSize<HTMLDivElement>();
  const head = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const video = doc.info.video !== null;

  useEffect(
    () =>
      onFrames(player, () => {
        const scale = player.duration ? width / player.duration : 0;
        if (head.current) head.current.style.transform = `translateX(${player.time * scale}px)`;
        if (view.current) {
          const [from, to] = visibleWindow(player.time, player.duration);
          view.current.style.transform = `translateX(${from * scale}px)`;
          view.current.style.width = `${(to - from) * scale}px`;
        }
      }),
    [player, width],
  );

  return (
    <section className="timeline" aria-label={t('Timeline')}>
      <div className="transport">
        <button className="round" aria-label={t('Back to the start')} onClick={() => player.seek(0)}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24">
            <path d="M5 5h2.4v14H5zM20 5v14L9 12z" />
          </svg>
        </button>
        <button
          className="round play"
          aria-label={playing ? t('Pause') : t('Play')}
          disabled={!original && !result}
          onClick={() => player.toggle()}
        >
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24">
            <path d={playing ? 'M6.5 5h3.6v14H6.5zM13.9 5h3.6v14h-3.6z' : 'M7 4.5v15L20 12z'} />
          </svg>
        </button>
        <span className="clock">{clock(time)}</span>
        <span className="total">{t('of {time}', { time: clock(duration) })}</span>
        <span className="space" />
        {original && result && (
          <>
            <label className="same">
              <input
                type="checkbox"
                checked={props.sameVolume}
                onChange={(e) => props.onSameVolume(e.target.checked)}
              />
              {t('Compare at the same volume')}
            </label>
            <div className="versions" role="group" aria-label={t('Listen to')}>
              {(['original', 'result'] as const).map((side) => (
                <button
                  key={side}
                  aria-pressed={heard === side}
                  onClick={() => player.listenTo(side)}
                >
                  {side === 'original' ? t('Original') : tried ? t('Section') : t('Cleaned up')}
                </button>
              ))}
            </div>
          </>
        )}
        {video && (
          <button className="quiet" onClick={() => props.onBare(!props.bare)}>
            {props.bare ? t('Show panels') : t('Hide panels')}
          </button>
        )}
      </div>
      <div ref={lanes} className="lanes">
        <div className="ticks" aria-hidden="true">
          {ticks(0, duration, width)
            .filter((t) => (t / duration) * width < width - 40)
            .map((t) => (
              <span key={t} style={{ left: `${(t / duration) * 100}%` }}>
                {clock(t, 0)}
              </span>
            ))}
        </div>
        {video && look.film && <Filmstrip doc={doc} width={width} duration={duration} />}
        <Wave
          sound={(tried || heard === 'original' ? original : result) ?? result}
          width={width}
          height={WAVES[look.wave]}
          duration={duration}
        />
        {tried && duration > 0 && (
          <div
            className="section"
            aria-hidden="true"
            style={{ left: `${(tried.delay / duration) * 100}%`, width: `${(tried.duration / duration) * 100}%` }}
          />
        )}
        <input
          type="range"
          className="position"
          aria-label={t('Position in the recording')}
          aria-valuetext={clock(time)}
          min="0"
          max={duration || 1}
          step="0.01"
          value={time}
          onChange={(e) => player.seek(Number(e.target.value))}
        />
        {!video && duration > VIEW && <div ref={view} className="view" />}
        <div ref={head} className="head" />
      </div>
    </section>
  );
}
