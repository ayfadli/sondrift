import { useEffect, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import { Arrow, Menu, type Item } from '../components/Menu';
import { Picture } from '../components/Picture';
import { Bar } from '../components/Status';
import { bytes, clock, describe, fileName, folderOf, format, when } from '../format';
import { isRightToLeft, join, later, plural, t } from '../i18n';
import { canClean, canExport, projectName, type Doc, type Session, type State } from '../session';
import { Inspector } from './Inspector';
import { counts, listed, select, type Browsing, type Column, type Kind } from './list';
import { ProjectMenu } from './ProjectMenu';
import { status } from './status';

const COLUMNS: { column: Column; name: string }[] = [
  { column: 'name', name: later('Name') },
  { column: 'length', name: later('Length') },
  { column: 'format', name: later('Format') },
  { column: 'size', name: later('Size') },
  { column: 'added', name: later('Added') },
];
const KINDS: { kind: Kind; name: string }[] = [
  { kind: 'all', name: later('All') },
  { kind: 'audio', name: later('Audio') },
  { kind: 'video', name: later('Video') },
  { kind: 'missing', name: later('Missing') },
];

interface Props {
  session: Session;
  state: State;
  browsing: Browsing;
  onBrowse: (change: Partial<Browsing>) => void;
  selection: number[];
  onSelect: (ids: number[]) => void;
}

/** The media of the project. */
export function FilesView(props: Props) {
  const { session, state, browsing, onBrowse } = props;
  const { docs, recent } = state;
  const here = new Set(docs.map((d) => d.path));
  const others = recent.media.filter((m) => !here.has(m.path) && !m.missing).slice(0, 8);
  const imports: Item[] = [
    { label: t('Choose files…'), onChoose: () => void session.pick() },
    ...(others.length ? (['line', { heading: t('Recent media') }] as const) : []),
    ...others.map((m) => ({
      label: fileName(m.path),
      detail: join(describe(m.info), folderOf(m.path)),
      onChoose: () => void session.open([m.path]),
    })),
  ];
  return (
    <div className="library">
      <header>
        <ProjectMenu session={session} state={state} />
        {docs.length > 0 && (
          <>
            <input
              type="search"
              aria-label={t('Search the project')}
              placeholder={t('Search')}
              value={browsing.search}
              onChange={(e) => onBrowse({ search: e.target.value })}
            />
            <div className="layouts" role="group" aria-label={t('Show as')}>
              <button
                aria-label={t('List')}
                aria-pressed={browsing.layout === 'list'}
                onClick={() => onBrowse({ layout: 'list' })}
              >
                <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18">
                  <path d="M2.5 4.5h13M2.5 9h13M2.5 13.5h13" />
                </svg>
              </button>
              <button
                aria-label={t('Pictures')}
                aria-pressed={browsing.layout === 'pictures'}
                onClick={() => onBrowse({ layout: 'pictures' })}
              >
                <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18">
                  <path d="M2.5 3.5h5.2v4.2H2.5zM10.3 3.5h5.2v4.2h-5.2zM2.5 10.3h5.2v4.2H2.5zM10.3 10.3h5.2v4.2h-5.2z" />
                </svg>
              </button>
            </div>
            <Menu className="quiet" align="right" items={imports}>
              {t('Import')}
              <Arrow />
            </Menu>
          </>
        )}
      </header>
      {docs.length ? <Media {...props} /> : <Empty session={session} state={state} />}
    </div>
  );
}

function Media({ session, state, browsing, onBrowse, selection, onSelect }: Props) {
  const { docs } = state;
  const count = counts(docs);
  const shown = listed(docs, browsing);
  const ids = shown.map((d) => d.id);
  const chosen = docs.filter((d) => selection.includes(d.id));
  const box = useRef<HTMLDivElement>(null);
  const anchor = selection.at(-1);
  const pictures = browsing.layout === 'pictures';

  useEffect(() => {
    box.current?.querySelector(`[data-id="${anchor}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [anchor, browsing.layout]);
  // The last missing file was found, so there would be nothing left to see.
  useEffect(() => {
    if (browsing.kind === 'missing' && !count.missing) onBrowse({ kind: 'all' });
  }, [browsing.kind, count.missing, onBrowse]);

  const click = (event: MouseEvent, id: number) =>
    onSelect(select(ids, selection, id, { more: event.metaKey || event.ctrlKey, range: event.shiftKey }));
  const open = (doc: Doc) => (doc.missing ? void session.relink(doc.id) : session.select(doc.id));

  const onKey = (event: KeyboardEvent) => {
    const modified = event.metaKey || event.ctrlKey;
    // In the grid of pictures, up and down go by a whole row.
    const first = box.current?.querySelector<HTMLElement>('[data-id]');
    const row = pictures && first ? Math.max(1, Math.floor(box.current!.clientWidth / first.offsetWidth)) : 1;
    const on = isRightToLeft() ? -1 : 1;
    const by = { ArrowDown: row, ArrowUp: -row, ...(pictures && { ArrowRight: on, ArrowLeft: -on }) }[event.key];
    const doc = docs.find((d) => d.id === anchor);
    if (by !== undefined && !modified) {
      const at = anchor === undefined ? -1 : ids.indexOf(anchor);
      const next = ids[at < 0 ? 0 : Math.min(ids.length - 1, Math.max(0, at + by))];
      if (next !== undefined) {
        onSelect(event.shiftKey ? [...selection.filter((id) => id !== next), next] : [next]);
      }
    } else if (event.key === 'a' && modified) onSelect(ids);
    else if (event.key === 'Enter' && !modified && doc) open(doc);
    else if (['Backspace', 'Delete'].includes(event.key) && chosen.length) {
      void session.remove(chosen.map((d) => d.id));
    } else if (event.key === 'Escape') onSelect([]);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <>
      <div className="kinds" role="group" aria-label={t('Show')}>
        {KINDS.filter(({ kind }) => kind !== 'missing' || count.missing).map(({ kind, name }) => (
          <button
            key={kind}
            className={kind === 'missing' ? 'wrong' : undefined}
            aria-pressed={browsing.kind === kind}
            onClick={() => onBrowse({ kind })}
          >
            {t(name)} <span>{count[kind]}</span>
          </button>
        ))}
      </div>
      <div className="media">
        <div className={pictures ? 'grid pictures' : 'grid'}>
          {!pictures && <Head browsing={browsing} onBrowse={onBrowse} />}
          {shown.length === 0 ? (
            <div className="nothing">
              <p>
                {browsing.search
                  ? t('Nothing here has “{search}” in its name or folder.', { search: browsing.search })
                  : browsing.kind === 'video'
                    ? t('There is no video in this project.')
                    : t('There is no audio in this project.')}
              </p>
              <button className="link" onClick={() => onBrowse({ search: '', kind: 'all' })}>
                {plural(docs.length, 'Show the file', 'Show all {n} files')}
              </button>
            </div>
          ) : (
            <div
              ref={box}
              className="rows"
              role="listbox"
              aria-label={t('Files')}
              aria-multiselectable="true"
              aria-activedescendant={anchor === undefined ? undefined : `file-${anchor}`}
              tabIndex={0}
              onKeyDown={onKey}
              onClick={(e) => e.target === e.currentTarget && onSelect([])}
            >
              {shown.map((doc) => (
                <div
                  key={doc.id}
                  id={`file-${doc.id}`}
                  data-id={doc.id}
                  className="file"
                  role="option"
                  aria-selected={selection.includes(doc.id)}
                  onClick={(e) => click(e, doc.id)}
                  onDoubleClick={() => open(doc)}
                >
                  {pictures ? <Tile doc={doc} /> : <Row doc={doc} />}
                </div>
              ))}
            </div>
          )}
        </div>
        <Inspector session={session} docs={chosen} all={docs} />
      </div>
      <Work session={session} state={state} chosen={chosen} />
    </>
  );
}

function Head({ browsing, onBrowse }: Pick<Props, 'browsing' | 'onBrowse'>) {
  const { order } = browsing;
  return (
    <div className="columns" role="group" aria-label={t('Sort by')}>
      {COLUMNS.map(({ column, name: english }) => {
        const name = t(english);
        const active = order.column === column;
        return (
          <button
            key={column}
            aria-pressed={active}
            aria-label={active ? join(name, order.down ? t('descending') : t('ascending')) : name}
            onClick={() => onBrowse({ order: { column, down: active && !order.down } })}
          >
            {name}
            {active && (
              <svg aria-hidden="true" width="10" height="10" viewBox="0 0 12 12">
                <path d={order.down ? 'M2 4l4 4 4-4' : 'M2 8l4-4 4 4'} />
              </svg>
            )}
          </button>
        );
      })}
      <span>{t('Status')}</span>
    </div>
  );
}

function Row({ doc }: { doc: Doc }) {
  const { text, tone } = status(doc);
  return (
    <>
      <span className="who">
        <Picture doc={doc} width={64} height={36} />
        <strong dir="auto" title={doc.path}>{doc.name}</strong>
      </span>
      <span>{doc.info.duration === null ? '–' : clock(Math.round(doc.info.duration), 0)}</span>
      <span>{format(doc.info)}</span>
      <span>{bytes(doc.size)}</span>
      <span>{when(doc.added)}</span>
      <span className={`standing ${tone}`}>
        <span title={text}>{text}</span>
        {doc.busy && <Bar fraction={doc.busy.progress?.fraction ?? null} />}
      </span>
    </>
  );
}

function Tile({ doc }: { doc: Doc }) {
  const { text, tone } = status(doc);
  return (
    <>
      <Picture doc={doc} width={208} height={117} />
      <strong dir="auto" title={doc.path}>{doc.name}</strong>
      <span>
        {join(doc.info.duration !== null && clock(Math.round(doc.info.duration), 0), format(doc.info))}
      </span>
      <span className={`standing ${tone}`}>
        <span title={text}>{text}</span>
        {doc.busy && <Bar fraction={doc.busy.progress?.fraction ?? null} />}
      </span>
    </>
  );
}

/** Work on all files, or on the selected ones if there are several. */
function Work({ session, state, chosen }: { session: Session; state: State; chosen: Doc[] }) {
  const { batch, docs, preferences } = state;
  const some = chosen.length > 1;
  const among = some ? chosen : docs;
  const ids = some ? chosen.map((d) => d.id) : undefined;
  const open = among.filter(canClean).length;
  const ready = among.filter(canExport).length;
  if (batch) {
    const { task, done, total } = batch;
    const running = docs.reduce((sum, d) => sum + (d.busy?.progress?.fraction ?? 0), done);
    return (
      <footer>
        <div className="progress">
          <p role="status">
            {task === 'clean'
              ? t('Cleaning up, {done} of {total} done', { done, total })
              : t('Exporting, {done} of {total} done', { done, total })}
          </p>
          <Bar fraction={Math.min(1, running / total)} />
        </div>
        <button className="quiet" onClick={() => session.stopAll()}>
          {t('Stop')}
        </button>
      </footer>
    );
  }
  return (
    <footer>
      <p className="note">
        {open
          ? `${t('Each file is cleaned up with its own settings.')} ${some ? t('Only the selected files are included.') : ''}`
          : ready
            ? preferences.export.clash === 'replace'
              ? t('Exports replace earlier exports with the same name, never an original.')
              : t('Exports get a number if their name is taken.')
            : ''}
      </p>
      {ready > 0 && (
        <button className={open ? 'quiet' : 'main'} onClick={() => void session.exportAll(ids)}>
          {plural(ready, 'Export {n} file', 'Export {n} files')}
          {preferences.export.ask ? '…' : ''}
        </button>
      )}
      {open > 0 && (
        <button className="main" onClick={() => void session.cleanAll(ids)}>
          {plural(open, 'Clean up {n} file', 'Clean up {n} files')}
        </button>
      )}
    </footer>
  );
}

/** What there is to do before anything is in the project. */
function Empty({ session, state }: { session: Session; state: State }) {
  const { opening } = state;
  const { projects, media } = state.recent;
  return (
    <div className="bare">
      <section>
        <h2>{t('Bring in a recording or a video.')}</h2>
        <p>
          {t(
            'Drop files anywhere in this window. WAV, MP3, M4A, FLAC, MP4, MOV, MKV and most other formats work. They stay where they are, and Sondrift never changes them.',
          )}
        </p>
        <div>
          <button className="main" disabled={opening !== null} onClick={() => void session.pick()}>
            {t('Import files…')}
          </button>
          <button className="quiet" onClick={() => void session.openProject()}>
            {t('Open a project…')}
          </button>
        </div>
      </section>
      {media.length > 0 && (
        <section className="recent">
          <h3>{t('Recent media')}</h3>
          <ul>
            {media.slice(0, 6).map((m) => (
              <li key={m.path}>
                <button disabled={m.missing} onClick={() => void session.open([m.path])}>
                  <strong dir="auto">{fileName(m.path)}</strong>
                  <small>{m.missing ? t('Not found in {folder}', { folder: folderOf(m.path) }) : describe(m.info)}</small>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {projects.length > 0 && (
        <section className="recent">
          <h3>{t('Recent projects')}</h3>
          <ul>
            {projects.slice(0, 6).map((p) => (
              <li key={p.path}>
                <button disabled={p.missing} onClick={() => void session.openProject(p.path)}>
                  <strong dir="auto">{projectName(p.path)}</strong>
                  <small>{p.missing ? t('Not found in {folder}', { folder: folderOf(p.path) }) : when(p.used)}</small>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
