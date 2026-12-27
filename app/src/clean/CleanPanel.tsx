import type { Loudness } from '../api';
import { Menu } from '../components/Menu';
import { Bar, FailureText } from '../components/Status';
import { fileName, level, progressText, trackDetails, trackName } from '../format';
import { join, t } from '../i18n';
import { said } from '../messages';
import type { Player } from '../player';
import type { Preferences } from '../preferences';
import { canClean, isCurrent, isTried, TRIAL, type Doc, type Session, type State } from '../session';
import { doesNothing, sameResult } from '../settings';
import { EnhanceControls } from './EnhanceControls';

const MAC = navigator.userAgent.includes('Mac');

export function CleanPanel(props: { session: Session; state: State; doc: Doc; player: Player }) {
  const { session, state, doc } = props;
  const { id, info, choice, busy } = doc;
  const working = busy?.task === 'clean' || busy?.task === 'export';
  const usual = session.defaults();
  const track = info.audio.find((t) => t.index === doc.track);
  return (
    <section className="panel" aria-label={t('Clean up')}>
      <header>
        <h2>{t('Clean up')}</h2>
        <Menu
          label={t('More for these settings')}
          className="round"
          align="right"
          items={[
            {
              label: t('Use for all files in the project'),
              disabled: state.docs.every((d) => sameResult(d.choice, choice)),
              onChoose: () => session.useForAll(id),
            },
            {
              label: t('Use for new files from now on'),
              disabled: sameResult(usual, choice),
              onChoose: () => session.setPreferences('enhance', { ...choice }),
            },
            {
              label: t('Go back to what new files get'),
              disabled: working || sameResult(usual, choice),
              onChoose: () => session.setChoice(id, usual),
            },
          ]}
        >
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24">
            <path d="M5 12h.01M12 12h.01M19 12h.01" />
          </svg>
        </Menu>
      </header>
      <div className="scroll">
        {info.audio.length > 1 && (
          <fieldset disabled={working}>
            <legend>{t('Audio track to clean')}</legend>
            {info.audio.map((t, position) => (
              <label key={t.index}>
                <input
                  type="radio"
                  name="track"
                  checked={t.index === doc.track}
                  onChange={() => session.setTrack(id, t.index)}
                />
                <span>{trackName(t, position)}</span>
                <small>{trackDetails(t)}</small>
              </label>
            ))}
          </fieldset>
        )}
        <EnhanceControls
          choice={choice}
          disabled={working}
          channels={(track?.channels ?? 1) > 1}
          onChange={(change) => session.setChoice(id, change)}
        >
          <Levels doc={doc} />
        </EnhanceControls>
      </div>
      <Actions {...props} />
    </section>
  );
}

/** Loudness before and after, or before and wanted. */
function Levels({ doc }: { doc: Doc }) {
  const { choice } = doc;
  const before: Loudness | undefined = doc.original?.loudness;
  const after = isCurrent(doc) ? doc.cleaned?.sound.loudness : undefined;
  const from = before?.integrated ?? null;
  const goal = after
    ? after.integrated
    : choice.level === 'target'
      ? choice.target
      : // Before the other steps, which also change the loudness, this is only a direction.
        null;
  // The scale runs from -36 to -6 LUFS.
  const at = (value: number) => Math.min(100, Math.max(0, ((value + 36) / 30) * 100));
  return (
    <div className="levels">
      <div className="scale" aria-hidden="true">
        {from !== null && goal !== null && (
          <div
            className="way"
            style={{ left: `${at(Math.min(from, goal))}%`, right: `${100 - at(Math.max(from, goal))}%` }}
          />
        )}
        {from !== null && <div className="from" style={{ left: `${at(from)}%` }} />}
        {goal !== null && <div className="to" style={{ left: `${at(goal)}%` }} />}
      </div>
      <p className="ends">
        <span>
          {before &&
            (after
              ? t('Was {level}', { level: level(before.integrated, 'LUFS') })
              : t('Now {level}', { level: level(before.integrated, 'LUFS') }))}
        </span>
        <span>
          {after
            ? t('Now {level}', { level: level(after.integrated, 'LUFS') })
            : goal !== null && t('Goal {level}', { level: level(goal, 'LUFS') })}
        </span>
      </p>
      <p className="ends">
        <span>{before && t('Highest peak {level}', { level: level(before.true_peak, 'dBTP') })}</span>
        <span>{after && level(after.true_peak, 'dBTP')}</span>
      </p>
    </div>
  );
}

