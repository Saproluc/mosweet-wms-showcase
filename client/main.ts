import {
  api,
  clearLoaded,
  ensureSession,
  getSession,
  login,
  logout,
  sessionLost,
  setSession,
  type Resolve,
} from './api.js';
import { cameraMessage, startCamera, stopCamera } from './scanner.js';
import { applyModule, businessName, closePage, esc, filterMenu, loginHtml, rememberPage, shellHtml, syncShell, toast } from './ui.js';
import type { Session } from './api.js';
import {
  adminActivityView,
  adminListView,
  adminNewView,
  adminSettingsView,
  adminUserView,
  onAdminChange,
  permissionsFromForm,
} from './admin.js';
import { deskBits, inboundDetail, inboundForm, inboundList, orderDetail, orderForm, orderList, simpleList } from './flow.js';
import { apiKeysView, catalogExtra, downloadsView, financeView, groupsView, messageList, shippingDesk } from './moredesk.js';
import {
  accountView,
  binFormView,
  historyView,
  homeView,
  importView,
  locationView,
  locationsView,
  lowStockView,
  partsView,
  productFormView,
  productView,
  rememberImport,
  searchView,
} from './views.js';

type Route =
  | { name: 'home' }
  | { name: 'parts'; q: string; offset: number }
  | { name: 'part-new'; sku: string }
  | { name: 'part'; id: number }
  | { name: 'part-edit'; id: number }
  | { name: 'locations' }
  | { name: 'location-new' }
  | { name: 'location'; id: number }
  | { name: 'history'; q: string; offset: number }
  | { name: 'low-stock' }
  | { name: 'import' }
  | { name: 'admin' }
  | { name: 'admin-new' }
  | { name: 'admin-user'; id: number }
  | { name: 'admin-activity'; userId: number | null }
  | { name: 'admin-settings' }
  | { name: 'account' }
  | { name: 'search'; q: string }
  | { name: 'flow'; page: string; action: string; status: string }
  | { name: 'missing' };

let renderSeq = 0;
let suggestTimer = 0;
let wedgeBuf = '';
let wedgeLast = 0;

function parseRoute(): Route {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [pathPart, qs] = raw.split('?');
  const query = new URLSearchParams(qs || '');
  const parts = pathPart.split('/').filter(Boolean);
  const q = query.get('q') || '';
  const offset = Math.max(0, Number(query.get('offset') || 0) || 0);
  if (parts.length === 0 || parts[0] === 'home') return { name: 'home' };
  if (parts[0] === 'parts' && parts[1] === 'new') return { name: 'part-new', sku: query.get('sku') || '' };
  if (parts[0] === 'parts' && parts[2] === 'edit') return { name: 'part-edit', id: Number(parts[1]) };
  if (parts[0] === 'parts' && parts[1]) return { name: 'part', id: Number(parts[1]) };
  if (parts[0] === 'parts') return { name: 'parts', q, offset };
  if (parts[0] === 'locations' && parts[1] === 'new') return { name: 'location-new' };
  if (parts[0] === 'locations' && parts[1]) return { name: 'location', id: Number(parts[1]) };
  if (parts[0] === 'locations') return { name: 'locations' };
  if (parts[0] === 'history') return { name: 'history', q, offset };
  if (parts[0] === 'low-stock') return { name: 'low-stock' };
  if (parts[0] === 'import') return { name: 'import' };
  if (parts[0] === 'admin' && parts[1] === 'new') return { name: 'admin-new' };
  if (parts[0] === 'admin' && parts[1] === 'activity') {
    const userId = Number(query.get('user') || 0);
    return { name: 'admin-activity', userId: userId > 0 ? userId : null };
  }
  if (parts[0] === 'admin' && parts[1] === 'settings') return { name: 'admin-settings' };
  if ((parts[0] === 'admin' || parts[0] === 'users') && parts[1]) return { name: 'admin-user', id: Number(parts[1]) };
  if (parts[0] === 'admin' || parts[0] === 'users') return { name: 'admin' };
  if (parts[0] === 'account') return { name: 'account' };
  if (parts[0] === 'search') return { name: 'search', q };
  const flowPages = ['inbound', 'orders', 'returns', 'work', 'tracking', 'return-mail', 'stock', 'lots', 'ledger', 'catalog-extra', 'shipping', 'finance', 'groups', 'downloads', 'api-keys'];
  if (flowPages.includes(parts[0] || '')) return { name: 'flow', page: parts[0], action: parts[1] || '', status: query.get('status') || '' };
  return { name: 'missing' };
}

