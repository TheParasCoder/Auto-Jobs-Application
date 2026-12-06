import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export interface AvatarMenuItem {
  id: string;
  label: string;
  icon: IconName;
  onSelect: () => void;
  /** danger: shown in the problem colour (e.g. "Sign out"). */
  tone?: 'default' | 'danger';
}

export interface AvatarMenuProps {
  /** The person's name; the initials come from it (or from the email when there is no name). */
  name: string | null;
  email: string;
  items: readonly AvatarMenuItem[];
  /** Accessible name of the round button. Default "Account". */
  label?: string;
  /** Marks the button as the current place (aria-current) while the account view is open. */
  current?: boolean;
}

/** "Asha Verma" -> "AV"; "asha@example.com" -> "A". */
export function initials(name: string | null, email: string): string {
  const words = (name ?? '')
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== '');
  const letters = words.length > 0 ? [words[0], words.at(-1)].slice(0, words.length) : [email];
  return letters
    .map((word) => Array.from(word ?? '')[0] ?? '')
    .join('')
    .toLocaleUpperCase();
}

/**
 * The round avatar button in the header and its small menu. Keyboard: Enter/Space/ArrowDown open it
 * on the first item, arrows move, Escape closes and returns focus, Tab closes.
 */
export function AvatarMenu({
  name,
  email,
  items,
  label = 'Account',
  current = false,
}: AvatarMenuProps): ReactNode {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const itemElements = (): HTMLButtonElement[] => [
    ...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []),
  ];

  useEffect(() => {
    if (!open) return undefined;
    itemElements()[0]?.focus();
    const onPointer = (event: MouseEvent): void => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [open]);

  const close = (refocus: boolean): void => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const elements = itemElements();
    const index = elements.indexOf(document.activeElement as HTMLButtonElement);
    let next: HTMLButtonElement | undefined;
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
      return;
    }
    if (event.key === 'Tab') {
      close(false);
      return;
    }
    if (event.key === 'ArrowDown') next = elements[(index + 1) % elements.length];
    else if (event.key === 'ArrowUp') next = elements[(index - 1 + elements.length) % elements.length];
    else if (event.key === 'Home') next = elements[0];
    else if (event.key === 'End') next = elements.at(-1);
    if (next === undefined) return;
    event.preventDefault();
    next.focus();
  };

  return (
    <div className="jaa-avatar-menu">
      <button
        ref={buttonRef}
        type="button"
        className="jaa-avatar"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-current={current ? 'page' : undefined}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span aria-hidden="true">{initials(name, email)}</span>
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          className="jaa-menu"
          role="menu"
          tabIndex={-1}
          aria-label={label}
          onKeyDown={onMenuKeyDown}
        >
          <div className="jaa-menu__who" role="none">
            {name === null ? null : <span className="jaa-menu__name">{name}</span>}
            <span className="jaa-menu__email">{email}</span>
          </div>
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={`jaa-menu__item${item.tone === 'danger' ? ' jaa-menu__item--danger' : ''}`}
              onClick={() => {
                close(false);
                item.onSelect();
              }}
            >
              <Icon name={item.icon} size={18} />
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
