import { useEffect, useRef, useState, type ReactNode } from 'react';

export type Item =
  | {
      label: string;
      detail?: string;
      keys?: string;
      disabled?: boolean;
      /** For lists in which one entry is the current one. */
      current?: boolean;
      onChoose: () => void;
    }
  | { heading: string }
  | 'line';

/** A button with a list of commands below it. */
export function Menu(props: {
  /** Read out instead of the content of the button. */
  label?: string;
  className?: string;
  align?: 'left' | 'right' | 'center';
  items: Item[];
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const entries = () => [...(list.current?.querySelectorAll<HTMLElement>('button:enabled') ?? [])];
    (list.current?.querySelector<HTMLElement>('[aria-checked=true]') ?? entries()[0])?.focus();
    const outside = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      const all = entries();
      const at = all.indexOf(document.activeElement as HTMLElement);
      const go = {
        ArrowDown: at + 1,
        ArrowUp: at < 0 ? -1 : at - 1,
        Home: 0,
        End: -1,
      }[event.key];
      if (go !== undefined) all.at(go % all.length)?.focus();
      else if (event.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      } else if (event.key === 'Tab') return setOpen(false);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    const element = box.current;
    document.addEventListener('pointerdown', outside);
    window.addEventListener('blur', outside);
    element?.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('blur', outside);
      element?.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={box} className={`menu ${props.align ?? 'left'}`}>
      <button
        ref={button}
        className={props.className}
        aria-label={props.label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {props.children}
      </button>
      {open && (
        <div ref={list} role="menu" className="items">
          {props.items.map((item, i) =>
            item === 'line' ? (
              <hr key={i} />
            ) : 'heading' in item ? (
              <p key={i}>{item.heading}</p>
            ) : (
              <button
                key={i}
                role={item.current === undefined ? 'menuitem' : 'menuitemradio'}
                aria-checked={item.current}
                disabled={item.disabled}
                onClick={() => {
                  setOpen(false);
                  button.current?.focus();
                  item.onChoose();
                }}
              >
                <span>{item.label}</span>
                {item.keys && <kbd>{item.keys}</kbd>}
                {item.detail && <small>{item.detail}</small>}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

/** The arrow that shows that a button opens a menu. */
export function Arrow() {
  return (
    <svg className="arrow" aria-hidden="true" width="10" height="10" viewBox="0 0 12 12">
      <path d="M2 4l4 4 4-4" />
    </svg>
  );
}
