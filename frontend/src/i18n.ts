import { fr, type Messages } from './i18n/fr';

// The interface is in French only; strings stay in one table so wording is easy to review.
export type MessageKey = keyof Messages;

export function t(key: MessageKey, vars: Record<string, string | number> = {}): string {
  const template = fr[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? `{${name}}`));
}

/** Translate a key that comes from the server (error codes); unknown keys fall back. */
export function tMaybe(key: string, fallback: MessageKey, vars: Record<string, string | number> = {}): string {
  return key in fr ? t(key as MessageKey, vars) : t(fallback, vars);
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds - m * 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
