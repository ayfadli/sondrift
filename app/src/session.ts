/**
 * The open project and everything that can be done with it. React only draws this state.
 *
 * All sections work on the same files. Each file does one thing at a time: a new task for a file
 * first stops the one that is running. Every change to the project is stored within a second.
 */

import {
  failure,
  type Api,
  type Draft,
  type Exported,
  type Failure,
  type Media,
  type MediaInfo,
  type Opened,
  type Place,
  type Progress,
  type Recent,
  type Sound,
  type Startup,
  type System,
} from './api';
import { fileName, folderOf, type Task } from './format';
import { plural, t } from './i18n';
import type { Preferences } from './preferences';
import { doesNothing, readChoice, sameResult, toSettings, type Choice } from './settings';

/** Seconds that are cleaned up to hear what the settings do. */
export const TRIAL = 12;
/** Time in ms after which a change is stored, and in which changes of one slider count as one. */
const STORE_AFTER = 400;
const SAME_CHANGE = 1000;
const TRY_AGAIN_AFTER = 350;
const PROJECT = '.sondrift';

/** What a project stores about a file. */
interface Entry extends Media {
  /** Only valid until the project is closed. */
  id: number;
  name: string;
}

/** A sound and what it was made with. */
export interface Result {
  sound: Sound;
  track: number;
  choice: Choice;
}

export interface Doc extends Entry {
  /** The number of the open file on the Rust side, or null until it is opened. */
  handle: number | null;
  /** The file is not where it was. */
  missing: boolean;
  original: Sound | null;
  cleaned: Result | null;
  /** A short section, made to hear what the settings do. */
  trial: Result | null;
  busy: { task: Task; progress: Progress | null } | null;
  /** Waiting for its turn in a batch. */
  queued: boolean;
  failure: Failure | null;
  exported: Exported | null;
  picture: Picture;
}

/** What the web view shows of a video. */
export interface Picture {
  /** Address of the file to play, or null while a playable copy is being made. */
  url: string | null;
  /** Time in that file at which the original starts. */
  start: number;
  copy: 'no' | 'making' | 'ready' | 'failed';
  progress: number | null;
}

export type View = 'files' | 'clean' | 'settings' | 'about';

export interface Notice {
  id: number;
  text: string;
  failure: Failure | null;
}

export interface Question {
  title: string;
  text: string;
  /** The first one is the usual answer. Escape always means "cancel". */
  answers: { value: string; label: string }[];
}

export interface Batch {
  task: 'clean' | 'export';
  total: number;
  done: number;
}

export interface State {
  docs: Doc[];
  current: number | null;
  view: View;
  project: { path: string | null; name: string; changed: boolean };
  /** Files being opened. */
  opening: { total: number; done: number } | null;
  batch: Batch | null;
  notices: Notice[];
  question: Question | null;
  /** What would be undone or done again. */
  undo: string | null;
  redo: string | null;
  recent: Recent;
  preferences: Preferences;
  system: System;
}

/** Whether a result was made with what the controls say now. */
const matches = (doc: Doc, result: Result | null) =>
  result !== null && result.track === doc.track && sameResult(result.choice, doc.choice);

export const isCurrent = (doc: Doc): boolean => matches(doc, doc.cleaned);
export const isTried = (doc: Doc): boolean => matches(doc, doc.trial);
export const canClean = (doc: Doc): boolean =>
  !doc.missing && !isCurrent(doc) && !doesNothing(doc.choice);
export const canExport = (doc: Doc): boolean => isCurrent(doc);

/** Closing the dialog exports nothing, and an earlier export stays known. */
const exportedAs = (exported: Exported | null): Partial<Doc> => (exported ? { exported } : {});

export function projectName(path: string | null): string {
  return path === null ? t('Untitled') : fileName(path).replace(/\.sondrift$/i, '');
}

interface Step {
  /** Made when it is shown, because the language may change. */
  label: () => string;
  /** The files as they were before. */
  entries: Entry[];
  /** Steps with the same key that follow each other quickly are one. */
  key: string | null;
  at: number;
}

