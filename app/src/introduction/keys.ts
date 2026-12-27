export const LAST = 2;

/** Where a key leads from a screen: to another one, to the app, or nowhere (null). */
export function afterKey(key: string, step: number, rightToLeft = false): number | 'done' | null {
  if (key === 'Escape') return 'done';
  if (key === 'Enter') return step < LAST ? step + 1 : 'done';
  // An arrow only turns pages; it does not close the introduction by one press too many.
  const [on, back] = rightToLeft ? ['ArrowLeft', 'ArrowRight'] : ['ArrowRight', 'ArrowLeft'];
  if (key === on && step < LAST) return step + 1;
  if (key === back && step > 0) return step - 1;
  return null;
}
