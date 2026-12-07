import type { Movement, Session } from './api.js';
import { allowed, jobTitle } from './access.js';

export function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

export function fmtQty(value: number): string {
  return new Intl.NumberFormat().format(value);
}

export function fmtWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

export function movementLine(m: Movement): string {
  if (m.movement_type === 'move') return `Moved ${fmtQty(m.qty)} from ${m.from_path || '—'} to ${m.to_path || '—'}`;
  if (m.to_path && !m.from_path) return `Added ${fmtQty(m.qty)} to ${m.to_path}`;
  if (m.from_path && !m.to_path) return `Removed ${fmtQty(m.qty)} from ${m.from_path}`;
  return `${fmtQty(m.qty)}`;
}

export function hashPath(path: string, query: Record<string, string | number | undefined> = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return `#${path}${text ? `?${text}` : ''}`;
}

let toastTimer = 0;

export function toast(message: string, kind: 'good' | 'bad' = 'good'): void {
  const el = document.getElementById('toast');
  if (!el) return;
  el.className = `toast ${kind}`;
  el.textContent = message;
  el.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { el.hidden = true; }, 3400);
}

export function businessName(): string {
  return document.querySelector('meta[name="business-name"]')?.getAttribute('content') || 'Acme Shower Doors';
}

function svg(path: string): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

