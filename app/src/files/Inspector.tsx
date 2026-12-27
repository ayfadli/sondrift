import { Picture } from '../components/Picture';
import { Bar, FailureText } from '../components/Status';
import { bytes, dimensions, folderOf, length, trackDetails, trackName, when } from '../format';
import { join, plural, t } from '../i18n';
import { canClean, canExport, type Doc, type Session } from '../session';
import { status } from './status';

const MAC = navigator.userAgent.includes('Mac');

/** Everything that is known about the selected files, and what can be done with them. */
export function Inspector({ session, docs, all }: { session: Session; docs: Doc[]; all: Doc[] }) {
  const [only] = docs;
  return (
    <aside className="inspector" aria-label={t('Details')}>
      {docs.length === 1 && only ? (
        <One session={session} doc={only} />
      ) : (
        <Several session={session} docs={docs.length ? docs : all} chosen={docs.length > 0} />
      )}
    </aside>
  );
}

function One({ session, doc }: { session: Session; doc: Doc }) {
  const { info, missing, busy, failure, exported } = doc;
  const { text, tone } = status(doc);
  return (
    <>
      {(info.video || doc.original || doc.cleaned || missing) && (
        <Picture key={doc.id} doc={doc} width={280} height={info.video ? 157 : 84} />
      )}
      <h2 dir="auto">{doc.name}</h2>
      {missing ? (
        <p>
          {t(
            'It is no longer in {folder}. Connect the drive it is on, or show Sondrift where it is now. Its settings are kept.',
            { folder: folderOf(doc.path) },
          )}
        </p>
      ) : failure && !busy ? (
        <FailureText failure={failure} />
      ) : (
        <div className={`standing ${tone}`}>
          <p>{text}</p>
          {busy && <Bar fraction={busy.progress?.fraction ?? null} />}
        </div>
      )}
      <div className="do">
        {missing ? (
          <button className="main" onClick={() => void session.relink(doc.id)}>
            {t('Find file…')}
          </button>
        ) : (
          <button className="quiet" onClick={() => session.select(doc.id)}>
            {t('Open in Clean up')}
          </button>
        )}
        {exported && !missing && (
          <button className="link" onClick={() => session.reveal(exported.output)}>
            {MAC ? t('Show the export in Finder') : t('Show the export in its folder')}
          </button>
        )}
        {!missing && (
          <button className="link" onClick={() => session.reveal(doc.path)}>
            {MAC ? t('Show the original in Finder') : t('Show the original in its folder')}
          </button>
        )}
        <button className="link" onClick={() => void session.remove([doc.id])}>
          {t('Remove from the project…')}
        </button>
      </div>
      <dl>
        <Fact name={t('Length')}>{length(info.duration)}</Fact>
        {info.video && (
          <Fact name={t('Picture')}>
            {join(dimensions(info.video), codec(info.video.codec))}
          </Fact>
        )}
        {info.audio.map((track, i) => (
          <Fact key={track.index} name={info.audio.length > 1 ? trackName(track, i) : t('Sound')}>
            {join(trackDetails(track), codec(track.codec))}
          </Fact>
        ))}
        <Fact name={t('Size')}>{bytes(doc.size)}</Fact>
        <Fact name={t('Changed')}>{when(doc.modified)}</Fact>
        <Fact name={t('Added')}>{when(doc.added)}</Fact>
        <Fact name={t('Folder')}><bdi>{folderOf(doc.path)}</bdi></Fact>
      </dl>
    </>
  );
}

function Several({ session, docs, chosen }: { session: Session; docs: Doc[]; chosen: boolean }) {
  const sum = (value: (doc: Doc) => number) => docs.reduce((total, doc) => total + value(doc), 0);
  const video = docs.filter((d) => d.info.video).length;
  const ids = docs.map((d) => d.id);
  return (
    <>
      <h2>
        {chosen
          ? plural(docs.length, '{n} file selected', '{n} files selected')
          : plural(docs.length, 'One file', '{n} files')}
      </h2>
      <dl>
        {video > 0 && <Fact name={t('Video')}>{video}</Fact>}
        {video < docs.length && <Fact name={t('Audio')}>{docs.length - video}</Fact>}
        <Fact name={t('Length')}>{length(sum((d) => d.info.duration ?? 0))}</Fact>
        <Fact name={t('Size')}>{bytes(sum((d) => d.size))}</Fact>
        <Fact name={t('Cleaned up')}>{docs.filter(canExport).length}</Fact>
        <Fact name={t('Still to do')}>{docs.filter(canClean).length}</Fact>
      </dl>
      {chosen ? (
        <div className="do">
          <button className="link" onClick={() => void session.remove(ids)}>
            {t('Remove from the project…')}
          </button>
        </div>
      ) : (
        <p className="note">{t('Select a file to see what is in it.')}</p>
      )}
    </>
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

const CODECS: Record<string, string> = {
  h264: 'H.264', hevc: 'HEVC', prores: 'ProRes', vp9: 'VP9', av1: 'AV1', mpeg4: 'MPEG-4',
  aac: 'AAC', mp3: 'MP3', flac: 'FLAC', alac: 'Apple Lossless', opus: 'Opus', vorbis: 'Vorbis', ac3: 'AC-3',
};
/** PCM names end with the number of bits, such as pcm_s24le. */
function codec(name: string): string {
  const pcm = /^pcm_([sfu])(\d+)/.exec(name);
  if (pcm) return `${t('{n} bit', { n: pcm[2]! })} ${pcm[1] === 'f' ? 'float' : 'PCM'}`;
  return CODECS[name] ?? name.toUpperCase();
}
