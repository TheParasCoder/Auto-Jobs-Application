import { useEffect, useState, type ReactNode } from 'react';
import { announce } from '../state/announce';
import { Button } from './Button';

export interface CopyButtonProps {
  /** The text put on the clipboard. */
  value: string;
  /** Visible label; default "Copy". */
  label?: string;
  /** What is being copied, for the accessible name: "Copy expected salary". */
  subject?: string;
  size?: 'md' | 'sm';
  disabled?: boolean;
}

type CopyState = 'idle' | 'copied' | 'failed';

/** Copies on click only (a user gesture, so no clipboard permission is needed). */
export function CopyButton({
  value,
  label = 'Copy',
  subject,
  size = 'sm',
  disabled,
}: CopyButtonProps): ReactNode {
  const [state, setState] = useState<CopyState>('idle');

  useEffect(() => {
    if (state === 'idle') return undefined;
    const timer = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(timer);
  }, [state]);

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value);
      setState('copied');
      announce(subject === undefined ? 'Copied' : `Copied ${subject}`);
    } catch {
      setState('failed');
      announce('Copying did not work. Select the text and copy it yourself.');
    }
  };

  return (
    <Button
      size={size}
      disabled={disabled}
      onClick={() => void copy()}
      aria-label={subject === undefined ? undefined : `${label} ${subject}`}
    >
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Not copied' : label}
    </Button>
  );
}
