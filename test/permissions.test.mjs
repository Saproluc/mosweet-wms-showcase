import test from 'node:test';
import assert from 'node:assert/strict';
import { TEMPLATES, allows, blankPermissions, can, exceeds, permissionsFromBody } from '../dist/permissions.js';

test('edit includes view, and none does not', () => {
  assert.equal(allows('edit', 'view'), true);
  assert.equal(allows('view', 'edit'), false);
  assert.equal(allows('none', 'view'), false);
  assert.equal(allows('view', 'view'), true);
});

test('the owner bypasses feature checks', () => {
  assert.equal(can({ is_owner: true, permissions: blankPermissions() }, 'users', 'edit'), true);
  assert.equal(can({ is_owner: false, permissions: TEMPLATES.readonly }, 'adjust', 'edit'), false);
  assert.equal(can({ is_owner: false, permissions: TEMPLATES.staff }, 'adjust', 'edit'), true);
  assert.equal(can({ is_owner: false, permissions: TEMPLATES.staff }, 'users', 'view'), false);
});

test('a manager cannot grant a switch they do not hold', () => {
  const actor = { ...TEMPLATES.staff, users: 'edit' };
  const asked = { ...TEMPLATES.staff, backups: 'edit', users: 'edit' };
  assert.equal(exceeds(asked, actor), 'backups');
  assert.equal(exceeds(TEMPLATES.readonly, TEMPLATES.staff), null);
  assert.equal(exceeds(TEMPLATES.manager, TEMPLATES.staff), 'catalog');
});

test('a template can be customized per person', () => {
  const same = permissionsFromBody({ template: 'readonly' });
  assert.equal(same.template, 'readonly');
  assert.equal(same.permissions.catalog, 'view');
  assert.equal(same.permissions.adjust, 'none');
  const custom = permissionsFromBody({ template: 'staff', permissions: { catalog: 'edit' } });
  assert.equal(custom.template, 'custom');
  assert.equal(custom.permissions.catalog, 'edit');
  assert.equal(custom.permissions.adjust, 'edit');
});
