import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Doc } from '../session';

const HEIGHT = 54;

/** Pictures from the video, evenly spread over the timeline. */
export function Filmstrip(props: { doc: Doc; width: number; duration: number }) {
  const { doc, width, duration } = props;
  const { handle } = doc;
  const { video } = doc.info;
  const shape = video ? video.width / Math.max(1, video.height) : 16 / 9;
  const count = width ? Math.min(40, Math.max(1, Math.round(width / (HEIGHT * shape)))) : 0;
  const [pictures, setPictures] = useState<(string | undefined)[]>([]);

  useEffect(() => {
    let stopped = false;
    const urls: string[] = [];
    let next = 0;
    setPictures([]);
    if (handle === null) return;
    const work = async () => {
      while (!stopped && next < count) {
        const position = next++;
        const at = ((position + 0.5) / count) * duration;
        // A missing picture leaves its place empty; the strip is only there for orientation.
        const data = await api.thumbnail(handle, at, HEIGHT * 2).catch(() => null);
        if (stopped || !data?.byteLength) continue;
        const url = URL.createObjectURL(new Blob([data], { type: 'image/jpeg' }));
        urls.push(url);
        setPictures((all) => {
          const copy = [...all];
          copy[position] = url;
          return copy;
        });
      }
    };
    // Each picture is a program start; more at once would slow down everything else.
    if (duration) for (let i = 0; i < 3; i++) void work();
    return () => {
      stopped = true;
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [handle, count, duration]);

  return (
    <div className="film" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div key={i}>{pictures[i] && <img src={pictures[i]} alt="" draggable={false} />}</div>
      ))}
    </div>
  );
}
