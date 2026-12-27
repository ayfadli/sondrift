import { useId, type ReactNode } from 'react';

export type Option<T extends string> = readonly [value: T, label: string];

export function Switch(props: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="row">
      {props.label}
      <Toggle {...props} />
    </label>
  );
}

function Toggle(props: {
  checked: boolean;
  disabled?: boolean;
  labelledBy?: string;
  describedBy?: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <input
      type="checkbox"
      role="switch"
      aria-labelledby={props.labelledBy}
      aria-describedby={props.describedBy}
      checked={props.checked}
      disabled={props.disabled}
      onChange={(e) => props.onChange(e.target.checked)}
    />
  );
}

export function Picker<T extends string>(props: {
  value: T;
  options: readonly Option<T>[];
  disabled?: boolean;
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  onChange: (value: T) => void;
}) {
  return (
    <span className="select">
      <select
        value={props.value}
        disabled={props.disabled}
        aria-label={props.label}
        aria-labelledby={props.labelledBy}
        aria-describedby={props.describedBy}
        onChange={(e) => props.onChange(e.target.value as T)}
      >
        {props.options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12">
        <path d="M2 4l4 4 4-4" />
      </svg>
    </span>
  );
}

export function Slider(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** The value as it is read and shown. */
  text: string;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <label className="slider">
      <span>
        {props.label}
        {/* Not an <output>: the label would then belong to it and leave the slider without a name. */}
        <span aria-hidden="true">{props.text}</span>
      </span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        disabled={props.disabled}
        aria-valuetext={props.text}
        style={{ '--share': (props.value - props.min) / (props.max - props.min) } as React.CSSProperties}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </label>
  );
}

/** A few choices side by side, for when all of them should be seen. */
export function Segments<T extends string>(props: {
  label: string;
  value: T;
  options: readonly Option<T>[];
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <fieldset className="segments" disabled={props.disabled}>
      <legend>{props.label}</legend>
      <div>
        {props.options.map(([value, text]) => (
          <label key={value}>
            <input
              type="radio"
              name={name}
              checked={value === props.value}
              onChange={() => props.onChange(value)}
            />
            {text}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** One setting: its name, what it does, and the control beside it. */
export function Setting(props: {
  name: string;
  children?: ReactNode;
  control: (ids: { labelledBy: string; describedBy: string }) => ReactNode;
}) {
  const id = useId();
  const ids = { labelledBy: `${id}n`, describedBy: `${id}d` };
  return (
    <div className="setting">
      <div>
        <h3 id={ids.labelledBy}>{props.name}</h3>
        <p id={ids.describedBy}>{props.children}</p>
      </div>
      <div className="control">{props.control(ids)}</div>
    </div>
  );
}

export function SwitchSetting(props: {
  name: string;
  children?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Setting
      name={props.name}
      control={(ids) => <Toggle {...ids} checked={props.checked} onChange={props.onChange} />}
    >
      {props.children}
    </Setting>
  );
}

export function PickerSetting<T extends string>(props: {
  name: string;
  children?: ReactNode;
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
}) {
  const { name, children, ...rest } = props;
  return (
    <Setting name={name} control={(ids) => <Picker {...ids} {...rest} />}>
      {children}
    </Setting>
  );
}
