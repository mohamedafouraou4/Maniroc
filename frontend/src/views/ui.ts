import { html, LitElement, nothing } from 'lit';
import { ApiError } from '../api';
import { t } from '../i18n';
import { toast } from '../notify';
import './dot-field';

/**
 * Pages outside the editor render into the light DOM, so one stylesheet
 * (styles/app.css on styles/tokens.css) styles them all. The editor keeps its shadow DOM.
 */
export class LightElement extends LitElement {
  createRenderRoot() {
    return this;
  }
}

export interface TabItem<T extends string> {
  value: T;
  label: string;
}

/** Accessible tab strip: arrow keys, Home and End move between tabs and select them. */
export function tabs<T extends string>(
  label: string,
  idPrefix: string,
  items: TabItem<T>[],
  current: T,
  select: (value: T) => void,
) {
  const onKey = (e: KeyboardEvent) => {
    const i = items.findIndex((x) => x.value === current);
    const next =
      e.key === 'ArrowRight' ? (i + 1) % items.length
      : e.key === 'ArrowLeft' ? (i - 1 + items.length) % items.length
      : e.key === 'Home' ? 0
      : e.key === 'End' ? items.length - 1
      : -1;
    if (next < 0) return;
    e.preventDefault();
    select(items[next].value);
    const strip = e.currentTarget as HTMLElement;
    requestAnimationFrame(() => (strip.querySelector(`#${idPrefix}-tab-${items[next].value}`) as HTMLElement | null)?.focus());
  };
  return html`<div class="tabs" role="tablist" aria-label=${label} @keydown=${onKey}>
    ${items.map(
      (x) => html`<button
        type="button"
        class="tab"
        role="tab"
        id=${`${idPrefix}-tab-${x.value}`}
        aria-controls=${`${idPrefix}-panel`}
        aria-selected=${x.value === current ? 'true' : 'false'}
        tabindex=${x.value === current ? 0 : -1}
        @click=${() => select(x.value)}
      >
        ${x.label}
      </button>`,
    )}
  </div>`;
}

interface FieldOptions {
  id: string;
  label: string;
  type?: string;
  autocomplete?: string;
  helper?: string;
  value?: string;
  readonly?: boolean;
  autofocus?: boolean;
  mono?: boolean;
  /** What is wrong with the value, shown under the field. */
  error?: string;
}

/** Ids of the lines that describe a field (its helper, its error). */
function describedBy(o: FieldOptions) {
  return [o.helper && `${o.id}-help`, o.error && `${o.id}-error`].filter(Boolean).join(' ') || nothing;
}

function fieldError(o: FieldOptions) {
  return o.error ? html`<p class="form-error" id=${`${o.id}-error`}>${o.error}</p>` : nothing;
}

/** What is wrong with the e-mail typed in a field, if anything. */
export function emailError(input: HTMLInputElement): string {
  if (!input.value.trim()) return t('err_email_required');
  return input.validity.typeMismatch ? t('err_email_malformed') : '';
}

/** After a refused submit: move to the first field to correct, which also reads its error out. */
export async function focusInvalid(view: LitElement) {
  await view.updateComplete;
  const field = view.renderRoot.querySelector('[aria-invalid="true"]') as HTMLElement | null;
  field?.blur(); // already there (submitted with Enter): come back, so that the error is read out
  field?.focus();
}

/** Why an invitation or reset link could not be checked: the link itself, or the connection or server. */
export function linkProblem(e: unknown): 'invalid' | 'failed' {
  return e instanceof ApiError && (e.code === 'invite_invalid' || e.code === 'reset_invalid') ? 'invalid' : 'failed';
}

export function linkFailed(retry: () => void) {
  return html`<p class="form-error" role="alert">${t('link_check_failed')}</p>
    <button type="button" class="btn btn--block" @click=${retry}>${t('try_again')}</button>`;
}

/** A labelled text input, with an optional helper line below it. */
export function textField(o: FieldOptions) {
  return html`<div class="field">
    <label class="field__label" for=${o.id}>${o.label}</label>
    <input
      class="input ${o.mono ? 'mono' : ''}"
      id=${o.id}
      name=${o.id}
      type=${o.type ?? 'text'}
      autocomplete=${o.autocomplete ?? 'off'}
      .value=${o.value ?? ''}
      ?readonly=${o.readonly ?? false}
      ?autofocus=${o.autofocus ?? false}
      aria-invalid=${o.error ? 'true' : nothing}
      aria-describedby=${describedBy(o)}
    />
    ${o.helper ? html`<p class="field__help" id=${`${o.id}-help`}>${o.helper}</p>` : nothing}
    ${fieldError(o)}
  </div>`;
}

