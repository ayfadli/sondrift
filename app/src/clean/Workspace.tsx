import { useEffect, useMemo, useRef, useState } from 'react';
import type { Sound } from '../api';
import { Arrow, Menu, type Item } from '../components/Menu';
import { Rail } from '../components/Rail';
import { FailureText } from '../components/Status';
import { status } from '../files/status';
import { describe, folderOf } from '../format';
import { t } from '../i18n';
import { equalVolumes, type Player } from '../player';
import { isCurrent, type Doc, type Session, type State } from '../session';
import { CleanPanel } from './CleanPanel';
import { SpectrogramView } from './SpectrogramView';
import { Timeline } from './Timeline';
import { VideoView } from './VideoView';

/** What can be compared: the recording, and the latest that was made of it. */
export interface Sides {
  original: Sound | null;
  result: Sound | null;
  version: 'cleaned' | 'trial';
}

/** A whole result with the current settings counts most, then a tried section, then an older result. */
function sidesOf(doc: Doc): Sides {
  const { original, cleaned, trial, track } = doc;
  const own = (r: typeof cleaned) => (r?.track === track ? r.sound : null);
  const tried = isCurrent(doc) ? null : own(trial);
  return { original, result: tried ?? own(cleaned), version: tried ? 'trial' : 'cleaned' };
}

/** One recording: its picture or spectrogram, the controls and the timeline. */
export function Workspace(props: { session: Session; state: State; doc: Doc; player: Player }) {
  const { session, state, doc, player } = props;
  const [bare, setBare] = useState(false);
  const [sameVolume, setSameVolume] = useState(true);
  const { original, result, version } = sidesOf(doc);
  const sides = useMemo(() => ({ original, result, version }), [original, result, version]);
  const section = useRef<number | null>(null);

  useEffect(() => {
    const whole = version === 'trial' ? null : result;
    const ends = [original, whole].map((s) => (s ? s.delay + s.duration : 0));
    // An audio file's own length is only an estimate for some formats; the decoded sound is exact.
    const file = doc.info.video || !original ? (doc.info.duration ?? 0) : 0;
    player.setLength(Math.max(file, ...ends));
    player.setSource('original', original && { ...original, url: session.url(original.wav) });
  }, [player, session, original, result, version, doc.info]);

  useEffect(() => {
    const part = version === 'trial';
    player.setSource('result', result && { ...result, url: session.url(result.wav), part });
    if (result) player.listenTo('result');
    // Whoever asks for a section wants to hear it. Made again with other settings, it just goes on.
    const from = part && result ? result.delay : null;
    if (from !== null && from !== section.current) player.play();
    section.current = from;
  }, [player, session, result, version]);

  useEffect(() => {
    const equal = equalVolumes(
      original?.loudness.integrated ?? null,
      result?.loudness.integrated ?? null,
    );
    player.setVolumes(sameVolume ? equal : { original: 1, result: 1 });
  }, [player, original, result, sameVolume]);

  useEffect(
    () => () => {
      player.pause();
      player.setPicture(null);
      player.setSource('original', null);
      player.setSource('result', null);
      player.seek(0);
    },
    [player],
  );

  const video = doc.info.video !== null;
  const title = <Title session={session} state={state} doc={doc} />;
  if (doc.missing || (doc.handle === null && doc.failure)) {
    return (
      <div className="page">
        <Rail session={session} view="clean" />
        <main className="lost">
          {title}
          {doc.missing ? (
            <>
              <p>
                {t(
                  'It is no longer in {folder}. Connect the drive it is on, or show Sondrift where it is now. Its settings are kept.',
                  { folder: folderOf(doc.path) },
                )}
              </p>
              <button className="main" onClick={() => void session.relink(doc.id)}>
                {t('Find file…')}
              </button>
            </>
          ) : (
            doc.failure && <FailureText failure={doc.failure} />
          )}
        </main>
      </div>
    );
  }
  return (
    <div className={`workspace ${video ? 'with-video' : ''}`}>
      <div className="stage">
        {video && <VideoView session={session} doc={doc} player={player} />}
        {!bare && <Rail session={session} view="clean" />}
        {video ? (
          !bare && title
        ) : (
          <SpectrogramView doc={doc} player={player} sides={sides}>
            {title}
          </SpectrogramView>
        )}
        {!bare && <CleanPanel session={session} state={state} doc={doc} player={player} />}
      </div>
      <Timeline
        doc={doc}
        player={player}
        sides={sides}
        look={state.preferences.appearance}
        sameVolume={sameVolume}
        onSameVolume={setSameVolume}
        bare={bare}
        onBare={setBare}
      />
    </div>
  );
}

/** The name of the file, from which one gets to all others. */
function Title({ session, state, doc }: { session: Session; state: State; doc: Doc }) {
  const items: Item[] = [
    ...state.docs.map((d) => ({
      label: d.name,
      detail: status(d).text,
      current: d.id === doc.id,
      onChoose: () => session.select(d.id),
    })),
    'line',
    { label: t('Import files…'), onChoose: () => void session.pick() },
  ];
  return (
    <header className="title">
      <h1>
        <Menu label={t('{name}, change file', { name: doc.name })} className="name" align="center" items={items}>
          <span dir="auto">{doc.name}</span>
          <Arrow />
        </Menu>
      </h1>
      <p>{describe(doc.info)}</p>
    </header>
  );
}
