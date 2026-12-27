/** Everything that has a shortcut or a place in the menu bar, and which keys lead to it. */

import type { MenuSection } from './api';
import { later, locale, t } from './i18n';
import type { Player } from './player';
import { canClean, canExport, type Session, type State } from './session';
import { doesNothing } from './settings';

type Group = 'File' | 'Edit' | 'Sound' | 'Listen' | 'View';

interface Action {
  id: string;
  /** In English, to be translated where it is shown. */
  label: string;
  group: Group;
  /** For example "Mod+Shift+S". Mod is Cmd on a Mac and Ctrl elsewhere. */
  keys: string;
  /** Whether it can be done now. */
  can: (state: State) => boolean;
  run: (session: Session, player: Player) => void;
}

const selected = (state: State) =>
  state.view === 'clean' ? state.docs.find((d) => d.id === state.current) : undefined;
const listening = (state: State) => {
  const doc = selected(state);
  return Boolean(doc?.original || doc?.cleaned);
};
/** Does something with the file in Clean up. */
const withFile = (work: (session: Session, id: number, player: Player) => void) =>
  (session: Session, player: Player) => {
    const doc = selected(session.get());
    if (doc) work(session, doc.id, player);
  };
const step = (by: number) => (session: Session) => {
  const { docs, current } = session.get();
  const next = docs[docs.findIndex((d) => d.id === current) + by];
  if (next) session.select(next.id);
};
const canStep = (by: number) => (state: State) => {
  const at = state.docs.findIndex((d) => d.id === state.current);
  return state.view === 'clean' && at >= 0 && state.docs[at + by] !== undefined;
};
const always = () => true;

const list = [
  { id: 'new', label: later('New project'), group: 'File', keys: 'Mod+N', can: always, run: (s) => void s.newProject() },
  { id: 'open', label: later('Open project…'), group: 'File', keys: 'Mod+O', can: always, run: (s) => void s.openProject() },
  { id: 'save', label: later('Save project'), group: 'File', keys: 'Mod+S', can: (s) => s.project.changed, run: (s) => void s.save() },
  { id: 'save-as', label: later('Save project as…'), group: 'File', keys: 'Mod+Shift+S', can: always, run: (s) => void s.saveAs() },
  { id: 'import', label: later('Import files…'), group: 'File', keys: 'Mod+I', can: always, run: (s) => void s.pick() },
  {
    id: 'export', label: later('Export…'), group: 'File', keys: 'Mod+E',
    can: (s) => { const doc = selected(s); return doc !== undefined && !doc.busy && canExport(doc); },
    run: withFile((s, id) => void s.export(id, true)),
  },
  { id: 'undo', label: later('Undo'), group: 'Edit', keys: 'Mod+Z', can: (s) => s.undo !== null, run: (s) => s.undo() },
  { id: 'redo', label: later('Redo'), group: 'Edit', keys: 'Mod+Shift+Z', can: (s) => s.redo !== null, run: (s) => s.redo() },
  {
    id: 'try', label: later('Try a section'), group: 'Sound', keys: 'T',
    can: (s) => { const doc = selected(s); return Boolean(doc?.original) && !doc?.busy && !doesNothing(doc!.choice); },
    run: withFile((s, id, player) => void s.attempt(id, player.time)),
  },
  {
    id: 'clean', label: later('Clean up'), group: 'Sound', keys: 'Mod+Enter',
    can: (s) => { const doc = selected(s); return doc !== undefined && !doc.busy && canClean(doc); },
    run: withFile((s, id) => void s.clean(id)),
  },
  { id: 'play', label: later('Play or pause'), group: 'Listen', keys: 'Space', can: listening, run: (_, p) => p.toggle() },
  { id: 'compare', label: later('Switch between original and result'), group: 'Listen', keys: 'C', can: listening, run: (_, p) => p.listenTo(p.heard === 'original' ? 'result' : 'original') },
  { id: 'start', label: later('Back to the start'), group: 'Listen', keys: 'Home', can: listening, run: (_, p) => p.seek(0) },
  { id: 'back', label: later('Back 5 seconds'), group: 'Listen', keys: 'ArrowLeft', can: listening, run: (_, p) => p.seek(p.time - 5) },
  { id: 'forward', label: later('Forward 5 seconds'), group: 'Listen', keys: 'ArrowRight', can: listening, run: (_, p) => p.seek(p.time + 5) },
  { id: 'previous', label: later('Previous file'), group: 'Listen', keys: 'ArrowUp', can: canStep(-1), run: step(-1) },
  { id: 'next', label: later('Next file'), group: 'Listen', keys: 'ArrowDown', can: canStep(1), run: step(1) },
  { id: 'files', label: later('Files'), group: 'View', keys: 'Mod+1', can: always, run: (s) => s.show('files') },
  { id: 'clean-view', label: later('Clean up'), group: 'View', keys: 'Mod+2', can: always, run: (s) => s.show('clean') },
  { id: 'settings', label: later('Settings'), group: 'View', keys: 'Mod+,', can: always, run: (s) => s.show('settings') },
  { id: 'about', label: later('About Sondrift'), group: 'View', keys: '', can: always, run: (s) => s.show('about') },
] as const satisfies Action[];

