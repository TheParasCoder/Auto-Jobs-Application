import type { KeyboardEvent, ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export interface TabItem<Id extends string = string> {
  id: Id;
  label: string;
  /** Shown after the label, e.g. a count. Include it in words if it matters to screen-reader users. */
  badge?: ReactNode;
  disabled?: boolean;
  /** Why the tab is disabled: the tab's accessible description, and its tooltip. */
  disabledReason?: string;
  /** Decorative icon; the label still names the tab. Shown above the label in the `nav` variant. */
  icon?: IconName;
}

export interface TabsProps<Id extends string = string> {
  /** Accessible name of the tab list. */
  label: string;
  tabs: readonly TabItem<Id>[];
  activeId: Id;
  onChange: (id: Id) => void;
  /** Prefix shared with the TabPanel(s): tab ids are `${idPrefix}-tab-${id}`. */
  idPrefix: string;
  /**
   * line (default): underlined tabs inside a screen. segmented: a pill switch for two or three
   * views of one screen. nav: the app's bottom bar, icon above label.
   */
  variant?: 'line' | 'segmented' | 'nav';
}

export const tabElementId = (idPrefix: string, id: string): string => `${idPrefix}-tab-${id}`;
export const panelElementId = (idPrefix: string, id: string): string => `${idPrefix}-panel-${id}`;
const reasonElementId = (idPrefix: string, id: string): string => `${idPrefix}-tab-${id}-reason`;

/**
 * WAI-ARIA tabs with a roving tabindex: Tab enters the list on the selected tab, Left/Right (and
 * Home/End) move between tabs and select them, Tab leaves to the panel.
 */
export function Tabs<Id extends string = string>({
  label,
  tabs,
  activeId,
  onChange,
  idPrefix,
  variant = 'line',
}: TabsProps<Id>): ReactNode {
  const select = (id: Id): void => {
    onChange(id);
    // Focus follows selection, also when the selection was made with the keyboard.
    document.getElementById(tabElementId(idPrefix, id))?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    const enabled = tabs.filter((tab) => tab.disabled !== true);
    if (enabled.length === 0) return;
    const index = enabled.findIndex((tab) => tab.id === activeId);
    let next: TabItem<Id> | undefined;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = enabled[(index + 1) % enabled.length];
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      next = enabled[(Math.max(index, 0) - 1 + enabled.length) % enabled.length];
    } else if (event.key === 'Home') next = enabled[0];
    else if (event.key === 'End') next = enabled.at(-1);
    if (next === undefined) return;
    event.preventDefault();
    select(next.id);
  };

  // Exactly one tab is in the Tab order: the selected one, or the first enabled one when the
  // current view is not one of the tabs.
  const tabStopId = tabs.some((tab) => tab.id === activeId)
    ? activeId
    : tabs.find((tab) => tab.disabled !== true)?.id;

  const explained = tabs.filter((tab) => tab.disabled === true && tab.disabledReason !== undefined);

  return (
    <>
      <div
        className={`jaa-tabs jaa-tabs--${variant}`}
        role="tablist"
        aria-label={label}
        aria-orientation="horizontal"
      >
        {tabs.map((tab) => {
          const selected = tab.id === activeId;
          const tabbable = tab.id === tabStopId;
          const explainedTab = tab.disabled === true && tab.disabledReason !== undefined;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={tabElementId(idPrefix, tab.id)}
              className="jaa-tab"
              aria-selected={selected}
              aria-controls={panelElementId(idPrefix, tab.id)}
              aria-disabled={tab.disabled === true || undefined}
              aria-describedby={explainedTab ? reasonElementId(idPrefix, tab.id) : undefined}
              title={tab.disabled === true ? tab.disabledReason : undefined}
              tabIndex={tabbable ? 0 : -1}
              onKeyDown={onKeyDown}
              onClick={() => {
                if (tab.disabled !== true) select(tab.id);
              }}
            >
              {tab.icon === undefined ? null : (
                <Icon name={tab.icon} size={variant === 'nav' ? 22 : 18} className="jaa-tab__icon" />
              )}
              <span className="jaa-tab__label">{tab.label}</span>
              {tab.badge === undefined ? null : <span className="jaa-tab__badge">{tab.badge}</span>}
            </button>
          );
        })}
      </div>
      {/* A tooltip does not reach keyboard and screen-reader users; a description does. */}
      {explained.map((tab) => (
        <span key={tab.id} id={reasonElementId(idPrefix, tab.id)} hidden>
          {tab.disabledReason}
        </span>
      ))}
    </>
  );
}

export interface TabPanelProps {
  idPrefix: string;
  tabId: string;
  children: ReactNode;
}

/** The panel of the selected tab. Render only the active one. */
export function TabPanel({ idPrefix, tabId, children }: TabPanelProps): ReactNode {
  return (
    <div
      className="jaa-tabpanel"
      role="tabpanel"
      id={panelElementId(idPrefix, tabId)}
      aria-labelledby={tabElementId(idPrefix, tabId)}
      // Focusable so keyboard users land on the content after the tab list.
      tabIndex={0}
    >
      {children}
    </div>
  );
}
