export class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

export function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: string }).code === '23505';
}

export function cleanCode(raw: unknown): string {
  return String(raw ?? '').replace(/[\u0000-\u001F\u007F]/g, '').trim();
}

export function likeContains(raw: string): string {
  return `%${raw.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export function likePrefix(raw: string): string {
  return `${raw.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export function requireText(raw: unknown, label: string, max: number): string {
  const value = String(raw ?? '').trim().replace(/[ \t]+/g, ' ');
  if (!value) throw new HttpError(400, `Enter a ${label}.`);
  if (value.length > max) throw new HttpError(400, `${label} must be ${max} characters or less.`);
  return value;
}

export function optionalText(raw: unknown, max: number): string {
  const value = String(raw ?? '').trim();
  if (value.length > max) throw new HttpError(400, `That text must be ${max} characters or less.`);
  return value;
}

export function normalizeSku(raw: unknown): string {
  const sku = String(raw ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9._/+-]{0,39}$/.test(sku)) {
    throw new HttpError(400, 'Part numbers use letters, numbers, and . _ / + - and can be up to 40 characters.');
  }
  return sku;
}

export function normalizeBarcode(raw: unknown, fallback: string): string {
  const value = String(raw ?? '').trim().toUpperCase();
  if (!value) return fallback;
  if (!/^[A-Z0-9][A-Z0-9._/+-]{0,79}$/.test(value)) {
    throw new HttpError(400, 'Barcodes use letters, numbers, and simple symbols, up to 80 characters.');
  }
  return value;
}

export function normalizeCode(raw: unknown, label: string): string {
  const value = String(raw ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9._-]{0,20}$/.test(value)) {
    throw new HttpError(400, `${label} should be short, like A, 01, or B1. Use letters, numbers, dot, underscore, or dash.`);
  }
  return value;
}

export function normalizeUnit(raw: unknown): string {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return 'ea';
  if (!/^[a-z0-9]{1,12}$/.test(value)) {
    throw new HttpError(400, 'Unit should be a short word like ea or set.');
  }
  return value;
}

export function parseQty(raw: unknown): number {
  if (typeof raw === 'string' && raw.trim() === '') {
    throw new HttpError(400, 'Enter a whole quantity greater than zero.');
  }
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isInteger(n) || n <= 0 || n > 1_000_000) {
    throw new HttpError(400, 'Enter a whole quantity greater than zero.');
  }
  return n;
}

export function parseOptionalInt(raw: unknown, label: string): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isInteger(n) || n < 0 || n > 1_000_000) {
    throw new HttpError(400, `${label} must be a whole number, or left blank.`);
  }
  return n;
}

export function htmlEscape(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

export function asInt(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function parseId(raw: unknown, label = 'That record'): number {
  const text = String(raw ?? '').trim();
  if (!/^[1-9]\d*$/.test(text)) throw new HttpError(400, `${label} was not found.`);
  const n = Number(text);
  if (!Number.isSafeInteger(n)) throw new HttpError(400, `${label} was not found.`);
  return n;
}

export function parseBool(raw: unknown, fallback: boolean): boolean {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (raw === true || raw === 'true' || raw === 1 || raw === '1') return true;
  if (raw === false || raw === 'false' || raw === 0 || raw === '0') return false;
  throw new HttpError(400, 'That yes/no value was not understood.');
}

export function clampInt(raw: unknown, min: number, max: number, fallback: number): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}