function Actions(props: { session: Session; state: State; doc: Doc; player: Player }) {
  const { session, state, doc, player } = props;
  const { id, busy, info, trial } = doc;
  const video = info.video !== null;
  const current = isCurrent(doc);
  const { ask } = state.preferences.export;
  const more = ask ? '…' : '';
  const warnings = [
    ...(current ? (doc.cleaned?.sound.warnings ?? []) : (doc.original?.warnings ?? [])),
    ...(doc.exported?.warnings ?? []),
  ];
  // A short file is done about as quickly as a section of it.
  const long = (doc.original?.duration ?? 0) > TRIAL * 2;
  return (
    <div className="actions">
      {doc.failure && <FailureText failure={doc.failure} />}
      {warnings.length > 0 && !busy && (
        <ul className="warnings">
          {[...new Set(warnings)].map((w) => (
            <li key={w}>{said(w)}</li>
          ))}
        </ul>
      )}
      {busy || doc.queued ? (
        <div className="working">
          <div>
            <span role="status">
              {busy ? progressText(busy.task, busy.progress) : t('Waiting for the other files')}
            </span>
            <Bar fraction={busy?.progress?.fraction ?? null} />
          </div>
          {busy && busy.task !== 'load' && (
            <button className="quiet" onClick={() => session.cancel(id)}>
              {t('Cancel')}
            </button>
          )}
        </div>
      ) : current ? (
        <>
          <button className="main" onClick={() => void session.export(id, true)}>
            {video ? t('Export video') : t('Export audio')}
            {more}
          </button>
          {video && (
            <button className="link" onClick={() => void session.export(id, false)}>
              {t('Export only the audio')}
              {more}
            </button>
          )}
        </>
      ) : (
        <div className="pair">
          {long && (
            <button
              className="quiet"
              disabled={!canClean(doc)}
              onClick={() => void session.attempt(id, player.time)}
            >
              {t('Try {n} s here', { n: TRIAL })}
            </button>
          )}
          <button className="main" disabled={!canClean(doc)} onClick={() => void session.clean(id)}>
            {doc.cleaned ? t('Clean up again') : long ? t('Clean up all') : t('Clean up')}
          </button>
        </div>
      )}
      {trial && !current && !busy && (
        <p className="saved">
          <span>
            {isTried(doc) ? t('You hear a cleaned-up section.') : t('The section is made again.')}
          </span>
          <button className="link" onClick={() => session.endTrial(id)}>
            {t('Leave it')}
          </button>
        </p>
      )}
      {!busy && doc.exported && current ? (
        <p className="saved" role="status">
          <span title={doc.exported.output}>
            {t('Saved as {name}', { name: fileName(doc.exported.output) })}
          </span>
          <button className="link" onClick={() => session.reveal(doc.exported?.output ?? '')}>
            {MAC ? t('Show in Finder') : t('Show in folder')}
          </button>
        </p>
      ) : (
        !busy && !trial && <p className="note">{note(doc, state.preferences)}</p>
      )}
    </div>
  );
}

function note(doc: Doc, wishes: Preferences): string {
  if (doesNothing(doc.choice)) return t('Everything is off, so there is nothing to do.');
  if (isCurrent(doc)) return t('{format}. The original is never changed.', { format: exportFormat(doc, wishes) });
  if (doc.cleaned) return t('The settings have changed since the last clean-up.');
  if (!doc.info.video) return t('Your recording is never changed.');
  return doc.info.audio.length > 1
    ? t('Picture and other audio are copied unchanged.')
    : t('The picture is copied unchanged.');
}

/** What an export will be, as it is set for all files. */
function exportFormat({ info, name }: Doc, { audio, video }: Preferences): string {
  if (info.video) {
    const same = name.split('.').pop() ?? '';
    const format = (video.format === 'same' ? same : video.format).toUpperCase();
    return video.sound === 'lossless'
      ? t('{format} with lossless sound', { format })
      : t('{format} with AAC sound', { format });
  }
  const exact = audio.format === 'wav' || audio.format === 'flac';
  return join(
    audio.format.toUpperCase(),
    exact
      ? t('{n} bit', { n: audio.bits })
      : t('{rate} per channel', { rate: `${audio.kbps} kbit/s` }),
  );
}
