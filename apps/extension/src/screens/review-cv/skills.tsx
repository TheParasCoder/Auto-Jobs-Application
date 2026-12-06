// Skills as coloured chips. Edit shows a remove button on each chip and a box to add one more.
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ProfileSkill } from '@jaa/contracts';
import { Button } from '../../components';
import { CardHead, needsCheck } from './card-head';
import { focusById, useFocusOnChange } from './focus';
import { SKILL_SPEC } from './item-specs';
import './review-cv.css';

export interface SkillsCardProps {
  skills: readonly ProfileSkill[];
  disabled: boolean;
  onChange: (skills: ProfileSkill[], announcement: string) => Promise<boolean>;
}

export function SkillsCard({ skills, disabled, onChange }: SkillsCardProps): ReactNode {
  const id = useId();
  const headingId = `${id}-title`;
  const editId = `${id}-edit`;
  const inputId = `${id}-input`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  useFocusOnChange(editing, (_before, open) => focusById(open ? inputId : editId));

  const add = async (): Promise<void> => {
    const label = text.trim().replace(/\s+/g, ' ');
    if (label === '') return;
    if (skills.some((skill) => skill.label.toLowerCase() === label.toLowerCase())) {
      setProblem(`"${label}" is already in your list.`);
      return;
    }
    setProblem(null);
    const saved = await onChange([...skills, SKILL_SPEC.fromForm({ label }, null)], `Added ${label}`);
    if (saved) setText('');
    inputRef.current?.focus();
  };

  const remove = async (skill: ProfileSkill): Promise<void> => {
    await onChange(
      skills.filter((other) => other.id !== skill.id),
      `Removed ${skill.label}`,
    );
    inputRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void add();
    }
  };

  return (
    <section className="jaa-card jaa-rc-card" aria-labelledby={headingId}>
      <CardHead
        id={headingId}
        icon="star"
        tone="teal"
        title="Skills"
        count={skills.length === 0 ? undefined : skills.length}
        action={
          <Button
            id={editId}
            size="sm"
            variant="soft"
            disabled={disabled}
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            {editing ? 'Done' : 'Edit'} <span className="jaa-visually-hidden">Skills</span>
          </Button>
        }
      />
      {skills.length === 0 ? (
        <p className="jaa-muted">No skills yet. Add the things you are good at.</p>
      ) : (
        <ul className="jaa-rc-skills" aria-labelledby={headingId}>
          {skills.map((skill, index) => (
            <li
              key={skill.id}
              className={`jaa-rc-skill jaa-rc-skill--${index % 4}${needsCheck(skill) ? ' jaa-rc-skill--check' : ''}`}
            >
              <span>{skill.label}</span>
              {needsCheck(skill) ? (
                <span className="jaa-rc-skill__flag" title="Please check">
                  <span aria-hidden="true">?</span>
                  <span className="jaa-visually-hidden"> (please check)</span>
                </span>
              ) : null}
              {editing ? (
                <button
                  type="button"
                  className="jaa-rc-skill__remove"
                  disabled={disabled}
                  onClick={() => void remove(skill)}
                >
                  <span aria-hidden="true">×</span>
                  <span className="jaa-visually-hidden">Remove {skill.label}</span>
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <div className="jaa-field">
          <label className="jaa-label" htmlFor={inputId}>
            Add a skill
          </label>
          <div className="jaa-control-row">
            <input
              ref={inputRef}
              id={inputId}
              className="jaa-input"
              type="text"
              value={text}
              maxLength={120}
              placeholder="e.g. Excel"
              disabled={disabled}
              aria-invalid={problem === null ? undefined : true}
              aria-describedby={problem === null ? undefined : `${inputId}-problem`}
              onChange={(event) => {
                setText(event.target.value);
                setProblem(null);
              }}
              onKeyDown={onKeyDown}
            />
            <Button size="sm" disabled={disabled || text.trim() === ''} onClick={() => void add()}>
              Add <span className="jaa-visually-hidden">skill</span>
            </Button>
          </div>
          {problem === null ? null : (
            <p className="jaa-field-error" id={`${inputId}-problem`}>
              <span aria-hidden="true">! </span>
              {problem}
            </p>
          )}
        </div>
      ) : null}
    </section>
  );
}