/**
 * Shows or hides the password typed in the field the button controls. Only attributes change:
 * the two labels are both rendered by Lit and the stylesheet shows the one that applies.
 */
function togglePassword(e: Event) {
  const button = e.currentTarget as HTMLButtonElement;
  const input = document.getElementById(button.getAttribute('aria-controls') ?? '') as HTMLInputElement | null;
  if (!input) return;
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  button.toggleAttribute('data-shown', show);
}

/** A password input with a button that shows what was typed. */
export function passwordField(o: FieldOptions) {
  return html`<div class="field">
    <label class="field__label" for=${o.id}>${o.label}</label>
    <div class="field__wrap">
      <input
        class="input input--with-action"
        id=${o.id}
        name=${o.id}
        type="password"
        autocomplete=${o.autocomplete ?? 'current-password'}
        aria-invalid=${o.error ? 'true' : nothing}
        aria-describedby=${describedBy(o)}
      />
      <button type="button" class="field__action swap" aria-controls=${o.id} @click=${togglePassword}>
        <span class="swap__off">${t('show_password')}</span><span class="swap__on">${t('hide_password')}</span>
      </button>
    </div>
    ${o.helper ? html`<p class="field__help" id=${`${o.id}-help`}>${o.helper}</p>` : nothing}
    ${fieldError(o)}
  </div>`;
}

/** When each copy button goes back to its first label. */
const copyTimers = new WeakMap<HTMLElement, number>();

/** Copies `text`; the button's own label says it worked, for 2.5 s (an attribute swaps the label). */
async function copyFrom(e: Event, text: string) {
  const button = e.currentTarget as HTMLButtonElement;
  const status = button.parentElement?.querySelector('[role="status"]');
  const reset = () => {
    window.clearTimeout(copyTimers.get(button));
    delete button.dataset.copied;
    if (status) status.textContent = '';
  };
  try {
    await navigator.clipboard.writeText(text);
    reset();
    button.dataset.copied = '';
    if (status) status.textContent = t('copied');
    copyTimers.set(button, window.setTimeout(reset, 2500));
  } catch {
    reset();
    // Clipboard blocked (insecure context): select the link so it can be copied by hand.
    const code = button.parentElement?.querySelector('code');
    if (code) getSelection()?.selectAllChildren(code);
    toast(t('copy_failed'), 'info');
  }
}

/** A link shown once (an invitation, a password reset), with a button that copies it. */
export function copyLink(text: string) {
  return html`<div class="copy-link">
    <code class="copy-link__text">${text}</code>
    <button type="button" class="btn btn--sm swap" @click=${(e: Event) => copyFrom(e, text)}>
      <span class="swap__off">${t('copy')}</span><span class="swap__on">${t('copied')}</span>
    </button>
    <span class="visually-hidden" role="status"></span>
  </div>`;
}

/** A small spinner beside its label; it keeps turning under reduced motion, like any loader. */
export function loadingLine(label = t('loading')) {
  return html`<p class="loading" role="status"><span class="spinner keep-motion" aria-hidden="true"></span>${label}</p>`;
}

/** Sign in, register, reset: what Maniroc does beside a field of dots, and the form on the other side. */
export function authPage(title: string, intro: unknown, body: unknown) {
  return html`<div class="auth">
    <div class="auth__stage">
      <dot-field class="auth__dots" picture="/two-moons.webp" shapes="integral pi sigma bell"></dot-field>
      <p class="auth__pitch">${t('sign_in_intro')}</p>
    </div>
    <div class="auth__side">
      <div class="auth__head">
        <h1>${title}</h1>
        ${intro}
      </div>
      ${body}
    </div>
  </div>`;
}

/** The close control in a dialog's head. */
export function closeButton(onClose: () => void) {
  return html`<button type="button" class="icon-btn" aria-label=${t('close')} @click=${onClose}>
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <path d="M3.5 3.5l9 9m0-9l-9 9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none" />
    </svg>
  </button>`;
}
