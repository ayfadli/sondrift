import { listen } from '@tauri-apps/api/event';
import type { Webview } from '@tauri-apps/api/webview';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AboutView } from './about/AboutView';
import { actionFor, ACTIONS, menu } from './actions';
import { api } from './api';
import { show } from './appearance';
import { Workspace } from './clean/Workspace';
import { Rail } from './components/Rail';
import { Dialog, Notices } from './components/Status';
import { FilesView } from './files/FilesView';
import { BROWSING, type Browsing } from './files/list';
import { onFrames, useDrop } from './hooks';
import { speak, t, useLanguage } from './i18n';
import { Introduction } from './introduction/Introduction';
import { tellWords } from './messages';
import { Player } from './player';
import type { Session, State } from './session';
import { SettingsView } from './settings/SettingsView';

/** The introduction, and the app after it. */
export function Root(props: { session: Session; webview: Webview; introduce: boolean }) {
  const { session, webview } = props;
  const [introducing, setIntroducing] = useState(props.introduce);
  const { appearance, general } = useSyncExternalStore(session.subscribe, session.get).preferences;
  useLayoutEffect(() => show(appearance, introducing), [appearance, introducing]);

  const language = useLanguage();
  useEffect(() => session.named(), [session, language]);
  useEffect(() => {
    const follow = () => void speak(general.language, tellWords);
    follow();
    window.addEventListener('languagechange', follow);
    return () => window.removeEventListener('languagechange', follow);
  }, [general.language]);

  useEffect(() => {
    const look = () => void session.look();
    const flush = () => void session.flush();
    window.addEventListener('focus', look);
    window.addEventListener('blur', flush);
    window.addEventListener('pagehide', flush);
    const waiting = listen('files-waiting', async () => session.open(await api.launchFiles()));
    return () => {
      window.removeEventListener('focus', look);
      window.removeEventListener('blur', flush);
      window.removeEventListener('pagehide', flush);
      void waiting.then((stop) => stop());
    };
  }, [session]);

  return introducing ? (
    <Introduction session={session} webview={webview} onDone={() => setIntroducing(false)} />
  ) : (
    <App session={session} webview={webview} onReplay={() => setIntroducing(true)} />
  );
}

/** Runs actions from the keyboard and, on a Mac, from the menu bar. */
function useActions(session: Session, player: Player, state: State): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const action = actionFor(event, session.get());
      if (!action) return;
      event.preventDefault();
      action.run(session, player);
    };
    window.addEventListener('keydown', onKey);
    const chosen = listen<string>('menu', ({ payload }) => {
      const now = session.get();
      if (now.question) return;
      const typing = document.activeElement?.closest('input[type=search], input[type=text]');
      // The menu takes these keys away from text fields, which have their own history.
      if (typing && (payload === 'undo' || payload === 'redo')) {
        document.execCommand(payload);
        return;
      }
      const action = ACTIONS.find((a) => a.id === payload);
      if (action?.can(now)) action.run(session, player);
    });
    return () => {
      window.removeEventListener('keydown', onKey);
      void chosen.then((stop) => stop());
    };
  }, [session, player]);

  const wanted = state.system.mac ? JSON.stringify(menu(state)) : null;
  useEffect(() => {
    if (wanted) void api.setMenu(JSON.parse(wanted));
  }, [wanted]);
}

function App(props: { session: Session; webview: Webview; onReplay: () => void }) {
  const { session, webview } = props;
  const state = useSyncExternalStore(session.subscribe, session.get);
  const player = useMemo(() => new Player(() => new Audio()), []);
  const [browsing, setBrowsing] = useState(BROWSING);
  const [selection, setSelection] = useState<number[]>([]);
  const browse = useRef((change: Partial<Browsing>) => setBrowsing((b) => ({ ...b, ...change })));
  const doc = state.docs.find((d) => d.id === state.current);
  const dropping = useDrop(webview, session);
  useActions(session, player, state);

  useEffect(() => onFrames(player, () => player.tick()), [player]);

  // Nothing plays on while another file or page is shown.
  useEffect(() => player.pause(), [player, state.view, state.current]);

  // Back in the list, the file that was open is still at hand.
  useEffect(() => {
    if (state.current !== null) setSelection([state.current]);
  }, [state.current]);

  const { view } = state;
  return (
    <div className="app">
      {view === 'clean' && doc ? (
        <Workspace
          key={`${doc.id} ${doc.path}`}
          session={session}
          state={state}
          doc={doc}
          player={player}
        />
      ) : (
        <div className="page">
          <Rail session={session} view={view} />
          <main>
            {view === 'files' ? (
              <FilesView
                session={session}
                state={state}
                browsing={browsing}
                onBrowse={browse.current}
                selection={selection.filter((id) => state.docs.some((d) => d.id === id))}
                onSelect={setSelection}
              />
            ) : view === 'settings' ? (
              <SettingsView session={session} state={state} onReplay={props.onReplay} />
            ) : view === 'about' ? (
              <AboutView session={session} />
            ) : (
              <NothingToClean session={session} />
            )}
          </main>
        </div>
      )}
      {state.opening && state.opening.total > 1 && (
        <p className="opening-files" role="status">
          {t('Opening {n} of {total} files', { n: state.opening.done + 1, total: state.opening.total })}
        </p>
      )}
      <Notices session={session} notices={state.notices} />
      {state.question && <Dialog session={session} question={state.question} />}
      {dropping && <div className="drop">{t('Drop to add to the project')}</div>}
    </div>
  );
}

function NothingToClean({ session }: { session: Session }) {
  return (
    <div className="bare">
      <section>
        <h2>{t('There is nothing to clean up yet.')}</h2>
        <p>
          {t(
            'Import a recording or a video. You can then listen to it, take out noise, and compare the result with the original.',
          )}
        </p>
        <div>
          <button className="main" onClick={() => void session.pick()}>
            {t('Import files…')}
          </button>
          <button className="quiet" onClick={() => session.show('files')}>
            {t('Go to Files')}
          </button>
        </div>
      </section>
    </div>
  );
}
