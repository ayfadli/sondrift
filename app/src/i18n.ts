/**
 * The texts of the app in the chosen language.
 *
 * The English text stands in the code and is the key to all others, which are in `locales`. A test
 * finds every text that is passed to one of the functions here and fails if a language lacks it.
 */

import { useSyncExternalStore } from 'react';

interface About {
  /** As its speakers write it. */
  name: string;
  /** For dates, numbers and the rules of the plural. */
  locale: string;
  /** Between the parts of a list. */
  comma?: string;
  rightToLeft?: boolean;
}

export const LANGUAGES = {
  en: { name: 'English', locale: 'en-GB' },
  es: { name: 'Español', locale: 'es' },
  fr: { name: 'Français', locale: 'fr' },
  de: { name: 'Deutsch', locale: 'de' },
  it: { name: 'Italiano', locale: 'it' },
  pt: { name: 'Português (Brasil)', locale: 'pt-BR' },
  ru: { name: 'Русский', locale: 'ru' },
  // Times and frequencies are written with these digits everywhere in the app.
  ar: { name: 'العربية', locale: 'ar-u-nu-latn', comma: '، ', rightToLeft: true },
  hi: { name: 'हिन्दी', locale: 'hi-u-nu-latn' },
  zh: { name: '简体中文', locale: 'zh-CN', comma: '，' },
  ja: { name: '日本語', locale: 'ja', comma: '、' },
  ko: { name: '한국어', locale: 'ko' },
} as const satisfies Record<string, About>;

export type Language = keyof typeof LANGUAGES;
export type Wish = Language | 'system';

/** A text, or one for each form of the plural that the language has. */
export type Texts = Record<string, string | Partial<Record<Intl.LDMLPluralRule, string>>>;
type Values = Record<string, string | number>;

const files = import.meta.glob<Texts>('./locales/*.json', { import: 'default' });
const listeners = new Set<() => void>();
let language: Language = 'en';
let latest: Language | null = null;
let texts: Texts = {};
let forms = new Intl.PluralRules('en');

const about = (): About => LANGUAGES[language];
export const locale = (): string => about().locale;
export const isRightToLeft = (): boolean => about().rightToLeft === true;

/** The first language of the system that the app has. */
export function ofSystem(wanted: readonly string[]): Language {
  const known = wanted.map((tag) => tag.toLowerCase().split('-')[0]!);
  return (known.find((code) => code in LANGUAGES) as Language | undefined) ?? 'en';
}

/** Uses these texts from now on. Everything that shows a text has to be drawn again. */
export function use(next: Language, found: Texts): void {
  language = next;
  texts = found;
  forms = new Intl.PluralRules(locale());
}

/** Changes the language. `tell` gets a chance to pass texts on before anything is drawn. */
export async function speak(wish: Wish, tell: () => Promise<unknown>): Promise<void> {
  const next = wish === 'system' ? ofSystem(navigator.languages) : wish;
  if (next === latest) return;
  latest = next;
  const found = (await files[`./locales/${next}.json`]?.()) ?? {};
  // Another one was chosen meanwhile.
  if (latest !== next) return;
  use(next, found);
  document.documentElement.lang = next === 'zh' ? 'zh-Hans' : next;
  document.documentElement.dir = isRightToLeft() ? 'rtl' : 'ltr';
  await tell().catch(() => undefined);
  for (const listener of listeners) listener();
}

/** Draws again when the language changes. */
export function useLanguage(): Language {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => language,
  );
}

/** Keeps a name, a path or a number with its unit in one piece among right-to-left text. */
export const whole = (text: string): string => (isRightToLeft() ? `\u2068${text}\u2069` : text);

function fill(text: string, values: Values): string {
  return text.replace(/\{(\w+)\}/g, (place, name: string) => {
    const value = values[name];
    return value === undefined ? place : typeof value === 'number' ? String(value) : whole(value);
  });
}

/** The text in the chosen language, with `{name}` replaced by the value of that name. */
export function t(text: string, values: Values = {}): string {
  const found = texts[text];
  return fill(typeof found === 'string' ? found : text, values);
}

/** The same for a number of things, which also stands for `{n}`. */
export function plural(n: number, one: string, other: string, values: Values = {}): string {
  const found = texts[other];
  const text =
    typeof found === 'object' ? (found[forms.select(n)] ?? found.other) : n === 1 ? one : other;
  return fill(text ?? other, { n, ...values });
}

/** Marks a text that `t` gets later, where it is shown. */
export const later = <T extends string>(text: T): T => text;

/**
 * A list as it is written in the chosen language. Empty parts are left out.
 * Among right-to-left text, the mark before each part keeps a number from joining the word before it,
 * as in "WAV, 24 bit", and a date from being turned around.
 */
export function join(...parts: (string | null | undefined | false)[]): string {
  const mark = isRightToLeft() ? '\u200f' : '';
  return parts
    .filter(Boolean)
    .map((part) => mark + part)
    .join(about().comma ?? ', ');
}

/** A number with at most this many digits after the point, or exactly as many. */
export function number(value: number, digits: number, exact = false): string {
  return new Intl.NumberFormat(locale(), {
    maximumFractionDigits: digits,
    minimumFractionDigits: exact ? digits : 0,
    useGrouping: false,
  }).format(value);
}
