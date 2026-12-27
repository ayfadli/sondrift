import { useState } from 'react';
import { Picker, Segments, Slider, Switch, type Option } from '../components/Controls';
import { NO_LIMIT, type Choice } from '../settings';

type Level = '-16' | '-14' | '-23' | 'own' | 'gain' | 'keep';
const LEVELS: readonly Option<Level>[] = [
  ['-16', 'Podcast, −16 LUFS'],
  ['-14', 'Streaming, −14 LUFS'],
  ['-23', 'Broadcast, −23 LUFS'],
  ['own', 'My own loudness'],
  ['gain', 'Louder or quieter by hand'],
  ['keep', 'Leave as it is'],
];
const EVEN: readonly Option<Choice['even']>[] = [
  ['off', 'Off'],
  ['gentle', 'Gentle'],
  ['firm', 'Firm'],
];
const CEILINGS: readonly Option<string>[] = [
  ['-0.5', '−0.5 dBTP'],
  ['-1', '−1 dBTP'],
  ['-1.5', '−1.5 dBTP'],
  ['-2', '−2 dBTP'],
  ['-3', '−3 dBTP'],
];

const signed = (value: number) =>
  value === 0 ? '0 dB' : `${value > 0 ? '+' : '−'}${Math.abs(value)} dB`;

/** All steps in the order in which they are applied. */
export function EnhanceControls(props: {
  choice: Choice;
  disabled?: boolean;
  /** Whether there is more than one channel to mix. */
  channels?: boolean;
  /** Shown below the loudness. */
  children?: React.ReactNode;
  onChange: (change: Partial<Choice>) => void;
}) {
  const { choice, disabled, onChange } = props;
  const usual = LEVELS.some(([value]) => value === String(choice.target));
  const [own, setOwn] = useState(!usual);
  const level: Level =
    choice.level !== 'target' ? choice.level : own || !usual ? 'own' : (String(choice.target) as Level);
  const setLevel = (value: Level) => {
    setOwn(value === 'own');
    if (value === 'gain' || value === 'keep') onChange({ level: value });
    else if (value === 'own') onChange({ level: 'target' });
    else onChange({ level: 'target', target: Number(value) });
  };
  return (
    <>
      <div className="controls">
        {props.channels && (
          <Switch
            label="Mix to mono"
            checked={choice.mono}
            disabled={disabled}
            onChange={(mono) => onChange({ mono })}
          />
        )}
        <Switch
          label="Remove noise"
          checked={choice.noise}
          disabled={disabled}
          onChange={(noise) => onChange({ noise })}
        />
        {choice.noise && (
          <Slider
            label="Turn it down by at most"
            min={6}
            max={NO_LIMIT}
            step={2}
            value={choice.limit}
            text={choice.limit >= NO_LIMIT ? 'No limit' : `${choice.limit} dB`}
            disabled={disabled}
            onChange={(limit) => onChange({ limit })}
          />
        )}
        <Switch
          label="Cut rumble"
          checked={choice.rumble}
          disabled={disabled}
          onChange={(rumble) => onChange({ rumble })}
        />
        {choice.rumble && (
          <Slider
            label="Everything below"
            min={40}
            max={300}
            step={10}
            value={choice.cutoff}
            text={`${choice.cutoff} Hz`}
            disabled={disabled}
            onChange={(cutoff) => onChange({ cutoff })}
          />
        )}
      </div>
      <div className="controls">
        <Slider
          label="Voice clarity"
          min={0}
          max={9}
          step={1}
          value={choice.clarity}
          text={choice.clarity ? `+${choice.clarity} dB` : 'Off'}
          disabled={disabled}
          onChange={(clarity) => onChange({ clarity })}
        />
        <Segments
          label="Even out loud and quiet"
          value={choice.even}
          options={EVEN}
          disabled={disabled}
          onChange={(even) => onChange({ even })}
        />
      </div>
      <div className="controls">
        <div className="field">
          <span id="loudness">Loudness</span>
          <Picker
            labelledBy="loudness"
            value={level}
            options={LEVELS}
            disabled={disabled}
            onChange={setLevel}
          />
        </div>
        {level === 'own' && (
          <Slider
            label="Bring it to"
            min={-30}
            max={-9}
            step={1}
            value={choice.target}
            text={`−${Math.abs(choice.target)} LUFS`}
            disabled={disabled}
            onChange={(target) => onChange({ target })}
          />
        )}
        {level === 'gain' && (
          <Slider
            label="Change by"
            min={-20}
            max={20}
            step={1}
            value={choice.gain}
            text={signed(choice.gain)}
            disabled={disabled}
            onChange={(gain) => onChange({ gain })}
          />
        )}
        {props.children}
        {choice.level !== 'keep' && (
          <div className="row">
            <span id="ceiling">Peaks stay below</span>
            <Picker
              labelledBy="ceiling"
              value={String(choice.ceiling)}
              options={
                CEILINGS.some(([v]) => v === String(choice.ceiling))
                  ? CEILINGS
                  : [...CEILINGS, [String(choice.ceiling), `${choice.ceiling} dBTP`]]
              }
              disabled={disabled}
              onChange={(value) => onChange({ ceiling: Number(value) })}
            />
          </div>
        )}
      </div>
    </>
  );
}
