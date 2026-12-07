// @vitest-environment jsdom
// The components added with the colourful design: icons, tiles, steps, disclosure, avatar menu,
// cards and the big button.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  AvatarMenu,
  BigButton,
  Button,
  Card,
  Disclosure,
  Icon,
  ICON_NAMES,
  initials,
  Journey,
  JOURNEY,
  ProgressSteps,
  ScreenTitle,
  StatTile,
  StatTileGrid,
  Switch,
  TabPanel,
  Tabs,
} from '.';

describe('Icon', () => {
  it('is decorative unless it is given a label', () => {
    const { container } = render(
      <>
        <Icon name="home" />
        <Icon name="alert" label="Problem" />
      </>,
    );
    const [decorative] = container.querySelectorAll('svg');
    expect(decorative).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('img', { name: 'Problem' })).toBeInTheDocument();
  });

  it('has the whole required set, drawn inline (no remote image, no font)', () => {
    for (const name of [
      'home',
      'user',
      'search',
      'briefcase',
      'check',
      'clock',
      'alert',
      'upload',
    ] as const) {
      expect(ICON_NAMES).toContain(name);
    }
    for (const name of ['external', 'menu', 'sparkle', 'arrow'] as const) expect(ICON_NAMES).toContain(name);
    const { container } = render(
      <>
        {ICON_NAMES.map((name) => (
          <Icon key={name} name={name} />
        ))}
      </>,
    );
    expect(container.querySelectorAll('svg')).toHaveLength(ICON_NAMES.length);
    expect(container.innerHTML).not.toMatch(/https?:|<image|<use/);
  });
});

