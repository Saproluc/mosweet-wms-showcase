export const FEATURES = [
  'catalog',
  'locations',
  'inventory',
  'adjust',
  'move',
  'receiving',
  'shipping',
  'reports',
  'reorder',
  'labels',
  'backups',
  'settings',
  'users',
  'finance',
] as const;

export type Feature = (typeof FEATURES)[number];
export type Level = 'none' | 'view' | 'edit';
export type Permissions = Record<Feature, Level>;

export const FEATURE_LABELS: Record<Feature, string> = {
  catalog: 'Parts catalog',
  locations: 'Locations',
  inventory: 'Stock on hand',
  adjust: 'Stock adjustments',
  move: 'Moves between bins',
  receiving: 'Receiving',
  shipping: 'Picking, packing, and shipping',
  reports: 'Reports and CSV export',
  reorder: 'Low stock and reorder',
  labels: 'Labels and printing',
  backups: 'Backups',
  settings: 'Company settings',
  users: 'Team and user accounts',
  finance: 'Accounts and billing',
};

const RANK: Record<Level, number> = { none: 0, view: 1, edit: 2 };

export function blankPermissions(): Permissions {
  return {
    catalog: 'none',
    locations: 'none',
    inventory: 'none',
    adjust: 'none',
    move: 'none',
    receiving: 'none',
    shipping: 'none',
    reports: 'none',
    reorder: 'none',
    labels: 'none',
    backups: 'none',
    settings: 'none',
    users: 'none',
    finance: 'none',
  };
}

function fill(base: Permissions, patch: Partial<Permissions>): Permissions {
  return { ...base, ...patch };
}

export const TEMPLATES: Record<'manager' | 'staff' | 'readonly', Permissions> = {
  manager: fill(blankPermissions(), {
    catalog: 'edit',
    locations: 'edit',
    inventory: 'view',
    adjust: 'edit',
    move: 'edit',
    receiving: 'edit',
    shipping: 'edit',
    reports: 'edit',
    reorder: 'edit',
    labels: 'edit',
    backups: 'edit',
    settings: 'edit',
    users: 'edit',
    finance: 'edit',
  }),
  staff: fill(blankPermissions(), {
    catalog: 'view',
    locations: 'view',
    inventory: 'view',
    adjust: 'edit',
    move: 'edit',
    receiving: 'edit',
    shipping: 'edit',
    reports: 'view',
    reorder: 'view',
    labels: 'edit',
    backups: 'none',
    settings: 'none',
    users: 'none',
  }),
  readonly: fill(blankPermissions(), {
    catalog: 'view',
    locations: 'view',
    inventory: 'view',
    adjust: 'none',
    move: 'none',
    receiving: 'view',
    shipping: 'view',
    reports: 'view',
    reorder: 'view',
    labels: 'view',
    backups: 'none',
    settings: 'none',
    users: 'none',
  }),
};

export const OWNER_PERMISSIONS: Permissions = fill(blankPermissions(), {
  catalog: 'edit',
  locations: 'edit',
  inventory: 'view',
  adjust: 'edit',
  move: 'edit',
  receiving: 'edit',
  shipping: 'edit',
  reports: 'edit',
  reorder: 'edit',
  labels: 'edit',
  backups: 'edit',
  settings: 'edit',
    users: 'edit',
    finance: 'edit',
});

export function isLevel(value: unknown): value is Level {
  return value === 'none' || value === 'view' || value === 'edit';
}

export function parsePermissions(raw: unknown): Permissions {
  const out = blankPermissions();
  if (!raw || typeof raw !== 'object') return out;
  for (const feature of FEATURES) {
    const value = (raw as Record<string, unknown>)[feature];
    if (isLevel(value)) out[feature] = value;
  }
  return out;
}

export function allows(granted: Level, needed: Level): boolean {
  return RANK[granted] >= RANK[needed];
}

export function can(
  user: { is_owner?: boolean; permissions?: Permissions | null },
  feature: Feature,
  needed: Level,
): boolean {
  if (needed === 'none') return true;
  if (user.is_owner) return true;
  const granted = user.permissions?.[feature] ?? 'none';
  return allows(granted, needed);
}

export function mergePermissions(base: Permissions, extra: Permissions): Permissions {
  const out = { ...base };
  for (const feature of FEATURES) {
    if (RANK[extra[feature]] > RANK[out[feature]]) out[feature] = extra[feature];
  }
  return out;
}

export function exceeds(requested: Permissions, actor: Permissions): Feature | null {
  for (const feature of FEATURES) {
    if (RANK[requested[feature]] > RANK[actor[feature]]) return feature;
  }
  return null;
}

export function templateOrCustom(raw: unknown): 'manager' | 'staff' | 'readonly' | null {
  if (raw === 'manager' || raw === 'staff' || raw === 'readonly') return raw;
  return null;
}

export function permissionsFromBody(body: { template?: unknown; permissions?: unknown }): {
  template: string;
  permissions: Permissions;
} {
  const named = templateOrCustom(body.template);
  const base = named ? { ...TEMPLATES[named] } : blankPermissions();
  const permissions = { ...base };
  if (body.permissions && typeof body.permissions === 'object') {
    for (const feature of FEATURES) {
      const value = (body.permissions as Record<string, unknown>)[feature];
      if (isLevel(value)) permissions[feature] = value;
    }
  }
  const unchanged = named ? FEATURES.every((feature) => permissions[feature] === TEMPLATES[named][feature]) : false;
  return { template: unchanged && named ? named : 'custom', permissions };
}
