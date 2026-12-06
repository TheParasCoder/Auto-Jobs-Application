import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export interface DialogProps {
  open: boolean;
  title: string;
  /** Escape, the close button and the backdrop call this. */
  onClose: () => void;
  children: ReactNode;
  /** Action buttons, shown at the bottom. */
  footer?: ReactNode;
  /** Short text read after the title. */
  description?: string;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** A modal dialog: focus moves in, stays in, and returns to the opener when it closes. */
export function Dialog({ open, title, onClose, children, footer, description }: DialogProps): ReactNode {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const first = dialog?.querySelector<HTMLElement>('[data-autofocus]') ?? dialog;
    first?.focus();
    return () => opener?.focus();
  }, [open]);

  if (!open) return null;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const dialog = dialogRef.current;
    if (dialog === null) return;
    const focusable = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = focusable[0];
    const last = focusable.at(-1);
    if (first === undefined || last === undefined) {
      event.preventDefault();
      return;
    }
    const current = document.activeElement;
    if (event.shiftKey && (current === first || current === dialog)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && current === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <div className="jaa-dialog-layer">
      <div className="jaa-dialog-backdrop" aria-hidden="true" onClick={onClose} />
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        ref={dialogRef}
        className="jaa-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description === undefined ? undefined : descriptionId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div className="jaa-dialog__header">
          <h2 className="jaa-dialog__title" id={titleId}>
            {title}
          </h2>
          <button type="button" className="jaa-button jaa-button--ghost jaa-button--sm" onClick={onClose}>
            <span aria-hidden="true">×</span>
            <span className="jaa-visually-hidden">Close</span>
          </button>
        </div>
        {description === undefined ? null : (
          <p className="jaa-hint" id={descriptionId}>
            {description}
          </p>
        )}
        <div className="jaa-dialog__body">{children}</div>
        {footer === undefined ? null : <div className="jaa-dialog__footer">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