function titleFor(route: Route): string {
  switch (route.name) {
    case 'home': return 'Home';
    case 'parts': return 'Parts';
    case 'part-new': return 'New part';
    case 'part': return 'Part';
    case 'part-edit': return 'Edit part';
    case 'locations': return 'Locations';
    case 'location-new': return 'New bin';
    case 'location': return 'Location';
    case 'history': return 'History';
    case 'low-stock': return 'Low stock';
    case 'import': return 'Import';
    case 'admin': return 'Admin';
    case 'admin-new': return 'Add a person';
    case 'admin-user': return 'Person';
    case 'admin-activity': return 'Activity';
    case 'admin-settings': return 'Settings';
    case 'account': return 'Account';
    case 'search': return 'Search';
    case 'flow': {
      const names: Record<string, string> = {
        inbound: 'Receiving', orders: 'Orders', returns: 'Returns', work: 'Work orders', tracking: 'Tracking',
        'return-mail': 'Return labels', stock: 'Stock', lots: 'Stock age', ledger: 'Stock ledger',
        'catalog-extra': 'Part extras', shipping: 'Shipping', finance: 'Finance', groups: 'User groups',
        downloads: 'Downloads', 'api-keys': 'API keys',
      };
      return names[route.page] || 'Warehouse';
    }
    default: return 'Not found';
  }
}

