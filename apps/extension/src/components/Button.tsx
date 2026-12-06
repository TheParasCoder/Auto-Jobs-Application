import type { ButtonHTMLAttributes, ReactNode } from 'react';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  size?: 'md' | 'sm';
  /** Shows that the action is running and blocks a second click. */
  busy?: boolean;
  /** Full width. */
  block?: boolean;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  busy = false,
  block = false,
  className,
  disabled,
  children,
  ...rest
}: ButtonProps): ReactNode {
  const classes = ['jaa-button', `jaa-button--${variant}`, `jaa-button--${size}`];
  if (block) classes.push('jaa-button--block');
  if (className !== undefined) classes.push(className);
  return (
    <button
      type="button"
      {...rest}
      className={classes.join(' ')}
      disabled={disabled === true || busy}
      aria-busy={busy || undefined}
    >
      {busy ? <span className="jaa-spinner" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}
