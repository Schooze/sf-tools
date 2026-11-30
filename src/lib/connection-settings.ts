export const DEFAULT_RESPONSE_TIMEOUT_MS = 2000;
export const MIN_RESPONSE_TIMEOUT_MS = 100;
export const MAX_RESPONSE_TIMEOUT_MS = 60000;
const STORAGE_KEY = 'sf-tools.response-timeout-ms';

export function validResponseTimeout(value: number) {
  return (
    Number.isInteger(value) && value >= MIN_RESPONSE_TIMEOUT_MS && value <= MAX_RESPONSE_TIMEOUT_MS
  );
}

export function loadResponseTimeout(): number {
  try {
    const value = Number(localStorage.getItem(STORAGE_KEY));
    if (validResponseTimeout(value)) return value;
  } catch {
    // Storage can be unavailable in previews or restricted WebView profiles.
  }
  return DEFAULT_RESPONSE_TIMEOUT_MS;
}

export function saveResponseTimeout(value: number): boolean {
  if (!validResponseTimeout(value)) return false;
  try {
    localStorage.setItem(STORAGE_KEY, String(value));
    return true;
  } catch {
    return false;
  }
}
