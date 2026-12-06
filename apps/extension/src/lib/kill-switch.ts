// What the policy route says about the operator's kill switches. API answers are not schema-checked
// on the client (no Zod in the bundle), so the few fields the panel shows are read defensively: an
// answer of another shape means "nothing known", never a crash of the shell.

export interface KillSwitchState {
  /** Automatic sending is switched off for everyone. */
  global: boolean;
  /** Display names (as the server sends them) of the providers whose own switch is engaged. */
  providers: string[];
}

export const NO_KILL_SWITCH: KillSwitchState = { global: false, providers: [] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function readKillSwitch(policy: unknown): KillSwitchState {
  if (!isRecord(policy) || !isRecord(policy['killSwitch'])) return NO_KILL_SWITCH;
  const { global, providers } = policy['killSwitch'];
  const halted = Array.isArray(providers)
    ? providers.filter((id): id is string => typeof id === 'string')
    : [];
  const known: unknown[] = Array.isArray(policy['providers']) ? policy['providers'] : [];
  // Provider names come from the API; there is no client-side name map.
  const nameOf = (id: string): string => {
    const entry = known.find((provider) => isRecord(provider) && provider['id'] === id);
    return isRecord(entry) && typeof entry['displayName'] === 'string' && entry['displayName'] !== ''
      ? entry['displayName']
      : id;
  };
  return { global: global === true, providers: halted.map(nameOf) };
}
