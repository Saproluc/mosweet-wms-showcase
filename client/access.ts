import { getSession } from './api.js';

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

function rank(level: string | undefined): number {
  if (level === 'edit') return 2;
  if (level === 'view') return 1;
  return 0;
}

export function allowed(feature: string, level: string): boolean {
  const user = getSession()?.user;
  if (!user) return false;
  if (level === 'none') return true;
  if (user.is_owner) return true;
  return rank(user.permissions?.[feature]) >= rank(level);
}

export function jobTitle(template: string | undefined, isOwner?: boolean): string {
  if (isOwner || template === 'owner') return 'Owner';
  if (template === 'manager') return 'Manager';
  if (template === 'staff') return 'Warehouse staff';
  if (template === 'readonly') return 'Read-only';
  return 'Custom';
}