const icon = {
  home: svg('<path d="M4 10.5 12 3l8 7.5V21H4z"/><path d="M9 21v-6h6v6"/>'),
  parts: svg('<path d="M6 4h12v16l-6-3-6 3z"/>'),
  bins: svg('<path d="M3 7h18M6 7v13h12V7M9 11h.01M15 11h.01"/>'),
  history: svg('<circle cx="12" cy="12" r="8"/><path d="M12 8v5l3 2"/>'),
  more: svg('<circle cx="6" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="18" cy="12" r="1"/>'),
  camera: svg('<path d="M4 8h4l2-2h4l2 2h4v11H4z"/><circle cx="12" cy="13" r="3"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4"/>'),
  bell: svg('<path d="M6 16V11a6 6 0 1 1 12 0v5l1 2H5z"/><path d="M10 19a2 2 0 0 0 4 0"/>'),
  down: svg('<path d="M12 4v12M7 11l5 5 5-5M5 20h14"/>'),
  menu: svg('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  chev: svg('<path d="m6 9 6 6 6-6"/>'),
  drop: svg('<path d="M12 3s6 7 6 11a6 6 0 0 1-12 0c0-4 6-11 6-11z"/>'),
};

function navLink(href: string, nav: string, label: string, mark: string, extra = '', need = '', needAny = ''): string {
  const gate = need ? ` data-need="${need}"` : needAny ? ` data-need-any="${needAny}"` : '';
  return `<a class="side-link nav-link ${extra}" data-nav="${nav}" href="${href}"${gate}>${mark}<span>${label}</span></a>`;
}

function group(module: string, title: string, body: string): string {
  return `<div class="nav-group open" data-module="${module}">
    <button class="group-head" type="button" data-action="toggle-group">${icon.parts}<span>${title}</span><span class="chev">${icon.chev}</span></button>
    <div class="group-body">${body}</div>
  </div>`;
}

export function shellHtml(session: Session): string {
  const name = esc(session.business_name);
  const initial = esc((session.user.display_name || 'M').slice(0, 1).toUpperCase());
  return `<div class="layout">
    <header class="app-header">
      <a class="logo" href="#/"><span class="logo-mark">${icon.drop}</span>${name}</a>
      <button class="collapse-btn" type="button" data-action="collapse-side" aria-label="Collapse menu">${icon.menu}</button>
      <nav class="module-tabs">
        <a href="#/" data-mod="home">Home</a>
        <a href="#/orders" data-mod="business">Business</a>
        <a href="#/finance" data-mod="finance" data-need="finance:view">Finance</a>
        <a href="#/shipping" data-mod="logistics" data-need="shipping:view">Logistics</a>
        <button type="button" data-mod="settings" data-action="open-settings" data-need-any="users:view,settings:view" aria-label="Admin">${icon.gear}</button>
      </nav>
      <div class="header-spacer"></div>
      <div class="header-tools">
        <a class="icon-btn" href="#/admin" data-need-any="users:view,settings:view" aria-label="Admin">${icon.gear}</a>
        <a class="icon-btn" href="#/downloads" data-need="reports:view" aria-label="Downloads">${icon.down}</a>
        <button class="icon-btn" type="button" data-action="messages" aria-label="Messages">${icon.bell}</button>
        <button class="user-chip" type="button" data-action="user-menu" id="who">
          <span class="avatar">${initial}</span>
          <span class="who-name"></span>
          ${icon.chev}
        </button>
      </div>
    </header>
    <div id="user-menu" class="user-menu" hidden>
      <a href="#/account">Change password</a>
      <a href="#/account">Timezone</a>
      <button type="button" data-action="logout">Log out</button>
    </div>
    <div class="workspace">
      <aside class="sidenav" id="sidenav">
        <div class="side-scroll">
        <label class="menu-search">${icon.search}<input id="menu-search" placeholder="Search menu" autocomplete="off"></label>
        <div class="module-title" id="module-title">Business</div>
        ${group('home', 'Home', navLink('#/', '/', 'Home', icon.home))}
        ${group('business', 'Business', `
          ${navLink('#/inbound', '/inbound', 'Receiving', icon.bins, '', 'receiving:view')}
          ${navLink('#/orders', '/orders', 'Orders', icon.parts, '', 'shipping:view')}
          ${navLink('#/returns', '/returns', 'Returns', icon.history, '', 'receiving:view')}
          ${navLink('#/work', '/work', 'Work orders', icon.parts, '', 'shipping:view')}
          ${navLink('#/tracking', '/tracking', 'Tracking', icon.history, '', 'shipping:view')}
          ${navLink('#/return-mail', '/return-mail', 'Return labels', icon.parts, '', 'shipping:view')}
        `)}
        ${group('business', 'Inventory', `
          ${navLink('#/stock', '/stock', 'Stock on hand', icon.bins, '', 'inventory:view')}
          ${navLink('#/lots', '/lots', 'Stock age', icon.history, '', 'inventory:view')}
          ${navLink('#/ledger', '/ledger', 'Stock ledger', icon.history, '', 'inventory:view')}
          ${navLink('#/history', '/history', 'History', icon.history, '', 'inventory:view')}
          ${navLink('#/low-stock', '/low-stock', 'Low stock', icon.parts, '', 'reorder:view')}
          ${navLink('#/locations', '/locations', 'Locations', icon.bins, '', 'locations:view')}
        `)}
        ${group('business', 'Products', `
          ${navLink('#/parts', '/parts', 'Parts', icon.parts, '', 'catalog:view')}
          ${navLink('#/catalog-extra', '/catalog-extra', 'Part extras', icon.parts, '', 'catalog:view')}
          ${navLink('#/import', '/import', 'Import', icon.down, '', '', 'catalog:edit,reports:view')}
        `)}
        ${group('finance', 'Finance', `
          ${navLink('#/finance', '/finance', 'Accounts', icon.parts, '', 'finance:view')}
          ${navLink('#/downloads', '/downloads', 'Downloads', icon.down, '', 'reports:view')}
        `)}
        ${group('logistics', 'Logistics', `
          ${navLink('#/shipping', '/shipping', 'Shipments and rates', icon.parts, '', 'shipping:view')}
          ${navLink('#/tracking', '/tracking', 'Tracking', icon.history, '', 'shipping:view')}
        `)}
        ${group('settings', 'Admin', `
          ${navLink('#/admin', '/admin', 'Employees', icon.parts, '', 'users:view')}
          ${navLink('#/groups', '/groups', 'User groups', icon.parts, '', 'users:view')}
          ${navLink('#/admin/activity', '/admin/activity', 'Activity log', icon.history, '', 'users:view')}
          ${navLink('#/admin/settings', '/admin/settings', 'Company settings', icon.gear, '', 'settings:view')}
          ${navLink('#/api-keys', '/api-keys', 'API keys', icon.gear, '', 'settings:view')}
        `)}
        </div>
      </aside>
      <div class="maincol">
        <div class="page-tabs" id="page-tabs"></div>
        <div class="frame">
          <div id="pw-banner" class="banner warn" hidden>
            This account still uses the starting password.
            <a href="#/account">Change it</a> before other people use the shop Wi-Fi.
          </div>
          <form class="scanbar" id="scanbar">
            <label class="sr" for="scan-input">Scan or type a part number or bin</label>
            <input id="scan-input" data-scan="1" name="code" placeholder="Scan or type a part number or bin" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search">
            <button class="cam" type="button" data-action="open-camera">${icon.camera}<span>Camera</span></button>
            <div class="suggest" id="suggest" hidden></div>
          </form>
          <div id="content"></div>
        </div>
      </div>
    </div>
    <nav class="tabbar">
      <a class="nav-link" data-nav="/" href="#/">${icon.home}<span>Home</span></a>
      <a class="nav-link" data-nav="/orders" href="#/orders" data-need="shipping:view">${icon.parts}<span>Orders</span></a>
      <a class="nav-link" data-nav="/inbound" href="#/inbound" data-need="receiving:view">${icon.bins}<span>Receive</span></a>
      <a class="nav-link" data-nav="/parts" href="#/parts" data-need="catalog:view">${icon.parts}<span>Parts</span></a>
      <button class="nav-link nav-button" type="button" data-action="collapse-side">${icon.more}<span>Menu</span></button>
    </nav>
    <div id="more-sheet" class="more-sheet" hidden></div>
  </div>
  <div id="camera-modal" class="modal" hidden>
    <div class="modal-card">
      <div class="modal-head">
        <h2>Scan a barcode</h2>
        <button type="button" data-action="close-camera">Close</button>
      </div>
      <video id="cam-video" autoplay playsinline muted></video>
      <p id="cam-error" class="form-error"></p>
      <p class="hint">Hold the code steady inside the picture. Phone cameras need the https address from the README. USB scanners do not.</p>
    </div>
  </div>
  <div id="messages" class="more-sheet" hidden></div>
  <div id="toast" class="toast" role="status" aria-live="polite" hidden></div>`;
}

function gateHidden(el: HTMLElement): boolean {
  const need = el.dataset.need;
  if (need) {
    const [feature, level] = need.split(':');
    return !allowed(feature || '', level || 'view');
  }
  const any = el.dataset.needAny;
  if (!any) return false;
  return !any.split(',').some((pair) => {
    const [feature, level] = pair.split(':');
    return allowed(feature || '', level || 'view');
  });
}

export function syncShell(session: Session): void {
  const who = document.querySelector('#who .who-name');
  if (who) who.textContent = `${session.user.display_name} · ${jobTitle(session.user.template, session.user.is_owner)}`;
  const banner = document.getElementById('pw-banner');
  if (banner) banner.hidden = !session.user.must_change_password;
  document.querySelectorAll<HTMLElement>('[data-need], [data-need-any]').forEach((el) => {
    el.hidden = gateHidden(el);
  });
  applyModule();
  paintTabs();
}

export function moduleFor(path: string): string {
  if (path.startsWith('/finance')) return 'finance';
  if (path.startsWith('/shipping')) return 'logistics';
  if (['/admin', '/groups', '/api-keys', '/account', '/downloads'].some((item) => path === item || path.startsWith(`${item}/`))) return 'settings';
  if (path === '/' || path === '/home' || path === '') return 'home';
  return 'business';
}

export function applyModule(): void {
  const raw = (location.hash.replace(/^#/, '') || '/').split('?')[0];
  const path = raw === '' ? '/' : raw;
  const module = moduleFor(path);
  document.querySelectorAll<HTMLElement>('.nav-group').forEach((groupEl) => {
    groupEl.hidden = groupEl.dataset.module !== module;
  });
  document.querySelectorAll<HTMLElement>('[data-mod]').forEach((el) => {
    el.classList.toggle('on', el.dataset.mod === module);
  });
  const title = document.getElementById('module-title');
  const names: Record<string, string> = { home: 'Home', business: 'Business', finance: 'Finance', logistics: 'Logistics', settings: 'Admin' };
  if (title) title.textContent = names[module] || 'Business';
}

type OpenTab = { path: string; title: string };

export function rememberPage(path: string, title: string): void {
  const clean = (path.split('?')[0] || '/');
  let tabs: OpenTab[] = [];
  try { tabs = JSON.parse(localStorage.getItem('acme-tabs') || '[]'); } catch { tabs = []; }
  if (!Array.isArray(tabs)) tabs = [];
  const found = tabs.find((tab) => tab.path === clean);
  if (found) found.title = title;
  else tabs.push({ path: clean, title });
  localStorage.setItem('acme-tabs', JSON.stringify(tabs.slice(-12)));
  paintTabs();
}

export function closePage(path: string): string | null {
  let tabs: OpenTab[] = [];
  try { tabs = JSON.parse(localStorage.getItem('acme-tabs') || '[]'); } catch { tabs = []; }
  tabs = tabs.filter((tab) => tab.path !== path);
  localStorage.setItem('acme-tabs', JSON.stringify(tabs));
  const current = (location.hash.replace(/^#/, '') || '/').split('?')[0] || '/';
  paintTabs();
  if (current === path) return tabs.at(-1)?.path || '/';
  return null;
}

function paintTabs(): void {
  const host = document.getElementById('page-tabs');
  if (!host) return;
  let tabs: OpenTab[] = [];
  try { tabs = JSON.parse(localStorage.getItem('acme-tabs') || '[]'); } catch { tabs = []; }
  const current = (location.hash.replace(/^#/, '') || '/').split('?')[0] || '/';
  host.innerHTML = tabs.map((tab) => `<a class="ptab ${tab.path === current ? 'on' : ''}" href="#${tab.path}"><span>${esc(tab.title)}</span><button type="button" data-action="close-tab" data-path="${esc(tab.path)}" aria-label="Close">×</button></a>`).join('');
}

export function filterMenu(query: string): void {
  const q = query.trim().toLowerCase();
  document.querySelectorAll<HTMLElement>('.side-link').forEach((link) => {
    const text = link.textContent?.toLowerCase() || '';
    link.classList.toggle('menu-miss', q.length > 0 && !text.includes(q));
  });
}

export function loginHtml(error = ''): string {
  const name = esc(businessName());
  return `<div class="login-wrap">
    <form class="login-card" data-form="login">
      <div class="logo"><span class="logo-mark">${icon.drop}</span>${name}</div>
      <h1>Sign in</h1>
      <p class="lede">Shower doors, glass, and replacement parts.</p>
      ${error ? `<p class="form-error">${esc(error)}</p>` : ''}
      <label>Username <input name="username" autocomplete="username" autocapitalize="off" required></label>
      <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
      <button class="btn primary" type="submit">Sign in</button>
    </form>
  </div>`;
}

export function statusPill(status: string): string {
  const good = ['shipped', 'done', 'putaway_done', 'delivered', 'active', 'normal', 'posted', 'forecast_ok'];
  const bad = ['problem', 'exception', 'delivery_failed', 'forecast_failed', 'rejected'];
  const muted = ['draft', 'voided', 'voiding', 'inactive'];
  const kind = good.includes(status) ? 'good' : bad.includes(status) ? 'bad' : muted.includes(status) ? 'muted' : 'progress';
  return `<span class="pill ${kind}">${esc(status.replaceAll('_', ' '))}</span>`;
}
