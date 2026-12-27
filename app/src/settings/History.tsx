import { useEffect, useState } from 'react';
import { api, type HistoryEvent } from '../api';
import { fileName, length, when } from '../format';
import { t } from '../i18n';
import { said } from '../messages';
import type { Session } from '../session';

const FEW = 8;

/** What was cleaned up and exported, the latest first. */
export function History({ session }: { session: Session }) {
  const [events, setEvents] = useState<HistoryEvent[] | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    api.history().then(setEvents, (e) => session.tell(t('The history cannot be read.'), e));
  }, [session]);
  if (!events) return null;
  if (!events.length) return <p className="note">{t('Nothing was cleaned up or exported yet.')}</p>;
  const clear = async () => {
    await api.clearHistory();
    setEvents([]);
  };
  return (
    <section className="history">
      <ul>
        {(all ? events : events.slice(0, FEW)).map((event, i) => (
          <li key={i}>
            <span>
              <strong dir="auto" title={event.file}>{fileName(event.file)}</strong>
              <small className={event.failure ? 'wrong' : undefined}>{outcome(event)}</small>
            </span>
            <time>{when(event.at)}</time>
            {event.output ? (
              <button className="link" onClick={() => session.reveal(event.output ?? '')}>
                {t('Show')}
              </button>
            ) : (
              <span />
            )}
          </li>
        ))}
      </ul>
      <p>
        {events.length > FEW && (
          <button className="link" onClick={() => setAll(!all)}>
            {all ? t('Show fewer') : t('Show all {n}', { n: events.length })}
          </button>
        )}
        <button className="link" onClick={() => void clear()}>
          {t('Clear the history')}
        </button>
      </p>
    </section>
  );
}

function outcome({ action, failure, output, took, length: audio }: HistoryEvent): string {
  if (failure) {
    const reason = said(failure);
    return action === 'clean'
      ? t('Did not clean up: {reason}', { reason })
      : t('Did not export: {reason}', { reason });
  }
  if (action === 'export') return t('Exported as {name}', { name: fileName(output ?? '') });
  const time = took < 1 ? t('under a second') : length(took);
  return audio
    ? t('Cleaned up {length} in {time}', { length: length(audio), time })
    : t('Cleaned up in {time}', { time });
}
