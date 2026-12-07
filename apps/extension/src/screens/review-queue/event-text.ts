// The human-readable second line of an event (application timeline and run activity share it).
import type { ApplicationEvent, RunEvent } from '@jaa/contracts';
import { codeText, STATUS_PRESENTATION } from './labels';

/** Detail keys worth showing; ids and counters in the redacted detail are left out. */
const DETAIL_KEYS = ['reason', 'code', 'outcome', 'resolution', 'hostname'] as const;

export function eventDetail(
  event: Pick<ApplicationEvent | RunEvent, 'type' | 'fromStatus' | 'toStatus' | 'detail'>,
): string | null {
  const parts: string[] = [];
  const from = event.fromStatus === null ? null : STATUS_PRESENTATION[event.fromStatus].label;
  const to = event.toStatus === null ? null : STATUS_PRESENTATION[event.toStatus].label;
  // Several statuses share one plain word (queued and submitting are both "Sending"): no "Sending → Sending".
  if (from !== null && to !== null && from !== to) {
    parts.push(`${from} → ${to}`);
  } else if (to !== null && event.type === 'status_changed') {
    parts.push(to);
  }
  for (const key of DETAIL_KEYS) {
    const value = event.detail[key];
    if (typeof value === 'string' && value !== '') parts.push(key === 'hostname' ? value : codeText(value));
  }
  return parts.length === 0 ? null : parts.join(' · ');
}
