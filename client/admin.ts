import { api, type Permissions, type Person, type TeamPayload } from './api.js';
import { allowed, jobTitle, type Feature } from './access.js';
import { esc, fmtWhen } from './ui.js';

const LEVELS: { value: 'none' | 'view' | 'edit'; label: string }[] = [
  { value: 'none', label: 'No access' },
  { value: 'view', label: 'View' },
  { value: 'edit', label: 'View and edit' },
];

function rank(level: string): number {
  if (level === 'edit') return 2;
  if (level === 'view') return 1;
  return 0;
}

function denied(title: string): string {
  return `<div class="page-head"><h1>${esc(title)}</h1></div><p>You do not have access to that.</p>`;
}

function subnav(current: string): string {
  const links: [string, string, string, string][] = [
    ['people', '#/admin', 'Employees', 'users:view'],
    ['groups', '#/groups', 'User groups', 'users:view'],
    ['activity', '#/admin/activity', 'Activity log', 'users:view'],
    ['settings', '#/admin/settings', 'Company settings', 'settings:view'],
    ['keys', '#/api-keys', 'API keys', 'settings:view'],
  ];
  return `<nav class="admin-nav">${links.map(([id, href, label, need]) => {
    const [feature, level] = need.split(':');
    if (!allowed(feature, level)) return '';
    return `<a class="${current === id ? 'on' : ''}" href="${href}">${label}</a>`;
  }).join('')}</nav>`;
}

function statusText(person: Person): string {
  if (!person.active) return 'Inactive';
  if (person.must_change_password) return 'Needs a new password';
  return 'Active';
}

export async function adminListView(): Promise<string> {
  if (!allowed('users', 'view')) return denied('Admin');
  const data = await api.team() as TeamPayload;
  const rows = data.users.map((person, index) => {
    const when = person.last_login_at ? fmtWhen(person.last_login_at) : 'Has not signed in';
    const editable = allowed('users', 'edit') && !person.is_owner && person.id !== data.actor.id;
    const pill = !person.active ? 'muted' : person.must_change_password ? 'progress' : 'good';
    return `<tr class="${person.active ? '' : 'inactive'}">
      <td>${index + 1}</td>
      <td><div class="id-main">${esc(person.display_name)}</div><div class="id-sub">${esc(person.username)}</div></td>
      <td>${esc(jobTitle(person.template, person.is_owner))}</td>
      <td><span class="pill ${pill}">${esc(statusText(person))}</span></td>
      <td>${esc(when)}</td>
      <td>${esc(person.manager_name || (person.is_owner ? 'Owner' : ''))}</td>
      <td>${editable ? `<a class="act" href="#/admin/${person.id}">Edit</a>` : ''}</td>
    </tr>`;
  }).join('');
  const scope = data.actor.is_owner
    ? 'You are the owner, so this list is everyone.'
    : 'This list is the people you added, and the people they added.';
  const add = allowed('users', 'edit') ? '<a class="btn primary" href="#/admin/new">Add employee</a>' : '';
  return `<div class="page-head"><div><h1>Employees</h1></div></div>
    ${subnav('people')}
    <p class="lede">${scope} A new employee signs in with a temporary password, then must choose their own before they can work.</p>
    <div class="toolbar"><span style="flex:1"></span>${add}</div>
    <div class="table-wrap"><table class="grid"><thead><tr><th>#</th><th>Employee</th><th>Role</th><th>Status</th><th>Last sign-in</th><th>Added by</th><th>Actions</th></tr></thead><tbody>${rows || '<tr><td colspan="7">No employees yet.</td></tr>'}</tbody></table></div>`;
}

function permData(data: TeamPayload): string {
  const payload = {
    templates: data.templates,
    caps: data.actor.permissions,
    owner: data.actor.is_owner,
  };
  return esc(JSON.stringify(payload));
}

