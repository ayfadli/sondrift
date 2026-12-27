import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Picker,
  PickerSetting,
  Setting,
  SwitchSetting,
  type Option,
} from '../components/Controls';
import { EnhanceControls } from '../clean/EnhanceControls';
import { PREFERENCES, type Preferences } from '../preferences';
import type { Session, State } from '../session';
import { DEFAULTS, sameResult } from '../settings';
import { History } from './History';
import { Shortcuts } from './Shortcuts';
import { StorageSettings } from './StorageSettings';

declare const __VERSION__: string;

export interface Props {
  session: Session;
  state: State;
  onReplay: () => void;
}

const SECTIONS = [
  ['general', 'General', General],
  ['appearance', 'Appearance', Appearance],
  ['enhance', 'New files', NewFiles],
  ['audio', 'Audio', Audio],
  ['video', 'Video', Video],
  ['processing', 'Processing', Processing],
  ['export', 'Export', Export],
  ['storage', 'Storage', StorageSettings],
  ['shortcuts', 'Shortcuts', Shortcuts],
  ['updates', 'Updates', Updates],
  ['privacy', 'Privacy', Privacy],
] as const;

/** Stays where it was while another part of the app is shown. */
let last: string = 'general';

export function SettingsView(props: Props) {
  const [section, setSection] = useState(last);
  const column = useRef<HTMLDivElement>(null);
  const [, name, Section] = SECTIONS.find(([id]) => id === section) ?? SECTIONS[0];
  const go = (id: string) => {
    last = id;
    setSection(id);
    column.current?.scrollTo(0, 0);
  };
  return (
    <div className="settings">
      <nav aria-label="Settings">
        <h1>Settings</h1>
        {SECTIONS.map(([id, label]) => (
          <button key={id} aria-current={id === section ? 'true' : undefined} onClick={() => go(id)}>
            {label}
          </button>
        ))}
      </nav>
      <div ref={column} className="column">
        <h2>{name}</h2>
        <Section {...props} />
      </div>
    </div>
  );
}

/** A folder that can be chosen, or left to the app. */
function FolderSetting(props: {
  name: string;
  children: ReactNode;
  folder: string | null;
  /** What happens without one. */
  usual: string;
  session: Session;
  onChange: (folder: string | null) => void;
}) {
  const { name, folder, onChange, session } = props;
  return (
    <Setting
      name={name}
      control={({ labelledBy }) => (
        <div className="folder">
          <p title={folder ?? undefined}>{folder ?? props.usual}</p>
          {folder !== null && (
            <button className="link" onClick={() => onChange(null)}>
              Use the usual one
            </button>
          )}
          <button
            className="quiet"
            aria-describedby={labelledBy}
            onClick={async () => {
              const chosen = await session.pickFolder(name);
              if (chosen) onChange(chosen);
            }}
          >
            Choose…
          </button>
        </div>
      )}
    >
      {props.children}
    </Setting>
  );
}

const RECENT: readonly Option<string>[] = [
  ['0', 'None'],
  ['5', '5'],
  ['10', '10'],
  ['20', '20'],
  ['30', '30'],
];

function General({ session, state, onReplay }: Props) {
  const { general } = state.preferences;
  const set = (change: Partial<Preferences['general']>) => session.setPreferences('general', change);
  const reset = async () => {
    const answer = await session.ask({
      title: 'Put all settings back?',
      text: 'Every setting and shortcut gets its original value. Your project and your media stay as they are.',
      answers: [
        { value: 'reset', label: 'Put back' },
        { value: 'cancel', label: 'Cancel' },
      ],
    });
    if (answer === 'reset') session.replacePreferences(PREFERENCES);
  };
  return (
    <>
      <PickerSetting
        name="When Sondrift starts"
        value={general.startup}
        options={[
          ['last', 'Open the last project'],
          ['empty', 'Start with an empty project'],
        ]}
        onChange={(startup) => set({ startup })}
      >
        Work that was never saved is offered again either way.
      </PickerSetting>
      <SwitchSetting
        name="Save projects by themselves"
        checked={general.autosave}
        onChange={(autosave) => set({ autosave })}
      >
        Once a project has a file, every change is written to it within a second. When this is off, use
        Save.
      </SwitchSetting>
      <FolderSetting
        name="Folder for projects"
        folder={general.project_folder}
        usual="Documents"
        session={session}
        onChange={(project_folder) => set({ project_folder })}
      >
        Where the dialogs for opening and saving projects start.
      </FolderSetting>
      <SwitchSetting
        name="Ask before removing files"
        checked={general.confirm_remove}
        onChange={(confirm_remove) => set({ confirm_remove })}
      >
        Removing takes a file out of the project. It is never deleted from your disk.
      </SwitchSetting>
      <Setting
        name="Recent projects and media"
        control={(ids) => (
          <div className="folder">
            {state.recent.projects.length + state.recent.media.length > 0 && (
              <button className="link" onClick={() => void session.clearRecent()}>
                Clear
              </button>
            )}
            <Picker
              {...ids}
              value={String(general.recent)}
              options={RECENT}
              onChange={(value) => set({ recent: Number(value) })}
            />
          </div>
        )}
      >
        How many of each are listed. A smaller number drops the oldest ones.
      </Setting>
      <Setting
        name="Introduction"
        control={() => (
          <button className="quiet" onClick={onReplay}>
            Show it again
          </button>
        )}
      >
        The three screens from the first launch.
      </Setting>
      <Setting
        name="All settings"
        control={() => (
          <button className="quiet" onClick={() => void reset()}>
            Put back…
          </button>
        )}
      >
        Gives every setting its original value.
      </Setting>
    </>
  );
}

