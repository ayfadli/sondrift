import type { Webview } from '@tauri-apps/api/webview';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { api, type Sound } from '../api';
import { Filmstrip } from '../components/Filmstrip';
import { isStill } from '../appearance';
import { Bar, Dialog, FailureText, Notices } from '../components/Status';
import { Wave } from '../components/Wave';
import { describe, progressText } from '../format';
import { useDrop, useSize } from '../hooks';
import { isRightToLeft, plural, t } from '../i18n';
import type { Doc, Session } from '../session';
import { RAW, REFINED } from './example';
import { Horizon } from './Horizon';
import './introduction.css';
import { afterKey, LAST } from './keys';

const LEAVING = 320;

/**
 * Shown before the app on the first launch: three screens that stand on one horizon. The light behind
 * it is a recording, first as it was and then as Sondrift makes it.
 */
export function Introduction(props: { session: Session; webview: Webview; onDone: () => void }) {
  const { session, webview, onDone } = props;
  const state = useSyncExternalStore(session.subscribe, session.get);
  const [step, setStep] = useState(0);
  const [leaving, setLeaving] = useState(false);
  /** Until someone moves on, which they can do at any time. */
  const [opening, setOpening] = useState(true);
  const [compared, setCompared] = useState<number | null>(null);
  const main = useRef<HTMLElement>(null);
  const headings = useRef<(HTMLHeadingElement | null)[]>([]);
  const [tracks, width] = useSize<HTMLDivElement>();
  const [sound, , height] = useSize<HTMLDivElement>();

  const go = useCallback((next: number) => {
    setStep(next);
    setOpening(false);
    setCompared(null);
    // Read out by screen readers, and the place from which Tab goes on.
    requestAnimationFrame(() => headings.current[next]?.focus({ preventScroll: true }));
  }, []);

  const finish = useCallback(() => {
    void api.finishIntroduction();
    setLeaving(true);
  }, []);

  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(onDone, isStill() ? 0 : LEAVING);
    return () => clearTimeout(timer);
  }, [leaving, onDone]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (session.get().question) return;
      const on = event.target as HTMLElement;
      if (event.key === 'Enter' && on.closest('button, summary')) return;
      if (event.key.startsWith('Arrow') && on.closest('input')) return;
      const next = afterKey(event.key, step, isRightToLeft());
      if (next === null) return;
      event.preventDefault();
      if (next === 'done') finish();
      else go(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [session, step, go, finish]);

  const dropping = useDrop(webview, session, () => go(1));
  const heading = (index: number) => ({
    ref: (element: HTMLHeadingElement | null) => {
      headings.current[index] = element;
    },
    tabIndex: -1,
  });

  const doc = state.docs.find((d) => d.id === state.current) ?? state.docs.at(-1);
  const original = doc?.original ?? null;
  const duration = doc?.info.duration ?? original?.duration ?? 0;
  const opened = useMemo(
    () => (step === 1 && original && duration ? { sound: original, duration } : null),
    [step, original, duration],
  );
  const wave = { width, height };

  return (
    <main
      ref={main}
      className={`introduction on-${step + 1} ${opening ? 'opening' : ''} ${compared === null ? '' : 'held'} ${leaving ? 'leaving' : ''}`}
      style={compared === null ? undefined : ({ '--line': compared } as React.CSSProperties)}
      aria-label={t('Introduction')}
    >
      {opening && (
        <p className="film-title" aria-hidden="true">
          <Name />
        </p>
      )}
      <header>
        <span>{t('{n} of {total}', { n: step + 1, total: LAST + 1 })}</span>
        <strong>
          <Name />
        </strong>
        {step < LAST && (
          <button className="link" onClick={finish}>
            {t('Skip introduction')}
          </button>
        )}
      </header>

      <section className="words first" inert={step !== 0}>
        <h1 {...heading(0)}>
          <span>{t('Your media.')}</span> <span>{t('Refined.')}</span>
        </h1>
        <p>
          {t(
            'Clean background noise. Bring voices forward. Enhance your audio and video, entirely on your computer.',
          )}
        </p>
      </section>
      <section className="words" inert={step !== 1}>
        <h1 {...heading(1)}>{t('Start with any recording.')}</h1>
        <p>
          {t(
            'Bring in an audio recording or video file. No microphone, recording setup or cloud upload required.',
          )}
        </p>
      </section>
      <section className="words" inert={step !== 2}>
        <h1 {...heading(2)}>{t('Make it sound better.')}</h1>
        <p>
          {t(
            'Enhance your voice, compare the result and export your media with control over the final output.',
          )}
        </p>
      </section>

      <div className="table" inert={step === 0}>
        <div className="part import" inert={step !== 1}>
          <div className="does">
            <button className="quiet" onClick={() => void session.pick()}>
              {doc ? t('Open another file…') : t('Choose a file…')}
            </button>
            <Opened doc={doc} count={state.docs.length} />
          </div>
          <div ref={tracks} className="lanes">
            {doc?.info.video ? (
              <Filmstrip doc={doc} width={width} duration={duration} />
            ) : (
              <div className="film empty">
                {doc ? t('This file has no picture') : t('Video: MP4, MOV, MKV and most other formats')}
              </div>
            )}
            <div ref={sound} className="sound">
              {original ? (
                <Wave sound={original} {...wave} duration={duration} />
              ) : (
                <div className="empty">
                  {doc ? '' : t('Audio: WAV, MP3, M4A, FLAC and most other formats')}
                </div>
              )}
            </div>
          </div>
          <p className="note">{t('Your file stays where it is. Sondrift reads it and never changes it.')}</p>
        </div>
        <div className="part compare" inert={step !== 2}>
          <div className="does">
            <p>{t('Drag the line. This is a noisy test recording, before and after Sondrift.')}</p>
          </div>
          <div className="lanes">
            <div className="film whole">{t('Picture: copied as it is into compatible exports')}</div>
            <div className="sound">
              <Wave sound={BEFORE} {...wave} duration={1} />
              <div className="after">
                <Wave sound={AFTER} {...wave} duration={1} />
              </div>
            </div>
            <div className="divider" aria-hidden="true">
              <svg width="44" height="26" viewBox="0 0 44 26">
                <path d="M16 8l-5 5 5 5M28 8l5 5-5 5" />
              </svg>
            </div>
            <input
              type="range"
              aria-label={t('Compare the original with the cleaned-up sound')}
              min="0"
              max="100"
              step="0.5"
              value={compared ?? 50}
              onChange={(e) => setCompared(Number(e.target.value))}
            />
          </div>
          <dl className="note">
            <div>
              <dt>{t('Original')}</dt>
              <dd>{t('Never changed')}</dd>
            </div>
            <div>
              <dt>{t('Cleaned up')}</dt>
              <dd>{t('Less noise and rumble, at the loudness you choose')}</dd>
            </div>
            <div>
              <dt>{t('Export')}</dt>
              <dd>{t('A new video with the original picture, or a WAV file')}</dd>
            </div>
          </dl>
        </div>
      </div>

      <Horizon main={main} tracks={tracks} divided={step === 2} opened={opened} />

      <div className="ground">
        <div className="turn">
          {step > 0 && (
            <button className="quiet" onClick={() => go(step - 1)}>
              {t('Back')}
            </button>
          )}
          <button className="main" onClick={() => (step < LAST ? go(step + 1) : finish())}>
            {[t('Get started'), t('Continue'), t('Open Sondrift')][step]}
          </button>
        </div>
        <p className="note" hidden={step !== 0}>
          {t('Open source. Private. Local processing.')}
        </p>
      </div>
      <Notices session={session} notices={state.notices} />
      {state.question && <Dialog session={session} question={state.question} />}
      {dropping && <div className="drop">{t('Drop to open')}</div>}
    </main>
  );
}

/** The i is the playhead of the icon. */
function Name() {
  return (
    <>
      Sondr<i>i</i>ft
    </>
  );
}

function Opened({ doc, count }: { doc: Doc | undefined; count: number }) {
  if (!doc) return <p>{t('or drop one anywhere in this window')}</p>;
  if (doc.failure) return <FailureText failure={doc.failure} />;
  return (
    <div role="status">
      <p>
        <strong>{count > 1 ? plural(count, '{n} file is open', '{n} files are open') : doc.name}</strong>
        {count > 1 ? '' : describe(doc.info)}
      </p>
      {doc.busy && (
        <>
          <small>{progressText(doc.busy.task, doc.busy.progress)}</small>
          <Bar fraction={doc.busy.progress?.fraction ?? null} />
        </>
      )}
    </div>
  );
}

const example = (peaks: number[]): Sound => ({
  wav: '',
  delay: 0,
  duration: 1,
  loudness: { integrated: null, true_peak: null },
  peaks,
  warnings: [],
});
const BEFORE = example(RAW);
const AFTER = example(REFINED);
