import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /**
   * primary: the gradient main action (one per screen). secondary: white with a border.
   * soft: tinted, for a second action that should still look friendly. ghost: text only.
   */
  variant?: 'primary' | 'secondary' | 'soft' | 'danger' | 'ghost';
  /** lg is the big full-width action of a screen (see BigButton). */
  size?: 'md' | 'sm' | 'lg';
  /** Shows that the action is running and blocks a second click. */
  busy?: boolean;
  /** Full width. */
  block?: boolean;
  /** A decorative icon before the label. */
  icon?: IconName;
  /** A decorative icon after the label, e.g. "arrow" or "external". */
  iconEnd?: IconName;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  busy = false,
  block = false,
  icon,
  iconEnd,
  className,
  disabled,
  children,
  ...rest
}: ButtonProps): ReactNode {
  const classes = ['jaa-button', `jaa-button--${variant}`, `jaa-button--${size}`];
  if (block) classes.push('jaa-button--block');
  if (className !== undefined) classes.push(className);
  const iconSize = size === 'lg' ? 22 : size === 'sm' ? 16 : 18;
  return (
    <button
      type="button"
      {...rest}
      className={classes.join(' ')}
      disabled={disabled === true || busy}
      aria-busy={busy || undefined}
    >
      {busy ? (
        <span className="jaa-spinner" aria-hidden="true" />
      ) : icon === undefined ? null : (
        <Icon name={icon} size={iconSize} />
      )}
      {children}
      {iconEnd === undefined ? null : <Icon name={iconEnd} size={iconSize} className="jaa-button__end" />}
    </button>
  );
}

export interface BigButtonProps extends Omit<ButtonProps, 'size' | 'block' | 'variant'> {
  /** primary (default) is the gradient; soft is a tinted alternative for a second big action. */
  variant?: 'primary' | 'soft';
}

/** The one main action of a screen: full width, tall, gradient, with an icon. */
export function BigButton({ variant = 'primary', ...rest }: BigButtonProps): ReactNode {
  return <Button {...rest} variant={variant} size="lg" block />;
}
