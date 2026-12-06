// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installChromeMock, type ChromeMock } from '../../test/chrome-mock';
import { ApiError } from '../lib/api-client';
import { announce } from '../state/announce';
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  CopyButton,
  Dialog,
  EmptyState,
  ErrorState,
  EvidenceList,
  ExternalLink,
  Field,
  LiveRegion,
  Select,
  Skeleton,
  TabPanel,
  Tabs,
} from '.';

let mock: ChromeMock;
beforeEach(() => {
  mock = installChromeMock();
});

describe('form controls', () => {
  it('Field: the label names the control; hint, unit and error describe it', async () => {
    const onValueChange = vi.fn();
    render(
      <Field
        label="Expected pay"
        value="15000"
        onValueChange={onValueChange}
        hint="Before tax."
        suffix="AED per month, gross"
        error="Enter a number."
        required
      />,
    );
    const input = screen.getByRole('textbox', { name: /Expected pay/ });
    expect(input).toBeRequired();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Before tax. AED per month, gross Enter a number.');
    await userEvent.type(input, '0');
    expect(onValueChange).toHaveBeenLastCalledWith('150000');
  });

  it('Field: multiline renders a labelled textarea', () => {
    render(<Field label="Notes" value="" onValueChange={() => undefined} multiline />);
    expect(screen.getByLabelText('Notes').tagName).toBe('TEXTAREA');
    expect(screen.getByLabelText('Notes')).not.toHaveAttribute('aria-invalid');
  });

  it('Select and Checkbox are labelled and report changes', async () => {
    const onSelect = vi.fn();
    const onCheck = vi.fn();
    render(
      <>
        <Select
          label="Pay period"
          value="month"
          onValueChange={onSelect}
          options={[
            { value: 'month', label: 'Per month' },
            { value: 'year', label: 'Per year' },
          ]}
        />
        <Checkbox
          label="Allow reuse of this answer"
          checked={false}
          onCheckedChange={onCheck}
          hint="For later applications."
        />
      </>,
    );
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Pay period' }), 'year');
    expect(onSelect).toHaveBeenCalledWith('year');
    const checkbox = screen.getByRole('checkbox', { name: 'Allow reuse of this answer' });
    expect(checkbox).toHaveAccessibleDescription('For later applications.');
    await userEvent.click(checkbox);
    expect(onCheck).toHaveBeenCalledWith(true);
  });

  it('Button: defaults to type=button and blocks clicks while busy', async () => {
    const onClick = vi.fn();
    render(
      <Button busy onClick={onClick}>
        Start Search
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Start Search' });
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});

function TabsHarness(): ReactNode {
  const [active, setActive] = useState('one');
  return (
    <>
      <Tabs
        label="Queue"
        idPrefix="q"
        activeId={active}
        onChange={setActive}
        tabs={[
          { id: 'one', label: 'Needs review' },
          { id: 'two', label: 'Ready', disabled: true, disabledReason: 'Nothing is ready' },
          { id: 'three', label: 'In progress' },
        ]}
      />
      <TabPanel idPrefix="q" tabId={active}>
        Panel {active}
      </TabPanel>
    </>
  );
}

describe('Tabs', () => {
  it('exposes tablist, tab and tabpanel roles wired to each other', () => {
    render(<TabsHarness />);
    const list = screen.getByRole('tablist', { name: 'Queue' });
    const tabs = within(list).getAllByRole('tab');
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
    expect(tabs[1]).toHaveAttribute('aria-disabled', 'true');
    const panel = screen.getByRole('tabpanel', { name: 'Needs review' });
    expect(panel).toHaveTextContent('Panel one');
    expect(tabs[0]).toHaveAttribute('aria-controls', panel.id);
  });

  it('uses a roving tabindex and arrow keys, skipping disabled tabs', async () => {
    const user = userEvent.setup();
    render(<TabsHarness />);
    const [one, two, three] = screen.getAllByRole('tab');
    expect([one, two, three].map((tab) => tab?.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);

    await user.tab();
    expect(one).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(three).toHaveFocus();
    expect(three).toHaveAttribute('aria-selected', 'true');
    expect(three).toHaveAttribute('tabindex', '0');
    expect(one).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Panel three');

    await user.keyboard('{ArrowRight}');
    expect(one).toHaveFocus();
    await user.keyboard('{End}');
    expect(three).toHaveFocus();
    await user.keyboard('{Home}');
    expect(one).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(three).toHaveFocus();

    // Tab leaves the list for the panel instead of walking through every tab.
    await user.tab();
    expect(screen.getByRole('tabpanel')).toHaveFocus();
  });

  it('does not select a disabled tab on click', async () => {
    render(<TabsHarness />);
    await userEvent.click(screen.getByRole('tab', { name: 'Ready' }));
    expect(screen.getByRole('tab', { name: 'Needs review' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('status components', () => {
  it('Banner: danger interrupts, the others are polite, and tone is also said in words', () => {
    render(
      <>
        <Banner tone="danger" title="Sign-in did not work">
          Try again.
        </Banner>
        <Banner tone="warning" title="You are offline" />
      </>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Problem: Sign-in did not work');
    expect(screen.getByRole('status')).toHaveTextContent('Warning: You are offline');
  });

  it('Banner: can be dismissed with a labelled button', async () => {
    const onDismiss = vi.fn();
    render(<Banner title="Hint" onDismiss={onDismiss} />);
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss message' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('Badge, EmptyState and Skeleton say their state in text', () => {
    render(
      <>
        <Badge tone="success">Confirmed submitted</Badge>
        <EmptyState title="No applications yet" description="Add a job from Find Jobs." />
        <Skeleton label="Loading results" />
      </>,
    );
    expect(screen.getByText('Confirmed submitted')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'No applications yet' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading results');
  });

  it('ErrorState: shows the server message and reference, and retries', async () => {
    const onRetry = vi.fn();
    const error = new ApiError({
      code: 'service_unavailable',
      message: 'Try again in a moment.',
      status: 503,
      kind: 'api',
      requestId: 'req_9',
    });
    render(<ErrorState error={error} onRetry={onRetry} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Try again in a moment.');
    expect(alert).toHaveTextContent('Reference: req_9');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('ErrorState: never prints the text of an unknown error', () => {
    render(<ErrorState error={new Error('SELECT * FROM users failed at db.ts:42')} />);
    expect(screen.getByRole('alert')).not.toHaveTextContent('SELECT');
  });

  it('EvidenceList: renders snippets as text with source and confidence in words', () => {
    render(
      <EvidenceList
        label="Evidence for job title"
        items={[
          { text: 'Network Engineer <b>at</b> Acme Networks', source: 'CV, page 1', confidence: 0.92 },
          { text: 'CCNA certified' },
        ]}
      />,
    );
    const list = screen.getByRole('list', { name: 'Evidence for job title' });
    const items = within(list).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Network Engineer <b>at</b> Acme Networks');
    expect(items[0]?.querySelector('b')).toBeNull();
    expect(items[0]).toHaveTextContent(/CV, page 1 · High confidence \(92\s?%\)/);
    expect(items[1]).toHaveTextContent('CCNA certified');
  });

  it('LiveRegion: announces messages politely', async () => {
    render(<LiveRegion />);
    const region = screen.getByTestId('live-region');
    expect(region).toHaveAttribute('aria-live', 'polite');
    announce('Search finished');
    expect(await screen.findByText('Search finished')).toBe(region);
  });
});

describe('CopyButton', () => {
  it('copies on click and confirms it', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    render(<CopyButton value="AED 15,000 per month" subject="expected pay" />);
    await user.click(screen.getByRole('button', { name: 'Copy expected pay' }));
    expect(writeText).toHaveBeenCalledWith('AED 15,000 per month');
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });
});

function DialogHarness(): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Delete my account</Button>
      <Dialog
        open={open}
        title="Delete your account?"
        description="This cannot be undone."
        onClose={() => setOpen(false)}
        footer={<Button onClick={() => setOpen(false)}>Cancel</Button>}
      >
        <Field label="Type DELETE MY ACCOUNT" value="" onValueChange={() => undefined} />
      </Dialog>
    </>
  );
}

describe('Dialog', () => {
  it('is a labelled modal that traps focus, closes on Escape and returns focus', async () => {
    const user = userEvent.setup();
    render(<DialogHarness />);
    const opener = screen.getByRole('button', { name: 'Delete my account' });
    expect(screen.queryByRole('dialog')).toBeNull();

    await user.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Delete your account?' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleDescription('This cannot be undone.');
    expect(dialog).toHaveFocus();

    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.tab();
    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });
});

describe('ExternalLink', () => {
  it('shows the hostname and opens a new tab through the guard on click', async () => {
    render(<ExternalLink href="https://boards.example.com/acme/jobs/1">Open application page</ExternalLink>);
    const link = screen.getByRole('link', { name: /Open application page\s*\(boards\.example\.com\)/ });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer noopener');
    await userEvent.click(link);
    expect(mock.api.tabs.create).toHaveBeenCalledWith({
      url: 'https://boards.example.com/acme/jobs/1',
      active: true,
    });
  });

  it('renders no link at all for a dangerous address', () => {
    render(<ExternalLink href="javascript:alert(document.cookie)">Apply now</ExternalLink>);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText(/link not available/)).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain('javascript:');
  });
});