export type ActionId = (typeof list)[number]['id'];
export const ACTIONS: readonly (Action & { id: ActionId })[] = list;

export type Shortcuts = Record<string, string>;

/** The keys of an action, or an empty text if it has none. */
export function keysOf(id: ActionId, own: Shortcuts): string {
  return own[id] ?? ACTIONS.find((a) => a.id === id)?.keys ?? '';
}

/** Keys that belong to the system or to text fields, on one system or the other. */
const TAKEN: Record<string, string> = {
  'Mod+Q': later('Quit'),
  'Mod+W': later('Close the window'),
  'Mod+H': later('Hide'),
  'Mod+M': later('Minimize'),
  'Mod+C': later('Copy'),
  'Mod+V': later('Paste'),
  'Mod+X': later('Cut'),
  'Mod+A': later('Select all'),
  Tab: later('moving between controls'),
  'Shift+Tab': later('moving between controls'),
  Enter: later('pressing the selected button'),
  Escape: later('closing dialogs'),
};

/** What already uses these keys: another action, the system, or nothing. */
export function usedBy(
  keys: string,
  id: ActionId,
  own: Shortcuts,
): { action: ActionId } | { system: string } | null {
  if (TAKEN[keys]) return { system: TAKEN[keys] };
  const other = ACTIONS.find((a) => a.id !== id && keysOf(a.id, own) === keys);
  return other ? { action: other.id } : null;
}

/** Gives an action new keys and takes them from whatever had them. Only differences are stored. */
export function withKeys(id: ActionId, keys: string, own: Shortcuts): Shortcuts {
  const next = { ...own };
  const put = (action: ActionId, value: string) => {
    if (ACTIONS.find((a) => a.id === action)?.keys === value) delete next[action];
    else next[action] = value;
  };
  if (keys) {
    for (const other of ACTIONS) {
      if (other.id !== id && keysOf(other.id, own) === keys) put(other.id, '');
    }
  }
  put(id, keys);
  return next;
}

