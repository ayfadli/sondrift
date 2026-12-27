import { useEffect, useRef } from 'react';
import type { Failure } from '../api';
import { t } from '../i18n';
import { said } from '../messages';
import type { Notice, Question, Session } from '../session';

/** A progress bar; without a fraction it only shows that work goes on. */
export function Bar({ fraction }: { fraction: number | null }) {
  return (
    <div className={`bar ${fraction === null ? 'unknown' : ''}`} aria-hidden="true">
      <div style={fraction === null ? undefined : { width: `${fraction * 100}%` }} />
    </div>
  );
}

/** What happened, what can be done about it, and the exact words for a bug report. */
export function FailureText({ failure }: { failure: Failure }) {
  return (
    <div className="failure" role="alert">
      <p>{said(failure.message)}</p>
      {failure.advice && <p className="advice">{said(failure.advice)}</p>}
      {failure.detail && (
        <details>
          <summary>{t('Technical details')}</summary>
          <pre>{failure.detail}</pre>
        </details>
      )}
    </div>
  );
}

/** Things that went wrong and belong to no file in the project. They stay until they are closed. */
export function Notices({ session, notices }: { session: Session; notices: Notice[] }) {
  if (!notices.length) return null;
  return (
    <div className="notices" role="alert">
      <ul>
        {notices.map(({ id, text, failure }) => (
          <li key={id}>
            <strong>{text}</strong>
            {failure && ` ${said(failure.message)}`}
            {failure?.advice && <small>{said(failure.advice)}</small>}
          </li>
        ))}
      </ul>
      <button className="quiet" onClick={() => session.dismiss()}>
        {t('Close')}
      </button>
    </div>
  );
}

/** A question that has to be answered before anything else happens. */
export function Dialog({ session, question }: { session: Session; question: Question }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, [question]);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="question"
      onCancel={(event) => {
        event.preventDefault();
        session.reply('cancel');
      }}
    >
      <h2 id="question">{question.title}</h2>
      <p>{question.text}</p>
      <div>
        {question.answers.map(({ value, label }, i) => (
          <button
            key={value}
            className={i === 0 ? 'main' : 'quiet'}
            autoFocus={i === 0}
            onClick={() => session.reply(value)}
          >
            {label}
          </button>
        ))}
      </div>
    </dialog>
  );
}
