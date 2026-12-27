import { useCallback, useEffect, useRef } from 'react';
import { percent } from '../format';
import { join, t } from '../i18n';
import type { Player } from '../player';
import type { Doc, Session } from '../session';

/** The picture without sound; the player supplies that. */
export function VideoView(props: { session: Session; doc: Doc; player: Player }) {
  const { session, doc, player } = props;
  const { url, start, copy, progress } = doc.picture;
  const video = useRef<HTMLVideoElement>(null);

  const attach = useCallback(() => {
    if (!video.current) return;
    // Some formats play without an error but also without a picture.
    if (video.current.videoWidth === 0) void session.makePlayable(doc.id);
    else {
      // The player changes the speed a little to keep up with the sound. WebKit stalls the picture
      // for up to 0.2 s at each change if it also has to keep the pitch, even of a muted video.
      video.current.preservesPitch = false;
      player.setPicture(video.current, start);
    }
  }, [session, player, doc.id, start]);

  useEffect(() => () => player.setPicture(null), [player, url]);

  if (url) {
    return (
      <video
        ref={video}
        className="picture"
        src={url}
        muted
        playsInline
        preload="auto"
        onLoadedMetadata={attach}
        onError={() => void session.makePlayable(doc.id)}
      />
    );
  }
  return (
    <p className="no-picture" role="status">
      {copy === 'failed'
        ? t('The picture cannot be shown here. Cleaning and exporting still work.')
        : join(t('Preparing the picture'), progress !== null && percent(progress))}
      {copy === 'making' && (
        <small>{t('This format cannot be played directly. The export uses your original.')}</small>
      )}
    </p>
  );
}
