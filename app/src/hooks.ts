import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Webview } from '@tauri-apps/api/webview';
import type { Player } from './player';
import type { Session } from './session';

/** Width and height of an element in CSS pixels, kept up to date. */
export function useSize<T extends HTMLElement>(): [React.RefObject<T | null>, number, number] {
  const ref = useRef<T>(null);
  const [[width, height], setSize] = useState([0, 0]);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setSize([element.clientWidth, element.clientHeight]),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width, height];
}

/** The player's time, rounded down to steps of `step` seconds; draws again only when that changes. */
export function useTime(player: Player, step: number): number {
  const read = useCallback(() => Math.floor(player.time / step + 1e-6) * step, [player, step]);
  const subscribe = useCallback((listener: () => void) => onFrames(player, listener), [player]);
  return useSyncExternalStore(subscribe, read);
}

/** Calls back when something changes and for every frame while playing. */
export function onFrames(player: Player, callback: () => void): () => void {
  let frame = 0;
  const next = () => {
    callback();
    cancelAnimationFrame(frame);
    if (player.playing) frame = requestAnimationFrame(next);
  };
  const stop = player.subscribe(next);
  next();
  return () => {
    stop();
    cancelAnimationFrame(frame);
  };
}

export function useHeard(player: Player) {
  return useSyncExternalStore(player.subscribe, () => player.heard);
}

export function usePlaying(player: Player) {
  return useSyncExternalStore(player.subscribe, () => player.playing);
}

/** Opens files that are dropped on the window. Tells whether some are being held over it. */
export function useDrop(webview: Webview, session: Session, onDrop?: () => void): boolean {
  const [over, setOver] = useState(false);
  const then = useRef(onDrop);
  then.current = onDrop;
  useEffect(() => {
    const stop = webview.onDragDropEvent(({ payload }) => {
      setOver(payload.type === 'enter' || payload.type === 'over');
      if (payload.type !== 'drop') return;
      void session.open(payload.paths);
      then.current?.();
    });
    return () => void stop.then((unlisten) => unlisten());
  }, [session, webview]);
  return over;
}
