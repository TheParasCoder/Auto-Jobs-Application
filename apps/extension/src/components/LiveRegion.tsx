import { useEffect, useState, type ReactNode } from 'react';
import { useAnnouncement } from '../state/announce';

/**
 * The polite live region of the app. Render it once (the shell does); call `announce(message)` from
 * `state/announce` to have a status change spoken.
 */
export function LiveRegion(): ReactNode {
  const announcement = useAnnouncement();
  const [text, setText] = useState('');

  useEffect(() => {
    if (announcement.id === 0) return undefined;
    // Empty first, then fill: screen readers skip a region whose text did not change.
    const clear = setTimeout(() => setText(''), 0);
    const fill = setTimeout(() => setText(announcement.message), 50);
    return () => {
      clearTimeout(clear);
      clearTimeout(fill);
    };
  }, [announcement]);

  return (
    <div
      className="jaa-visually-hidden"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="live-region"
    >
      {text}
    </div>
  );
}
