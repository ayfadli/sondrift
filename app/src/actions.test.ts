import { expect, it } from 'vitest';
import { ACTIONS, keysOf, menu, pressed, usedBy, withKeys, written } from './actions';
import { PREFERENCES } from './preferences';
import type { State } from './session';

const press = (key: string, code: string, held = '') => ({
  key,
  code,
  metaKey: held.includes('M'),
  ctrlKey: held.includes('C'),
  altKey: held.includes('A'),
  shiftKey: held.includes('S'),
});

it('has no two actions with the same keys', () => {
  const keys = ACTIONS.map((a) => a.keys).filter(Boolean);
  expect(new Set(keys).size).toBe(keys.length);
  for (const { id, keys: own } of ACTIONS) if (own) expect(usedBy(own, id, {})).toBeNull();
});

it('writes down what was pressed', () => {
  expect(pressed(press('s', 'KeyS', 'M'), true)).toBe('Mod+S');
  expect(pressed(press('S', 'KeyS', 'MS'), true)).toBe('Mod+Shift+S');
  expect(pressed(press('s', 'KeyS', 'C'), false)).toBe('Mod+S');
  expect(pressed(press('s', 'KeyS', 'C'), true)).toBe('Ctrl+S');
  expect(pressed(press('ß', 'KeyS', 'A'), true)).toBe('Alt+S');
  expect(pressed(press(' ', 'Space'), true)).toBe('Space');
  expect(pressed(press('?', 'Slash', 'S'), true)).toBe('?');
  expect(pressed(press('!', 'Digit1', 'MS'), true)).toBe('Mod+Shift+1');
  expect(pressed(press('ArrowLeft', 'ArrowLeft', 'S'), true)).toBe('Shift+ArrowLeft');
  // On a French keyboard the key beside Tab types an a.
  expect(pressed(press('a', 'KeyQ', 'M'), true)).toBe('Mod+A');
  expect(pressed(press('Meta', 'MetaLeft', 'M'), true)).toBeNull();
});

it('reads as on the system', () => {
  expect(written('Mod+Shift+S', true)).toBe('⇧⌘S');
  expect(written('Mod+Shift+S', false)).toBe('Ctrl+Shift+S');
  expect(written('Mod++', true)).toBe('⌘+');
  expect(written('ArrowLeft', false)).toBe('←');
});

it('finds conflicts and moves keys from one action to another', () => {
  expect(usedBy('Mod+S', 'import', {})).toEqual({ action: 'save' });
  expect(usedBy('Mod+Q', 'import', {})).toEqual({ system: 'Quit' });
  const own = withKeys('import', 'Mod+S', {});
  expect(own).toEqual({ import: 'Mod+S', save: '' });
  expect(keysOf('save', own)).toBe('');
  expect(usedBy('Mod+I', 'save', own)).toBeNull();
  // Back to the usual ones, nothing is left to store.
  expect(withKeys('save', 'Mod+S', withKeys('import', 'Mod+I', own))).toEqual({});
});

it('puts only keys with a modifier into the menu bar', () => {
  const state = {
    docs: [], current: null, view: 'files', undo: 'Import a.wav', redo: null, question: null,
    project: { path: null, name: 'Untitled', changed: true },
    preferences: { ...PREFERENCES, shortcuts: { save: 'Mod+Alt+S' } },
  } as unknown as State;
  const items = menu(state).flatMap((s) => s.groups.flat());
  // Whatever is missing there could not be given a shortcut with Cmd.
  expect(items.map((i) => i.action).sort()).toEqual(ACTIONS.map((a) => a.id).sort());
  const find = (action: string) => items.find((i) => i.action === action);
  expect(find('save')).toMatchObject({ keys: 'CmdOrCtrl+Alt+S', enabled: true });
  expect(find('undo')).toMatchObject({ label: 'Undo import a.wav', enabled: true });
  expect(find('play')).toMatchObject({ keys: null, enabled: false });
});