export class Session {
  private state: State;
  private listeners = new Set<() => void>();
  /** The last task of each file, and a promise that settles when it has stopped. */
  private tasks = new Map<number, { stopped: Promise<unknown> }>();
  private connecting = new Map<number, Promise<number>>();
  private retries = new Map<number, ReturnType<typeof setTimeout>>();
  private past: Step[] = [];
  private future: Step[] = [];
  private ids = 0;
  /** Rises with every project that is opened. */
  private generation = 0;
  private importing: Promise<void> = Promise.resolve();
  private storing: ReturnType<typeof setTimeout> | null = null;
  private stored: Promise<void> = Promise.resolve();
  /** Whether the user was already told that storing does not work. */
  private warned = false;
  private wishes: Promise<unknown> = Promise.resolve();
  private answer: ((value: string) => void) | null = null;

  constructor(
    private api: Api,
    startup: Pick<Startup, 'preferences' | 'recent' | 'system'>,
    private now: () => number = Date.now,
  ) {
    this.state = {
      docs: [],
      current: null,
      view: 'files',
      project: { path: null, name: projectName(null), changed: false },
      opening: null,
      batch: null,
      notices: [],
      question: null,
      undo: null,
      redo: null,
      recent: startup.recent,
      preferences: startup.preferences,
      system: startup.system,
    };
  }

