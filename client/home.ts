import { api, getSession, type Movement } from './api.js';
import { allowed } from './access.js';
import { esc, fmtQty, fmtWhen, movementLine } from './ui.js';

type DayPoint = { day: string; n: number };
type PartBar = { sku: string; name: string; qty: number; photo_url: string | null };
type CategorySlice = { name: string; units: number };
type TaskRow = { status: string; n: number };
type CountryRow = { country: string; n: number };
type LowItem = { id: number; sku: string; name: string; on_hand: number; reorder_point: number; photo_url: string | null };

type HomeData = {
  company_name: string;
  logo_url: string | null;
  kpis: {
    open_orders: number | null;
    to_pick: number | null;
    to_ship_today: number | null;
    low_stock: number | null;
    stock_value_cents: number | null;
    inbound_week: number | null;
  };
  trends: Record<string, number | null>;
  sparklines: Record<string, number[]>;
  orders_by_day: DayPoint[];
  top_parts: PartBar[];
  categories: CategorySlice[];
  tasks: TaskRow[];
  countries: CountryRow[];
  low_stock: LowItem[];
  recent: Movement[];
};

const COLORS = ['#7b5cf0', '#409eff', '#1fad6b', '#e6a23c', '#f56c6c', '#14b8a6', '#8d6adf', '#64748b'];

const TASKS: Record<string, { label: string; hint: string; tone: string }> = {
  submitted: { label: 'Submitted', hint: 'Waiting to be picked', tone: 'purple' },
  picking: { label: 'Picking', hint: 'Someone is on the floor', tone: 'blue' },
  ready: { label: 'Ready', hint: 'Packed and ready to leave', tone: 'green' },
  need_label: { label: 'Needs a label', hint: 'Print it before it ships', tone: 'amber' },
  problem: { label: 'Problem', hint: 'Needs a person to look', tone: 'red' },
  intercepting: { label: 'Stopped', hint: 'Held in the warehouse', tone: 'amber' },
  shipped: { label: 'Shipped', hint: 'Already left the building', tone: 'muted' },
  draft: { label: 'Draft', hint: 'Not sent to the floor yet', tone: 'muted' },
};

const COUNTRY_NAMES: Record<string, string> = {
  US: 'United States', CA: 'Canada', MX: 'Mexico', GB: 'United Kingdom', DE: 'Germany',
  FR: 'France', AU: 'Australia', CN: 'China', JP: 'Japan', NL: 'Netherlands',
};

const COUNTRY_DOTS: Record<string, [number, number]> = {
  US: [178, 142], CA: [168, 108], MX: [162, 176], GB: [392, 112], DE: [424, 122],
  FR: [400, 134], AU: [690, 268], CN: [612, 148], JP: [712, 150], NL: [412, 116],
};

function money(cents: number): string {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(cents / 100);
}

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function todayLabel(): string {
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date());
}

function chip(delta: number | null, moneyDelta = false): string {
  if (delta == null) return '';
  if (delta === 0) return '<span class="dash-chip flat">No change</span>';
  const up = delta > 0;
  const text = moneyDelta
    ? `${up ? '+' : '−'}${money(Math.abs(delta))} this week`
    : `${up ? '+' : '−'}${fmtQty(Math.abs(delta))} this week`;
  return `<span class="dash-chip ${up ? 'up' : 'down'}">${text}</span>`;
}

function spark(values: number[], color: string): string {
  if (!values.length) return '';
  const w = 88;
  const h = 30;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((n, i) => {
    const x = values.length === 1 ? w / 2 : (i * (w - 4)) / (values.length - 1) + 2;
    const y = h - 3 - ((n - min) / span) * (h - 8);
    return [x.toFixed(1), y.toFixed(1)];
  });
  const line = pts.map((p) => p.join(',')).join(' ');
  const area = `${line} ${pts[pts.length - 1][0]},${h} ${pts[0][0]},${h}`;
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polygon points="${area}" fill="${color}" opacity="0.16"/><polyline points="${line}" fill="none" stroke="${color}" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}

function empty(title: string, hint: string): string {
  return `<div class="dash-empty">
    <img src="/images/glass.webp" alt="">
    <div><strong>${esc(title)}</strong><p>${esc(hint)}</p></div>
  </div>`;
}

