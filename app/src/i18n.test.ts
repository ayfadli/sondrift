import plist from '../src-tauri/Info.plist?raw';
import { afterEach, describe, expect, it } from 'vitest';
import { bytes, clock, length, level, trackDetails, when } from './format';
import { join, LANGUAGES, ofSystem, plural, t, use, type Language, type Texts } from './i18n';
import { NATIVE, said, SAID } from './messages';

const locales = import.meta.glob<Texts>('./locales/*.json', { import: 'default', eager: true });
const read = (files: Record<string, unknown>) => files as Record<string, string>;
const page = read(
  import.meta.glob(['./**/*.ts', './**/*.tsx', '!./**/*.test.ts', '!./i18n.ts'], {
    query: '?raw', import: 'default', eager: true,
  }),
);
const rust = read(
  import.meta.glob(['../src-tauri/src/*.rs', '../../crates/core/src/*.rs'], {
    query: '?raw', import: 'default', eager: true,
  }),
);
const others = (Object.keys(LANGUAGES) as Language[]).filter((code) => code !== 'en');
const textsOf = (code: Language): Texts => locales[`./locales/${code}.json`] ?? {};

/** Every text that the code passes to `t`, `later` or `plural`, and whether it has a plural. */
function wanted(): Map<string, boolean> {
  const found = new Map<string, boolean>();
  const text = String.raw`('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")`;
  const plain = (literal: string) => literal.slice(1, -1).replace(/\\(.)/g, '$1');
  for (const source of Object.values(page)) {
    for (const [, one] of source.matchAll(new RegExp(String.raw`\b(?:t|later)\(\s*${text}`, 'g'))) {
      found.set(plain(one!), false);
    }
    const counted = new RegExp(String.raw`\bplural\([^'"]*?${text},\s*${text}`, 'g');
    for (const [, , other] of source.matchAll(counted)) found.set(plain(other!), true);
  }
  return found;
}
const keys = wanted();
const places = (text: string) => [...new Set(text.match(/\{\w+\}/g) ?? [])].sort();

afterEach(() => use('en', {}));

describe.each(others)('the texts in %s', (code) => {
  const texts = textsOf(code);

  it('are all there, and no others', () => {
    expect(Object.keys(texts).filter((key) => !keys.has(key))).toEqual([]);
    expect([...keys.keys()].filter((key) => !texts[key])).toEqual([]);
  });

  it('have a form for every number and the same places for values', () => {
    const rules = new Intl.PluralRules(LANGUAGES[code].locale);
    const forms = new Set(Array.from({ length: 200 }, (_, n) => rules.select(n)));
    const wrong: string[] = [];
    for (const [key, counted] of keys) {
      const text = texts[key];
      if (counted !== (typeof text === 'object')) wrong.push(`plural: ${key}`);
      else if (typeof text === 'object') {
        for (const form of ['other', ...forms] as const) {
          const own = text[form as Intl.LDMLPluralRule];
          if (!own) wrong.push(`${form}: ${key}`);
          // "One file" can do without the number, but only if the form stands for a single number.
          else if (['zero', 'one', 'two'].includes(form) && code !== 'ru') {
            if (places(own).some((p) => !places(key).includes(p))) wrong.push(`${form}: ${key}`);
          } else if (places(own).join() !== places(key).join()) wrong.push(`${form}: ${key}`);
        }
      } else if (places(text ?? '').join() !== places(key).join()) wrong.push(key);
    }
    expect(wrong).toEqual([]);
  });
});

it('has the languages that the Rust side accepts', () => {
  const [, known] = /choices!\(Language \{([^}]*)\}/.exec(rust['../src-tauri/src/preferences.rs']!)!;
  const codes = known!.toLowerCase().match(/\w+/g)!;
  expect(codes.sort()).toEqual(['system', ...Object.keys(LANGUAGES)].sort());
});

it('names the same languages to macOS', () => {
  const [list] = /<array>[^]*<\/array>/.exec(plist)!;
  const codes = [...list.matchAll(/<string>([\w-]+)<\/string>/g)].map((m) => m[1]!);
  expect(codes.map((code) => code.split('-')[0]).sort()).toEqual(Object.keys(LANGUAGES).sort());
});

