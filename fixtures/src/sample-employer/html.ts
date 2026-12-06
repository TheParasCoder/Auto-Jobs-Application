import type { FormQuestion } from '@jaa/contracts';

import type { SampleEmployerJob } from './data';
import { escapeHtml as e } from './http';
import { mustBeAccepted } from './validate';
import type { FieldError } from './validate';

/** Careers pages: plain, accessible HTML with no scripts. They are the manual-apply destination in demos. */

export interface PageJob {
  readonly job: SampleEmployerJob;
  readonly status: 'open' | 'closed';
  readonly jobUrl: string;
  readonly applyUrl: string;
}

export interface PageContext {
  readonly company: string;
  readonly listUrl: string;
}

const STYLE = `
  body { font-family: system-ui, sans-serif; line-height: 1.5; margin: 0; color: #1a1a1a; background: #fff; }
  header, main, footer { max-width: 44rem; margin: 0 auto; padding: 1rem; }
  header { border-bottom: 1px solid #c8c8c8; }
  footer { border-top: 1px solid #c8c8c8; color: #4a4a4a; font-size: 0.875rem; }
  a { color: #0b4f9e; }
  ul.jobs { list-style: none; padding: 0; }
  ul.jobs li { border: 1px solid #c8c8c8; border-radius: 0.25rem; padding: 0.75rem 1rem; margin-bottom: 0.75rem; }
  .meta { color: #4a4a4a; margin: 0.25rem 0; }
  .field { margin-bottom: 1rem; }
  label, legend { font-weight: 600; }
  input[type=text], input[type=email], input[type=tel], input[type=number], input[type=date], select, textarea {
    display: block; width: 100%; box-sizing: border-box; padding: 0.5rem; font: inherit; border: 1px solid #6b6b6b; border-radius: 0.25rem;
  }
  fieldset { border: 1px solid #c8c8c8; border-radius: 0.25rem; }
  .choice label { font-weight: 400; }
  .errors { border: 2px solid #a4000f; padding: 0.5rem 1rem; margin-bottom: 1rem; }
  .button { display: inline-block; padding: 0.5rem 1rem; font: inherit; font-weight: 600; color: #fff; background: #0b4f9e;
    border: 0; border-radius: 0.25rem; text-decoration: none; cursor: pointer; }
  :focus-visible { outline: 3px solid #d97706; outline-offset: 2px; }
`;

