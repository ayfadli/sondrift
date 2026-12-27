import { useEffect, useState } from 'react';
import { ACTIONS, keysOf, pressed, usedBy, withKeys, written, type ActionId } from '../actions';
import type { Session, State } from '../session';

const GROUPS = [
  ['File', 'Projects and files'],
  ['Edit', 'Changes'],
  ['Sound', 'Clean up'],
  ['Listen', 'Listening'],
  ['View', 'Sections'],
] as const;
const name = (id: ActionId) => ACTIONS.find((a) => a.id === id)?.label ?? id;

/** All shortcuts. A click on one records new keys for it. */
export function Shortcuts({ session, state }: { session: Session; state: State }) {
  const own = state.preferences.shortcuts;
  const { mac } = state.system;
  const [recording, setRecording] = useState<ActionId | null>(null);
  const [problem, setProblem] = useState<{ text: string; keys?: string } | null>(null);
  const put = (next: Record<string, string>) => {
    session.replacePreferences({ ...session.get().preferences, shortcuts: next });
    setRecording(null);
    setProblem(null);
  };

  useEffect(() => {
    if (!recording) return;
    const onKey = (event: KeyboardEvent) => {
      // Nothing else may react while keys are being recorded.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') return setRecording(null);
      if (event.key === 'Backspace' && !event.metaKey && !event.ctrlKey) {
        return put(withKeys(recording, '', own));
      }
      const keys = pressed(event, mac);
      if (!keys) return;
      const user = usedBy(keys, recording, own);
      if (!user) put(withKeys(recording, keys, own));
      else if ('system' in user) {
        setProblem({ text: `${written(keys, mac)} is needed for: ${user.system}.` });
      } else setProblem({ text: `${written(keys, mac)} is used for: ${name(user.action)}.`, keys });
    };
    const stop = () => setRecording(null);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', stop);
    };
  });

  return (
    <>
      <p className="lead">
        Click on a shortcut and press the new keys. Backspace removes it, Escape leaves it as it is.
      </p>
      {GROUPS.map(([group, title]) => (
        <section key={group} className="keys">
          <h3>{title}</h3>
          <ul>
            {ACTIONS.filter((a) => a.group === group).map(({ id, label }) => {
              const keys = keysOf(id, own);
              const active = recording === id;
              return (
                <li key={id}>
                  <span>{label}</span>
                  {active && problem && (
                    <span className="wrong" role="alert">
                      {problem.text}{' '}
                      {problem.keys && (
                        <button
                          className="link"
                          onClick={() => put(withKeys(id, problem.keys ?? '', own))}
                        >
                          Use it here
                        </button>
                      )}
                    </span>
                  )}
                  {id in own && !active && (
                    <button
                      className="link"
                      onClick={() => {
                        const usual = ACTIONS.find((a) => a.id === id)?.keys ?? '';
                        put(withKeys(id, usual, own));
                      }}
                    >
                      Put back
                    </button>
                  )}
                  <button
                    className={active ? 'key recording' : 'key'}
                    aria-label={`${label}: ${keys ? written(keys, mac) : 'no shortcut'}`}
                    onClick={() => {
                      setProblem(null);
                      setRecording(active ? null : id);
                    }}
                  >
                    {active ? 'Press keys' : keys ? written(keys, mac) : 'None'}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <section className="keys">
        <h3>Always the same</h3>
        <ul>
          <li>
            <span>Move through the list of files</span>
            <kbd>↑ ↓</kbd>
          </li>
          <li>
            <span>Open the selected file</span>
            <kbd>{mac ? '↩' : 'Enter'}</kbd>
          </li>
          <li>
            <span>Remove the selected files from the project</span>
            <kbd>{mac ? '⌫' : 'Delete'}</kbd>
          </li>
          <li>
            <span>Select all files</span>
            <kbd>{mac ? '⌘A' : 'Ctrl+A'}</kbd>
          </li>
        </ul>
      </section>
      {Object.keys(own).length > 0 && (
        <button className="link" onClick={() => put({})}>
          Put all shortcuts back
        </button>
      )}
    </>
  );
}
