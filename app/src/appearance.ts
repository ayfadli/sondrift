/** Colors and motion, as the settings and the system want them. */

import { useSyncExternalStore } from 'react';
import type { Preferences } from './preferences';

const light = matchMedia('(prefers-color-scheme: light)');
const still = matchMedia('(prefers-reduced-motion: reduce)');
const root = document.documentElement;
const listeners = new Set<() => void>();
let wanted: Pick<Preferences['appearance'], 'theme' | 'motion'> = { theme: 'dark', motion: 'system' };
let stage = false;

function apply(): void {
  const { theme, motion } = wanted;
  const bright = !stage && (theme === 'light' || (theme === 'system' && light.matches));
  root.dataset.theme = bright ? 'light' : 'dark';
  root.dataset.motion = motion === 'reduced' || still.matches ? 'reduced' : 'full';
  for (const listener of listeners) listener();
}
light.addEventListener('change', apply);
still.addEventListener('change', apply);

/** `onStage` keeps it dark whatever the theme is, for the introduction. */
export function show(wishes: Preferences['appearance'], onStage: boolean): void {
  wanted = wishes;
  stage = onStage;
  apply();
}

export const isStill = (): boolean => root.dataset.motion === 'reduced';

/** Draws again when the colors change, which a canvas does not do by itself. */
export function useTheme(): string {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => root.dataset.theme ?? 'dark',
  );
}