function updateNav(): void {
  const raw = (location.hash.replace(/^#/, '') || '/').split('?')[0];
  const path = raw === '' || raw === '/' || raw === '/home' ? '/' : raw;
  const moreOn = ['/low-stock', '/import', '/admin', '/account', '/inbound', '/orders', '/returns', '/work', '/tracking', '/return-mail', '/stock', '/lots', '/ledger', '/finance', '/shipments', '/fba', '/groups', '/downloads'].some((item) => path === item || path.startsWith(`${item}/`));
  document.querySelectorAll<HTMLElement>('[data-nav]').forEach((el) => {
    const nav = el.dataset.nav || '';
    const on = nav === 'more'
      ? moreOn
      : nav === '/'
        ? path === '/'
        : nav === '/admin'
          ? path === '/admin' || path.startsWith('/admin/new') || /^\/admin\/\d+/.test(path)
          : path === nav || path.startsWith(`${nav}/`);
    el.classList.toggle('active', on);
    if (on) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
}

function showLogin(error = ''): void {
  const app = document.getElementById('app');
  if (!app) return;
  app.innerHTML = loginHtml(error);
  document.title = `Sign in · ${businessName()}`;
}

function showPasswordGate(error = ''): void {
  const app = document.getElementById('app');
  if (!app) return;
  app.innerHTML = `<div class="login-wrap"><form class="login-card" data-form="password-gate">
    <div class="logo"><span class="logo-mark"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3s6 7 6 11a6 6 0 0 1-12 0c0-4 6-11 6-11z"/></svg></span>${esc(businessName())}</div>
    <h1>Choose your password</h1>
    <p class="lede">This is your first sign-in. The temporary password cannot stay. Pick your own before you can see the warehouse.</p>
    ${error ? `<p class="form-error">${esc(error)}</p>` : ''}
    <label>Temporary password <input name="current_password" type="password" autocomplete="current-password" required></label>
    <label>New password <input name="new_password" type="password" autocomplete="new-password" required></label>
    <label>Confirm new password <input name="confirm" type="password" autocomplete="new-password" required></label>
    <button class="btn primary" type="submit">Save password</button>
  </form></div>`;
  document.title = `Choose a password · ${businessName()}`;
}

function ensureShell(): void {
  const session = getSession();
  if (!session) return;
  if (!document.getElementById('content')) {
    const app = document.getElementById('app');
    if (!app) return;
    app.innerHTML = shellHtml(session);
    bindScanInput();
  }
  syncShell(session);
}

async function renderContent(seq = ++renderSeq): Promise<void> {
  const content = document.getElementById('content');
  if (!content) return;
  const route = parseRoute();
  const pageTitle = titleFor(route);
  document.title = `${pageTitle} · ${businessName()}`;
  updateNav();
  rememberPage((location.hash.replace(/^#/, '') || '/'), pageTitle);
  applyModule();
  const slow = window.setTimeout(() => {
    if (seq === renderSeq) content.innerHTML = '<p class="muted">Loading…</p>';
  }, 250);
  try {
    let html = '';
    if (route.name === 'home') html = await homeView();
    else if (route.name === 'parts') html = await partsView(route.q, route.offset);
    else if (route.name === 'part-new') html = await productFormView(null, route.sku);
    else if (route.name === 'part-edit') html = await productFormView(route.id, '');
    else if (route.name === 'part') html = await productView(route.id);
    else if (route.name === 'locations') html = await locationsView();
    else if (route.name === 'location-new') html = await binFormView();
    else if (route.name === 'location') html = await locationView(route.id);
    else if (route.name === 'history') html = await historyView(route.q, route.offset);
    else if (route.name === 'low-stock') html = await lowStockView();
    else if (route.name === 'import') html = importView();
    else if (route.name === 'admin') html = await adminListView();
    else if (route.name === 'admin-new') html = await adminNewView();
    else if (route.name === 'admin-user') html = await adminUserView(route.id);
    else if (route.name === 'admin-activity') html = await adminActivityView(route.userId);
    else if (route.name === 'admin-settings') html = await adminSettingsView();
    else if (route.name === 'account') html = accountView();
    else if (route.name === 'search') html = await searchView(route.q);
    else if (route.name === 'flow') html = await renderFlow(route.page, route.action, route.status);
    else html = '<div class="empty"><p>That page is not in the app.</p><a href="#/">Home</a></div>';
    if (seq !== renderSeq) return;
    content.innerHTML = html;
  } catch (err) {
    if (seq !== renderSeq) return;
    if (sessionLost || (err instanceof Error && err.message === 'Please sign in again.')) {
      clearLoaded();
      showLogin();
      return;
    }
    const message = err instanceof Error ? err.message : 'Something went wrong.';
    content.innerHTML = `<div class="banner bad">${esc(message)}</div>`;
  } finally {
    window.clearTimeout(slow);
  }
}

async function render(): Promise<void> {
  const seq = ++renderSeq;
  try {
    const session = await ensureSession();
    if (seq !== renderSeq) return;
    if (!session) {
      showLogin();
      return;
    }
    if (session.user.must_change_password) {
      showPasswordGate();
      return;
    }
    ensureShell();
    await renderContent(seq);
  } catch (err) {
    showLogin(err instanceof Error ? err.message : 'Could not start.');
  }
}

function hideSuggest(): void {
  const box = document.getElementById('suggest');
  if (box) {
    box.hidden = true;
    box.innerHTML = '';
  }
}

function bindScanInput(): void {
  const input = document.getElementById('scan-input') as HTMLInputElement | null;
  if (!input || input.dataset.bound) return;
  input.dataset.bound = '1';
  input.addEventListener('input', () => {
    window.clearTimeout(suggestTimer);
    const q = input.value.trim();
    suggestTimer = window.setTimeout(() => { void fillSuggest(q); }, 140);
  });
}

async function fillSuggest(q: string): Promise<void> {
  const box = document.getElementById('suggest');
  const input = document.getElementById('scan-input') as HTMLInputElement | null;
  if (!box || !input || input.value.trim() !== q) return;
  if (q.length < 1) {
    hideSuggest();
    return;
  }
  try {
    const data = await api.suggest(q) as {
      products: { id: number; sku: string; name: string; on_hand: number }[];
      locations: { id: number; kind: string; code_path: string; name: string }[];
    };
    const products = data.products.map((item) => `<a href="#/parts/${item.id}"><span class="sku">${esc(item.sku)}</span><span>${esc(item.name)}</span><span class="qty">${esc(item.on_hand)}</span></a>`).join('');
    const locations = data.locations.map((item) => `<a href="#/locations/${item.id}"><span class="sku">${esc(item.kind)}</span><span>${esc(item.code_path)}</span><span>${esc(item.name || '')}</span></a>`).join('');
    box.innerHTML = products + locations;
    box.hidden = box.innerHTML === '';
  } catch {
    hideSuggest();
  }
}

async function renderFlow(page: string, action: string, status: string): Promise<string> {
  if (page === 'inbound' && action === 'new') {
    const data = await api.send('/api/inbound', undefined, 'GET') as { warehouses: { id: number; code: string; name: string }[] };
    return inboundForm(data.warehouses || []);
  }
  if (page === 'inbound' && action) return inboundDetail(Number(action));
  if (page === 'inbound') return inboundList(status);
  if (page === 'orders' && action === 'new') return orderForm();
  if (page === 'orders' && action) return orderDetail(Number(action));
  if (page === 'orders') return orderList(status);
  if (page === 'returns' || page === 'work' || page === 'tracking' || page === 'return-mail' || page === 'stock' || page === 'lots' || page === 'ledger') {
    return simpleList(page, status);
  }
  if (page === 'catalog-extra') return catalogExtra();
  if (page === 'shipping') return shippingDesk();
  if (page === 'finance') return financeView();
  if (page === 'groups') return groupsView();
  if (page === 'downloads') return downloadsView();
  if (page === 'api-keys') return apiKeysView();
  return '<p>That page is not in the app.</p>';
}

async function goScan(raw: string): Promise<void> {
  const code = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!code) return;
  const hook = document.querySelector<HTMLElement>('[data-scan-post]');
  if (hook?.dataset.scanPost) {
    try {
      const bin = (document.querySelector<HTMLSelectElement>('[data-form="inbound-receive"] select[name="location_id"]'))?.value;
      const mode = (document.querySelector<HTMLSelectElement>('[data-form="order-scan"] select[name="mode"]'))?.value || hook.dataset.scanMode || 'pick';
      await api.send(hook.dataset.scanPost, hook.dataset.scanPost.includes('/receive') ? { code, sku: code, qty: 1, location_id: Number(bin) } : { code, mode });
      toast(`Scanned ${code}`);
      const input = document.getElementById('scan-input') as HTMLInputElement | null;
      if (input) input.value = '';
      await renderContent(++renderSeq);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Scan failed', 'bad');
    }
    return;
  }
  const input = document.getElementById('scan-input') as HTMLInputElement | null;
  if (input) input.value = '';
  hideSuggest();
  try {
    const result = await api.resolve(code) as Resolve;
    const next = result.match === 'product'
      ? `#/parts/${result.product.id}`
      : result.match === 'location'
        ? `#/locations/${result.location.id}`
        : `#/search?q=${encodeURIComponent(code)}`;
    if (location.hash === next) await renderContent(++renderSeq);
    else location.hash = next;
    const found = result.match === 'product' ? result.product.sku : result.match === 'location' ? result.location.code_path : '';
    if (found) toast(`Found ${found}`);
  } catch (err) {
    toast(err instanceof Error ? err.message : 'Scan failed', 'bad');
  }
}

function formError(form: HTMLFormElement, message: string): void {
  let el = form.querySelector<HTMLElement>('.form-error');
  if (!el) {
    el = document.createElement('p');
    el.className = 'form-error';
    form.prepend(el);
  }
  el.textContent = message;
}

async function withBusy(form: HTMLFormElement, fn: () => Promise<void>): Promise<void> {
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (button) button.disabled = true;
  try {
    await fn();
  } catch (err) {
    formError(form, err instanceof Error ? err.message : 'Something went wrong.');
  } finally {
    if (button) button.disabled = false;
  }
}

function text(form: HTMLFormElement, name: string): string {
  const el = form.elements.namedItem(name);
  if (typeof RadioNodeList !== 'undefined' && el instanceof RadioNodeList) return String(el.value || '').trim();
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return el.value.trim();
  return '';
}

function reasonOf(form: HTMLFormElement): string {
  return text(form, 'reason_note') || text(form, 'reason');
}

async function onSubmit(event: Event): Promise<void> {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  if (form.dataset.native === '1') return;
  const kind = form.dataset.form || form.id;
  if (!kind) return;
  event.preventDefault();
  await withBusy(form, async () => {
    if (kind === 'scanbar') {
      await goScan(text(form, 'code'));
      return;
    }
    if (kind === 'login') {
      const session = await login(text(form, 'username'), text(form, 'password'));
      setSession(session);
      await render();
      return;
    }
    if (kind === 'list-search') {
      const page = (location.hash.replace(/^#/, '') || '/orders').split('?')[0];
      location.hash = `#${page}?q=${encodeURIComponent(text(form, 'q'))}`;
      return;
    }
    if (kind === 'part-search') {
      location.hash = `#/parts?q=${encodeURIComponent(text(form, 'q'))}`;
      return;
    }
    if (kind === 'history-search') {
      location.hash = `#/history?q=${encodeURIComponent(text(form, 'q'))}`;
      return;
    }
    if (kind === 'product') {
      const id = Number(text(form, 'id')) || null;
      const body = {
        sku: text(form, 'sku'),
        name: text(form, 'name'),
        description: (form.elements.namedItem('description') as HTMLTextAreaElement | null)?.value.trim() || '',
        category: text(form, 'category'),
        barcode: text(form, 'barcode'),
        unit: text(form, 'unit'),
        reorder_point: text(form, 'reorder_point'),
        reorder_qty: text(form, 'reorder_qty'),
        active: id ? Boolean((form.elements.namedItem('active') as HTMLInputElement | null)?.checked) : true,
      };
      const saved = await api.saveProduct(id, body) as { product: { id: number } };
      const file = (form.elements.namedItem('photo') as HTMLInputElement | null)?.files?.[0];
      if (file) await api.uploadPhoto(saved.product.id, file);
      toast('Part saved');
      location.hash = `#/parts/${saved.product.id}`;
      if (location.hash === `#/parts/${saved.product.id}`) await renderContent(++renderSeq);
      return;
    }
    if (kind === 'bin') {
      const saved = await api.saveBin({
        aisle_code: text(form, 'aisle_code'),
        aisle_name: text(form, 'aisle_name'),
        shelf_code: text(form, 'shelf_code'),
        shelf_name: text(form, 'shelf_name'),
        bin_code: text(form, 'bin_code'),
        bin_name: text(form, 'bin_name'),
      }) as { location: { id: number; code_path: string } };
      toast(`Saved ${saved.location.code_path}`);
      location.hash = `#/locations/${saved.location.id}`;
      return;
    }
    if (kind === 'adjust' || kind === 'bin-adjust') {
      let productId = Number(text(form, 'product_id'));
      if (!productId) {
        const found = await api.resolve(text(form, 'sku')) as Resolve;
        if (found.match !== 'product') throw new Error('No part uses that number.');
        productId = found.product.id;
      }
      const result = await api.adjust({
        product_id: productId,
        location_id: Number(text(form, 'location_id')),
        direction: text(form, 'direction') === 'out' ? 'out' : 'in',
        qty: Number(text(form, 'qty')),
        reason: reasonOf(form),
        note: text(form, 'note'),
      }) as { on_hand?: number; bin_qty?: number };
      toast(`Saved. Bin now has ${result.bin_qty ?? 0}.`);
      await renderContent(++renderSeq);
      return;
    }
    if (kind === 'move') {
      await api.move({
        product_id: Number(text(form, 'product_id')),
        from_location_id: Number(text(form, 'from_location_id')),
        to_location_id: Number(text(form, 'to_location_id')),
        qty: Number(text(form, 'qty')),
        reason: reasonOf(form),
        note: text(form, 'note'),
      });
      toast('Move saved');
      await renderContent(++renderSeq);
      return;
    }
    if (kind === 'location-edit') {
      const active = form.elements.namedItem('active');
      await api.updateLocation(Number(text(form, 'id')), {
        name: text(form, 'name'),
        barcode: text(form, 'barcode'),
        active: active instanceof HTMLInputElement ? active.checked : true,
      });
      toast('Location saved');
      await renderContent(++renderSeq);
      return;
    }
    if (kind === 'import') {
      const file = (form.elements.namedItem('file') as HTMLInputElement | null)?.files?.[0];
      if (!file) throw new Error('Choose a CSV file first.');
      const result = await api.importCsv(file) as { created: number; updated: number; errors: { line: number; error: string }[] };
      rememberImport(result);
      await renderContent(++renderSeq);
      return;
    }
    if (kind === 'team-create') {
      const created = await api.createUser({
        username: text(form, 'username'),
        display_name: text(form, 'display_name'),
        password: (form.elements.namedItem('password') as HTMLInputElement).value,
        template: text(form, 'template'),
        permissions: permissionsFromForm(form),
      }) as { user: { display_name: string } };
      toast(`${created.user.display_name} can sign in with the temporary password`);
      location.hash = '#/admin';
      if (location.hash === '#/admin') await renderContent(++renderSeq);
      return;
    }
    if (kind === 'team-update') {
      const password = (form.elements.namedItem('password') as HTMLInputElement).value;
      const active = form.elements.namedItem('active');
      await api.updateUser(Number(text(form, 'id')), {
        display_name: text(form, 'display_name'),
        active: active instanceof HTMLInputElement ? active.checked : true,
        template: text(form, 'template'),
        permissions: permissionsFromForm(form),
        ...(password ? { password } : {}),
      });
      toast('Saved');
      location.hash = '#/admin';
      if (location.hash === '#/admin') await renderContent(++renderSeq);
      return;
    }
    if (kind === 'settings') {
      const saved = await api.saveSettings({
        company_name: text(form, 'company_name'),
        default_unit: text(form, 'default_unit'),
        default_warehouse_id: text(form, 'default_warehouse_id'),
      }) as { settings: { company_name: string } };
      const session = getSession();
      if (session) {
        session.business_name = saved.settings.company_name;
        setSession(session);
        document.querySelectorAll('.brand, .mobile-brand').forEach((el) => {
          const text = el.firstChild;
          if (text && text.nodeType === Node.TEXT_NODE) text.textContent = saved.settings.company_name;
          else el.textContent = saved.settings.company_name;
        });
      }
      toast('Settings saved');
      await renderContent(++renderSeq);
      return;
    }
    if (kind === 'settings-logo') {
      const file = (form.elements.namedItem('logo') as HTMLInputElement | null)?.files?.[0];
      if (!file) throw new Error('Choose a logo image first.');
      await api.uploadLogo(file);
      toast('Logo saved');
      await renderContent(++renderSeq);
      return;
    }
    if (kind === 'inbound') {
      const submitter = (event as SubmitEvent).submitter;
      const stay = submitter instanceof HTMLButtonElement ? submitter.value : 'draft';
      const created = await api.send('/api/inbound', {
        warehouse_id: Number(text(form, 'warehouse_id')),
        customer_ref: text(form, 'customer_ref'),
        contact: text(form, 'contact'),
        phone: text(form, 'phone'),
        transport: text(form, 'transport'),
        tracking_no: text(form, 'tracking_no'),
        eta: text(form, 'eta') || null,
        note: text(form, 'note'),
        submit: stay === 'submit',
        lines: [{ sku: text(form, 'sku'), cartons: Number(text(form, 'cartons') || 1), qty_per_carton: Number(text(form, 'qty_per_carton') || 1), lot_code: text(form, 'lot_code') }],
      }) as { asn: { id: number } };
      toast('Receipt saved');
      location.hash = `#/inbound/${created.asn.id}`;
      return;
    }
    if (kind === 'inbound-receive') {
      await api.send(`/api/inbound/${text(form, 'id')}/receive`, {
        sku: text(form, 'sku'),
        qty: Number(text(form, 'qty') || 1),
        damaged: Number(text(form, 'damaged') || 0),
        location_id: Number(text(form, 'location_id')),
      });
      toast('Received');
      await renderContent(++renderSeq);
      return;
    }
    if (kind === 'inbound-finish') {
      await api.send(`/api/inbound/${text(form, 'id')}/finish`, {});
      toast('Putaway finished');
      await renderContent(++renderSeq);
      return;
    }
    if (kind === 'order') {
      const submitter = (event as SubmitEvent).submitter;
      const stay = submitter instanceof HTMLButtonElement ? submitter.value : 'draft';
      const created = await api.send('/api/orders', {
        customer_ref: text(form, 'customer_ref'),
        warehouse_id: Number(text(form, 'warehouse_id')),
        ship_type: text(form, 'ship_type'),
        currency: text(form, 'currency'),
        carrier: text(form, 'carrier'),
        service_code: text(form, 'service_code'),
        insured: (form.elements.namedItem('insured') as HTMLInputElement | null)?.checked,
        signature: (form.elements.namedItem('signature') as HTMLInputElement | null)?.checked,
        ship_name: text(form, 'ship_name'),
        ship_company: text(form, 'ship_company'),
        ship_phone: text(form, 'ship_phone'),
        ship_country: text(form, 'ship_country'),
        ship_state: text(form, 'ship_state'),
        ship_city: text(form, 'ship_city'),
        ship_postal: text(form, 'ship_postal'),
        ship_street: text(form, 'ship_street'),
        submit: stay === 'submit',
        lines: [{ sku: text(form, 'sku'), qty: Number(text(form, 'qty') || 1) }],
      }) as { order: { id: number } };
      toast('Order saved');
      location.hash = `#/orders/${created.order.id}`;
      return;
    }
    if (kind === 'order-scan') {
      await api.send(`/api/orders/${text(form, 'id')}/scan`, { code: text(form, 'code'), mode: text(form, 'mode') });
      toast('Counted');
      await renderContent(++renderSeq);
      return;
    }
    if (kind === 'order-ship') {
      await api.send(`/api/orders/${text(form, 'id')}/ship`, { tracking_no: text(form, 'tracking_no'), carrier: text(form, 'carrier') });
      toast('Shipped');
      await renderContent(++renderSeq);
      return;
    }
    if (kind === 'return') {
      const created = await api.send('/api/returns', { tracking_no: text(form, 'tracking_no'), carrier: text(form, 'carrier'), note: text(form, 'note'), submit: true, lines: [{ sku: text(form, 'sku'), qty: Number(text(form, 'qty') || 1) }] }) as { return: { id: number } };
      await api.send(`/api/returns/${created.return.id}/decide`, { disposition: text(form, 'disposition'), location_id: Number(text(form, 'location_id')) });
      toast(text(form, 'disposition') === 'scrap' ? 'Return scrapped' : 'Return put back in the bin');
      await renderContent(++renderSeq);
      return;
    }
    if (kind === 'work') {
      await api.send('/api/work-orders', { problem_type: text(form, 'problem_type'), priority: text(form, 'priority'), from_sku: text(form, 'from_sku'), to_sku: text(form, 'to_sku'), qty: Number(text(form, 'qty') || 1), due_on: text(form, 'due_on') || null, note: text(form, 'note'), submit: true });
      toast('Work order saved');
      await renderContent(++renderSeq);
      return;
    }
    if (kind === 'tracking') {
      await api.send('/api/tracking', { tracking_no: text(form, 'tracking_no'), customer_ref: text(form, 'customer_ref'), carrier: text(form, 'carrier'), status: text(form, 'status') });
      toast('Tracking saved');
      await renderContent(++renderSeq);
      return;
    }
    if (kind === 'return-mail') {
      await api.send('/api/return-mail', { customer_ref: text(form, 'customer_ref'), from_name: text(form, 'from_name'), from_phone: text(form, 'from_phone'), from_street: text(form, 'from_street'), from_city: text(form, 'from_city'), from_state: text(form, 'from_state'), from_postal: text(form, 'from_postal'), weight_g: Number(text(form, 'weight_g') || 0), submit: true });
      toast('Return label saved');
      await renderContent(++renderSeq);
      return;
    }
    if (kind === 'profile') {
      const found = await api.resolve(text(form, 'sku'));
      if (found.match !== 'product') throw new Error('No part uses that number.');
      await api.send(`/api/products/${found.product.id}/profile`, {
        customer_code: text(form, 'customer_code'),
        length_mm: Number(text(form, 'length_mm') || 0),
        width_mm: Number(text(form, 'width_mm') || 0),
        height_mm: Number(text(form, 'height_mm') || 0),
        weight_g: Number(text(form, 'weight_g') || 0),
        value_cents: Number(text(form, 'value_cents') || 0),
        sn_managed: (form.elements.namedItem('sn_managed') as HTMLInputElement | null)?.checked,
        lot_managed: (form.elements.namedItem('lot_managed') as HTMLInputElement | null)?.checked,
        magnetic: (form.elements.namedItem('magnetic') as HTMLInputElement | null)?.checked,
        battery: (form.elements.namedItem('battery') as HTMLInputElement | null)?.checked,
      });
      toast('Part details saved');
      return;
    }
    if (kind === 'serial') { await api.send('/api/serials', { sku: text(form, 'sku'), sn: text(form, 'sn') }); toast('Serial saved'); await renderContent(++renderSeq); return; }
    if (kind === 'barcode') { await api.send('/api/barcodes', { sku: text(form, 'sku'), barcode: text(form, 'barcode'), kind: 'external' }); toast('Barcode saved'); await renderContent(++renderSeq); return; }
    if (kind === 'material') { await api.send('/api/materials', { code: text(form, 'code'), name: text(form, 'name') }); toast('Material saved'); await renderContent(++renderSeq); return; }
    if (kind === 'store') { await api.send('/api/stores', { platform: text(form, 'platform'), store_name: text(form, 'store_name') }); toast('Store saved'); await renderContent(++renderSeq); return; }
    if (kind === 'sku-map') { await api.send('/api/sku-maps', { sku: text(form, 'sku'), platform_sku: text(form, 'platform_sku') }); toast('Mapping saved'); await renderContent(++renderSeq); return; }
    if (kind === 'carrier') { await api.send('/api/carriers', { code: text(form, 'code'), name: text(form, 'name') }); toast('Carrier saved'); await renderContent(++renderSeq); return; }
    if (kind === 'address') { await api.send('/api/addresses', { kind: text(form, 'kind'), label: text(form, 'label'), city: text(form, 'city'), state: text(form, 'state'), postal: text(form, 'postal'), street: text(form, 'street') }); toast('Address saved'); await renderContent(++renderSeq); return; }
    if (kind === 'shipment') { await api.send('/api/shipments', { customer_ref: text(form, 'customer_ref'), to_name: text(form, 'to_name'), to_city: text(form, 'to_city'), to_postal: text(form, 'to_postal'), to_street: text(form, 'to_street'), weight_g: Number(text(form, 'weight_g') || 0), submit: true }); toast('Shipment saved'); await renderContent(++renderSeq); return; }
    if (kind === 'fba') { await api.send('/api/fba', { customer_ref: text(form, 'customer_ref'), shipment_id: text(form, 'shipment_id'), dest_label: text(form, 'dest_label'), sku: text(form, 'sku'), cartons: Number(text(form, 'cartons') || 1), submit: true }); toast('Restock saved'); await renderContent(++renderSeq); return; }
    if (kind === 'quote') {
      const data = await api.send('/api/rates/quote', { country: text(form, 'country'), weight_g: Number(text(form, 'weight_g') || 0), residential: (form.elements.namedItem('residential') as HTMLInputElement | null)?.checked, signature: (form.elements.namedItem('signature') as HTMLInputElement | null)?.checked }) as { quotes: { carrier: string; service: string; cents: number }[] };
      const box = document.getElementById('quotes');
      if (box) box.innerHTML = data.quotes.length ? data.quotes.map((quote) => `<p>${esc(quote.carrier)} ${esc(quote.service)} · ${(quote.cents / 100).toFixed(2)}</p>`).join('') : '<p class="muted">No rate covers that weight. Add a carrier rate first.</p>';
      return;
    }
    if (kind === 'account') { await api.send('/api/finance/accounts', { currency: text(form, 'currency') }); toast('Account opened'); await renderContent(++renderSeq); return; }
    if (kind === 'money') { await api.send('/api/finance/requests', { kind: text(form, 'kind'), currency: text(form, 'currency'), amount: Number(text(form, 'amount')), note: text(form, 'note') }); toast('Request saved'); await renderContent(++renderSeq); return; }
    if (kind === 'storage') { await api.send('/api/finance/storage/run', { rate_cents: Number(text(form, 'rate_cents') || 2), basis: text(form, 'basis') }); toast('Storage posted'); await renderContent(++renderSeq); return; }
    if (kind === 'fx') { await api.send('/api/finance/rates', { base_currency: text(form, 'base_currency'), quote_currency: text(form, 'quote_currency'), rate: Number(text(form, 'rate')) }); toast('Rate saved'); await renderContent(++renderSeq); return; }
    if (kind === 'group') { await api.send('/api/groups', { name: text(form, 'name'), description: text(form, 'description'), permissions: permissionsFromForm(form) }); toast('Group saved'); await renderContent(++renderSeq); return; }
    if (kind === 'export') { await api.send('/api/exports', { kind: text(form, 'kind') }); toast('Export started'); await renderContent(++renderSeq); return; }
    if (kind === 'api-key') {
      const created = await api.send('/api/api-keys', { name: text(form, 'name') }) as { token: string };
      const slot = document.getElementById('new-key');
      if (slot) slot.textContent = created.token;
      toast('Copy the key now. It will not be shown again.');
      return;
    }
    if (kind === 'timezone') { await api.send('/api/me/timezone', { timezone: text(form, 'timezone') }, 'PATCH'); toast('Timezone saved'); return; }
    if (kind === 'password' || kind === 'password-gate') {
      const next = (form.elements.namedItem('new_password') as HTMLInputElement).value;
      const confirm = (form.elements.namedItem('confirm') as HTMLInputElement).value;
      if (next !== confirm) throw new Error('The new passwords do not match.');
      const updated = await api.changePassword({
        current_password: (form.elements.namedItem('current_password') as HTMLInputElement).value,
        new_password: next,
      });
      setSession(updated as unknown as Session);
      if (kind === 'password-gate') {
        await render();
        return;
      }
      toast('Password updated');
      ensureShell();
      await renderContent(++renderSeq);
    }
  });
}

async function openCamera(): Promise<void> {
  const modal = document.getElementById('camera-modal');
  const video = document.getElementById('cam-video') as HTMLVideoElement | null;
  const errEl = document.getElementById('cam-error');
  if (!modal || !video) return;
  modal.hidden = false;
  if (errEl) errEl.textContent = '';
  try {
    await startCamera(video, (text) => {
      stopCamera();
      modal.hidden = true;
      void goScan(text);
    });
  } catch (err) {
    if (errEl) errEl.textContent = cameraMessage(err);
  }
}

function closeCamera(): void {
  stopCamera();
  const modal = document.getElementById('camera-modal');
  if (modal) modal.hidden = true;
}

function bindGlobal(): void {
  document.addEventListener('submit', (event) => { void onSubmit(event); });
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('#suggest')) hideSuggest();
    if (!target.closest('.scanbar')) hideSuggest();
    const button = target.closest<HTMLElement>('[data-action]');
    if (!button) return;
    const action = button.dataset.action;
    if (action === 'logout') {
      event.preventDefault();
      void logout().finally(async () => {
        clearLoaded();
        location.hash = '#/';
        const app = document.getElementById('app');
        if (app) app.innerHTML = '';
        await render();
      });
    } else if (action === 'collapse-side') {
      const side = document.getElementById('sidenav');
      if (window.innerWidth < 900) side?.classList.toggle('open');
      else document.body.classList.toggle('side-collapsed');
    } else if (action === 'user-menu') {
      const menu = document.getElementById('user-menu');
      if (menu) menu.hidden = !menu.hidden;
    } else if (action === 'open-settings') {
      location.hash = '#/admin';
    } else if (action === 'toggle-group') {
      button.closest('.nav-group')?.classList.toggle('open');
    } else if (action === 'close-tab') {
      event.preventDefault();
      event.stopPropagation();
      const next = closePage(button.dataset.path || '');
      if (next) location.hash = `#${next}`;
    } else if (action === 'more') {
      const sheet = document.getElementById('more-sheet');
      if (sheet) sheet.hidden = !sheet.hidden;
    } else if (action === 'close-more') {
      const sheet = document.getElementById('more-sheet');
      if (sheet) sheet.hidden = true;
    } else if (action === 'open-camera') {
      void openCamera();
    } else if (action === 'close-camera') {
      closeCamera();
    } else if (action === 'focus-scan') {
      event.preventDefault();
      const input = document.getElementById('scan-input') as HTMLInputElement | null;
      input?.scrollIntoView({ block: 'center' });
      input?.focus();
    } else if (action === 'dismiss-demo') {
      sessionStorage.setItem('hide-demo', '1');
      document.getElementById('demo-banner')?.remove();
    } else if (action === 'toggle-panel') {
      const id = button.dataset.panel || '';
      document.querySelectorAll<HTMLElement>('.panel').forEach((panel) => {
        if (panel.id === id) panel.hidden = !panel.hidden;
        else panel.hidden = true;
      });
    } else if (action === 'remove-photo') {
      const id = Number(button.dataset.id);
      if (!id || !confirm('Remove this photo?')) return;
      void api.deletePhoto(id).then(() => renderContent(++renderSeq)).catch((err) => {
        toast(err instanceof Error ? err.message : 'Could not remove the photo.', 'bad');
      });
    } else if (action === 'messages') {
      const drawer = document.getElementById('messages');
      if (!drawer) return;
      drawer.hidden = !drawer.hidden;
      if (!drawer.hidden) void messageList().then((html) => { drawer.innerHTML = html; }).catch(() => { drawer.innerHTML = '<p>Messages could not be loaded.</p>'; });
    } else if (action === 'money') {
      const id = button.dataset.id;
      void api.send(`/api/finance/requests/${id}/decide`, { decision: button.dataset.decision }).then(async () => {
        toast(button.dataset.decision === 'approve' ? 'Approved' : 'Rejected');
        await renderContent(++renderSeq);
      }).catch((err) => toast(err instanceof Error ? err.message : 'Could not update that request.', 'bad'));
    } else if (action === 'delete-location') {
      const id = Number(button.dataset.id);
      if (!id || !confirm('Delete this location? This only works when it is empty and has no history.')) return;
      void api.deleteLocation(id).then(() => {
        toast('Location deleted');
        location.hash = '#/locations';
      }).catch((err) => {
        toast(err instanceof Error ? err.message : 'Could not delete it.', 'bad');
      });
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      hideSuggest();
      closeCamera();
      const sheet = document.getElementById('more-sheet');
      if (sheet) sheet.hidden = true;
    }
    const target = event.target;
    const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
    if (typing) return;
    if (event.key === 'Enter') {
      if (wedgeBuf.length >= 2) {
        event.preventDefault();
        const code = wedgeBuf;
        wedgeBuf = '';
        void goScan(code);
      }
      return;
    }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = Date.now();
      if (now - wedgeLast > 80) wedgeBuf = '';
      wedgeBuf += event.key;
      wedgeLast = now;
    }
  });
  document.addEventListener('input', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.id === 'menu-search') filterMenu(target.value);
  });
  document.addEventListener('change', (event) => {
    const input = event.target;
    if (input instanceof HTMLSelectElement && (input.name === 'template' || input.name.startsWith('perm_') || input.name === 'audit_user')) {
      onAdminChange(input);
    }
    if (!(input instanceof HTMLInputElement) || input.name !== 'photo' || !input.files?.[0]) return;
    const img = document.getElementById('photo-preview');
    if (img instanceof HTMLImageElement) {
      img.src = URL.createObjectURL(input.files[0]);
      img.hidden = false;
    }
  });
  window.addEventListener('hashchange', () => {
    closeCamera();
    const sheet = document.getElementById('more-sheet');
    if (sheet) sheet.hidden = true;
    const signedIn = getSession();
    if (!signedIn) return;
    if (signedIn.user.must_change_password) {
      showPasswordGate();
      return;
    }
    void renderContent();
  });
}

function init(): void {
  bindGlobal();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  }
  void render();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
