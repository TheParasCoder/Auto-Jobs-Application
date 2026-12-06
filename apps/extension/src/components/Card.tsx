import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export type CardTone = 'plain' | 'primary' | 'success' | 'warning' | 'danger' | 'info';

export interface CardProps {
  /** plain: white. primary: soft indigo-violet. success / warning / danger / info: soft status tints. */
  tone?: CardTone;
  title?: string;
  /** Icon in a round bubble next to the title (decorative). */
  icon?: IconName;
  /** Heading level of the title. Default 2. */
  level?: 2 | 3;
  children?: ReactNode;
  /** Buttons at the bottom of the card. */
  footer?: ReactNode;
  className?: string;
}

/** A rounded card with an optional icon + title row. */
export function Card({
  tone = 'plain',
  title,
  icon,
  level = 2,
  children,
  footer,
  className,
}: CardProps): ReactNode {
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <div className={`jaa-card jaa-card--${tone}${className === undefined ? '' : ` ${className}`}`}>
      {title === undefined && icon === undefined ? null : (
        <div className="jaa-card__head">
          {icon === undefined ? null : (
            <span className="jaa-card__icon">
              <Icon name={icon} size={20} />
            </span>
          )}
          {title === undefined ? null : <Heading className="jaa-card__title">{title}</Heading>}
        </div>
      )}
      {children === undefined ? null : <div className="jaa-card__body">{children}</div>}
      {footer === undefined ? null : <div className="jaa-card__footer">{footer}</div>}
    </div>
  );
}

export interface ScreenTitleProps {
  title: string;
  /** One short sentence under the title. */
  subtitle?: ReactNode;
  icon?: IconName;
}

/** The title block at the top of a screen. */
export function ScreenTitle({ title, subtitle, icon }: ScreenTitleProps): ReactNode {
  return (
    <div className="jaa-screen-title">
      {icon === undefined ? null : (
        <span className="jaa-screen-title__icon">
          <Icon name={icon} size={22} />
        </span>
      )}
      <div className="jaa-screen-title__text">
        <h2>{title}</h2>
        {subtitle === undefined ? null : <p className="jaa-screen-title__sub">{subtitle}</p>}
      </div>
    </div>
  );
}