function Appearance({ session, state }: Props) {
  const { appearance } = state.preferences;
  const set = (change: Partial<Preferences['appearance']>) =>
    session.setPreferences('appearance', change);
  return (
    <>
      <PickerSetting
        name="Colors"
        value={appearance.theme}
        options={[
          ['dark', 'Dark'],
          ['light', 'Light'],
          ['system', 'Same as the system'],
        ]}
        onChange={(theme) => set({ theme })}
      >
        Pictures and spectrograms look the same in both.
      </PickerSetting>
      <PickerSetting
        name="Size of the interface"
        value={String(appearance.scale)}
        options={['80', '90', '100', '110', '125', '150'].map((v) => [v, `${v}%`] as const)}
        onChange={(value) => set({ scale: Number(value) })}
      >
        Text, buttons and spacing grow and shrink together.
      </PickerSetting>
      <SwitchSetting
        name="Less motion"
        checked={appearance.motion === 'reduced'}
        onChange={(on) => set({ motion: on ? 'reduced' : 'system' })}
      >
        Leaves out transitions and the animated introduction. When this is off, the setting of the
        system counts.
      </SwitchSetting>
      <SwitchSetting
        name="Pictures in the timeline"
        checked={appearance.film}
        onChange={(film) => set({ film })}
      >
        Shows a strip of pictures above the sound of a video. Without it, videos open a little faster.
      </SwitchSetting>
      <PickerSetting
        name="Height of the sound wave"
        value={appearance.wave}
        options={[
          ['small', 'Small'],
          ['medium', 'Medium'],
          ['large', 'Large'],
        ]}
        onChange={(wave) => set({ wave })}
      >
        In the timeline under a recording.
      </PickerSetting>
    </>
  );
}

function NewFiles({ session }: Props) {
  const choice = session.defaults();
  return (
    <>
      <p className="lead">
        Files get these settings when you import them. Files that are already in a project keep their
        own. −16 LUFS is usual for podcasts, −14 for music and video platforms, −23 for European
        television.
      </p>
      <div className="enhance">
        <EnhanceControls
          key={String(sameResult(choice, DEFAULTS))}
          choice={choice}
          channels
          onChange={(change) => session.setPreferences('enhance', { ...choice, ...change })}
        />
      </div>
      {!sameResult(choice, DEFAULTS) && (
        <button className="link" onClick={() => session.setPreferences('enhance', { ...DEFAULTS })}>
          Back to the original values
        </button>
      )}
    </>
  );
}

