import { useEffect, useState } from 'react';
import { api, type About } from '../api';
import type { Session } from '../session';

interface Component {
  name: string;
  version: string;
  license: string;
  url: string | null;
  texts: number[];
}
interface Licenses {
  rust: Component[];
  page: Component[];
  texts: string[];
}

const SOURCE = 'https://github.com/ayfadli/sondrift';

/** Set like the back of a record sleeve: who plays, on which instruments, and the small print. */
export function AboutView({ session }: { session: Session }) {
  const [about, setAbout] = useState<About | null>(null);
  useEffect(() => {
    api.about().then(setAbout, (e) => session.tell('The details of this build cannot be read.', e));
  }, [session]);
  const link = (url: string, text: string) => (
    <button className="link" onClick={() => session.browse(url)}>
      {text}
    </button>
  );
  return (
    <article className="about">
      <header>
        <h1>
          Sondr<i>i</i>ft
        </h1>
        <p>Cleans up recordings and the sound of videos, entirely on your computer.</p>
      </header>

      {about && (
        <dl className="build">
          <Fact name="Version">
            {about.version}
            {about.debug && ', test build'}
          </Fact>
          {about.commit && (
            <Fact name="Built from">
              {about.commit}
              {about.committed && `, ${about.committed}`}
            </Fact>
          )}
          <Fact name="Running on">
            {about.system}, {about.architecture}
          </Fact>
        </dl>
      )}

      <section className="players">
        <h2>Made with</h2>
        <ul>
          <Player name="DPDFNet-2" license="Apache 2.0">
            The neural network that tells speech from noise. By Ceva.{' '}
            {link('https://github.com/ceva-ip/DPDFNet', 'Source')}
          </Player>
          <Player name={`FFmpeg ${about?.ffmpeg?.version ?? ''}`} license={about?.ffmpeg?.license ?? ''}>
            Reads and writes the files, as a separate program
            {about?.ffmpeg && ` in ${about.ffmpeg.path}`}. {link('https://ffmpeg.org', 'Website')}
          </Player>
          <Player name={`Tauri ${about?.tauri ?? ''}`} license="MIT or Apache 2.0">
            The window and everything that connects it to the system.{' '}
            {link('https://tauri.app', 'Website')}
          </Player>
          <Player name="Figtree and Newsreader" license="Open Font License 1.1">
            The typefaces. Figtree is by Erik Kennedy, Newsreader by Production Type.
          </Player>
          <Player name="Noisy speech database" license="CC BY 4.0">
            The sound wave in the introduction is one of its recordings, reduced to an outline, before and
            after Sondrift. By Cassia Valentini-Botinhao, University of Edinburgh.{' '}
            {link('https://doi.org/10.7488/ds/2117', 'Source')}
          </Player>
        </ul>
      </section>

      <Components session={session} />

      <footer>
        <p>
          The source code of Sondrift is public, but it has no license yet. Until it has one, others may
          read it, but not use it in their own work.
        </p>
        <p>
          {link(SOURCE, 'Source code on GitHub')}
          {link(`${SOURCE}#readme`, 'Documentation')}
          {link(`${SOURCE}/issues`, 'Report a problem')}
        </p>
        {about && (
          <p className="note">
            {[about.rust && `Rust ${about.rust}`, about.web_view && `Web view ${about.web_view}`]
              .filter(Boolean)
              .join(', ')}
          </p>
        )}
      </footer>
    </article>
  );
}

function Fact({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Player(props: { name: string; license: string; children: React.ReactNode }) {
  return (
    <li>
      <h3>{props.name}</h3>
      <p>{props.children}</p>
      <span>{props.license}</span>
    </li>
  );
}

/** Every library that is part of the app, with the text of its license. */
function Components({ session }: { session: Session }) {
  const [licenses, setLicenses] = useState<Licenses | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = () =>
    import('./licenses.json').then(
      (file) => setLicenses(file.default as Licenses),
      (e) => session.tell('The list of licenses cannot be read.', e),
    );
  if (!licenses) {
    return (
      <button className="quiet" onClick={() => void load()}>
        Show all libraries and their licenses
      </button>
    );
  }
  const all = [...licenses.page, ...licenses.rust];
  return (
    <section className="components">
      <h2>{all.length} libraries</h2>
      <ul>
        {all.map((c) => {
          const key = `${c.name} ${c.version}`;
          return (
            <li key={key}>
              <button aria-expanded={open === key} onClick={() => setOpen(open === key ? null : key)}>
                <strong>{c.name}</strong> {c.version}
                <span>{c.license}</span>
              </button>
              {open === key && (
                <div>
                  {c.url?.startsWith('https://') && (
                    <button className="link" onClick={() => session.browse(c.url ?? '')}>
                      {c.url}
                    </button>
                  )}
                  {c.texts.length ? (
                    c.texts.map((n) => <pre key={n}>{licenses.texts[n]}</pre>)
                  ) : (
                    <p className="note">It comes without a text of its own, only with this name.</p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
