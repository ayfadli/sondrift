/** What the controls of a file say, and what that means for the engine. */

export interface Choice {
  noise: boolean;
  /** Most that noise is turned down, in dB. At `NO_LIMIT` there is no limit. */
  limit: number;
  rumble: boolean;
  /** Below this frequency in Hz, sound is cut if `rumble` is on. */
  cutoff: number;
  /** Lift of the consonants in dB, 0 for none. */
  clarity: number;
  even: 'off' | 'gentle' | 'firm';
  /** How the final level is found: a loudness to reach, a fixed change, or not at all. */
  level: 'target' | 'gain' | 'keep';
  /** Loudness in LUFS. */
  target: number;
  /** Change in dB. */
  gain: number;
  /** Highest true peak in dBTP, unless the level is kept. */
  ceiling: number;
  mono: boolean;
}

/** The settings of `sondrift_core::pipeline`. */
export interface Settings {
  mono: boolean;
  noise_reduction: { max_reduction_db: number | null } | null;
  high_pass: number | null;
  clarity: number | null;
  leveling: 'gentle' | 'firm' | null;
  loudness: { integrated: number; true_peak: number } | null;
  gain: { db: number; true_peak: number } | null;
}

export const NO_LIMIT = 30;
export const DEFAULTS: Choice = {
  noise: true,
  limit: NO_LIMIT,
  rumble: true,
  cutoff: 80,
  clarity: 0,
  even: 'off',
  level: 'target',
  target: -16,
  gain: 0,
  ceiling: -1,
  mono: false,
};

export function toSettings(choice: Choice): Settings {
  const { level, gain, target, ceiling } = choice;
  return {
    mono: choice.mono,
    noise_reduction: choice.noise
      ? { max_reduction_db: choice.limit >= NO_LIMIT ? null : choice.limit }
      : null,
    high_pass: choice.rumble ? choice.cutoff : null,
    clarity: choice.clarity > 0 ? choice.clarity : null,
    leveling: choice.even === 'off' ? null : choice.even,
    loudness: level === 'target' ? { integrated: target, true_peak: ceiling } : null,
    gain: level === 'gain' && gain !== 0 ? { db: gain, true_peak: ceiling } : null,
  };
}

/** Whether both lead to the same result, so an unused control does not count. */
export function sameResult(a: Choice, b: Choice): boolean {
  return JSON.stringify(toSettings(a)) === JSON.stringify(toSettings(b));
}

export function doesNothing(choice: Choice): boolean {
  return Object.values(toSettings(choice)).every((step) => !step);
}

/** Takes over every saved value that is possible; for all others the usual one stands in. */
export function readChoice(saved: unknown, usual: Choice = DEFAULTS): Choice {
  const s = (saved && typeof saved === 'object' ? saved : {}) as Record<string, unknown>;
  const flag = (key: keyof Choice & ('noise' | 'rumble' | 'mono')) =>
    typeof s[key] === 'boolean' ? (s[key] as boolean) : usual[key];
  const within = (key: keyof Choice, low: number, high: number) => {
    const value = s[key];
    return typeof value === 'number' && value >= low && value <= high
      ? value
      : (usual[key] as number);
  };
  const one = <T extends string>(key: keyof Choice, allowed: readonly T[]) =>
    allowed.includes(s[key] as T) ? (s[key] as T) : (usual[key] as T);
  return {
    noise: flag('noise'),
    limit: within('limit', 6, NO_LIMIT),
    rumble: flag('rumble'),
    cutoff: within('cutoff', 20, 500),
    clarity: within('clarity', 0, 9),
    even: one('even', ['off', 'gentle', 'firm']),
    level: one('level', ['target', 'gain', 'keep']),
    target: within('target', -40, -8),
    gain: within('gain', -30, 30),
    ceiling: within('ceiling', -9, -0.1),
    mono: flag('mono'),
  };
}
