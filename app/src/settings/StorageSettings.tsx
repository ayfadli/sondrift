import { useCallback, useEffect, useState } from 'react';
import { api, type Storage } from '../api';
import { PickerSetting, Setting } from '../components/Controls';
import { bytes } from '../format';
import { join, plural, t } from '../i18n';
import type { Session, State } from '../session';

/** In gigabytes. */
const KEEP = [0, 2, 5, 10, 20];

/** What Sondrift takes up on the disk, as measured now. */
export function StorageSettings({ session, state }: { session: Session; state: State }) {
  const [storage, setStorage] = useState<Storage | null>(null);
  const { processing } = state.preferences;
  /** The folder that was set when this page was opened. A new one counts after a restart. */
  const [scratch] = useState(processing.scratch);
  const measure = useCallback(
    () => api.storage().then(setStorage, (e) => session.tell(t('The disk cannot be measured.'), e)),
    [session],
  );
  useEffect(() => void measure(), [measure, processing.keep]);

  const release = async () => {
    await session.release();
    await measure();
  };
  const clear = async () => {
    const answer = await session.ask({
      title: t('Delete the kept results?'),
      text: t('Files that were cleaned up have to be cleaned up again when you next open them. Originals, exports and projects are not touched.'),
      answers: [
        { value: 'delete', label: t('Delete') },
        { value: 'cancel', label: t('Cancel') },
      ],
    });
    if (answer !== 'delete') return;
    try {
      setStorage(await api.clearResults());
    } catch (error) {
      session.tell(t('The results were not deleted.'), error);
    }
  };
  const choose = async () => {
    const folder = await session.pickFolder(t('Folder for temporary files'));
    if (folder) session.setPreferences('processing', { scratch: folder });
  };
  const restart = async () => {
    await session.settled();
    await session.flush();
    await api.restart();
  };

  if (!storage) return <p className="note">{t('Measuring')}</p>;
  const { results, records, free } = storage;
  const temporary = storage.session;
  const sum = temporary.bytes + results.bytes + records.bytes;
  const share = (part: number) => ({ flexGrow: part / Math.max(1, sum) });
  return (
    <>
      <p className="lead">
        {t('Sondrift takes up {size}.', { size: bytes(sum) })}{' '}
        {free !== null && t('{size} are free on this disk.', { size: bytes(free) })}{' '}
        {t(
          'Your originals, exports and projects are not part of this, and nothing here deletes them.',
        )}
      </p>
      {sum > 0 && (
        <div className="shares" aria-hidden="true">
          <div style={share(temporary.bytes)} />
          <div style={share(results.bytes)} />
          <div style={share(records.bytes)} />
        </div>
      )}
      <Setting
        name={t('Audio of open files')}
        control={() => (
          <div className="folder">
            <p>{bytes(temporary.bytes)}</p>
            <button className="quiet" disabled={!temporary.bytes} onClick={() => void release()}>
              {t('Delete')}
            </button>
          </div>
        )}
      >
        {t('About 1 GB for an hour of stereo. Deleted when you quit, and made again when it is needed.')}
      </Setting>
      <Setting
        name={t('Kept results')}
        control={() => (
          <div className="folder">
            <p>
              {join(
                bytes(results.bytes),
                results.files > 0 && plural(results.files, '{n} file', '{n} files'),
              )}
            </p>
            <button className="quiet" disabled={!results.files} onClick={() => void clear()}>
              {t('Delete…')}
            </button>
          </div>
        )}
      >
        {t('Cleaned-up audio, so that a project is ready at once when you open it again.')}
      </Setting>
      <PickerSetting
        name={t('Keep results')}
        value={String(processing.keep)}
        options={[...new Set([...KEEP, processing.keep])].map(
          (size) =>
            [String(size), size ? t('Up to {size}', { size: bytes(size * 1e9) }) : t('Nothing')] as const,
        )}
        onChange={(value) => session.setPreferences('processing', { keep: Number(value) })}
      >
        {t('When the limit is reached, the results that were used longest ago are deleted first.')}
      </PickerSetting>
      <Setting name={t('Settings, project draft, history')} control={() => <p>{bytes(records.bytes)}</p>}>
        <button className="link" onClick={() => session.reveal(storage.data)}>
          {storage.data}
        </button>
      </Setting>
      <Setting
        name={t('Folder for temporary files')}
        control={() => (
          <div className="folder">
            {processing.scratch !== null && (
              <button
                className="link"
                onClick={() => session.setPreferences('processing', { scratch: null })}
              >
                {t('Use the usual one')}
              </button>
            )}
            <button className="quiet" onClick={() => void choose()}>
              {t('Choose…')}
            </button>
          </div>
        )}
      >
        {t('Audio of open files and kept results, for example on a larger or faster drive. Now in:')}{' '}
        <button className="link" onClick={() => session.reveal(storage.root)}>
          {storage.root}
        </button>
      </Setting>
      {processing.scratch !== scratch && (
        <p className="restart" role="status">
          <span>
            {t('The new folder is used from the next start on.')}{' '}
            {t('Results that were kept so far stay in the old one.')}
          </span>
          <button className="quiet" onClick={() => void restart()}>
            {t('Restart now')}
          </button>
        </p>
      )}
    </>
  );
}