it('knows what the Rust side says', () => {
  const all = Object.values(rust).join('\n');
  const asked = [...all.matchAll(/\bsay\(\s*&?\w+,\s*"([^"]+)",?\s*\)/g)].map((m) => m[1]!);
  expect([...new Set(asked)].sort()).toEqual([...NATIVE].sort());

  const [failures] = rust['../src-tauri/src/failure.rs']!.split('#[cfg(test)]');
  const written = failures!.matchAll(/"((?:\{tool\}|[A-Z][a-z]+) [^"]+\.)"/g);
  expect([...written].map((m) => m[1]!).filter((text) => !SAID.includes(text))).toEqual([]);

  // Each of them is still written there, apart from the first letter and the last point.
  const low = all.toLowerCase();
  const gone = SAID.filter((text) => !text.startsWith('The result is')).filter((text) =>
    text.toLowerCase().replace(/^invalid setting: /, '').replace(/\.$/, '').split(/\{\w+\}/)
      .some((part) => !low.includes(part.trim())),
  );
  expect(gone).toEqual([]);
  expect(all).toContain('"{:.1} LU {side} than the target"');
  expect(all).toContain('": going further would need heavier limiting"');
});

it('translates messages with values in them', () => {
  use('es', {
    'The folder {folder} cannot be found.': 'No se encuentra la carpeta {folder}.',
    'The disk is full.': 'El disco está lleno.',
    'The result is {n} LU quieter than the target.': 'A {n} LU',
    'The result is {n} LU quieter than the target: going further would need heavier limiting.': 'B {n} LU',
  });
  expect(said('The folder /a (b)/c. d cannot be found.')).toBe('No se encuentra la carpeta /a (b)/c. d.');
  expect(said('The disk is full.')).toBe('El disco está lleno.');
  expect(said('The result is 1.2 LU quieter than the target.')).toBe('A 1.2 LU');
  expect(
    said('The result is 1.2 LU quieter than the target: going further would need heavier limiting.'),
  ).toBe('B 1.2 LU');
  expect(said('Something nobody expected.')).toBe('Something nobody expected.');
});

it('chooses the language of the system, or English', () => {
  expect(ofSystem(['pt-PT', 'en'])).toBe('pt');
  expect(ofSystem(['nl-NL', 'zh-Hans-CN', 'en'])).toBe('zh');
  expect(ofSystem(['nl', 'tlh'])).toBe('en');
});

it('uses the plural of the language', () => {
  const files = (n: number) => plural(n, '{n} file', '{n} files');
  expect([1, 2].map(files)).toEqual(['1 file', '2 files']);
  use('ru', textsOf('ru'));
  expect(new Set([1, 2, 5, 21].map((n) => files(n).replace(/\d+\s*/, ''))).size).toBe(3);
  use('ja', {});
  // A text that is missing stays English instead of being empty.
  expect([files(1), t('Import files…')]).toEqual(['1 file', 'Import files…']);
});

it('writes numbers, lists and dates as the language does', () => {
  use('de', textsOf('de'));
  expect(level(-16.04, 'LUFS')).toBe('−16,0 LUFS');
  expect(bytes(1_249_000)).toBe('1,2 MB');
  expect(length(200)).toContain('20');
  const now = new Date(2026, 11, 27);
  expect(when(new Date(2025, 4, 3).getTime() / 1000, now)).toBe('3. Mai 2025');
  use('ar', textsOf('ar'));
  // Without the marks, this would be shown with the number on the wrong side of WAV.
  expect([join('WAV', '', '24 بت'), join('', null)]).toEqual(['\u200fWAV، \u200f24 بت', '']);
  // Without this, the sign and the unit would change sides.
  expect(level(-16.04, 'LUFS')).toBe('\u2068−16.0 LUFS\u2069');
  expect(when(new Date(2025, 4, 3).getTime() / 1000, now)).toMatch(/3.*2025/);
  expect(trackDetails({ index: 0, codec: '', sample_rate: 44_100, channels: 1, title: null, language: null }))
    .toContain('44.1 kHz');
  expect(clock(75.3)).toBe('1:15.3');
});
