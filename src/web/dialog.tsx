import { useEffect, useRef, useState, type ReactNode } from 'react';

/** The browser's own dialog keeps focus inside. */
export function Dialog({ label, className, onDismiss, children }: {
  label: string;
  className: string;
  onDismiss: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement as HTMLElement | null;
    dialog.showModal();
    // React's autoFocus has no effect here: opening the dialog moves focus to its first button.
    dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => {
      dialog.close();
      opener?.focus(); // The browser can't do this once React has removed the dialog.
    };
  }, []);
  return (
    <dialog
      ref={ref} aria-label={label} className={className}
      onCancel={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onDismiss();
      }}
      onMouseDown={(event) => { if (event.target === event.currentTarget) onDismiss(); }}
    >
      <div className="dialog-body">{children}</div>
    </dialog>
  );
}

export function Confirm({ title, text, action, danger = false, onConfirm, onCancel }: {
  title: string;
  text: string;
  action: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  async function confirm() {
    setBusy(true);
    setProblem('');
    try {
      await onConfirm();
    } catch (error) {
      setProblem((error as Error).message);
      setBusy(false);
    }
  }
  return (
    <Dialog label={title} className="confirm" onDismiss={() => { if (!busy) onCancel(); }}>
      <h2>{title}</h2>
      <p>{text}</p>
      {problem && <p className="problem" role="alert">{problem}</p>}
      <div className="actions">
        <button type="button" onClick={onCancel} disabled={busy} data-autofocus>Cancel</button>
        <button type="button" className={danger ? 'danger' : 'primary'} onClick={confirm} disabled={busy}>{action}</button>
      </div>
    </Dialog>
  );
}