function Audio({ session, state }: Props) {
  const { audio } = state.preferences;
  const set = (change: Partial<Preferences['audio']>) => session.setPreferences('audio', change);
  const exact = audio.format === 'wav' || audio.format === 'flac';
  const formats: Option<Preferences['audio']['format']>[] = [
    ['wav', 'WAV'],
    ['flac', 'FLAC'],
    ['m4a', 'M4A (AAC)'],
  ];
  // Not every FFmpeg can write it.
  if (state.system.mp3 || audio.format === 'mp3') formats.push(['mp3', 'MP3']);
  return (
    <>
      <PickerSetting
        name="Format of audio files"
        value={audio.format}
        options={formats}
        onChange={(format) => set({ format })}
      >
        {
          {
            wav: 'Exact and readable everywhere. About 1 GB for an hour of stereo at 24 bit.',
            flac: 'As exact as WAV at about half the size. Some older programs cannot open it.',
            m4a: 'Small, with losses that are hardly heard. Made for Apple devices and the web.',
            mp3: 'Small, with losses that are hardly heard. Plays on every device.',
          }[audio.format]
        }
      </PickerSetting>
      {exact ? (
        <PickerSetting
          name="Bit depth"
          value={String(audio.bits)}
          options={[
            ['24', '24 bit'],
            ['16', '16 bit'],
          ]}
          onChange={(value) => set({ bits: Number(value) })}
        >
          24 bit leaves room for further editing. 16 bit is a third smaller and enough for listening.
        </PickerSetting>
      ) : null}
      <PickerSetting
        name="Quality of compressed sound"
        value={String(audio.kbps)}
        options={[
          ['160', '320 kbit/s in stereo'],
          ['128', '256 kbit/s in stereo'],
          ['96', '192 kbit/s in stereo'],
        ]}
        onChange={(value) => set({ kbps: Number(value) })}
      >
        For M4A, MP3 and the AAC sound of videos. Mono files need half of it.
      </PickerSetting>
      <PickerSetting
        name="Sample rate"
        value={String(audio.sample_rate ?? 'same')}
        options={[
          ['same', 'As in the recording'],
          ['44100', '44.1 kHz'],
          ['48000', '48 kHz'],
        ]}
        onChange={(value) => set({ sample_rate: value === 'same' ? null : Number(value) })}
      >
        Change it only if somebody asks for a certain one. It does not make a recording better. Videos
        always keep theirs.
      </PickerSetting>
      <p className="note">
        Loudness, peaks and mono are chosen for each file. What new files start with is under New files.
      </p>
    </>
  );
}

function Video({ session, state }: Props) {
  const { video } = state.preferences;
  const set = (change: Partial<Preferences['video']>) => session.setPreferences('video', change);
  return (
    <>
      <p className="lead">
        Sondrift copies the picture bit by bit into the new file. Its quality, size and frame rate stay
        exactly as they are, and so do all other audio tracks and subtitles that the format can hold.
      </p>
      <PickerSetting
        name="Format of videos"
        value={video.format}
        options={[
          ['same', 'As the original'],
          ['mp4', 'MP4'],
          ['mov', 'MOV'],
          ['mkv', 'MKV'],
        ]}
        onChange={(format) => set({ format })}
      >
        {
          {
            same: 'MP4, MOV and MKV stay what they are. All others become MKV.',
            mp4: 'Plays almost everywhere, but cannot hold every kind of picture.',
            mov: 'Made for Final Cut and other Apple programs. Cannot hold every kind of picture.',
            mkv: 'Holds almost everything. Not every program can open it.',
          }[video.format]
        }
      </PickerSetting>
      <PickerSetting
        name="Sound of videos"
        value={video.sound}
        options={[
          ['aac', 'AAC'],
          ['lossless', 'Lossless'],
        ]}
        onChange={(sound) => set({ sound })}
      >
        {video.sound === 'aac'
          ? 'Small and understood everywhere. Its quality is set under Audio.'
          : 'Apple Lossless in MP4 and MOV, FLAC in MKV. For further editing: several times larger, and some players stay silent.'}
      </PickerSetting>
      <PickerSetting
        name="Preview of converted videos"
        value={String(video.preview)}
        options={[
          ['480', '480 lines'],
          ['720', '720 lines'],
          ['1080', '1080 lines'],
        ]}
        onChange={(value) => set({ preview: Number(value) })}
      >
        Some formats cannot be played directly, so Sondrift makes a temporary copy to look at. More
        lines are sharper and take longer. Exports are not affected.
      </PickerSetting>
    </>
  );
}

function Processing({ session, state }: Props) {
  const { processing } = state.preferences;
  const { cores, most_jobs } = state.system;
  const set = (change: Partial<Preferences['processing']>) =>
    session.setPreferences('processing', change);
  return (
    <>
      <PickerSetting
        name="Processor cores"
        value={processing.cores}
        options={[
          ['all', `All ${cores}`],
          ['half', `Half of them, ${Math.max(1, Math.floor(cores / 2))}`],
          ['one', 'One'],
        ]}
        onChange={(value) => set({ cores: value })}
      >
        Removing noise is the slow part. Fewer cores take longer and leave more for other programs. The
        graphics card is not used.
      </PickerSetting>
      <PickerSetting
        name="Files at the same time"
        value={String(processing.jobs)}
        options={Array.from({ length: most_jobs }, (_, i) => [String(i + 1), String(i + 1)] as const)}
        onChange={(value) => set({ jobs: Number(value) })}
      >
        When you clean up or export several files. More is quicker for many short files, and needs more
        memory and disk space.
      </PickerSetting>
      <SwitchSetting
        name="Keep a history"
        checked={processing.history}
        onChange={(history) => set({ history })}
      >
        Names of files that were cleaned up or exported, and how it went. Turning this off deletes it.
      </SwitchSetting>
      {processing.history && <History session={session} />}
    </>
  );
}