function levelOptions(feature: string, current: string, caps: Permissions, owner: boolean): string {
  const cap = owner ? 'edit' : (caps[feature as Feature] || 'none');
  return LEVELS.map((level) => {
    const blocked = rank(level.value) > rank(cap);
    return `<option value="${level.value}" ${level.value === current ? 'selected' : ''} ${blocked ? 'disabled' : ''}>${level.label}</option>`;
  }).join('');
}

function permissionFields(features: TeamPayload['features'], current: Permissions, caps: Permissions, owner: boolean): string {
  return features.map((feature) => `<label class="perm-row"><span>${esc(feature.label)}</span>
    <select name="perm_${esc(feature.id)}">${levelOptions(feature.id, current[feature.id] || 'none', caps, owner)}</select>
  </label>`).join('');
}

function templateOptions(selected: string): string {
  const options: [string, string][] = [
    ['staff', 'Warehouse staff'],
    ['manager', 'Manager'],
    ['readonly', 'Read-only'],
    ['custom', 'Custom'],
  ];
  return options.map(([value, label]) => `<option value="${value}" ${value === selected ? 'selected' : ''}>${label}</option>`).join('');
}

export async function adminNewView(): Promise<string> {
  if (!allowed('users', 'edit')) return denied('Add a person');
  const data = await api.team() as TeamPayload;
  const start = data.templates.staff;
  return `<div class="page-head"><div><h1>Add employee</h1></div></div>
    ${subnav('people')}
    <form class="stack" data-form="team-create">
      <input type="hidden" name="perm_data" value="${permData(data)}">
      <div class="step"><span class="step-no">1</span><div><strong>Account</strong><small>They must change this password the first time they sign in</small></div></div>
      <div class="form-grid">
        <label>Username<span class="req">*</span> <input name="username" required autocapitalize="off" autocomplete="off" spellcheck="false"></label>
        <label>Name<span class="req">*</span> <input name="display_name" required autocomplete="off"></label>
        <label>Temporary password<span class="req">*</span> <input name="password" type="password" required autocomplete="new-password" minlength="8"></label>
        <label>Role <select name="template">${templateOptions('staff')}</select></label>
      </div>
      <p class="hint">A manager can add people under themselves, but only with access they already have. Change any switch after picking a role.</p>
      <div class="step"><span class="step-no">2</span><div><strong>Permissions</strong><small>What this employee can see and change</small></div></div>
      <div class="perm-list">${permissionFields(data.features, start, data.actor.permissions, data.actor.is_owner)}</div>
      <div class="form-bar"><a class="btn" href="#/admin">Cancel</a><button class="btn primary" type="submit">Save</button></div>
    </form>`;
}

export async function adminUserView(id: number): Promise<string> {
  if (!allowed('users', 'edit')) return denied('Person');
  const data = await api.team() as TeamPayload;
  const person = data.users.find((item) => item.id === id);
  if (!person) return `<div class="page-head"><h1>Person</h1></div><p>That person is not on your team.</p>`;
  if (person.is_owner) return `<div class="page-head"><h1>${esc(person.display_name)}</h1></div><p>The owner account is changed from Account, not from this list.</p>`;
  if (person.id === data.actor.id) return `<div class="page-head"><h1>${esc(person.display_name)}</h1></div><p>Change your own password from Account.</p>`;
  return `<div class="page-head"><div><h1>${esc(person.display_name)}</h1></div></div>
    ${subnav('people')}
    <p class="sku">${esc(person.username)} · ${esc(jobTitle(person.template, false))}</p>
    <form class="stack" data-form="team-update">
      <input type="hidden" name="id" value="${person.id}">
      <input type="hidden" name="perm_data" value="${permData(data)}">
      <div class="step"><span class="step-no">1</span><div><strong>Account</strong><small>Turn them off, or set a new temporary password</small></div></div>
      <div class="form-grid">
        <label>Name<span class="req">*</span> <input name="display_name" required value="${esc(person.display_name)}"></label>
        <label>Role <select name="template">${templateOptions(person.template === 'manager' || person.template === 'staff' || person.template === 'readonly' ? person.template : 'custom')}</select></label>
        <label>New temporary password <input name="password" type="password" autocomplete="new-password" minlength="8" placeholder="Leave blank to keep"></label>
      </div>
      <label class="check"><input type="checkbox" name="active" ${person.active ? 'checked' : ''}> Active — uncheck to deactivate sign-in</label>
      <p class="hint">A new temporary password signs them out. They must choose their own the next time they sign in.</p>
      <div class="step"><span class="step-no">2</span><div><strong>Permissions</strong><small>What this employee can see and change</small></div></div>
      <div class="perm-list">${permissionFields(data.features, person.permissions, data.actor.permissions, data.actor.is_owner)}</div>
      <div class="form-bar"><a class="btn" href="#/admin">Cancel</a><button class="btn primary" type="submit">Save</button></div>
    </form>`;
}