function areaChart(points: DayPoint[]): string {
  if (!points.length || points.every((point) => point.n === 0)) {
    return empty('No orders in the last two weeks', 'New orders will draw a line here.');
  }
  const w = 360;
  const h = 168;
  const left = 28;
  const bottom = 22;
  const top = 12;
  const right = 8;
  const max = Math.max(...points.map((point) => point.n), 1);
  const innerW = w - left - right;
  const innerH = h - top - bottom;
  const coords = points.map((point, i) => {
    const x = left + (points.length === 1 ? innerW / 2 : (i * innerW) / (points.length - 1));
    const y = top + innerH - (point.n / max) * innerH;
    return [x, y];
  });
  const line = coords.map((c) => `${c[0].toFixed(1)},${c[1].toFixed(1)}`).join(' ');
  const area = `${line} ${coords[coords.length - 1][0].toFixed(1)},${top + innerH} ${coords[0][0].toFixed(1)},${top + innerH}`;
  const labels = points.filter((_, i) => i % 3 === 0 || i === points.length - 1).map((point) => {
    const i = points.indexOf(point);
    const x = coords[i][0];
    const day = point.day.slice(5).replace('-', '/');
    return `<text x="${x.toFixed(1)}" y="${h - 4}" text-anchor="middle">${day}</text>`;
  }).join('');
  const grid = [0, 0.5, 1].map((step) => {
    const y = top + innerH - step * innerH;
    const label = Math.round(max * step);
    return `<line x1="${left}" y1="${y}" x2="${w - right}" y2="${y}" /><text x="2" y="${y + 3}">${label}</text>`;
  }).join('');
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Orders per day">
    <g class="grid">${grid}</g>
    <polygon points="${area}" class="area-fill"/>
    <polyline points="${line}" class="area-line"/>
    ${coords.map((c, i) => points[i].n ? `<circle cx="${c[0].toFixed(1)}" cy="${c[1].toFixed(1)}" r="2.4"/>` : '').join('')}
    <g class="axis">${labels}</g>
  </svg>`;
}

function barChart(parts: PartBar[]): string {
  if (!parts.length) return empty('No parts have moved lately', 'Receipts, picks, and adjustments show up here.');
  const max = Math.max(...parts.map((part) => part.qty), 1);
  const rows = parts.map((part, i) => {
    const width = Math.max(4, Math.round((part.qty / max) * 100));
    return `<div class="bar-row">
      <span class="bar-name"><strong>${esc(part.sku)}</strong> ${esc(part.name)}</span>
      <span class="bar-track"><span style="width:${width}%;background:${COLORS[i % COLORS.length]}"></span></span>
      <span class="bar-qty">${fmtQty(part.qty)}</span>
    </div>`;
  }).join('');
  return `<div class="bars">${rows}</div>`;
}

function donut(slices: CategorySlice[]): string {
  if (!slices.length) return empty('No stock in the bins yet', 'Receive a part and the mix will appear here.');
  const total = slices.reduce((sum, slice) => sum + slice.units, 0) || 1;
  const r = 42;
  const c = 2 * Math.PI * r;
  let offset = 0;
  const arcs = slices.map((slice, i) => {
    const len = (slice.units / total) * c;
    const dash = `${len.toFixed(2)} ${(c - len).toFixed(2)}`;
    const circle = `<circle cx="60" cy="60" r="${r}" fill="none" stroke="${COLORS[i % COLORS.length]}" stroke-width="14" stroke-dasharray="${dash}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 60 60)"/>`;
    offset += len;
    return circle;
  }).join('');
  const legend = slices.map((slice, i) => `<li><i style="background:${COLORS[i % COLORS.length]}"></i><span>${esc(slice.name)}</span><strong>${fmtQty(slice.units)}</strong></li>`).join('');
  return `<div class="donut-wrap">
    <svg class="donut" viewBox="0 0 120 120" role="img" aria-label="Stock by category">${arcs}<text x="60" y="58" text-anchor="middle">${fmtQty(total)}</text><text x="60" y="74" text-anchor="middle" class="sub">pieces</text></svg>
    <ul class="legend">${legend}</ul>
  </div>`;
}

function worldMap(countries: CountryRow[]): string {
  const marks = countries.map((row) => {
    const spot = COUNTRY_DOTS[row.country];
    if (!spot) return '';
    return `<circle class="hot" cx="${spot[0]}" cy="${spot[1]}" r="${6 + Math.min(row.n, 8)}"><title>${esc(row.country)} ${row.n}</title></circle>`;
  }).join('');
  return `<svg class="dot-map" viewBox="0 0 800 360" aria-hidden="true">
    <defs>
      <pattern id="land-dots" width="7" height="7" patternUnits="userSpaceOnUse"><circle cx="1.4" cy="1.4" r="1.15" fill="#7b5cf0"/></pattern>
      <mask id="land-mask"><g fill="#fff">
        <path d="M140 78c42-22 78-8 96 22 18 12 8 42-14 52-34 10-78 0-96-22-16-22-8-40 14-52z"/>
        <path d="M148 158c32-10 54 12 50 44-8 42-22 74-44 84-28-12-44-46-40-76 2-22 16-42 34-52z"/>
        <path d="M358 86c42-20 96-8 118 18 12 22-12 40-34 36-44 4-78-12-88-34-6-16-6-16 4-20z"/>
        <path d="M368 146c30-8 46 22 40 52-8 44-18 76-6 98 22 8 46-22 54-56 12-44-12-86-46-96-14-4-28-2-42 2z"/>
        <path d="M468 64c86-22 176 2 220 36 32 26 18 54-16 50-56-4-100-22-146-32-34-8-54-22-58-54z"/>
        <path d="M628 246c34-10 56 8 52 28-4 18-28 24-46 14-16-10-20-28-6-42z"/>
      </g></mask>
    </defs>
    <rect width="800" height="360" fill="url(#land-dots)" mask="url(#land-mask)" opacity="0.85"/>
    ${marks}
  </svg>`;
}

function icon(kind: string): string {
  const paths: Record<string, string> = {
    receive: '<path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M4 21h16"/>',
    order: '<path d="M6 3h12v18l-6-3-6 3z"/>',
    scan: '<path d="M4 8V5h3M20 8V5h-3M4 16v3h3M20 16v3h-3"/><path d="M4 12h16"/>',
    pick: '<path d="M4 7h16l-2 13H6z"/><path d="M9 7V5h6v2"/>',
    pack: '<path d="M3 8 12 3l9 5-9 5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
    ship: '<path d="M3 16h13l4-5H8z"/><circle cx="7" cy="18" r="2"/><circle cx="16" cy="18" r="2"/>',
    return: '<path d="M4 12a8 8 0 1 0 2.3-5.6"/><path d="M4 4v5h5"/>',
    stock: '<path d="M4 6h16M6 6v13h12V6M9 10h.01M15 10h.01M9 14h.01M15 14h.01"/>',
    orders: '<path d="M7 4h10v16H7z"/><path d="M10 8h4M10 12h4M10 16h3"/>',
    low: '<path d="M12 4 3 19h18z"/><path d="M12 9v5M12 16h.01"/>',
    value: '<path d="M12 3v18M16 7c0-2-1.8-3-4-3s-4 1-4 3 2 3 4 3 4 1 4 3-1.8 3-4 3-4-1-4-3"/>',
    inbound: '<path d="M4 15V6h10l6 6v3"/><path d="M4 15h16v4H4z"/><path d="M8 11h4"/>',
  };
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[kind] || ''}</svg>`;
}

