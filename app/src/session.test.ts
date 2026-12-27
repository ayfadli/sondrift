import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Api, Draft, Exported, OnProgress, Opened, Place, Sound } from './api';
import { PREFERENCES, type Preferences } from './preferences';
import { canClean, isCurrent, isTried, Session } from './session';
import { DEFAULTS, readChoice, toSettings } from './settings';

const LOUDNESS = { integrated: -20, true_peak: -3 };
const sound = (wav: string, change: Partial<Sound> = {}): Sound => ({
  wav,
  delay: 0,
  duration: 60,
  loudness: LOUDNESS,
  peaks: [1],
  warnings: [],
  ...change,
});
const problem = (kind: string, message: string) => ({ kind, message, advice: null, detail: null });

interface Call {
  name: string;
  id: number;
  with: unknown[];
  finish: (value: unknown) => void;
  fail: (error: unknown) => void;
  onProgress?: OnProgress;
}

/** Stands in for the Rust side: calls stay open until the test ends them, and cancel works. */
function fake() {
  const calls: Call[] = [];
  const log: string[] = [];
  const disk = new Set(['/a.wav', '/b.wav', '/c.wav', '/a.mp4', '/notes.txt', '/new/a.wav', '/new/b.wav']);
  const stored: { draft: Draft | null; projects: Record<string, Draft['media']> } = {
    draft: null,
    projects: {},
  };
  const answers: { file: string | null; name: string | null; broken: boolean } = {
    file: null,
    name: null,
    broken: false,
  };
  const kept = new Map<string, Sound>();
  let ids = 100;
  const paths = new Map<number, string>();
  const slow = <T>(name: string, id: number, onProgress?: OnProgress, ...rest: unknown[]) => {
    log.push(`${name} ${paths.get(id)}`);
    return new Promise<T>((resolve, reject) => {
      const remove = () => calls.splice(calls.indexOf(call), 1);
      const call: Call = {
        name,
        id,
        with: rest,
        onProgress,
        finish: (value) => (remove(), resolve(value as T)),
        fail: (error) => (remove(), reject(error)),
      };
      calls.push(call);
    });
  };
  const track = (index: number) => ({
    index, codec: 'aac', sample_rate: 48000, channels: 1, title: null, language: null,
  });
  const recent = { projects: [], media: [] };
  const api: Api = {
    startup: async () => { throw new Error('not used'); },
    finishIntroduction: async () => undefined,
    launchFiles: async () => [],
    setPreferences: async (p) => {
      if (answers.broken) throw problem('full', 'The disk is full.');
      return p;
    },
    restart: async () => undefined,
    pickFiles: async () => ['/a.wav'],
    pickFile: async () => answers.file,
    pickFolder: async () => '/out',
    pickProject: async () => answers.file,
    pickProjectName: async () => answers.name,
    openProject: async (path) => {
      const media = stored.projects[path];
      if (!media) throw problem('unreadable', 'Damaged.');
      return { path, changed: false, media };
    },
    saveProject: async (path, media) => {
      if (answers.broken) throw problem('full', 'The disk is full.');
      stored.projects[path] = structuredClone(media);
      log.push(`save ${path}`);
    },
    saveDraft: async (draft) => {
      if (answers.broken) throw problem('full', 'The disk is full.');
      stored.draft = structuredClone(draft);
    },
    recent: async () => recent,
    clearRecent: async () => recent,
    check: async (all) => all.map((p) => disk.has(p)),
    open: async (path): Promise<Opened> => {
      if (path.endsWith('.txt')) throw problem('unreadable', 'Not audio.');
      if (!disk.has(path)) throw problem('missing', 'Gone.');
      const id = ++ids;
      paths.set(id, path);
      return {
        id,
        path,
        name: path.split('/').pop()!,
        size: 1,
        modified: 2,
        info: {
          container: 'mov,mp4', start_time: 0, duration: 60,
          video: path.endsWith('.mp4') ? { codec: 'h264', width: 1, height: 1 } : null,
          audio: [track(1), track(2)],
        },
      };
    },
    close: async (id) => void log.push(`close ${paths.get(id)}`),
    cancel: async (id) => {
      log.push(`cancel ${paths.get(id)}`);
      calls.find((c) => c.id === id)?.fail(problem('cancelled', 'Cancelled.'));
    },
    release: async (id) => void log.push(`release ${paths.get(id)}`),
    load: (id, _track, p) => slow<Sound>('load', id, p),
    recall: async (id, track, settings) =>
      kept.get(`${paths.get(id)} ${track} ${JSON.stringify(settings)}`) ?? null,
    clean: (id, _track, _settings, p) => slow<Sound>('clean', id, p),
    attempt: (id, settings, from, length, p) =>
      slow<Sound>('attempt', id, p, settings, from, length),
    spectrogram: async () => new ArrayBuffer(0),
    thumbnail: async () => new ArrayBuffer(0),
    playable: (id, p) => slow<string>('playable', id, p),
    export: (id, _video, place: Place, p) => slow<Exported | null>('export', id, p, place),
    storage: async () => { throw new Error('not used'); },
    clearResults: async () => { throw new Error('not used'); },
    history: async () => [],
    clearHistory: async () => undefined,
    about: async () => { throw new Error('not used'); },
    setWords: async () => undefined,
    setMenu: async () => undefined,
    reveal: async () => { throw problem('missing', 'Gone.'); },
    browse: async () => undefined,
    url: (path) => `asset:${path}`,
  };
  const running = (name: string) => {
    const call = calls.find((c) => c.name === name);
    if (!call) throw new Error(`${name} is not running, only ${calls.map((c) => c.name)}`);
    return call;
  };
  return { api, log, calls, running, disk, stored, answers, kept, paths };
}

