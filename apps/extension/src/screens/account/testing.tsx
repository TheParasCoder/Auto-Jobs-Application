// Test support for the screen tests: renders a screen inside the shell context it expects.
import type { ReactElement } from 'react';
import { render, type RenderResult } from '@testing-library/react';
import { vi } from 'vitest';
import type { Me } from '@jaa/contracts';
import { tokens } from '../../../test/fake-api';
import { ShellContext, type Shell } from '../../state/shell';

export function makeMe(onboarding: Partial<Me['onboarding']> = {}): Me {
  return {
    user: tokens('x').user,
    onboarding: {
      hasParsedCv: false,
      activeCvId: null,
      hasApprovedProfile: false,
      questionnaireComplete: false,
      complete: false,
      ...onboarding,
    },
    env: 'test',
    features: { submissionsEnabled: false, devAuth: true },
  };
}

export interface ShellHarness extends RenderResult {
  shell: Shell;
  /** Re-renders the same screen with a changed shell (for example `{ online: false }`). */
  setShell: (patch: Partial<Shell>) => void;
}

export function renderInShell(ui: ReactElement, overrides: Partial<Shell> = {}): ShellHarness {
  let shell: Shell = {
    me: makeMe(),
    refreshMe: vi.fn(),
    screen: 'review-cv',
    navigate: vi.fn(),
    online: true,
    ...overrides,
  };
  const wrap = (): ReactElement => <ShellContext.Provider value={shell}>{ui}</ShellContext.Provider>;
  const result = render(wrap());
  return {
    ...result,
    shell,
    setShell: (patch) => {
      shell = { ...shell, ...patch };
      result.rerender(wrap());
    },
  };
}

/** Captures what `saveBlob` hands to the browser, instead of letting jsdom try to navigate. */
export function captureDownloads(): { name: string; blob: Blob }[] {
  const saved: { name: string; blob: Blob }[] = [];
  const blobs = new Map<string, Blob>();
  let counter = 0;
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL: (blob: Blob): string => {
        const address = `blob:jaa-test/${++counter}`;
        blobs.set(address, blob);
        return address;
      },
      revokeObjectURL: (): void => undefined,
    }),
  );
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) {
    const blob = blobs.get(this.href);
    if (blob !== undefined) saved.push({ name: this.download, blob });
  });
  return saved;
}
