import '@fontsource-variable/figtree';
import '@fontsource-variable/newsreader/opsz.css';
import './styles.css';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { createRoot } from 'react-dom/client';
import { api, failure } from './api';
import { Root } from './App';
import { show } from './appearance';
import { Crash } from './components/Crash';
import { speak, t } from './i18n';
import { said, tellWords } from './messages';
import { Session } from './session';

const root = createRoot(document.getElementById('root')!);

function refuse(problem: string): void {
  root.render(
    <div className="start" role="alert">
      <h1>{t('Sondrift cannot start')}</h1>
      <p>{said(problem)}</p>
    </div>,
  );
}

async function start(): Promise<void> {
  const startup = await api.startup();
  show(startup.preferences.appearance, startup.introduce);
  await speak(startup.preferences.general.language, tellWords);
  if (startup.problem) return refuse(`${startup.problem}.`);
  const session = new Session(api, startup);
  root.render(
    <Crash>
      <Root session={session} webview={getCurrentWebview()} introduce={startup.introduce} />
    </Crash>,
  );
  for (const [text, reason] of startup.notices) session.tell(said(text), reason);
  await session.restore(startup.draft);
  await session.open(await api.launchFiles());
}

start().catch((error) => refuse(failure(error).message));
