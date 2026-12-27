import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Doc } from '../session';
import { Wave } from './Wave';

/** Pictures that were already made, by open file and height. */
const made = new Map<string, Promise<string | null>>();

function picture(handle: number, at: number, height: number): Promise<string | null> {
  const key = `${handle} ${height}`;
  let url = made.get(key);
  if (!url) {
    url = api.thumbnail(handle, at, height).then(
      (data) =>
        data.byteLength ? URL.createObjectURL(new Blob([data], { type: 'image/jpeg' })) : null,
      () => null,
    );
    made.set(key, url);
  }
  return url;
}

/** What a file looks like: a picture of the video, or the wave of the sound once it is known. */
export function Picture({ doc, width, height }: { doc: Doc; width: number; height: number }) {
  const [url, setUrl] = useState<string | null>(null);
  const { handle, info, missing } = doc;
  const duration = info.duration ?? 0;
  const video = info.video !== null;

  useEffect(() => {
    if (handle === null || !video) return;
    let gone = false;
    // The very first pictures are often black.
    void picture(handle, duration * 0.1, height > 60 ? 360 : 108).then((u) => !gone && setUrl(u));
    return () => {
      gone = true;
    };
  }, [handle, video, duration, height]);

  const sound = doc.original ?? doc.cleaned?.sound;
  return (
    <div className={`thumb ${missing ? 'missing' : ''}`} style={{ width, height }} aria-hidden="true">
      {missing ? (
        <svg width="22" height="22" viewBox="0 0 24 24">
          <path d="M9 9.2a3 3 0 1 1 4.4 2.7c-1 .5-1.4 1.1-1.4 2.1M12 17.4v.1" />
        </svg>
      ) : url ? (
        <img src={url} alt="" draggable={false} />
      ) : video ? (
        <svg width="22" height="22" viewBox="0 0 24 24">
          <path d="M4 6.5h16v11H4zM8 6.5v11M16 6.5v11M4 12h4M16 12h4" />
        </svg>
      ) : sound ? (
        <Wave sound={sound} width={width - 12} height={height - 10} duration={sound.duration} step={3} />
      ) : (
        <svg width="26" height="22" viewBox="0 0 28 24">
          <path d="M3 11v2M7 8.5v7M11 5v14M15 8v8M19 10v4M23 6.5v11" />
        </svg>
      )}
    </div>
  );
}