const settle = () => new Promise((resolve) => setTimeout(resolve));
const system = { mac: true, cores: 8, most_jobs: 4, mp3: true };

describe('Session', () => {
  let rust: ReturnType<typeof fake>;
  let session: Session;
  let time = 0;
  const start = (change: Partial<Preferences> = {}) =>
    new Session(
      rust.api,
      { preferences: { ...PREFERENCES, ...change }, recent: { projects: [], media: [] }, system },
      () => time,
    );
  const doc = (name = 'a.wav') => {
    const found = session.get().docs.find((d) => d.name === name);
    if (!found) throw new Error(`${name} is not in the project`);
    return found;
  };
  const names = () => session.get().docs.map((d) => d.name);
  beforeEach(() => {
    rust = fake();
    session = start();
    time = 1_000_000;
  });

  async function ready(path = '/a.wav') {
    await session.open([path]);
    await settle();
    rust.running('load').finish(sound('original'));
    await settle();
  }

  async function cleaned(path = '/a.wav') {
    await ready(path);
    void session.clean(doc(path.slice(1)).id);
    await settle();
    rust.running('clean').finish(sound('cleaned'));
    await settle();
  }

  it('cleans, notices changed settings and knows when they are changed back', async () => {
    await ready();
    void session.clean(doc().id);
    await settle();
    rust.running('clean').onProgress?.({ stage: 'Enhancing', fraction: 0.4 });
    expect(doc().busy).toEqual({ task: 'clean', progress: { stage: 'Enhancing', fraction: 0.4 } });
    rust.running('clean').finish(sound('cleaned'));
    await settle();
    expect(doc().busy).toBeNull();
    expect(isCurrent(doc())).toBe(true);

    session.setChoice(doc().id, { target: -14 });
    expect(isCurrent(doc())).toBe(false);
    expect(canClean(doc())).toBe(true);
    session.setChoice(doc().id, { target: -16 });
    expect(isCurrent(doc())).toBe(true);
    session.setTrack(doc().id, 2);
    expect(isCurrent(doc())).toBe(false);
  });

  it('keeps the earlier result when a clean-up is cancelled', async () => {
    await cleaned();
    session.setChoice(doc().id, { noise: false });
    void session.clean(doc().id);
    await settle();
    session.cancel(doc().id);
    await settle();
    expect(doc().busy).toBeNull();
    expect(doc().failure).toBeNull();
    expect(doc().cleaned?.sound.wav).toBe('cleaned');
  });

  it('shows why a clean-up failed', async () => {
    await ready();
    void session.clean(doc().id);
    await settle();
    rust.running('clean').fail(problem('full', 'Disk full.'));
    await settle();
    expect(doc().failure?.message).toBe('Disk full.');
    session.setChoice(doc().id, { noise: false });
    expect(doc().failure).toBeNull();
  });

  it('only keeps the last of several quick track changes', async () => {
    await session.open(['/a.mp4']);
    await settle();
    const { id } = doc('a.mp4');
    session.setTrack(id, 2);
    session.setTrack(id, 1);
    session.setTrack(id, 2);
    await settle();
    expect(rust.calls.length).toBe(1);
    rust.running('load').finish(sound('second track'));
    await settle();
    expect(doc('a.mp4').track).toBe(2);
    expect(doc('a.mp4').original?.wav).toBe('second track');
    expect(doc('a.mp4').busy).toBeNull();
  });

  it('reads the original again if cleaning interrupted that', async () => {
    await session.open(['/a.wav']);
    await settle();
    void session.clean(doc().id);
    await settle();
    rust.running('clean').finish(sound('cleaned'));
    await settle();
    rust.running('load').finish(sound('original'));
    await settle();
    expect(doc().original?.wav).toBe('original');
    expect(isCurrent(doc())).toBe(true);
  });

  it('adds several files, skips what is there already and says what it refused', async () => {
    void session.open(['/b.wav', '/a.wav']);
    await session.open(['/a.wav', '/notes.txt', '/b.wav', '/a.wav']);
    const { notices, view, opening } = session.get();
    expect(names()).toEqual(['b.wav', 'a.wav']);
    expect(notices).toMatchObject([
      { text: '“notes.txt” was not added.', failure: { message: 'Not audio.' } },
    ]);
    expect([view, opening]).toEqual(['files', null]);
    session.dismiss();
    expect(session.get().notices).toEqual([]);
  });

  it('works through a batch one by one, past a failure', async () => {
    await session.open(['/a.wav', '/b.wav', '/c.wav']);
    await settle();
    const all = session.cleanAll();
    await settle();
    expect(doc('b.wav').queued).toBe(true);
    expect(session.get().batch).toEqual({ task: 'clean', total: 3, done: 0 });
    rust.running('clean').fail(problem('other', 'Broken.'));
    await settle();
    expect(rust.calls.map((c) => rust.paths.get(c.id))).toEqual(['/b.wav']);
    expect(session.get().batch?.done).toBe(1);
    rust.running('clean').finish(sound('b'));
    await settle();
    rust.running('clean').finish(sound('c'));
    await all;
    expect(session.get().batch).toBeNull();
    expect(names().map((n) => isCurrent(doc(n)))).toEqual([false, true, true]);

    const exporting = session.exportAll();
    await settle();
    for (const name of ['b', 'c']) {
      expect(rust.running('export').with).toEqual([{ folder: '/out' }]);
      rust.running('export').finish({ output: `/out/${name}.wav`, loudness: LOUDNESS, warnings: [] });
      await settle();
    }
    await exporting;
    expect(doc('c.wav').exported?.output).toBe('/out/c.wav');
    expect(doc('a.wav').exported).toBeNull();
  });

  it('works on as many files at once as the settings allow, and only on chosen ones', async () => {
    session = start({ processing: { ...PREFERENCES.processing, jobs: 2 } });
    await session.open(['/a.wav', '/b.wav', '/c.wav', '/a.mp4']);
    await settle();
    const ids = ['a.wav', 'b.wav', 'c.wav'].map((n) => doc(n).id);
    const all = session.cleanAll(ids);
    await settle();
    expect(rust.calls.length).toBe(2);
    rust.calls[1]!.finish(sound('b'));
    await settle();
    expect(rust.calls.map((c) => rust.paths.get(c.id))).toEqual(['/a.wav', '/c.wav']);
    for (const call of [...rust.calls]) call.finish(sound('x'));
    await all;
    expect(doc('a.mp4').cleaned).toBeNull();
  });

  it('stops a batch', async () => {
    await session.open(['/a.wav', '/b.wav']);
    await settle();
    const all = session.cleanAll();
    await settle();
    session.stopAll();
    await all;
    expect(rust.calls).toEqual([]);
    expect(session.get().docs.some((d) => d.busy || d.queued)).toBe(false);
  });

  it('survives removing a file that is being worked on, and brings it back', async () => {
    session = start({ general: { ...PREFERENCES.general, confirm_remove: false } });
    await ready();
    const { id } = doc();
    void session.clean(id);
    await settle();
    const call = rust.running('clean');
    await session.remove([id]);
    call.finish(sound('late'));
    await settle();
    expect(session.get()).toMatchObject({ docs: [], current: null, undo: 'Remove a.wav' });
    session.undo();
    await settle();
    expect(names()).toEqual(['a.wav']);
    expect(doc()).toMatchObject({ missing: false, cleaned: null, id });
    expect(doc().handle).not.toBeNull();
  });

  it('asks before removing, if the settings say so', async () => {
    await session.open(['/a.wav', '/b.wav']);
    void session.remove([doc().id]);
    expect(session.get().question?.title).toBe('Remove “a.wav” from the project?');
    session.reply('cancel');
    await settle();
    expect(names().length).toBe(2);
    void session.remove(session.get().docs.map((d) => d.id));
    session.reply('remove');
    await settle();
    expect(names()).toEqual([]);
  });

  it('makes one playable copy, however often the web view complains', async () => {
    await ready('/a.mp4');
    const { id } = doc('a.mp4');
    void session.makePlayable(id);
    void session.makePlayable(id);
    expect(rust.calls.length).toBe(1);
    rust.running('playable').finish('/copy.mp4');
    await settle();
    expect(doc('a.mp4').picture).toMatchObject({ copy: 'ready', url: 'asset:/copy.mp4' });
    void session.makePlayable(id);
    expect(rust.calls.length).toBe(0);
  });

  it('keeps what an export made when a later dialog is closed', async () => {
    await cleaned();
    void session.export(doc().id, true);
    await settle();
    expect(rust.running('export').with).toEqual(['ask']);
    rust.running('export').finish({ output: '/x.wav', loudness: LOUDNESS, warnings: [] });
    await settle();
    void session.export(doc().id, true);
    await settle();
    rust.running('export').finish(null);
    await settle();
    expect(doc().exported?.output).toBe('/x.wav');
  });

  it('exports without asking if the settings say so', async () => {
    session = start({ export: { ...PREFERENCES.export, ask: false } });
    await cleaned();
    void session.export(doc().id, true);
    await settle();
    expect(rust.running('export').with).toEqual(['usual']);
  });

  it('tries a section, and again after a change', async () => {
    await session.open(['/a.wav']);
    await settle();
    rust.running('load').finish(sound('original', { delay: 0.5 }));
    await settle();
    const { id } = doc();
    void session.attempt(id, 55);
    await settle();
    // The last twelve seconds, counted from the start of the audio.
    expect(rust.running('attempt').with.slice(1)).toEqual([48, 12]);
    rust.running('attempt').finish(sound('trial', { delay: 48, duration: 12 }));
    await settle();
    expect(isTried(doc())).toBe(true);
    expect(doc().trial?.sound.delay).toBe(48.5);

    session.setChoice(id, { even: 'firm' });
    expect(isTried(doc())).toBe(false);
    await vi.waitFor(() => rust.running('attempt'));
    expect(rust.running('attempt').with).toMatchObject([{ leveling: 'firm' }, 48, 12]);
    // Changed again before that was done.
    session.setChoice(id, { even: 'gentle' });
    await vi.waitFor(() => {
      expect(rust.running('attempt').with).toMatchObject([{ leveling: 'gentle' }, 48, 12]);
    });
    rust.running('attempt').finish(sound('trial 3', { delay: 48, duration: 12 }));
    await settle();
    expect(isTried(doc())).toBe(true);
    session.endTrial(id);
    expect(doc().trial).toBeNull();

    // The very first one is also made again if the settings change meanwhile.
    void session.attempt(id, 0);
    await settle();
    session.setChoice(id, { even: 'off' });
    await new Promise((resolve) => setTimeout(resolve, 400));
    rust.running('attempt').finish(sound('trial 4', { duration: 12 }));
    await settle();
    await vi.waitFor(() => rust.running('attempt'));
    expect(rust.running('attempt').with).toMatchObject([{ leveling: null }, 0, 12]);
  });

  it('brings back a kept result instead of cleaning again', async () => {
    const settings = JSON.stringify(toSettings({ ...DEFAULTS, target: -14 }));
    rust.kept.set(`/a.wav 1 ${settings}`, sound('kept'));
    await cleaned();
    session.setChoice(doc().id, { target: -14 });
    await vi.waitFor(() => expect(isCurrent(doc())).toBe(true));
    expect(doc().cleaned?.sound.wav).toBe('kept');
    expect(rust.log.filter((l) => l.startsWith('clean')).length).toBe(1);
  });

  describe('projects', () => {
    it('stores every change and comes back with it', async () => {
      await session.open(['/a.wav', '/b.wav']);
      session.setChoice(doc('b.wav').id, { target: -14, mono: true });
      await session.flush();
      expect(rust.stored.draft).toMatchObject({ path: null, changed: true });

      const draft = rust.stored.draft;
      session = start();
      await session.restore(draft);
      expect(names()).toEqual(['a.wav', 'b.wav']);
      expect(doc('b.wav').choice).toEqual({ ...DEFAULTS, target: -14, mono: true });
      expect(session.get().project).toEqual({ path: null, name: 'Untitled', changed: true });
      expect(session.get().undo).toBeNull();
    });

    it('stores a change by itself after a moment', async () => {
      await session.open(['/a.wav']);
      expect(rust.stored.draft).toBeNull();
      await vi.waitFor(() => expect(rust.stored.draft?.media.length).toBe(1));
    });

    it('asks what to do with the last project if it is set to start empty', async () => {
      const general = { ...PREFERENCES.general, startup: 'empty' as const };
      await session.open(['/a.wav']);
      await session.flush();
      const draft = rust.stored.draft!;
      session = start({ general });
      await session.restore({ ...draft, changed: false });
      expect(names()).toEqual([]);
      const restoring = session.restore(draft);
      session.reply('reopen');
      await restoring;
      expect(names()).toEqual(['a.wav']);
    });

    it('saves by itself once it has a name', async () => {
      await session.open(['/a.wav']);
      rust.answers.name = '/work/Talk.sondrift';
      expect(await session.save()).toBe(true);
      expect(session.get().project).toEqual({
        path: '/work/Talk.sondrift', name: 'Talk', changed: false,
      });
      session.setChoice(doc().id, { mono: true });
      expect(session.get().project.changed).toBe(true);
      await session.flush();
      expect(session.get().project.changed).toBe(false);
      expect(rust.stored.projects['/work/Talk.sondrift']?.[0]?.choice).toMatchObject({ mono: true });
      expect(rust.stored.draft).toMatchObject({ path: '/work/Talk.sondrift', changed: false });
    });

    it('waits for the user if saving by itself is off', async () => {
      session = start({ general: { ...PREFERENCES.general, autosave: false } });
      await session.open(['/a.wav']);
      rust.answers.name = '/work/Talk.sondrift';
      await session.save();
      session.setChoice(doc().id, { mono: true });
      await session.flush();
      expect(rust.stored.projects['/work/Talk.sondrift']?.[0]?.choice).toMatchObject({ mono: false });
      expect(rust.stored.draft?.changed).toBe(true);

      const creating = session.newProject();
      await settle();
      expect(session.get().question?.title).toBe('Save “Talk” first?');
      session.reply('cancel');
      await creating;
      expect(names()).toEqual(['a.wav']);
      const again = session.newProject();
      await settle();
      session.reply('save');
      await again;
      expect(names()).toEqual([]);
      expect(rust.stored.projects['/work/Talk.sondrift']?.[0]?.choice).toMatchObject({ mono: true });
    });

    it('opens a project that is dropped, and keeps the old one if that fails', async () => {
      await session.open(['/a.wav']);
      rust.answers.name = '/one.sondrift';
      await session.save();
      await session.open(['/broken.sondrift']);
      expect(session.get().notices).toMatchObject([{ text: '“broken” was not opened.' }]);
      expect(names()).toEqual(['a.wav']);
      await session.newProject();
      await session.open(['/b.wav']);
      const opening = session.open(['/one.sondrift']);
      await settle();
      expect(session.get().question?.title).toBe('Save “Untitled” first?');
      session.reply('discard');
      await opening;
      expect(names()).toEqual(['a.wav']);
      expect(rust.log).toContain('close /b.wav');
    });

    it('says once that storing does not work, and goes on', async () => {
      rust.answers.broken = true;
      await session.open(['/a.wav']);
      await session.flush();
      session.setChoice(doc().id, { mono: true });
      await session.flush();
      expect(session.get().notices).toMatchObject([
        { text: 'Your latest changes could not be saved.', failure: { message: 'The disk is full.' } },
      ]);
      rust.answers.broken = false;
      session.setChoice(doc().id, { mono: false });
      await session.flush();
      expect(rust.stored.draft?.media.length).toBe(1);
    });
  });

  it('undoes and redoes, with quick changes of one control as one step', async () => {
    await ready();
    const { id } = doc();
    for (const target of [-17, -18, -19]) {
      time += 200;
      session.setChoice(id, { target });
    }
    session.setChoice(id, { noise: false });
    session.undo();
    expect(doc().choice).toMatchObject({ target: -19, noise: true });
    session.undo();
    expect(doc().choice.target).toBe(-16);
    expect(session.get()).toMatchObject({ undo: 'Import a.wav', redo: 'Change the settings' });
    session.redo();
    session.redo();
    expect(doc().choice).toMatchObject({ target: -19, noise: false });
    expect(session.get().redo).toBeNull();
    expect(doc().original?.wav).toBe('original');
    session.undo();
    session.setChoice(id, { mono: true });
    expect(session.get().redo).toBeNull();
  });

  it('notices missing files and finds several of them in their new folder', async () => {
    await session.open(['/a.wav', '/b.wav', '/c.wav']);
    for (const path of ['/a.wav', '/b.wav', '/c.wav']) rust.disk.delete(path);
    await session.look();
    expect(session.get().docs.map((d) => d.missing)).toEqual([true, true, true]);
    expect(canClean(doc())).toBe(false);

    rust.answers.file = '/new/a.wav';
    session.setChoice(doc().id, { mono: true });
    await session.relink(doc().id);
    expect(session.get().docs.map((d) => [d.path, d.missing])).toEqual([
      ['/new/a.wav', false], ['/new/b.wav', false], ['/c.wav', true],
    ]);
    expect(doc().choice.mono).toBe(true);
    expect(session.get().undo).toBe('Find 2 files');

    rust.disk.add('/c.wav');
    await session.look();
    expect(doc('c.wav').missing).toBe(false);
  });

  it('opens a project whose files are gone', async () => {
    await session.open(['/a.wav', '/b.wav']);
    await session.flush();
    rust.disk.delete('/a.wav');
    session = start();
    await session.restore(rust.stored.draft);
    await settle();
    expect(session.get().docs.map((d) => [d.missing, d.handle !== null])).toEqual([
      [true, false], [false, true],
    ]);
    session.show('clean');
    expect(session.get().current).toBe(doc('b.wav').id);
  });

  it('says why a file cannot be shown', async () => {
    session.reveal('/x/gone.wav');
    await settle();
    expect(session.get().notices).toMatchObject([{ text: '“gone.wav” cannot be shown.' }]);
  });

  it('stores settings and takes back what could not be stored', async () => {
    session.setPreferences('audio', { bits: 16 });
    session.setPreferences('enhance', { ...DEFAULTS, target: -14 });
    await session.settled();
    expect(session.get().preferences.audio).toEqual({ ...PREFERENCES.audio, bits: 16 });
    await session.open(['/a.wav']);
    expect(doc().choice.target).toBe(-14);

    rust.answers.broken = true;
    session.setPreferences('audio', { bits: 24 });
    expect(session.get().preferences.audio.bits).toBe(24);
    await session.settled();
    expect(session.get().preferences.audio.bits).toBe(16);
    expect(session.get().notices).toMatchObject([{ text: 'This setting was not saved.' }]);
  });

  it('deletes the temporary audio of files that are not being worked on', async () => {
    await cleaned();
    await session.release();
    expect(doc()).toMatchObject({ original: null, cleaned: null });
    expect(rust.log).toContain('release /a.wav');
    session.show('clean');
    await settle();
    rust.running('load').finish(sound('again'));
    await settle();
    expect(doc().original?.wav).toBe('again');
  });
});

describe('settings', () => {
  it('become what the engine expects', () => {
    expect(toSettings(DEFAULTS)).toEqual({
      mono: false,
      noise_reduction: { max_reduction_db: null },
      high_pass: 80,
      clarity: null,
      leveling: null,
      loudness: { integrated: -16, true_peak: -1 },
      gain: null,
    });
    const other = { ...DEFAULTS, limit: 12, rumble: false, clarity: 3, even: 'firm' as const };
    expect(toSettings({ ...other, level: 'gain', gain: 6, mono: true })).toEqual({
      mono: true,
      noise_reduction: { max_reduction_db: 12 },
      high_pass: null,
      clarity: 3,
      leveling: 'firm',
      loudness: null,
      gain: { db: 6, true_peak: -1 },
    });
  });

  it('ignore damaged or impossible saved values', () => {
    for (const saved of [null, undefined, 3, 'x', []]) expect(readChoice(saved)).toEqual(DEFAULTS);
    expect(
      readChoice({ noise: 'yes', limit: 900, ceiling: -2, even: 'very', level: 'keep', cutoff: 120 }),
    ).toEqual({ ...DEFAULTS, ceiling: -2, level: 'keep', cutoff: 120 });
  });
});