function layout(context: PageContext, title: string, main: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${e(title)} - ${e(context.company)} careers</title>
<style>${STYLE}</style>
</head>
<body>
<header><a href="${e(context.listUrl)}">${e(context.company)} careers</a></header>
<main>
${main}
</main>
<footer>Sample employer for demonstrations and tests. ${e(context.company)} is not a real company and these are not real vacancies.</footer>
</body>
</html>
`;
}

function meta(page: PageJob): string {
  const { job } = page;
  const parts = [job.location, job.workMode.replace('_', ' '), job.employmentType.replace('_', ' ')];
  return `<p class="meta">${e(parts.join(' · '))} · Requisition ${e(job.requisitionId)}</p>`;
}

function compensationLine(job: SampleEmployerJob): string {
  const pay = job.compensation;
  if (!pay) return '';
  const range = [pay.min, pay.max].filter((value) => value !== null).join(' to ');
  return `<p class="meta">Salary: ${e(`${pay.currency} ${range} per ${pay.period}`)}</p>`;
}

export function renderJobList(context: PageContext, pages: readonly PageJob[]): string {
  const items = pages
    .map((page) => {
      const closed = page.status === 'closed' ? ' <strong>(closed)</strong>' : '';
      return `<li><h2><a href="${e(page.jobUrl)}">${e(page.job.title)}</a>${closed}</h2>${meta(page)}</li>`;
    })
    .join('\n');
  return layout(
    context,
    'Open positions',
    `<h1>Open positions at ${e(context.company)}</h1>\n<ul class="jobs">\n${items}\n</ul>`,
  );
}

export function renderJobDetail(context: PageContext, page: PageJob): string {
  const { job } = page;
  const paragraphs = job.description
    .split('\n\n')
    .map((paragraph) => `<p>${e(paragraph)}</p>`)
    .join('\n');
  const action =
    page.status === 'open'
      ? `<p><a class="button" href="${e(page.applyUrl)}">Apply for this position</a></p>`
      : '<p><strong>This position is closed and no longer accepts applications.</strong></p>';
  return layout(
    context,
    job.title,
    `<h1>${e(job.title)}</h1>\n${meta(page)}\n${compensationLine(job)}\n${paragraphs}\n${action}`,
  );
}

/** The name of the form control of a question. */
export function fieldName(questionId: string): string {
  return `q.${questionId}`;
}

function control(question: FormQuestion, values: ReadonlyMap<string, readonly string[]>): string {
  const name = e(fieldName(question.id));
  const id = `q-${e(question.id)}`;
  const required = question.required ? ' required' : '';
  const current = values.get(question.id) ?? [];
  const first = current[0] ?? '';
  const label = `<label for="${id}">${e(question.label)}${question.required ? ' (required)' : ''}</label>`;
  const maxLength = question.maxLength === undefined ? '' : ` maxlength="${question.maxLength}"`;

  switch (question.type) {
    case 'text': {
      const field = question.semantic?.type === 'profile' ? question.semantic.field : null;
      const type = field === 'email' ? 'email' : field === 'phone' ? 'tel' : 'text';
      const autocomplete =
        field === 'email' ? 'email' : field === 'phone' ? 'tel' : field === 'fullName' ? 'name' : 'off';
      return `${label}<input type="${type}" id="${id}" name="${name}" value="${e(first)}" autocomplete="${autocomplete}"${maxLength}${required}>`;
    }
    case 'textarea':
      return `${label}<textarea id="${id}" name="${name}" rows="6"${maxLength}${required}>${e(first)}</textarea>`;
    case 'number':
      return `${label}<input type="number" id="${id}" name="${name}" value="${e(first)}" min="0" step="any" inputmode="decimal"${required}>`;
    case 'date':
      return `${label}<input type="date" id="${id}" name="${name}" value="${e(first)}"${required}>`;
    case 'file':
      return `${label}<input type="file" id="${id}" name="${name}" accept=".pdf,.docx"${required}>`;
    case 'single_select': {
      const options = (question.options ?? [])
        .map(
          (option) =>
            `<option value="${e(option.value)}"${option.value === first ? ' selected' : ''}>${e(option.label)}</option>`,
        )
        .join('');
      return `${label}<select id="${id}" name="${name}"${required}><option value="">Please choose</option>${options}</select>`;
    }
    case 'multi_select': {
      const options = (question.options ?? [])
        .map((option, index) => {
          const checked = current.includes(option.value) ? ' checked' : '';
          return `<div class="choice"><input type="checkbox" id="${id}-${index}" name="${name}" value="${e(option.value)}"${checked}> <label for="${id}-${index}">${e(option.label)}</label></div>`;
        })
        .join('');
      return `<fieldset><legend>${e(question.label)}</legend>${options}</fieldset>`;
    }
    case 'boolean': {
      if (mustBeAccepted(question)) {
        const checked = first === 'true' ? ' checked' : '';
        return `<div class="choice"><input type="checkbox" id="${id}" name="${name}" value="true"${checked} required> <label for="${id}">${e(question.label)} (required)</label></div>`;
      }
      const choice = (value: string, text: string): string =>
        `<div class="choice"><input type="radio" id="${id}-${value}" name="${name}" value="${value}"${first === value ? ' checked' : ''}${required}> <label for="${id}-${value}">${text}</label></div>`;
      return `<fieldset><legend>${e(question.label)}${question.required ? ' (required)' : ''}</legend>${choice('true', 'Yes')}${choice('false', 'No')}</fieldset>`;
    }
  }
}

export function renderApplyForm(
  context: PageContext,
  page: PageJob,
  questions: readonly FormQuestion[],
  values: ReadonlyMap<string, readonly string[]> = new Map(),
  errors: readonly FieldError[] = [],
): string {
  const labels = new Map(questions.map((question) => [`answers.${question.id}`, question.label]));
  const summary =
    errors.length === 0
      ? ''
      : `<div class="errors" role="alert"><h2>Please correct the following</h2><ul>${errors
          .map((problem) => `<li>${e(labels.get(problem.field) ?? 'Form')}: ${e(problem.message)}</li>`)
          .join('')}</ul></div>`;
  const fields = questions
    .map((question) => `<div class="field">${control(question, values)}</div>`)
    .join('\n');
  return layout(
    context,
    `Apply: ${page.job.title}`,
    `<h1>Apply: ${e(page.job.title)}</h1>
${meta(page)}
${summary}
<form method="post" action="${e(page.applyUrl)}" enctype="multipart/form-data">
${fields}
<button class="button" type="submit">Send application</button>
</form>
<p><a href="${e(page.jobUrl)}">Back to the job description</a></p>`,
  );
}

export function renderConfirmation(context: PageContext, page: PageJob, reference: string): string {
  return layout(
    context,
    'Application received',
    `<h1>Application received</h1>
<p>Thank you. Your application for <strong>${e(page.job.title)}</strong> has been received.</p>
<p>Reference: <strong id="reference">${e(reference)}</strong></p>
<p><a href="${e(context.listUrl)}">Back to all positions</a></p>`,
  );
}

export function renderMessage(context: PageContext, title: string, message: string): string {
  return layout(
    context,
    title,
    `<h1>${e(title)}</h1>\n<p>${e(message)}</p>\n<p><a href="${e(context.listUrl)}">Back to all positions</a></p>`,
  );
}
