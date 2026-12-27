import { useEffect, useState } from 'react';
import { api, type HistoryEvent } from '../api';
import { fileName, length, when } from '../format';
import type { Session } from '../session';

const FEW = 8;

/** What was cleaned up and exported, the latest first. */
export function History({ session }: { session: Session }) {
  const [events, setEvents] = useState<HistoryEvent[] | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    api.history().then(setEvents, (e) => session.tell('The history cannot be read.', e));
  }, [session]);
  if (!events) return null;
  if (!events.length) return <p className="note">Nothing was cleaned up or exported yet.</p>;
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
              <strong title={event.file}>{fileName(event.file)}</strong>
              <small className={event.failure ? 'wrong' : undefined}>{outcome(event)}</small>
            </span>
            <time>{when(event.at)}</time>
            {event.output ? (
              <button className="link" onClick={() => session.reveal(event.output ?? '')}>
                Show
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
            {all ? 'Show fewer' : `Show all ${events.length}`}
          </button>
        )}
        <button className="link" onClick={() => void clear()}>
          Clear the history
        </button>
      </p>
    </section>
  );
}

function outcome({ action, failure, output, took, length: audio }: HistoryEvent): string {
  const what = action === 'clean' ? 'clean up' : 'export';
  if (failure) return `Did not ${what}: ${failure}`;
  if (action === 'export') return `Exported as ${fileName(output ?? '')}`;
  const time = took < 1 ? 'under a second' : length(took);
  return audio ? `Cleaned up ${length(audio)} in ${time}` : `Cleaned up in ${time}`;
}
