import { useCallback, useEffect, useState } from 'react';
import { api, type Storage } from '../api';
import { PickerSetting, Setting, type Option } from '../components/Controls';
import { bytes } from '../format';
import type { Session, State } from '../session';

const KEEP: readonly Option<string>[] = [
  ['0', 'Nothing'],
  ['2', 'Up to 2 GB'],
  ['5', 'Up to 5 GB'],
  ['10', 'Up to 10 GB'],
  ['20', 'Up to 20 GB'],
];

/** What Sondrift takes up on the disk, as measured now. */
export function StorageSettings({ session, state }: { session: Session; state: State }) {
  const [storage, setStorage] = useState<Storage | null>(null);
  const { processing } = state.preferences;
  /** The folder that was set when this page was opened. A new one counts after a restart. */
  const [scratch] = useState(processing.scratch);
  const measure = useCallback(
    () => api.storage().then(setStorage, (e) => session.tell('The disk cannot be measured.', e)),
    [session],
  );
  useEffect(() => void measure(), [measure, processing.keep]);

  const release = async () => {
    await session.release();
    await measure();
  };
  const clear = async () => {
    const answer = await session.ask({
      title: 'Delete the kept results?',
      text: 'Files that were cleaned up have to be cleaned up again when you next open them. Originals, exports and projects are not touched.',
      answers: [
        { value: 'delete', label: 'Delete' },
        { value: 'cancel', label: 'Cancel' },
      ],
    });
    if (answer !== 'delete') return;
    try {
      setStorage(await api.clearResults());
    } catch (error) {
      session.tell('The results were not deleted.', error);
    }
  };
  const choose = async () => {
    const folder = await session.pickFolder('Folder for temporary files');
    if (folder) session.setPreferences('processing', { scratch: folder });
  };
  const restart = async () => {
    await session.settled();
    await session.flush();
    await api.restart();
  };

  if (!storage) return <p className="note">Measuring</p>;
  const { results, records, free } = storage;
  const temporary = storage.session;
  const sum = temporary.bytes + results.bytes + records.bytes;
  const share = (part: number) => ({ flexGrow: part / Math.max(1, sum) });
  return (
    <>
      <p className="lead">
        Sondrift takes up {bytes(sum)}.{free !== null && ` ${bytes(free)} are free on this disk.`} Your
        originals, exports and projects are not part of this, and nothing here deletes them.
      </p>
      {sum > 0 && (
        <div className="shares" aria-hidden="true">
          <div style={share(temporary.bytes)} />
          <div style={share(results.bytes)} />
          <div style={share(records.bytes)} />
        </div>
      )}
      <Setting
        name="Audio of open files"
        control={() => (
          <div className="folder">
            <p>{bytes(temporary.bytes)}</p>
            <button className="quiet" disabled={!temporary.bytes} onClick={() => void release()}>
              Delete
            </button>
          </div>
        )}
      >
        About 1 GB for an hour of stereo. Deleted when you quit, and made again when it is needed.
      </Setting>
      <Setting
        name="Kept results"
        control={() => (
          <div className="folder">
            <p>
              {bytes(results.bytes)}
              {results.files > 0 && `, ${results.files === 1 ? '1 file' : `${results.files} files`}`}
            </p>
            <button className="quiet" disabled={!results.files} onClick={() => void clear()}>
              Delete…
            </button>
          </div>
        )}
      >
        Cleaned-up audio, so that a project is ready at once when you open it again.
      </Setting>
      <PickerSetting
        name="Keep results"
        value={String(processing.keep)}
        options={
          KEEP.some(([v]) => v === String(processing.keep))
            ? KEEP
            : [...KEEP, [String(processing.keep), `Up to ${processing.keep} GB`]]
        }
        onChange={(value) => session.setPreferences('processing', { keep: Number(value) })}
      >
        When the limit is reached, the results that were used longest ago are deleted first.
      </PickerSetting>
      <Setting name="Settings, project draft, history" control={() => <p>{bytes(records.bytes)}</p>}>
        <button className="link" onClick={() => session.reveal(storage.data)}>
          {storage.data}
        </button>
      </Setting>
      <Setting
        name="Folder for temporary files"
        control={() => (
          <div className="folder">
            {processing.scratch !== null && (
              <button
                className="link"
                onClick={() => session.setPreferences('processing', { scratch: null })}
              >
                Use the usual one
              </button>
            )}
            <button className="quiet" onClick={() => void choose()}>
              Choose…
            </button>
          </div>
        )}
      >
        Audio of open files and kept results, for example on a larger or faster drive. Now in{' '}
        <button className="link" onClick={() => session.reveal(storage.root)}>
          {storage.root}
        </button>
      </Setting>
      {processing.scratch !== scratch && (
        <p className="restart" role="status">
          <span>
            {processing.scratch ?? 'The usual folder'} is used from the next start on. Results that were
            kept so far stay in the old folder.
          </span>
          <button className="quiet" onClick={() => void restart()}>
            Restart now
          </button>
        </p>
      )}
    </>
  );
}