describe('buttons and cards', () => {
  it('BigButton is a full-width labelled button whose icons stay silent', async () => {
    const onClick = vi.fn();
    render(
      <BigButton icon="search" iconEnd="arrow" onClick={onClick}>
        Find jobs
      </BigButton>,
    );
    const button = screen.getByRole('button', { name: 'Find jobs' });
    expect(button).toHaveClass('jaa-button--lg', 'jaa-button--block', 'jaa-button--primary');
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('a busy button shows a spinner instead of its icon', () => {
    render(
      <Button busy icon="upload">
        Upload
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Upload' });
    expect(button.querySelector('.jaa-spinner')).not.toBeNull();
    expect(button.querySelector('svg')).toBeNull();
  });

  it('Card and ScreenTitle render real headings', () => {
    render(
      <>
        <ScreenTitle title="Your profile" subtitle="All set." icon="user" />
        <Card title="Next step" icon="clock" level={3} footer={<Button>Open</Button>}>
          <p>Two answers are missing.</p>
        </Card>
      </>,
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Your profile' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Next step' })).toBeInTheDocument();
  });
});

describe('StatTile', () => {
  it('says the number and what it counts; as a button it is named by both', async () => {
    const onClick = vi.fn();
    render(
      <StatTileGrid label="Job counts">
        <StatTile tone="violet" icon="sparkle" label="New matches" value={1234} onClick={onClick} />
        <StatTile tone="amber" icon="clock" label="Waiting for you" value={null} />
      </StatTileGrid>,
    );
    const group = screen.getByRole('group', { name: 'Job counts' });
    const tile = within(group).getByRole('button', { name: /New matches/ });
    expect(tile).toHaveTextContent(/1,234\s*New matches/);
    await userEvent.click(tile);
    expect(onClick).toHaveBeenCalledTimes(1);
    // Unknown is said in words, not only shown as a dash.
    expect(group).toHaveTextContent('Not known yet: Waiting for you');
  });
});

describe('ProgressSteps', () => {
  it('reports progress as a progressbar and each step state in words', async () => {
    const onSelect = vi.fn();
    render(
      <ProgressSteps
        label="Setup progress"
        activeId="b"
        onSelect={onSelect}
        steps={[
          { id: 'a', label: 'Upload CV', state: 'done' },
          { id: 'b', label: 'Check your details', state: 'current' },
          { id: 'c', label: 'Your job wishes', state: 'todo' },
        ]}
      />,
    );
    const bar = screen.getByRole('progressbar', { name: 'Setup progress' });
    expect(bar).toHaveAttribute('aria-valuenow', '1');
    expect(bar).toHaveAttribute('aria-valuemax', '3');
    expect(bar).toHaveAttribute('aria-valuetext', '1 of 3 steps done');
    expect(screen.getByRole('button', { name: /^Upload CV\s*\(done\)$/ })).not.toHaveAttribute(
      'aria-current',
    );
    expect(screen.getByRole('button', { name: /^Check your details\s*\(to do next\)$/ })).toHaveAttribute(
      'aria-current',
      'step',
    );
    await userEvent.click(screen.getByRole('button', { name: /^Your job wishes\s*\(not started\)$/ }));
    expect(onSelect).toHaveBeenCalledWith('c');
  });

  it('is plain text without onSelect', () => {
    render(<ProgressSteps label="Setup" steps={[{ id: 'a', label: 'Upload CV', state: 'current' }]} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('listitem')).toHaveTextContent('Upload CV (to do next)');
  });
});

describe('Disclosure', () => {
  it('hides advanced options until opened with the keyboard', async () => {
    render(
      <Disclosure hint="Ranking and limits">
        <p>Per-day limit</p>
      </Disclosure>,
    );
    const details = screen.getByRole('group');
    expect(details).not.toHaveAttribute('open');
    expect(screen.getByText('More options')).toBeInTheDocument();
    const summary = screen.getByText('More options').closest('summary');
    expect(summary).not.toBeNull();
    // A native <summary>: the browser opens it with Enter, Space or a click.
    await userEvent.click(summary as HTMLElement);
    expect(details).toHaveAttribute('open');
  });
});

describe('Tabs variants', () => {
  function Harness({ variant }: { variant: 'nav' | 'segmented' }): ReactNode {
    const [active, setActive] = useState('home');
    return (
      <>
        <Tabs
          label="Sections"
          idPrefix="t"
          variant={variant}
          activeId={active}
          onChange={setActive}
          tabs={[
            { id: 'home', label: 'Home', icon: 'home' },
            { id: 'jobs', label: 'Jobs', icon: 'briefcase' },
          ]}
        />
        <TabPanel idPrefix="t" tabId={active}>
          {active}
        </TabPanel>
      </>
    );
  }

  it.each(['nav', 'segmented'] as const)('%s: icons do not change the tab names', async (variant) => {
    render(<Harness variant={variant} />);
    expect(screen.getByRole('tablist')).toHaveClass(`jaa-tabs--${variant}`);
    await userEvent.click(screen.getByRole('tab', { name: 'Jobs' }));
    expect(screen.getByRole('tabpanel', { name: 'Jobs' })).toHaveTextContent('jobs');
  });
});

describe('AvatarMenu', () => {
  it('builds initials from the name, else the email', () => {
    expect(initials('Asha Verma', 'a@example.com')).toBe('AV');
    expect(initials('Asha Maria Verma', 'a@example.com')).toBe('AV');
    expect(initials('asha', 'a@example.com')).toBe('A');
    expect(initials(null, 'zoe@example.com')).toBe('Z');
    expect(initials('  ', 'zoe@example.com')).toBe('Z');
  });

  it('is a keyboard menu: arrows move, Escape closes and returns focus, items run once', async () => {
    const account = vi.fn();
    const signOut = vi.fn();
    render(
      <AvatarMenu
        name="Asha Verma"
        email="asha@example.com"
        items={[
          { id: 'a', label: 'My account', icon: 'user', onSelect: account },
          { id: 'b', label: 'Sign out', icon: 'logout', onSelect: signOut, tone: 'danger' },
        ]}
      />,
    );
    const button = screen.getByRole('button', { name: 'Account' });
    expect(button).toHaveAttribute('aria-haspopup', 'menu');
    expect(button).toHaveAttribute('aria-expanded', 'false');

    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: 'My account' })).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'My account' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button).toHaveFocus();

    await userEvent.click(button);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(account).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('closes when the user clicks elsewhere', async () => {
    render(
      <>
        <AvatarMenu name={null} email="zoe@example.com" items={[]} />
        <p>Outside</p>
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Account' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await userEvent.click(screen.getByText('Outside'));
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('Journey', () => {
  it('shows the eight steps with "You are here" on the current one, in words', () => {
    render(<Journey current="find_jobs" />);
    const journey = screen.getByRole('region', { name: 'Your journey' });
    expect(journey).toHaveTextContent('Step 5 of 8');
    const steps = within(journey).getAllByRole('listitem');
    expect(steps).toHaveLength(JOURNEY.length);
    expect(steps[3]).toHaveTextContent('Job wishes (done)');
    expect(steps[4]).toHaveAttribute('aria-current', 'step');
    expect(steps[4]).toHaveTextContent('Find jobsYou are here');
    expect(steps[5]).not.toHaveTextContent('(done)');
  });

  it('starts at Sign in', () => {
    render(<Journey current="signin" />);
    expect(screen.getByRole('region', { name: 'Your journey' })).toHaveTextContent('Step 1 of 8');
  });
});

describe('Switch', () => {
  function Harness({ busy = false }: { busy?: boolean }): ReactNode {
    const [on, setOn] = useState(false);
    return (
      <Switch label="Auto apply" hint="Off by default." checked={on} onCheckedChange={setOn} busy={busy} />
    );
  }

  it('is a labelled switch that says On or Off and works with the keyboard', async () => {
    render(<Harness />);
    const toggle = screen.getByRole('switch', { name: 'Auto apply' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveAccessibleDescription('Off by default.');
    expect(toggle).toHaveTextContent('Off');
    toggle.focus();
    await userEvent.keyboard(' ');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(toggle).toHaveTextContent('On');
  });

  it('ignores clicks while a change is being saved', async () => {
    render(<Harness busy />);
    await userEvent.click(screen.getByRole('switch', { name: 'Auto apply' }));
    expect(screen.getByRole('switch', { name: 'Auto apply' })).toHaveAttribute('aria-checked', 'false');
  });
});