type Press = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/** The keys of an event as they are written here, or null while only modifiers are held. */
export function pressed(event: Press, mac: boolean): string | null {
  if (['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Dead'].includes(event.key)) return null;
  const parts: string[] = [];
  if (mac ? event.metaKey : event.ctrlKey) parts.push('Mod');
  if (mac && event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  // Alt and Shift change the character, so letters and digits are taken from the key itself.
  const code = /^(?:Key([A-Z])|Digit(\d))$/.exec(event.code);
  const letter = event.key.length === 1 && /[a-z]/i.test(event.key) && !event.altKey;
  let key = event.key === ' ' ? 'Space' : event.key;
  if (letter) key = event.key.toUpperCase();
  else if (code && (event.altKey || event.shiftKey || !/\d/.test(event.key))) key = code[1] ?? code[2]!;
  // For other characters, Shift is already part of the character.
  if (event.shiftKey && (key.length > 1 || /[A-Z0-9]/.test(key))) parts.push('Shift');
  return [...parts, key].join('+');
}

const SIGNS: Record<string, string> = {
  Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Enter: '↩', Backspace: '⌫', Delete: '⌦',
};
const NAMES: Record<string, string> = {
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
};

/** As people are used to read them on their system. */
export function written(keys: string, mac: boolean): string {
  // The last part may itself be a plus sign.
  const parts = keys.split(/\+(?=.)/).map((part) => NAMES[part] ?? part);
  if (!mac) return parts.map((p) => (p === 'Mod' ? 'Ctrl' : p)).join('+');
  const order = ['Ctrl', 'Alt', 'Shift', 'Mod'];
  const held = parts.slice(0, -1).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return [...held, parts.at(-1)!].map((p) => SIGNS[p] ?? p).join('');
}

/** On a Mac the menu bar listens to these keys. All others would keep people from typing.
 * For this to work, every action has to be in the menu. */
const inMenu = (keys: string) => keys.startsWith('Mod+') && keys !== 'Mod++';

export function menu(state: State): MenuSection[] {
  const own = state.preferences.shortcuts;
  const item = (id: ActionId, name: string | null = null) => {
    const { label, can } = ACTIONS.find((a) => a.id === id)!;
    const keys = keysOf(id, own);
    return {
      action: id,
      label: name ?? t(label),
      keys: inMenu(keys) ? keys.replace('Mod', 'CmdOrCtrl') : null,
      enabled: can(state),
    };
  };
  // Only English fits the change into the sentence like this.
  const small = (what: string) =>
    locale().startsWith('en') ? `${what[0]!.toLowerCase()}${what.slice(1)}` : what;
  const undo = state.undo && t('Undo {change}', { change: small(state.undo) });
  const redo = state.redo && t('Redo {change}', { change: small(state.redo) });
  return [
    { id: 'app', title: 'Sondrift', groups: [[item('about')], [item('settings', t('Settings…'))]] },
    { id: 'file', title: t('File'), groups: [['new', 'open'], ['save', 'save-as'], ['import', 'export']].map((g) => g.map((id) => item(id as ActionId))) },
    { id: 'edit', title: t('Edit'), groups: [[item('undo', undo), item('redo', redo)]] },
    { id: 'sound', title: t('Sound'), groups: [[item('try'), item('clean')], [item('play'), item('compare')], [item('start'), item('back'), item('forward')], [item('previous'), item('next')]] },
    { id: 'view', title: t('View'), groups: [[item('files'), item('clean-view')]] },
  ];
}

/** Which action a key press leads to, if any. */
export function actionFor(event: KeyboardEvent, state: State): Action | null {
  const { mac } = state.system;
  const keys = pressed(event, mac);
  if (!keys || state.question || (mac && inMenu(keys))) return null;
  const on = event.target instanceof Element ? event.target : null;
  if (!keys.startsWith('Mod+')) {
    // These keys already mean something in the control that has the focus.
    if (on?.closest('input:not([type=range], [type=checkbox], [type=radio]), select, textarea, [role=menu]')) return null;
    if (keys === 'Space' && on?.closest('button, summary, input:not([type=range])')) return null;
    if (/^(Arrow|Home|End|Page)/.test(keys) && on?.closest('input:not(.position), [role=listbox]')) return null;
  }
  const action = ACTIONS.find((a) => keysOf(a.id, state.preferences.shortcuts) === keys);
  return action?.can(state) ? action : null;
}
