export class AppError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function emailAddress(value: unknown): string {
  if (typeof value !== 'string') throw new AppError(400, '請輸入有效的 Email。');
  const email = normalizeEmail(value);
  if (email.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)) {
    throw new AppError(400, '請輸入有效的 Email。');
  }
  return email;
}

export async function sha256(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function randomToken(bytes = 32): string {
  const random = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...random)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function integer(value: unknown, field: string, minimum = 1): number {
  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new AppError(400, `${field} 格式錯誤。`);
  }
  return parsed;
}

export function text(value: unknown, field: string, max: number, allowEmpty = false): string {
  if (typeof value !== 'string' || value.trim().length > max || (!allowEmpty && !value.trim())) {
    throw new AppError(400, `${field} 須符合 ${max} 字以內的格式。`);
  }
  return value.trim();
}
