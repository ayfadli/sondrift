import type { Session, View } from '../session';

const ITEMS: { view: View; label: string; icon: React.ReactNode }[] = [
  { view: 'files', label: 'Files', icon: <path d="M3.5 6.5h6l2 2.5h9v10h-17z" /> },
  { view: 'clean', label: 'Clean up', icon: <path d="M3 12h2M8 7v10M12 4v16M16 8v8M20 11v2" /> },
  {
    view: 'settings',
    label: 'Settings',
    icon: (
      <>
        <path d="M4 7h9M19 7h1M4 17h1M11 17h9" />
        <circle cx="16" cy="7" r="2.6" />
        <circle cx="8" cy="17" r="2.6" />
      </>
    ),
  },
  {
    view: 'about',
    label: 'About',
    icon: (
      <>
        <circle cx="12" cy="12" r="8.2" />
        <path d="M12 11.2v4.6M12 8.1v.1" />
      </>
    ),
  },
];

export function Rail({ session, view }: { session: Session; view: View }) {
  return (
    <nav className="rail" aria-label="Sections">
      {ITEMS.map((item) => (
        <button
          key={item.view}
          aria-current={item.view === view ? 'page' : undefined}
          onClick={() => session.show(item.view)}
        >
          <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24">
            {item.icon}
          </svg>
          {item.label}
        </button>
      ))}
    </nav>
  );
}
