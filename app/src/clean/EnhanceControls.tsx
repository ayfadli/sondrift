import { useState } from 'react';
import { Picker, Segments, Slider, Switch, type Option } from '../components/Controls';
import { number, t, whole } from '../i18n';
import { NO_LIMIT, type Choice } from '../settings';

type Level = '-16' | '-14' | '-23' | 'own' | 'gain' | 'keep';
const levels = (): readonly Option<Level>[] => [
  ['-16', t('Podcast, {level}', { level: '−16 LUFS' })],
  ['-14', t('Streaming, {level}', { level: '−14 LUFS' })],
  ['-23', t('Broadcast, {level}', { level: '−23 LUFS' })],
  ['own', t('My own loudness')],
  ['gain', t('Louder or quieter by hand')],
  ['keep', t('Leave as it is')],
];
const CEILINGS = [-0.5, -1, -1.5, -2, -3];

const signed = (value: number, unit = 'dB') =>
  whole(`${value > 0 ? '+' : value < 0 ? '−' : ''}${number(Math.abs(value), 1)} ${unit}`);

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
  const options = levels();
  const usual = options.some(([value]) => value === String(choice.target));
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
            label={t('Mix to mono')}
            checked={choice.mono}
            disabled={disabled}
            onChange={(mono) => onChange({ mono })}
          />
        )}
        <Switch
          label={t('Remove noise')}
          checked={choice.noise}
          disabled={disabled}
          onChange={(noise) => onChange({ noise })}
        />
        {choice.noise && (
          <Slider
            label={t('Turn it down by at most')}
            min={6}
            max={NO_LIMIT}
            step={2}
            value={choice.limit}
            text={choice.limit >= NO_LIMIT ? t('No limit') : whole(`${choice.limit} dB`)}
            disabled={disabled}
            onChange={(limit) => onChange({ limit })}
          />
        )}
        <Switch
          label={t('Cut rumble')}
          checked={choice.rumble}
          disabled={disabled}
          onChange={(rumble) => onChange({ rumble })}
        />
        {choice.rumble && (
          <Slider
            label={t('Everything below')}
            min={40}
            max={300}
            step={10}
            value={choice.cutoff}
            text={whole(`${choice.cutoff} Hz`)}
            disabled={disabled}
            onChange={(cutoff) => onChange({ cutoff })}
          />
        )}
      </div>
      <div className="controls">
        <Slider
          label={t('Voice clarity')}
          min={0}
          max={9}
          step={1}
          value={choice.clarity}
          text={choice.clarity ? signed(choice.clarity) : t('Off')}
          disabled={disabled}
          onChange={(clarity) => onChange({ clarity })}
        />
        <Segments
          label={t('Even out loud and quiet')}
          value={choice.even}
          options={[
            ['off', t('Off')],
            ['gentle', t('Gentle')],
            ['firm', t('Firm')],
          ]}
          disabled={disabled}
          onChange={(even) => onChange({ even })}
        />
      </div>
      <div className="controls">
        <div className="field">
          <span id="loudness">{t('Loudness')}</span>
          <Picker
            labelledBy="loudness"
            value={level}
            options={options}
            disabled={disabled}
            onChange={setLevel}
          />
        </div>
        {level === 'own' && (
          <Slider
            label={t('Bring it to')}
            min={-30}
            max={-9}
            step={1}
            value={choice.target}
            text={signed(choice.target, 'LUFS')}
            disabled={disabled}
            onChange={(target) => onChange({ target })}
          />
        )}
        {level === 'gain' && (
          <Slider
            label={t('Change by')}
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
            <span id="ceiling">{t('Peaks stay below')}</span>
            <Picker
              labelledBy="ceiling"
              value={String(choice.ceiling)}
              options={[...new Set([...CEILINGS, choice.ceiling])].map(
                (value) => [String(value), signed(value, 'dBTP')] as const,
              )}
              disabled={disabled}
              onChange={(value) => onChange({ ceiling: Number(value) })}
            />
          </div>
        )}
      </div>
    </>
  );
}