function kpiCard(opts: {
  href: string;
  label: string;
  value: string;
  icon: string;
  tone: string;
  delta: number | null;
  spark: number[];
  money?: boolean;
  watch?: string;
}): string {
  const badge = chip(opts.delta, opts.money);
  const watch = opts.watch ? `<span class="dash-chip flat">${esc(opts.watch)}</span>` : '';
  return `<a class="dash-kpi tone-${opts.tone}" href="${opts.href}">
    <span class="kpi-top"><span class="kpi-ico">${icon(opts.icon)}</span>${badge || watch}</span>
    <span class="kpi-num">${opts.value}</span>
    <span class="kpi-label">${esc(opts.label)}</span>
    ${spark(opts.spark, 'currentColor')}
  </a>`;
}

export async function homeView(): Promise<string> {
  const data = await api.dashboard() as HomeData;
  const session = getSession();
  const name = session?.user.display_name || 'there';
  const showDemo = Boolean(session?.demo) && sessionStorage.getItem('hide-demo') !== '1';
  const demo = showDemo
    ? `<div class="banner" id="demo-banner">Sample shower-door parts are loaded so you can try a scan. <button type="button" data-action="dismiss-demo">Hide</button></div>`
    : '';
  const logo = data.logo_url ? `<img class="hero-logo" alt="${esc(data.company_name)} logo" src="${esc(data.logo_url)}">` : '';
  const actions = [
    allowed('receiving', 'edit') ? `<a class="hero-btn solid" href="#/inbound/new">${icon('receive')} Receive stock</a>` : '',
    allowed('shipping', 'edit') ? `<a class="hero-btn" href="#/orders/new">${icon('order')} New order</a>` : '',
    (allowed('catalog', 'view') || allowed('inventory', 'view')) ? `<button class="hero-btn" type="button" data-action="focus-scan">${icon('scan')} Scan</button>` : '',
  ].filter(Boolean).join('');

  const kpis = [
    data.kpis.open_orders != null ? kpiCard({
      href: '#/orders', label: 'Open orders', value: fmtQty(data.kpis.open_orders),
      icon: 'orders', tone: 'purple', delta: data.trends.open_orders, spark: data.sparklines.open_orders || [],
    }) : '',
    data.kpis.to_pick != null ? kpiCard({
      href: '#/orders?status=submitted', label: 'To pick', value: fmtQty(data.kpis.to_pick),
      icon: 'pick', tone: 'blue', delta: data.trends.to_pick, spark: data.sparklines.to_pick || [],
    }) : '',
    data.kpis.to_ship_today != null ? kpiCard({
      href: '#/orders?status=ready', label: 'To ship today', value: fmtQty(data.kpis.to_ship_today),
      icon: 'ship', tone: 'green', delta: data.trends.to_ship_today, spark: data.sparklines.to_ship_today || [],
    }) : '',
    data.kpis.low_stock != null ? kpiCard({
      href: '#/low-stock', label: 'Low-stock parts', value: fmtQty(data.kpis.low_stock),
      icon: 'low', tone: data.kpis.low_stock ? 'amber' : 'green', delta: null,
      spark: data.sparklines.low_stock || [],
      watch: data.kpis.low_stock ? 'On watch' : 'All clear',
    }) : '',
    data.kpis.stock_value_cents != null ? kpiCard({
      href: '#/finance', label: 'Stock value', value: money(data.kpis.stock_value_cents),
      icon: 'value', tone: 'purple', delta: data.trends.stock_value_cents, spark: data.sparklines.stock_value_cents || [],
      money: true,
    }) : '',
    data.kpis.inbound_week != null ? kpiCard({
      href: '#/inbound', label: 'Inbound this week', value: fmtQty(data.kpis.inbound_week),
      icon: 'inbound', tone: 'blue', delta: data.trends.inbound_week, spark: data.sparklines.inbound_week || [],
    }) : '',
  ].filter(Boolean).join('');

  const ordersChart = allowed('shipping', 'view')
    ? `<section class="dash-card"><header><h2>Orders per day</h2><span>Last 14 days</span></header>${areaChart(data.orders_by_day || [])}</section>`
    : '';
  const movers = allowed('inventory', 'view')
    ? `<section class="dash-card"><header><h2>Top moving parts</h2><span>Last 30 days</span></header>${barChart(data.top_parts || [])}</section>`
    : '';
  const mix = (allowed('catalog', 'view') || allowed('inventory', 'view'))
    ? `<section class="dash-card"><header><h2>Stock by category</h2><span>Pieces on hand</span></header>${donut(data.categories || [])}</section>`
    : '';

  const taskRows = (data.tasks || []).filter((row) => row.n > 0);
  const tasks = allowed('shipping', 'view')
    ? `<section class="dash-card"><header><h2>Order tasks</h2><a href="#/orders">All orders</a></header>${
      taskRows.length
        ? `<ul class="task-list">${taskRows.map((row) => {
          const meta = TASKS[row.status] || { label: row.status, hint: 'Open this list', tone: 'muted' };
          return `<li><a href="#/orders?status=${encodeURIComponent(row.status)}"><span class="task-dot ${meta.tone}"></span><span><strong>${esc(meta.label)}</strong><small>${esc(meta.hint)}</small></span><em>${fmtQty(row.n)}</em></a></li>`;
        }).join('')}</ul>`
        : empty('No open order tasks', 'Create an order and it will wait here until it ships.')
    }</section>`
    : '';

  const lows = allowed('reorder', 'view')
    ? `<section class="dash-card"><header><h2>Low stock</h2><a href="#/low-stock">View all</a></header>${
      data.low_stock?.length
        ? `<ul class="low-list">${data.low_stock.map((item) => {
          const ratio = item.reorder_point > 0 ? Math.min(100, Math.round((item.on_hand / item.reorder_point) * 100)) : 0;
          const thumb = item.photo_url
            ? `<img class="part-thumb" alt="" src="${esc(item.photo_url)}">`
            : `<span class="part-thumb ph">${esc(item.sku.slice(0, 2))}</span>`;
          return `<li>
            <a class="low-main" href="#/parts/${item.id}">${thumb}<span><strong>${esc(item.sku)}</strong><small>${esc(item.name)}</small></span></a>
            <span class="low-meter"><span style="width:${ratio}%"></span></span>
            <span class="low-qty">${fmtQty(item.on_hand)}<small>/ ${fmtQty(item.reorder_point)}</small></span>
            <a class="btn tiny" href="#/parts/${item.id}">Reorder</a>
          </li>`;
        }).join('')}</ul>`
        : empty('Nothing to reorder', 'Parts at or under their reorder point show up here.')
    }</section>`
    : '';

  const activity = allowed('inventory', 'view')
    ? `<section class="dash-card"><header><h2>Recent activity</h2><a href="#/history">All history</a></header>${
      data.recent?.length
        ? `<ul class="feed">${data.recent.map((item) => {
          const who = item.who || 'Someone';
          const initials = who.split(/\s+/).slice(0, 2).map((part) => part.slice(0, 1).toUpperCase()).join('') || '?';
          const hue = who.split('').reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 6;
          return `<li>
            <span class="av av-${hue}">${esc(initials)}</span>
            <span><strong>${esc(who)}</strong> ${esc(movementLine(item))}<small>${esc(item.sku)} · ${esc(item.product_name)}</small></span>
            <time>${esc(fmtWhen(item.created_at))}</time>
          </li>`;
        }).join('')}</ul>`
        : empty('No movements yet', 'A receipt, a pick, or a count will land here.')
    }</section>`
    : '';

  const tiles = [
    allowed('receiving', 'view') ? ['#/inbound', 'Receiving', 'receive', 'Unload a truck or a parcel', 'teal'] : null,
    allowed('shipping', 'view') ? ['#/orders?status=submitted', 'Picking', 'pick', 'Pull what the order needs', 'purple'] : null,
    allowed('shipping', 'view') ? ['#/orders?status=picking', 'Packing', 'pack', 'Box it and close the carton', 'blue'] : null,
    allowed('shipping', 'view') ? ['#/orders?status=ready', 'Shipping', 'ship', 'Add tracking and send it', 'green'] : null,
    allowed('shipping', 'view') ? ['#/returns', 'Returns', 'return', 'Put it back or scrap it', 'amber'] : null,
    allowed('inventory', 'view') ? ['#/stock', 'Inventory', 'stock', 'See what is in the bins', 'purple'] : null,
  ].filter((tile): tile is string[] => Boolean(tile));
  const tileHtml = tiles.length
    ? `<div class="dash-tiles">${tiles.map(([href, label, kind, blurb, tone]) => `<a class="tile tone-${tone}" href="${href}">${icon(kind)}<strong>${esc(label)}</strong><small>${esc(blurb)}</small></a>`).join('')}</div>`
    : '';

  const countryList = (data.countries || []).map((row) => {
    const nameOf = COUNTRY_NAMES[row.country] || row.country;
    return `<li><span>${esc(nameOf)}</span><strong>${fmtQty(row.n)}</strong></li>`;
  }).join('');
  const map = allowed('shipping', 'view')
    ? `<section class="dash-card map-card">
        <div>
          <header><h2>Orders by country</h2><span>Where the doors are going</span></header>
          ${worldMap(data.countries || [])}
          ${countryList ? `<ul class="country-list">${countryList}</ul>` : '<p class="muted">No orders yet.</p>'}
        </div>
        <figure>
          <img src="/images/warehouse.webp" alt="A warehouse aisle lined with tall shelving">
          <figcaption>${esc(data.company_name)} floor</figcaption>
        </figure>
      </section>`
    : '';

  return `${demo}
    <section class="dash-hero">
      <div class="hero-copy">
        ${logo}
        <p class="hero-date">${esc(todayLabel())}</p>
        <h1>${esc(greeting())}, ${esc(name)}</h1>
        <p>${esc(data.company_name)} warehouse</p>
        <div class="hero-actions">${actions}</div>
      </div>
    </section>
    ${kpis ? `<div class="dash-kpis">${kpis}</div>` : ''}
    ${tileHtml}
    ${(ordersChart || movers || mix) ? `<div class="dash-charts">${ordersChart}${movers}${mix}</div>` : ''}
    ${(tasks || lows || activity) ? `<div class="dash-panels">${tasks}${lows}${activity}</div>` : ''}
    ${map}`;
}
