import '@fontsource-variable/figtree';
import '@fontsource-variable/newsreader/opsz.css';
import './styles.css';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { createRoot } from 'react-dom/client';
import { api, failure } from './api';
import { Root } from './App';
import { show } from './appearance';
import { Crash } from './components/Crash';
import { Session } from './session';

const root = createRoot(document.getElementById('root')!);

function refuse(problem: string): void {
  root.render(
    <div className="start" role="alert">
      <h1>Sondrift cannot start</h1>
      <p>{problem}</p>
    </div>,
  );
}

async function start(): Promise<void> {
  const startup = await api.startup();
  show(startup.preferences.appearance, startup.introduce);
  if (startup.problem) return refuse(`${startup.problem}.`);
  const session = new Session(api, startup);
  root.render(
    <Crash>
      <Root session={session} webview={getCurrentWebview()} introduce={startup.introduce} />
    </Crash>,
  );
  for (const notice of startup.notices) session.tell(notice);
  await session.restore(startup.draft);
  await session.open(await api.launchFiles());
}

start().catch((error) => refuse(failure(error).message));