function Export({ session, state }: Props) {
  const wishes = state.preferences.export;
  const { audio } = state.preferences;
  const set = (change: Partial<Preferences['export']>) => session.setPreferences('export', change);
  return (
    <>
      <SwitchSetting
        name="Ask where to save"
        checked={wishes.ask}
        onChange={(ask) => set({ ask })}
      >
        {wishes.ask
          ? 'Every export opens a dialog with the folder and name below.'
          : 'Exports go straight to the folder below.'}
      </SwitchSetting>
      <FolderSetting
        name="Folder for exports"
        folder={wishes.folder}
        usual="Next to the original"
        session={session}
        onChange={(folder) => set({ folder })}
      >
        Where exports go, or where the dialog starts.
      </FolderSetting>
      <NameSetting
        value={wishes.name}
        extension={audio.format}
        onChange={(name) => set({ name })}
      />
      <PickerSetting
        name="If the name is taken"
        value={wishes.clash}
        options={[
          ['number', 'Add a number'],
          ['replace', 'Replace the file'],
        ]}
        onChange={(clash) => set({ clash })}
      >
        For exports without a dialog. Originals are never replaced, and neither is what another file in
        the project was exported as.
      </PickerSetting>
      <SwitchSetting
        name="Show finished exports"
        checked={wishes.reveal}
        onChange={(reveal) => set({ reveal })}
      >
        Opens the folder in {state.system.mac ? 'Finder' : 'Explorer'} after a single export.
      </SwitchSetting>
      <p className="note">
        Every export is read back and checked before it gets its name. If something is wrong with it, it
        is deleted, and you are told.
      </p>
    </>
  );
}

function NameSetting(props: { value: string; extension: string; onChange: (value: string) => void }) {
  const { value, onChange } = props;
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    if (text.trim() && text !== value) onChange(text);
    else setText(value);
  };
  const today = new Date().toLocaleDateString('sv');
  const example = text
    .replaceAll('{date}', today)
    .replaceAll('{name}', 'Interview')
    .replace(/[/\\:*?"<>|]/g, '-');
  return (
    <Setting
      name="Name of exports"
      control={(ids) => (
        <input
          type="text"
          spellCheck={false}
          aria-labelledby={ids.labelledBy}
          aria-describedby={ids.describedBy}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') setText(value);
          }}
        />
      )}
    >
      {'{name}'} stands for the name of the original, {'{date}'} for the day. Interview.wav becomes{' '}
      {example.trim() || 'cleaned'}.{props.extension}.
    </Setting>
  );
}

const REPOSITORY = 'https://github.com/ayfadli/sondrift';

function Updates({ session }: Props) {
  return (
    <>
      <p className="lead">
        This is version {__VERSION__}. Sondrift does not look for updates, because there is no place yet
        from which it could get them. New versions appear in the source code on GitHub.
      </p>
      <button className="quiet" onClick={() => session.browse(REPOSITORY)}>
        Open GitHub in the browser
      </button>
    </>
  );
}

function Privacy() {
  return (
    <div className="prose">
      <h3>Your recordings stay here</h3>
      <p>
        All work is done on this computer, including the removal of noise. Sondrift has no account, no
        cloud and no statistics.
      </p>
      <h3>What it uses the internet for</h3>
      <p>
        Nothing. It does not look for updates either. Links, such as those on the About page, open in
        your browser and only when you click them.
      </p>
      <h3>Which files it reads</h3>
      <p>
        Those you import, those a project names, and for each export the file it has just written. It
        never changes an original.
      </p>
      <h3>What it writes</h3>
      <p>
        Exports and projects where you want them. Temporary audio of open files, deleted when you quit.
        Finished results, so that you do not have to clean up a file twice. Its settings, the list of
        recent files and the history. You can see and delete these under Storage, Processing and
        General.
      </p>
    </div>
  );
}