const ACTION_LABELS: Record<string, string> = {
  login: 'Signed in',
  logout: 'Signed out',
  password_change: 'Changed their password',
  user_create: 'Added a person',
  user_update: 'Updated a person',
  user_password_reset: 'Set a temporary password',
  user_deactivate: 'Deactivated a person',
  user_reactivate: 'Turned a person back on',
  product_create: 'Added a part',
  product_update: 'Updated a part',
  csv_import: 'Imported a spreadsheet',
  stock_adjust: 'Adjusted stock',
  stock_move: 'Moved stock',
  location_create: 'Added a bin',
  location_update: 'Updated a location',
  location_delete: 'Deleted a location',
  settings_update: 'Updated company settings',
  inbound_create: 'Created a receipt',
  inbound_finish: 'Finished putaway',
  order_create: 'Created an order',
  order_pick: 'Picked an order',
  order_pack: 'Packed an order',
  order_ship: 'Shipped an order',
  return_create: 'Created a return',
  work_order_create: 'Created a work order',
  product_profile: 'Updated shipping details',
  fba_create: 'Created an FBA restock',
  storage_run: 'Posted a storage fee',
  money_decide: 'Decided a money request',
};

function actionLabel(action: string): string {
  if (ACTION_LABELS[action]) return ACTION_LABELS[action];
  const words = action.replace(/_/g, ' ').trim();
  if (!words) return action;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export async function adminActivityView(userId: number | null): Promise<string> {
  if (!allowed('users', 'view')) return denied('Activity');
  const [team, audit] = await Promise.all([
    api.team() as Promise<TeamPayload>,
    api.audit(userId) as Promise<{ events: { id: number; user_name: string; action: string; detail: string; created_at: string }[] }>,
  ]);
  const options = [`<option value="">Everyone you can see</option>`].concat(team.users.map((person) =>
    `<option value="${person.id}" ${person.id === userId ? 'selected' : ''}>${esc(person.display_name)}</option>`,
  ));
  const table = audit.events.length
    ? `<div class="table-wrap"><table class="grid"><thead><tr><th>When</th><th>Employee</th><th>What</th><th>Detail</th></tr></thead><tbody>${audit.events.map((event) => `<tr>
        <td>${esc(fmtWhen(event.created_at))}</td>
        <td class="id-main">${esc(event.user_name || 'Someone')}</td>
        <td>${esc(actionLabel(event.action))}</td>
        <td class="meta">${esc(event.detail || '')}</td>
      </tr>`).join('')}</tbody></table></div>`
    : '<p class="muted">Nothing recorded yet.</p>';
  return `<div class="page-head"><div><h1>Activity log</h1></div></div>
    ${subnav('activity')}
    <p class="lede">Who did what, and when. This list only includes your team.</p>
    <label>Employee <select name="audit_user">${options.join('')}</select></label>
    ${table}`;
}

export async function adminSettingsView(): Promise<string> {
  if (!allowed('settings', 'view')) return denied('Settings');
  const data = await api.settings() as {
    settings: { company_name: string; logo_url: string | null; default_unit: string; default_warehouse_id: number | null };
    warehouses: { id: number; code: string; name: string }[];
  };
  const canEdit = allowed('settings', 'edit');
  const warehouseOptions = [`<option value="">No default</option>`].concat(data.warehouses.map((warehouse) =>
    `<option value="${warehouse.id}" ${warehouse.id === data.settings.default_warehouse_id ? 'selected' : ''}>${esc(warehouse.code)} · ${esc(warehouse.name || warehouse.code)}</option>`,
  ));
  const logo = data.settings.logo_url ? `<img class="logo-preview" alt="Company logo" src="${esc(data.settings.logo_url)}?v=${Date.now()}">` : '<p class="muted">No logo yet.</p>';
  return `<div class="page-head"><div><h1>Company settings</h1></div></div>
    ${subnav('settings')}
    <form class="stack" data-form="settings">
      <div class="form-grid">
        <label>Company name<span class="req">*</span> <input name="company_name" required value="${esc(data.settings.company_name)}" ${canEdit ? '' : 'disabled'}></label>
        <label>Usual unit <input name="default_unit" value="${esc(data.settings.default_unit)}" maxlength="12" ${canEdit ? '' : 'disabled'}></label>
        <label>Default warehouse <select name="default_warehouse_id" ${canEdit ? '' : 'disabled'}>${warehouseOptions.join('')}</select></label>
      </div>
      ${canEdit ? '<div class="form-bar"><button class="btn primary" type="submit">Save</button></div>' : ''}
    </form>
    <section class="block">
      <h2>Logo</h2>
      ${logo}
      ${canEdit ? `<form class="stack" data-form="settings-logo">
        <label>PNG, JPEG, or WEBP, under 2 MB <input name="logo" type="file" accept="image/png,image/jpeg,image/webp" required></label>
        <button class="btn" type="submit">Upload logo</button>
      </form>` : ''}
    </section>`;
}

export function permissionsFromForm(form: HTMLFormElement): Permissions {
  const permissions = {} as Permissions;
  form.querySelectorAll<HTMLSelectElement>('select[name^="perm_"]').forEach((select) => {
    const feature = select.name.slice(5) as Feature;
    const value = select.value === 'edit' || select.value === 'view' ? select.value : 'none';
    permissions[feature] = value;
  });
  return permissions;
}

export function onAdminChange(target: HTMLSelectElement): void {
  if (target.name === 'audit_user') {
    location.hash = target.value ? `#/admin/activity?user=${encodeURIComponent(target.value)}` : '#/admin/activity';
    return;
  }
  const form = target.form;
  if (!form) return;
  const raw = (form.elements.namedItem('perm_data') as HTMLInputElement | null)?.value;
  if (!raw) return;
  let parsed: { templates: Record<string, Permissions>; caps: Permissions; owner: boolean };
  try {
    parsed = JSON.parse(raw) as { templates: Record<string, Permissions>; caps: Permissions; owner: boolean };
  } catch {
    return;
  }
  if (target.name === 'template') {
    const named = parsed.templates[target.value];
    if (!named) return;
    let clamped = false;
    for (const [feature, level] of Object.entries(named)) {
      const select = form.elements.namedItem(`perm_${feature}`);
      if (!(select instanceof HTMLSelectElement)) continue;
      const cap = parsed.owner ? 'edit' : (parsed.caps[feature as Feature] || 'none');
      const use = rank(level) > rank(cap) ? cap : level;
      if (use !== level) clamped = true;
      select.value = use;
    }
    if (clamped) target.value = 'custom';
    return;
  }
  if (target.name.startsWith('perm_')) {
    const template = form.elements.namedItem('template');
    if (template instanceof HTMLSelectElement && template.value !== 'custom') template.value = 'custom';
  }
}
