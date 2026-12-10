import { ApiError } from './api';
import { tMaybe, type MessageKey } from './i18n';

export type ToastVariant = 'negative' | 'positive' | 'info';

/** Ask the app shell to show a toast. */
export function toast(message: string, variant: ToastVariant = 'info'): void {
  window.dispatchEvent(new CustomEvent('maniroc-toast', { detail: { message, variant } }));
}

/** Message for an error from the API, translated when the code is known. */
export function errorMessage(e: unknown, fallback: MessageKey = 'err_generic'): string {
  if (e instanceof ApiError) return tMaybe(`err_${e.code}`, fallback);
  return tMaybe('err_generic', fallback);
}
