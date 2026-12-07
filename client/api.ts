export type Role = 'admin' | 'staff';
export type Level = 'none' | 'view' | 'edit';
export type Permissions = Record<string, Level>;

export type User = {
  id: number;
  username: string;
  display_name: string;
  role: Role;
  active?: boolean;
  must_change_password: boolean;
  is_owner?: boolean;
  manager_id?: number | null;
  template?: string;
  permissions?: Permissions;
  last_login_at?: string | null;
};

export type Person = User & {
  active: boolean;
  is_owner: boolean;
  manager_id: number | null;
  manager_name: string | null;
  template: string;
  permissions: Permissions;
  last_login_at: string | null;
};

export type TeamPayload = {
  users: Person[];
  templates: Record<string, Permissions>;
  features: { id: string; label: string }[];
  actor: { id: number; is_owner: boolean; permissions: Permissions };
};

export type Session = {
  user: User;
  csrf_token: string;
  demo: boolean;
  business_name: string;
  version: string;
};

export type Product = {
  id: number;
  sku: string;
  name: string;
  description: string;
  category: string | null;
  barcode: string;
  photo_url: string | null;
  unit: string;
  reorder_point: number | null;
  reorder_qty: number | null;
  active: boolean;
  on_hand: number;
  updated_at?: string;
  stock?: StockLine[];
};

export type StockLine = {
  location_id: number;
  qty: number;
  code_path: string;
  name_path: string;
  barcode: string;
  product_id?: number;
  sku?: string;
  name?: string;
};

export type Loc = {
  id: number;
  parent_id: number | null;
  kind: 'warehouse' | 'aisle' | 'shelf' | 'bin';
  code: string;
  name: string;
  barcode: string;
  active: boolean;
  code_path: string;
  name_path: string;
  units: number;
  sku_count: number;
};

export type Movement = {
  id: number;
  product_id: number;
  sku: string;
  product_name: string;
  qty: number;
  movement_type: string;
  from_path: string | null;
  to_path: string | null;
  reason: string;
  note: string;
  who: string;
  created_at: string;
};

export type Resolve =
  | { match: 'product'; query: string; product: Product; stock: StockLine[] }
  | { match: 'location'; query: string; location: Loc; stock: StockLine[] }
  | { match: 'many'; query: string; products: Product[]; locations: Loc[] }
  | { match: 'none'; query: string; products: Product[]; locations: Loc[] };

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

let session: Session | null = null;
let loaded = false;
export let sessionLost = false;

export function getSession(): Session | null {
  return session;
}

export function setSession(next: Session | null): void {
  session = next;
  loaded = true;
  sessionLost = false;
}

export function clearLoaded(): void {
  loaded = false;
  session = null;
}

async function parseBody(res: Response): Promise<Record<string, unknown> | null> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { error: text.slice(0, 180) };
  }
}

async function req(path: string, opts: RequestInit = {}): Promise<Record<string, unknown>> {
  const headers = new Headers(opts.headers);
  if (opts.body && !(opts.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const method = (opts.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && session?.csrf_token) {
    headers.set('X-CSRF-Token', session.csrf_token);
  }
  let res: Response;
  try {
    res = await fetch(path, { ...opts, headers, credentials: 'same-origin' });
  } catch {
    throw new ApiError('Can’t reach the warehouse app. Check that it is running.', 0);
  }
  const data = await parseBody(res);
  if (res.status === 401 && path !== '/api/login') {
    session = null;
    loaded = false;
    sessionLost = true;
    throw new ApiError('Please sign in again.', 401);
  }
  if (!res.ok) {
    const message = typeof data?.error === 'string' ? data.error : 'Something went wrong.';
    throw new ApiError(message, res.status);
  }
  return data || {};
}

export async function ensureSession(): Promise<Session | null> {
  if (loaded) return session;
  try {
    const res = await fetch('/api/me', { credentials: 'same-origin' });
    if (res.status === 401) {
      session = null;
      loaded = true;
      return null;
    }
    if (!res.ok) throw new ApiError('Could not reach the app.', res.status);
    session = await res.json() as Session;
    loaded = true;
    return session;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError('Can’t reach the warehouse app. Check that it is running.', 0);
  }
}

export async function login(username: string, password: string): Promise<Session> {
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ username, password }),
  });
  const data = await parseBody(res);
  if (!res.ok) throw new ApiError(typeof data?.error === 'string' ? data.error : 'Could not sign in.', res.status);
  session = data as unknown as Session;
  loaded = true;
  sessionLost = false;
  return session;
}

export async function logout(): Promise<void> {
  await req('/api/logout', { method: 'POST' });
  clearLoaded();
}

export const api = {
  dashboard: () => req('/api/dashboard'),
  suggest: (q: string) => req(`/api/suggest?q=${encodeURIComponent(q)}`),
  resolve: (code: string) => req(`/api/resolve?code=${encodeURIComponent(code)}`) as Promise<Resolve>,
  products: (query: Record<string, string | number>) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) params.set(key, String(value));
    return req(`/api/products?${params}`);
  },
  product: (id: number) => req(`/api/products/${id}`),
  saveProduct: (id: number | null, body: unknown) => req(id ? `/api/products/${id}` : '/api/products', {
    method: id ? 'PATCH' : 'POST',
    body: JSON.stringify(body),
  }),
  uploadPhoto: (id: number, file: File) => {
    const body = new FormData();
    body.append('photo', file);
    return req(`/api/products/${id}/photo`, { method: 'POST', body });
  },
  deletePhoto: (id: number) => req(`/api/products/${id}/photo`, { method: 'DELETE' }),
  categories: () => req('/api/categories'),
  locations: () => req('/api/locations'),
  location: (id: number) => req(`/api/locations/${id}`),
  saveBin: (body: unknown) => req('/api/locations/bins', { method: 'POST', body: JSON.stringify(body) }),
  updateLocation: (id: number, body: unknown) => req(`/api/locations/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteLocation: (id: number) => req(`/api/locations/${id}`, { method: 'DELETE' }),
  adjust: (body: unknown) => req('/api/inventory/adjust', { method: 'POST', body: JSON.stringify(body) }),
  move: (body: unknown) => req('/api/inventory/move', { method: 'POST', body: JSON.stringify(body) }),
  movements: (query: Record<string, string | number>) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== '') params.set(key, String(value));
    return req(`/api/movements?${params}`);
  },
  team: () => req('/api/team'),
  audit: (userId: number | null) => req(`/api/audit${userId ? `?user_id=${userId}` : ''}`),
  settings: () => req('/api/settings'),
  saveSettings: (body: unknown) => req('/api/settings', { method: 'PATCH', body: JSON.stringify(body) }),
  uploadLogo: (file: File) => {
    const body = new FormData();
    body.append('logo', file);
    return req('/api/settings/logo', { method: 'POST', body });
  },
  createUser: (body: unknown) => req('/api/users', { method: 'POST', body: JSON.stringify(body) }),
  updateUser: (id: number, body: unknown) => req(`/api/users/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  changePassword: (body: unknown) => req('/api/me/password', { method: 'POST', body: JSON.stringify(body) }),
  send: (path: string, body: unknown, method = 'POST') => req(path, { method, body: JSON.stringify(body) }),
  importCsv: (file: File) => {
    const body = new FormData();
    body.append('file', file);
    return req('/api/products/import', { method: 'POST', body });
  },
};