  get = (): State => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(change: Partial<State>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  private find(id: number | null): Doc | undefined {
    return this.state.docs.find((d) => d.id === id);
  }

  private patch(id: number, change: Partial<Doc>): void {
    this.set({ docs: this.state.docs.map((d) => (d.id === id ? { ...d, ...change } : d)) });
  }

  // Messages and questions

  tell(text: string, reason: unknown = null): void {
    const cause = reason === null ? null : failure(reason);
    if (cause?.kind === 'cancelled') return;
    const same = this.state.notices.some((n) => n.text === text);
    if (same) return;
    this.set({ notices: [...this.state.notices, { id: ++this.ids, text, failure: cause }] });
  }

  dismiss(id?: number): void {
    this.set({ notices: this.state.notices.filter((n) => id !== undefined && n.id !== id) });
  }

  ask(question: Question): Promise<string> {
    this.reply('cancel');
    this.set({ question });
    return new Promise((resolve) => {
      this.answer = resolve;
    });
  }

  reply(value: string): void {
    const { answer } = this;
    this.answer = null;
    if (this.state.question) this.set({ question: null });
    answer?.(value);
  }

  // Starting and storing

  /** Brings back the last project, or asks about it if the app is set to start empty. */
  async restore(draft: Draft | null): Promise<void> {
    if (!draft || (!draft.media.length && !draft.path)) return;
    if (this.state.preferences.general.startup === 'empty') {
      if (!draft.changed || !draft.media.length) return;
      const answer = await this.ask({
        title: t('Reopen your last project?'),
        text: t('“{name}” has changes that were not saved.', { name: projectName(draft.path) }),
        answers: [
          { value: 'reopen', label: t('Reopen') },
          { value: 'cancel', label: t('Start empty') },
        ],
      });
      if (answer !== 'reopen') return;
    }
    this.take(draft);
    await this.connectAll();
  }

  /** Replaces the project in the window. */
  private take(draft: Draft): void {
    for (const doc of this.state.docs) this.forget(doc);
    this.generation++;
    this.past = [];
    this.future = [];
    const { path, changed } = draft;
    const usual = this.defaults();
    const entries = draft.media.map((m) => ({
      ...m,
      id: ++this.ids,
      name: fileName(m.path),
      choice: readChoice(m.choice, usual),
    }));
    this.set({
      docs: entries.map((e) => this.fresh(e)),
      current: null,
      view: 'files',
      project: { path, name: projectName(path), changed },
      undo: null,
      redo: null,
    });
    void this.look();
  }

  private media(): Media[] {
    return this.state.docs.map(({ path, size, modified, added, info, track, choice }) => ({
      path,
      size,
      modified,
      added,
      info,
      track,
      choice,
    }));
  }

  /** To be called after every change of what a project stores. */
  private touched(changed = true): void {
    this.set({ project: { ...this.state.project, changed } });
    if (this.storing) clearTimeout(this.storing);
    this.storing = setTimeout(() => void this.flush(), STORE_AFTER);
  }

  /** Stores what has changed now instead of a moment later. */
  flush(): Promise<void> {
    if (this.storing) clearTimeout(this.storing);
    else return this.stored;
    this.storing = null;
    this.stored = this.stored.then(() => this.store());
    return this.stored;
  }

  private async store(): Promise<void> {
    try {
      const { project, preferences } = this.state;
      if (project.path && project.changed && preferences.general.autosave) {
        await this.write(project.path);
      }
      const { path, changed } = this.state.project;
      await this.api.saveDraft({ path, changed, media: this.media() });
      this.warned = false;
    } catch (error) {
      if (!this.warned) this.tell(t('Your latest changes could not be saved.'), error);
      this.warned = true;
    }
  }

  /** Writes the project file. Changes made meanwhile still count as unsaved. */
  private async write(path: string): Promise<void> {
    const media = this.media();
    await this.api.saveProject(path, media);
    const same = JSON.stringify(media) === JSON.stringify(this.media());
    if (same) this.set({ project: { path, name: projectName(path), changed: false } });
  }

  // Projects

  /** Returns false if the user wants to stay with the project. */
  private async leave(): Promise<boolean> {
    if (this.state.docs.some((d) => d.busy && d.busy.task !== 'load' && d.busy.task !== 'recall')) {
      const answer = await this.ask({
        title: t('Stop the work on your files?'),
        text: t('Files in this project are still being worked on. Nothing half finished is kept.'),
        answers: [
          { value: 'stop', label: t('Stop') },
          { value: 'cancel', label: t('Keep going') },
        ],
      });
      if (answer !== 'stop') return false;
      this.stopAll();
    }
    await this.flush();
    const { project, docs } = this.state;
    if (!project.changed || (!project.path && !docs.length)) return true;
    const answer = await this.ask({
      title: t('Save “{name}” first?', { name: project.name }),
      text: t('It has changes that would be lost. Your media files are not affected either way.'),
      answers: [
        { value: 'save', label: t('Save') },
        { value: 'discard', label: t('Don’t save') },
        { value: 'cancel', label: t('Cancel') },
      ],
    });
    return answer === 'discard' || (answer === 'save' && (await this.save()));
  }

  async newProject(): Promise<void> {
    if (!(await this.leave())) return;
    this.take({ path: null, changed: false, media: [] });
    this.touched(false);
  }

  async openProject(path?: string): Promise<void> {
    const chosen = path ?? (await this.api.pickProject());
    if (!chosen || !(await this.leave())) return;
    try {
      const draft = await this.api.openProject(chosen);
      this.take(draft);
      this.touched(false);
    } catch (error) {
      this.tell(t('“{name}” was not opened.', { name: projectName(chosen) }), error);
      void this.refreshRecent();
      return;
    }
    void this.refreshRecent();
    await this.connectAll();
  }

  /** Returns whether the project is saved now. */
  async save(): Promise<boolean> {
    const { path } = this.state.project;
    return path ? this.saveTo(path) : this.saveAs();
  }

  async saveAs(): Promise<boolean> {
    const { name } = this.state.project;
    const path = await this.api.pickProjectName(`${name}${PROJECT}`);
    return path !== null && this.saveTo(path);
  }

  private async saveTo(path: string): Promise<boolean> {
    await this.flush();
    try {
      await this.write(path);
    } catch (error) {
      this.tell(t('The project was not saved.'), error);
      return false;
    }
    this.touched(this.state.project.changed);
    void this.refreshRecent();
    return true;
  }

  private async refreshRecent(): Promise<void> {
    this.set({ recent: await this.api.recent() });
  }

  async clearRecent(): Promise<void> {
    this.set({ recent: await this.api.clearRecent() });
  }

  // Undo

  private entries(): Entry[] {
    return this.state.docs.map((doc) => {
      const { id, name, path, size, modified, added, info, track, choice } = doc;
      return { id, name, path, size, modified, added, info, track, choice };
    });
  }

  /** Runs a change that can be undone. */
  private change(label: () => string, key: string | null, work: () => void): void {
    const entries = this.entries();
    work();
    const [last, at] = [this.past.at(-1), this.now()];
    if (key && last?.key === key && at - last.at < SAME_CHANGE && !this.future.length) last.at = at;
    else this.past = [...this.past.slice(-99), { label, entries, key, at }];
    this.future = [];
    this.named();
    this.touched();
  }

  /** Names what can be undone and the project itself, also anew in another language. */
  named(): void {
    const [undo, redo] = [this.past.at(-1), this.future.at(-1)];
    const project = { ...this.state.project, name: projectName(this.state.project.path) };
    this.set({ undo: undo?.label() ?? null, redo: redo?.label() ?? null, project });
  }

  undo(): void {
    this.step(this.past, this.future);
  }

  redo(): void {
    this.step(this.future, this.past);
  }

  private step(from: Step[], to: Step[]): void {
    const step = from.pop();
    if (!step) return;
    to.push({ ...step, entries: this.entries(), key: null });
    const known = new Map(this.state.docs.map((d) => [d.id, d]));
    const docs = step.entries.map((entry) => {
      const doc = known.get(entry.id);
      if (!doc || doc.path !== entry.path) return this.fresh(entry);
      known.delete(entry.id);
      if (doc.track === entry.track) return { ...doc, ...entry };
      return { ...doc, ...entry, original: null, trial: null };
    });
    for (const gone of known.values()) this.forget(gone);
    const current = docs.some((d) => d.id === this.state.current) ? this.state.current : null;
    this.set({ docs, current });
    this.named();
    this.touched();
    if (this.state.view === 'clean') this.show('clean');
    void this.connectAll();
  }

  // Files

  private fresh(entry: Entry): Doc {
    return {
      ...entry,
      handle: null,
      missing: false,
      original: null,
      cleaned: null,
      trial: null,
      busy: null,
      queued: false,
      failure: null,
      exported: null,
      picture: { url: null, start: 0, copy: 'no', progress: null },
    };
  }

  /** What is known of a file once it is open. */
  private opened(file: Opened, track: number | null): Partial<Doc> {
    const { path, name, size, modified, info } = file;
    const [first] = info.audio;
    const known = info.audio.some((a) => a.index === track);
    return {
      handle: file.id,
      missing: false,
      failure: null,
      path,
      name,
      size,
      modified,
      info,
      track: known && track !== null ? track : (first?.index ?? 0),
      picture: { url: this.api.url(path), start: pictureStart(info), copy: 'no', progress: null },
    };
  }

  async pick(): Promise<void> {
    await this.open(await this.api.pickFiles());
  }

  /** Adds files to the project, or opens a project if one of them is one. */
  async open(paths: string[]): Promise<void> {
    const project = paths.find((p) => p.toLowerCase().endsWith(PROJECT));
    if (project) return this.openProject(project);
    if (!paths.length) return;
    // One after the other, so that a file that is dropped twice is only added once.
    const work = this.importing.then(() => this.add(paths));
    this.importing = work.catch(() => undefined);
    return work;
  }

  private async add(paths: string[]): Promise<void> {
    const { generation } = this;
    const added: Doc[] = [];
    const found: number[] = [];
    for (const [done, path] of paths.entries()) {
      this.set({ opening: { total: paths.length, done } });
      const known = () => [...this.state.docs, ...added];
      let already = known().find((d) => d.path === path);
      if (!already) {
        try {
          const file = await this.api.open(path, true);
          already = known().find((d) => d.path === file.path);
          if (already) void this.api.close(file.id);
          else {
            const { info, size, modified } = file;
            const entry: Entry = {
              id: ++this.ids,
              name: file.name,
              path: file.path,
              size,
              modified,
              added: Math.floor(this.now() / 1000),
              info,
              track: 0,
              choice: this.defaults(),
            };
            const doc = { ...this.fresh(entry), ...this.opened(file, null) };
            added.push(doc);
            found.push(doc.id);
          }
        } catch (error) {
          this.tell(t('“{name}” was not added.', { name: fileName(path) }), error);
        }
      }
      if (already) found.push(already.id);
    }
    this.set({ opening: null });
    if (generation !== this.generation) {
      // Another project was opened meanwhile.
      for (const { handle } of added) if (handle !== null) void this.api.close(handle);
      return;
    }
    if (added.length) {
      const [only] = added;
      const label = () =>
        added.length === 1 && only
          ? t('Import {name}', { name: only.name })
          : plural(added.length, 'Import {n} file', 'Import {n} files');
      this.change(label, null, () => this.set({ docs: [...this.state.docs, ...added] }));
      void this.refreshRecent();
    }
    const [only, ...others] = new Set(found);
    if (only !== undefined && !others.length) this.select(only);
    else if (only !== undefined) this.set({ view: 'files' });
    for (const doc of added) void this.recall(doc.id);
  }

  /** Opens a file of the project on the Rust side, if that was not done yet. */
  private connect(id: number): Promise<number> {
    const doc = this.find(id);
    if (doc?.handle != null) return Promise.resolve(doc.handle);
    const running = this.connecting.get(id);
    if (running) return running;
    const work = async () => {
      if (!doc) throw failure('the file was removed');
      try {
        const file = await this.api.open(doc.path, false);
        const now = this.find(id);
        if (now?.path !== doc.path) {
          void this.api.close(file.id);
          throw { kind: 'cancelled', message: '', advice: null, detail: null } satisfies Failure;
        }
        this.patch(id, this.opened(file, now.track));
        return file.id;
      } catch (error) {
        const reason = failure(error);
        if (reason.kind === 'missing') this.patch(id, { missing: true });
        else if (reason.kind !== 'cancelled') this.patch(id, { failure: reason });
        throw reason;
      } finally {
        this.connecting.delete(id);
      }
    };
    const promise = work();
    this.connecting.set(id, promise);
    return promise;
  }

  /** Opens all files of the project and brings back results that were kept, one by one. */
  private async connectAll(): Promise<void> {
    for (const { id, handle } of this.state.docs) {
      if (handle !== null || this.find(id)?.missing !== false) continue;
      // The file itself then says what is wrong with it.
      await this.connect(id).then(
        () => this.recall(id),
        () => undefined,
      );
    }
  }

  /** Finds out which files are there. Called whenever the window gets the focus. */
  async look(): Promise<void> {
    const { docs } = this.state;
    if (!docs.length) return;
    const there = await this.api.check(docs.map((d) => d.path));
    const back: number[] = [];
    docs.forEach((doc, i) => {
      const missing = there[i] === false;
      if (this.find(doc.id)?.path !== doc.path || doc.missing === missing) return;
      this.patch(doc.id, { missing });
      if (!missing) back.push(doc.id);
    });
    if (back.length) await this.connectAll();
  }

  /** Lets the user point to a missing file, and finds the other missing ones beside it. */
  async relink(id: number): Promise<void> {
    const doc = this.find(id);
    if (!doc) return;
    const path = await this.api.pickFile(doc.name, folderOf(doc.path));
    if (!path) return;
    const folder = path.slice(0, path.length - fileName(path).length);
    const others = this.state.docs.filter((d) => d.missing && d.id !== id);
    const places = others.map((d) => folder + fileName(d.path));
    const there = places.length ? await this.api.check(places) : [];
    const moves = [
      { doc, path },
      ...others.flatMap((other, i) => (there[i] ? [{ doc: other, path: places[i]! }] : [])),
    ];
    const found: { doc: Doc; file: Opened }[] = [];
    for (const move of moves) {
      if (this.state.docs.some((d) => d.path === move.path && d.id !== move.doc.id)) {
        this.tell(t('“{name}” is already in this project.', { name: fileName(move.path) }));
        continue;
      }
      try {
        found.push({ doc: move.doc, file: await this.api.open(move.path, true) });
      } catch (error) {
        const names = { found: fileName(move.path), missing: move.doc.name };
        this.tell(t('“{found}” cannot take the place of “{missing}”.', names), error);
      }
    }
    if (!found.length) return;
    const label = () =>
      found.length === 1
        ? t('Find {name}', { name: doc.name })
        : plural(found.length, 'Find {n} file', 'Find {n} files');
    this.change(label, null, () => {
      for (const { doc, file } of found) {
        this.forget(doc);
        this.patch(doc.id, { ...this.fresh(doc), ...this.opened(file, doc.track) });
      }
    });
    for (const { doc } of found) void this.recall(doc.id);
    if (this.state.view === 'clean') this.show('clean');
  }

  /** Stops working on a file and lets the Rust side delete its audio. */
  private forget(doc: Doc): void {
    this.tasks.delete(doc.id);
    clearTimeout(this.retries.get(doc.id));
    this.retries.delete(doc.id);
    const handle = this.find(doc.id)?.handle ?? doc.handle;
    if (handle !== null) void this.api.close(handle);
  }

  /** Takes files out of the project, after asking if the settings say so. */
  async remove(ids: number[]): Promise<void> {
    const docs = this.state.docs.filter((d) => ids.includes(d.id));
    const [first] = docs;
    if (!first) return;
    const { length } = docs;
    if (this.state.preferences.general.confirm_remove) {
      const answer = await this.ask({
        title:
          length === 1
            ? t('Remove “{name}” from the project?', { name: first.name })
            : plural(length, 'Remove {n} file from the project?', 'Remove {n} files from the project?'),
        text:
          length === 1
            ? t('The file itself stays on your disk.')
            : t('The files themselves stay on your disk.'),
        answers: [
          { value: 'remove', label: t('Remove') },
          { value: 'cancel', label: t('Cancel') },
        ],
      });
      if (answer !== 'remove') return;
    }
    const label = () =>
      length === 1
        ? t('Remove {name}', { name: first.name })
        : plural(length, 'Remove {n} file', 'Remove {n} files');
    this.change(label, null, () => {
      for (const doc of docs) this.forget(doc);
      const gone = new Set(docs.map((d) => d.id));
      const current = gone.has(this.state.current ?? -1) ? null : this.state.current;
      this.set({ docs: this.state.docs.filter((d) => !gone.has(d.id)), current });
    });
    if (this.state.view === 'clean') this.show('clean');
  }

  reveal(path: string): void {
    this.api.reveal(path).catch((error) => {
      this.tell(t('“{name}” cannot be shown.', { name: fileName(path) }), error);
      void this.look();
    });
  }

  browse(url: string): void {
    this.api.browse(url).catch((error) => this.tell(t('The page was not opened.'), error));
  }

  url(path: string): string {
    return this.api.url(path);
  }

  // Sections

  show(view: View): void {
    let { current } = this.state;
    if (view === 'clean' && !this.find(current)) {
      current = (this.state.docs.find((d) => !d.missing) ?? this.state.docs[0])?.id ?? null;
    }
    this.set({ view, current });
    if (view === 'clean' && current !== null) void this.load(current);
  }

  select(id: number): void {
    this.set({ current: id, view: 'clean' });
    void this.load(id);
  }

  // Work on one file

  /** Runs one task for a file after stopping the previous one, and stores what it made. */
  private run<T>(
    id: number,
    task: Task,
    work: (handle: number, onProgress: (p: Progress) => void) => Promise<T>,
    store: (result: T) => Partial<Doc>,
  ): Promise<void> {
    const previous = this.tasks.get(id);
    const isLatest = () => this.tasks.get(id) === entry && this.find(id) !== undefined;
    const start = async (): Promise<void> => {
      if (previous) {
        this.cancel(id);
        await previous.stopped;
      }
      if (!isLatest()) return;
      // Looking for a kept result takes a moment and is not worth showing.
      if (task !== 'recall') this.patch(id, { busy: { task, progress: null }, failure: null });
      let change: Partial<Doc> = {};
      try {
        const handle = await this.connect(id);
        if (!isLatest()) return;
        const result = await work(handle, (progress) => {
          if (isLatest() && this.find(id)?.busy) this.patch(id, { busy: { task, progress } });
        });
        change = store(result);
      } catch (error) {
        const reason = failure(error);
        // Without a kept result, everything goes on as if there had never been one.
        if (reason.kind !== 'cancelled' && task !== 'recall') change = { failure: reason };
        // It may also be the folder for an export that is missing.
        if (reason.kind === 'missing') void this.look();
      }
      if (isLatest()) {
        this.tasks.delete(id);
        this.patch(id, { ...change, busy: null });
      }
    };
    const entry: { stopped: Promise<unknown> } = { stopped: Promise.resolve() };
    this.tasks.set(id, entry);
    const running = start();
    entry.stopped = running;
    return running;
  }

  /** Decodes the chosen track, unless that is done or something else is using the file. */
  private async load(id: number): Promise<void> {
    const doc = this.find(id);
    if (!doc || doc.missing) return;
    if (!doc.original && !this.busyWith(id)) await this.read(id);
    await this.recall(id);
  }

  /** Whether a file has a task other than looking for a kept result. */
  private busyWith(id: number): boolean {
    return this.tasks.has(id) && this.find(id)?.busy != null;
  }

  private read(id: number): Promise<void> {
    const track = this.find(id)?.track ?? 0;
    return this.run(id, 'load', (h, p) => this.api.load(h, track, p), (original) => ({ original }));
  }

  /** Brings back a result that was made with these settings before, if it was kept. */
  private async recall(id: number): Promise<void> {
    const doc = this.find(id);
    if (!doc || !canClean(doc) || this.tasks.has(id)) return;
    const { track, choice } = doc;
    await this.run(
      id,
      'recall',
      (handle) => this.api.recall(handle, track, toSettings(choice)),
      (sound) => (sound ? { cleaned: { sound, track, choice }, trial: null } : {}),
    );
  }

  setTrack(id: number, track: number): void {
    if (this.find(id)?.track === track) return;
    this.change(() => t('Change the audio track'), null, () =>
      this.patch(id, { track, original: null, trial: null, exported: null }),
    );
    void this.read(id).then(() => this.recall(id));
  }

  setChoice(id: number, change: Partial<Choice>): void {
    const doc = this.find(id);
    if (!doc) return;
    const key = `${id}:${Object.keys(change).join()}`;
    this.change(() => t('Change the settings'), key, () =>
      this.patch(id, { choice: { ...doc.choice, ...change }, failure: null }),
    );
    this.retry(id);
  }

  /** Follows a change of the settings: with a kept result, or by trying the same section again. */
  private retry(id: number): void {
    clearTimeout(this.retries.get(id));
    const work = async () => {
      this.retries.delete(id);
      const busy = this.find(id)?.busy;
      if (busy && busy.task !== 'try') return;
      if (!busy) await this.recall(id);
      const doc = this.find(id);
      if (doc?.trial && !isTried(doc) && canClean(doc)) await this.attempt(id, doc.trial.sound.delay);
    };
    this.retries.set(id, setTimeout(() => void work(), TRY_AGAIN_AFTER));
  }

  /** Gives every file of the project the settings of this one. */
  useForAll(id: number): void {
    const doc = this.find(id);
    if (!doc) return;
    this.change(() => t('Use the settings for all files'), null, () =>
      this.set({ docs: this.state.docs.map((d) => ({ ...d, choice: doc.choice })) }),
    );
  }

  /** Cleans up a short section, to hear what the settings do before the whole file is done. */
  async attempt(id: number, from: number): Promise<void> {
    const doc = this.find(id);
    if (!doc?.original || doesNothing(doc.choice)) return;
    const { track, choice, original } = doc;
    const end = original.delay + original.duration;
    const start = Math.max(original.delay, Math.min(from, end - TRIAL));
    await this.run(
      id,
      'try',
      (h, p) => this.api.attempt(h, toSettings(choice), start - original.delay, TRIAL, p),
      // The section is cut from the decoded audio, which itself may start late.
      (sound) => ({
        trial: { sound: { ...sound, delay: sound.delay + original.delay }, track, choice },
      }),
    );
    // The settings were changed while the first section was being made.
    const made = this.find(id);
    if (made?.trial?.choice === choice && !isTried(made)) this.retry(id);
  }

  endTrial(id: number): void {
    if (this.find(id)?.busy?.task === 'try') this.cancel(id);
    this.patch(id, { trial: null });
  }

  async clean(id: number): Promise<void> {
    const doc = this.find(id);
    if (!doc || !canClean(doc)) return;
    const { track, choice } = doc;
    this.patch(id, { exported: null });
    await this.run(
      id,
      'clean',
      (h, p) => this.api.clean(h, track, toSettings(choice), p),
      (sound) => ({ cleaned: { sound, track, choice }, trial: null }),
    );
    // Stopping a file that was still being read must not leave it without its original.
    if (this.state.current === id && !this.find(id)?.original) void this.load(id);
  }

  async export(id: number, video: boolean, place?: Place): Promise<void> {
    const usual = this.state.preferences.export.ask ? 'ask' : 'usual';
    const where = place ?? usual;
    await this.run(id, 'export', (h, p) => this.api.export(h, video, where, p), exportedAs);
  }

  cancel(id: number): void {
    const handle = this.find(id)?.handle;
    if (handle != null) void this.api.cancel(handle);
  }

  // Work on several files

  cleanAll(ids?: number[]): Promise<void> {
    return this.each('clean', ids, canClean, (id) => this.clean(id));
  }

  async exportAll(ids?: number[]): Promise<void> {
    let place: Place = 'usual';
    if (this.state.preferences.export.ask) {
      const folder = await this.api.pickFolder(t('Export to a folder'));
      if (!folder) return;
      place = { folder };
    }
    await this.each('export', ids, canExport, (id) => this.export(id, true, place));
  }

  /** As many files at once as the settings say. */
  private async each(
    task: Batch['task'],
    ids: number[] | undefined,
    wanted: (doc: Doc) => boolean,
    work: (id: number) => Promise<void>,
  ): Promise<void> {
    if (this.state.batch) return;
    const queued = (doc: Doc) => (!ids || ids.includes(doc.id)) && !doc.busy && wanted(doc);
    const docs = this.state.docs.map((d) => ({ ...d, queued: queued(d) }));
    const total = docs.filter((d) => d.queued).length;
    if (!total) return;
    this.set({ batch: { task, total, done: 0 }, docs });
    const worker = async () => {
      for (;;) {
        const next = this.state.docs.find((d) => d.queued);
        if (!next) return;
        this.patch(next.id, { queued: false });
        await work(next.id);
        const { batch } = this.state;
        if (batch) this.set({ batch: { ...batch, done: batch.done + 1 } });
      }
    };
    const jobs = Math.min(total, this.state.preferences.processing.jobs);
    await Promise.all(Array.from({ length: jobs }, worker));
    this.set({ batch: null });
  }

  /** Stops all work, including a batch. */
  stopAll(): void {
    this.set({ docs: this.state.docs.map((d) => ({ ...d, queued: false })) });
    for (const doc of this.state.docs) if (doc.busy) this.cancel(doc.id);
  }

  /** Deletes the temporary audio of all files that are not being worked on. */
  async release(): Promise<void> {
    for (const { id, handle, busy } of this.state.docs) {
      if (handle === null || busy || this.tasks.has(id)) continue;
      this.patch(id, { original: null, cleaned: null, trial: null });
      await this.api.release(handle);
    }
  }

  /** Called when the web view cannot show the video. The copy only replaces the picture. */
  async makePlayable(id: number): Promise<void> {
    const doc = this.find(id);
    if (doc?.handle == null || doc.picture.copy !== 'no') return;
    const making: Picture = { url: null, start: 0, copy: 'making', progress: null };
    this.patch(id, { picture: making });
    try {
      const path = await this.api.playable(doc.handle, (p) =>
        this.patch(id, { picture: { ...making, progress: p.fraction } }),
      );
      this.patch(id, { picture: { url: this.api.url(path), start: 0, copy: 'ready', progress: null } });
    } catch {
      this.patch(id, { picture: { ...making, copy: 'failed' } });
    }
  }

  // Settings

  pickFolder(title: string): Promise<string | null> {
    return this.api.pickFolder(title);
  }

  /** The controls that new files start with. */
  defaults(): Choice {
    return readChoice(this.state.preferences.enhance);
  }

  setPreferences<K extends keyof Preferences>(section: K, change: Partial<Preferences[K]>): void {
    const { preferences } = this.state;
    const next = section === 'enhance' ? change : { ...(preferences[section] as object), ...change };
    this.replacePreferences({ ...preferences, [section]: next });
  }

  replacePreferences(preferences: Preferences): void {
    const before = this.state.preferences;
    this.set({ preferences });
    this.wishes = this.wishes.then(async () => {
      try {
        const saved = await this.api.setPreferences(preferences);
        // A later change is already on its way.
        if (this.state.preferences === preferences) this.set({ preferences: saved });
      } catch (error) {
        if (this.state.preferences === preferences) this.set({ preferences: before });
        this.tell(t('This setting was not saved.'), error);
      }
      void this.refreshRecent();
    });
  }

  /** Settles when all changed settings are stored. */
  settled(): Promise<unknown> {
    return this.wishes;
  }
}

/** In MP4 and MOV files the web view counts from the file's own zero. */
function pictureStart(info: MediaInfo): number {
  return info.container.includes('mov') ? Math.max(0, info.start_time) : 0;
}
