// The human-readable second line of an event (application timeline and run activity share it).
import type { ApplicationEvent, RunEvent } from '@jaa/contracts';
import { codeText, STATUS_PRESENTATION } from './labels';

/** Detail keys worth showing; ids and counters in the redacted detail are left out. */
const DETAIL_KEYS = ['reason', 'code', 'outcome', 'resolution', 'hostname'] as const;

export function eventDetail(
  event: Pick<ApplicationEvent | RunEvent, 'type' | 'fromStatus' | 'toStatus' | 'detail'>,
): string | null {
  const parts: string[] = [];
  if (event.fromStatus !== null && event.toStatus !== null && event.fromStatus !== event.toStatus) {
    parts.push(
      `${STATUS_PRESENTATION[event.fromStatus].label} → ${STATUS_PRESENTATION[event.toStatus].label}`,
    );
  } else if (event.toStatus !== null && event.type === 'status_changed') {
    parts.push(STATUS_PRESENTATION[event.toStatus].label);
  }
  for (const key of DETAIL_KEYS) {
    const value = event.detail[key];
    if (typeof value === 'string' && value !== '') parts.push(key === 'hostname' ? value : codeText(value));
  }
  return parts.length === 0 ? null : parts.join(' · ');
}
