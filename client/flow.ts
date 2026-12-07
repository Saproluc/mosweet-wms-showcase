import { api } from './api.js';
import { allowed } from './access.js';
import { esc, fmtWhen, statusPill } from './ui.js';

type TabMap = Record<string, number>;

const LABELS: Record<string, string> = {
  draft: 'Draft', to_publish: 'To publish', to_book: 'To book', booking_review: 'Appointment review',
  to_deliver: 'On the way', receiving: 'Receiving', putaway_done: 'Put away', exception: 'Exception', voided: 'Voided',
  submitted: 'Submitted', need_label: 'Needs a label', ready: 'Ready', picking: 'Picking', intercepting: 'Stopped',
  shipped: 'Shipped', problem: 'Problem', voiding: 'Voiding', awaiting: 'Waiting to arrive', unclaimed: 'Unclaimed',
  to_confirm: 'To confirm', awaiting_instruction: 'Needs an instruction', qc: 'Quality check', to_process: 'To process', done: 'Done',
  processing: 'In the warehouse', billing_review: 'Billing review',
  no_track: 'No tracking yet', info_received: 'Info received', in_transit: 'In transit', arrived: 'Ready for pickup',
  out_for_delivery: 'Out for delivery', delivery_failed: 'Delivery failed', delivered: 'Delivered', transit_long: 'In transit a long time',
  forecast_ok: 'Label ready', forecast_failed: 'Label failed', cancelling: 'Cancelling',
  single_one: 'One part', single_multi: 'One part, several pieces', multi: 'Several parts',
  channel: 'Carrier', pickup: 'Customer pickup', customer_label: 'Customer label',
  express: 'Parcel', truck: 'Truck', other: 'Other',
};

function label(value: string): string {
  return LABELS[value] || value;
}

function tabs(base: string, data: TabMap, current: string): string {
  const keys = Object.keys(data);
  return `<div class="tabs">${keys.map((key) => `<a class="${current === (key === 'all' ? '' : key) ? 'on' : ''}" href="#${base}${key === 'all' ? '' : `?status=${key}`}">${esc(label(key))} ${data[key] ?? 0}</a>`).join('')}</div>`;
}

function head(title: string, extra = ''): string {
  return `<div class="page-head"><div><h1>${esc(title)}</h1></div>${extra}</div>`;
}

function denied(): string {
  return '<p>You do not have access to that.</p>';
}

export async function inboundList(status: string): Promise<string> {
  if (!allowed('receiving', 'view')) return denied();
  const data = await api.send(`/api/inbound?status=${encodeURIComponent(status)}`, undefined, 'GET') as { rows: Record<string, unknown>[]; tabs: TabMap };
  const rows = data.rows.map((row, index) => `<tr>
    <td><input type="checkbox" aria-label="Select"></td>
    <td>${index + 1}</td>
    <td><a class="id-main" href="#/inbound/${row.id}">${esc(row.doc_no)}</a><div class="id-sub">${esc(row.customer_ref || '')}</div></td>
    <td>${statusPill(String(row.status))}</td>
    <td>${esc(label(String(row.transport)))}</td>
    <td><span class="id-main">${esc(row.tracking_no || row.container_no || '—')}</span></td>
    <td>${esc(row.warehouse_code || '')}</td>
    <td>${esc(row.received_qty)} / ${esc(row.expected_qty)}</td>
    <td>${esc(row.damaged_qty)}</td>
    <td><a class="act" href="#/inbound/${row.id}">View</a></td>
  </tr>`).join('');
  const add = allowed('receiving', 'edit') ? '<a class="btn primary" href="#/inbound/new">New inbound</a>' : '';
  return `${head('Receiving')}
    <div class="search-row"><form class="search-combo" data-form="list-search"><input name="q" placeholder="Receipt / tracking / reference"><button class="btn primary" type="submit">Search</button></form><a class="btn" href="#/inbound">Reset</a></div>
    <div class="toolbar">${tabs('/inbound', data.tabs, status)}<span style="flex:1"></span>${add}</div>
    <div class="table-wrap"><table class="grid"><thead><tr><th></th><th>#</th><th>Receipt</th><th>Status</th><th>Transport</th><th>Tracking</th><th>Warehouse</th><th>Received</th><th>Damaged</th><th>Actions</th></tr></thead><tbody>${rows || '<tr><td colspan="10">No receipts yet.</td></tr>'}</tbody></table></div>
    <div class="pager"><span></span><span class="pages"><span class="page-num">1</span><span>Total ${data.rows.length}</span></span></div>`;
}

export function inboundForm(warehouses: { id: number; code: string; name: string }[]): string {
  const options = warehouses.map((warehouse) => `<option value="${warehouse.id}">${esc(warehouse.code)} · ${esc(warehouse.name || warehouse.code)}</option>`).join('');
  return `${head('New receipt')}
    <form class="stack" data-form="inbound">
      <div class="step"><span class="step-no">1</span><div><strong>Basics</strong><small>Where the shipment is going</small></div></div>
      <div class="form-grid">
      <label>Warehouse <select name="warehouse_id">${options}</select></label>
      <label>Your reference <input name="customer_ref" placeholder="Blank uses the receipt number"></label>
      <label>Contact <input name="contact"></label>
      <label>Phone <input name="phone"></label>
      <label>How it is coming <select name="transport"><option value="express">Parcel</option><option value="truck">Truck</option><option value="other">Other</option></select></label>
      <label>Tracking or container <input name="tracking_no"></label>
      <label>Expected arrival <input name="eta" type="date"></label>
      <label>Note <input name="note"></label>
      </div>
      <div class="step"><span class="step-no">2</span><div><strong>Parts on the notice</strong><small>What you expect to receive</small></div></div>
      <div class="grid-2">
        <label>Part number <input name="sku" required></label>
        <label>Cartons <input name="cartons" inputmode="numeric" value="1"></label>
        <label>Pieces per carton <input name="qty_per_carton" inputmode="numeric" value="1"></label>
        <label>Lot <input name="lot_code" placeholder="Optional"></label>
      </div>
      <div class="form-bar"><a class="btn" href="#/inbound">Cancel</a><button class="btn" name="stay" value="draft" type="submit">Save draft</button><button class="btn primary" name="stay" value="submit" type="submit">Save</button></div>
    </form>`;
}

export async function inboundDetail(id: number): Promise<string> {
  const data = await api.send(`/api/inbound/${id}`, undefined, 'GET') as { asn: Record<string, string>; lines: Record<string, string>[]; bins: { id: number; code: string; barcode: string }[] };
  const lines = data.lines.map((line) => `<div class="stock-line"><span><span class="sku">${esc(line.sku)}</span> ${esc(line.name)}</span><span class="meta">${esc(line.received_qty)} received / ${esc(line.expected_qty)} expected</span></div>`).join('');
  const bins = data.bins.map((bin) => `<option value="${bin.id}">${esc(bin.code)} · ${esc(bin.barcode)}</option>`).join('');
  const scan = allowed('receiving', 'edit') && !['voided', 'putaway_done'].includes(data.asn.status)
    ? `<form class="stack" data-form="inbound-receive" data-scan-post="/api/inbound/${id}/receive" data-scan-mode="receive">
        <input type="hidden" name="id" value="${id}">
        <label>Bin <select name="location_id">${bins}</select></label>
        <label>Scan a part <input name="sku" required data-scan="1" placeholder="Part number" autocapitalize="characters"></label>
        <label>Quantity <input name="qty" inputmode="numeric" value="1"></label>
        <label>Damaged <input name="damaged" inputmode="numeric" value="0"></label>
        <button class="btn primary" type="submit">Receive into this bin</button>
      </form>`
    : '';
  return `<p class="back"><a href="#/inbound">Receiving</a></p>${head(data.asn.doc_no)}
    <p class="meta">${esc(label(data.asn.status))} · ${esc(data.asn.customer_ref)} · ${esc(data.asn.tracking_no)}</p>
    <section class="block"><h2>Lines</h2>${lines || '<p class="muted">No lines.</p>'}</section>
    <section class="block"><h2>Receive</h2>${scan}</section>
    ${allowed('receiving', 'edit') ? `<form data-form="inbound-finish"><input type="hidden" name="id" value="${id}"><button class="btn" type="submit">Mark putaway finished</button></form>` : ''}`;
}

export async function orderList(status: string): Promise<string> {
  if (!allowed('shipping', 'view')) return denied();
  const data = await api.send(`/api/orders?status=${encodeURIComponent(status)}`, undefined, 'GET') as { rows: Record<string, unknown>[]; tabs: TabMap };
  const rows = data.rows.map((row, index) => `<tr>
    <td><input type="checkbox" aria-label="Select"></td>
    <td>${index + 1}</td>
    <td><a class="id-main" href="#/orders/${row.id}">${esc(row.doc_no)}</a><div class="id-sub">${esc(row.customer_ref)}</div></td>
    <td>${statusPill(String(row.status))}</td>
    <td><div class="id-main">${esc(row.carrier || '—')}</div><a class="linkish" href="#/orders/${row.id}">${esc(row.tracking_no || 'Add tracking')}</a></td>
    <td>${esc(label(String(row.pick_type)))}</td>
    <td>${esc(row.warehouse_code || '')}</td>
    <td>${esc(label(String(row.ship_type)))}</td>
    <td>${esc(row.ship_country)}</td>
    <td>${esc(row.item_qty)}</td>
    <td><a class="act" href="#/orders/${row.id}">View</a><a class="act" href="#/orders/${row.id}">Edit</a></td>
  </tr>`).join('');
  const add = allowed('shipping', 'edit') ? '<a class="btn primary" href="#/orders/new">New</a>' : '';
  return `${head('Orders')}
    <div class="search-row"><form class="search-combo" data-form="list-search"><input name="q" placeholder="Order / customer / tracking"><button class="btn primary" type="submit">Search</button></form><a class="btn" href="#/orders">Reset</a><button class="btn" type="button">Filter</button></div>
    <div class="filter-grid"><input placeholder="Warehouse"><input placeholder="SKU"><input placeholder="Recipient"><input placeholder="Ship-to country"></div>
    <div class="toolbar">${tabs('/orders', data.tabs, status)}<span style="flex:1"></span>${add}<a class="btn" href="#/downloads">Bulk export</a></div>
    <div class="table-wrap"><table class="grid"><thead><tr><th></th><th>#</th><th>Order</th><th>Status</th><th>Carrier / tracking</th><th>Pick type</th><th>Warehouse</th><th>Ship type</th><th>Country</th><th>Qty</th><th>Actions</th></tr></thead><tbody>${rows || '<tr><td colspan="11">No orders yet.</td></tr>'}</tbody></table></div>
    <div class="pager"><a class="btn" href="#/orders">Prev</a><span class="pages"><span class="page-num">1</span><span>50 / page</span><span>Total ${data.rows.length}</span></span><a class="btn" href="#/orders">Next</a></div>`;
}

export async function orderForm(): Promise<string> {
  const data = await api.send('/api/orders', undefined, 'GET') as { warehouses: { id: number; code: string; name: string }[] };
  const options = (data.warehouses || []).map((warehouse) => `<option value="${warehouse.id}">${esc(warehouse.code)}</option>`).join('');
  return `${head('New order')}
    <form class="stack" data-form="order">
      <div class="step"><span class="step-no">1</span><div><strong>Order</strong><small>Who it is for and how it leaves</small></div></div>
      <div class="form-grid">
        <label>Customer order number<span class="req">*</span> <input name="customer_ref" required></label>
        <label>Warehouse<span class="req">*</span> <select name="warehouse_id">${options}</select></label>
        <label>Ship by<span class="req">*</span> <select name="ship_type"><option value="channel">Carrier</option><option value="pickup">Customer pickup</option><option value="customer_label">Customer label</option></select></label>
        <label class="suffix">Currency <input name="currency" value="USD"><em>USD</em></label>
        <label>Carrier <input name="carrier" placeholder="UPS, FedEx, USPS"></label>
        <label>Service <input name="service_code"></label>
      </div>
      <div class="toggles">
        <label class="check"><input type="checkbox" name="insured"> Insurance</label>
        <label class="check"><input type="checkbox" name="signature"> Signature</label>
      </div>
      <div class="step"><span class="step-no">2</span><div><strong>Ship to</strong><small>Replacement parts go to this address</small></div></div>
      <div class="form-grid">
        <label>Name<span class="req">*</span> <input name="ship_name" required></label>
        <label>Company <input name="ship_company"></label>
        <label>Phone <input name="ship_phone"></label>
        <label>Country <input name="ship_country" value="US"></label>
        <label>State <input name="ship_state"></label>
        <label>City <input name="ship_city"></label>
        <label>Postal code <input name="ship_postal"></label>
        <label>Street <input name="ship_street"></label>
      </div>
      <div class="step"><span class="step-no">3</span><div><strong>Parts</strong><small>One line on this screen. Open the order to pick it.</small></div></div>
      <div class="form-grid">
        <label>Part number<span class="req">*</span> <input name="sku" required></label>
        <label>Quantity<span class="req">*</span> <input name="qty" inputmode="numeric" value="1" required></label>
      </div>
      <div class="form-bar"><a class="btn" href="#/orders">Cancel</a><button class="btn" name="stay" value="draft" type="submit">Save draft</button><button class="btn primary" name="stay" value="submit" type="submit">Save</button></div>
    </form>`;
}

export async function orderDetail(id: number): Promise<string> {
  const data = await api.send(`/api/orders/${id}`, undefined, 'GET') as { order: Record<string, string>; lines: Record<string, string>[] };
  const lines = data.lines.map((line) => `<div class="stock-line"><span><span class="sku">${esc(line.sku)}</span> ${esc(line.name)}</span><span class="meta">Need ${esc(line.qty)} · picked ${esc(line.picked_qty)} · packed ${esc(line.packed_qty)}</span></div>`).join('');
  const open = !['shipped', 'voided'].includes(data.order.status);
  const scan = allowed('shipping', 'edit') && open
    ? `<div data-scan-post="/api/orders/${id}/scan" data-scan-mode="pick" id="order-scan">
        <form class="stack" data-form="order-scan">
          <input type="hidden" name="id" value="${id}">
          <label>Scan <select name="mode"><option value="pick">Pick</option><option value="pack">Pack</option></select></label>
          <label>Part <input name="code" required data-scan="1" placeholder="Scan the part" autocapitalize="characters"></label>
          <button class="btn primary" type="submit">Count one</button>
        </form>
      </div>
      <form class="stack" data-form="order-ship">
        <input type="hidden" name="id" value="${id}">
        <label>Tracking number <input name="tracking_no" required></label>
        <label>Carrier <input name="carrier" value="${esc(data.order.carrier)}"></label>
        <button class="btn primary" type="submit">Ship</button>
      </form>`
    : '';
  return `<p class="back"><a href="#/orders">Orders</a></p>${head(data.order.doc_no)}
    <p>${esc(data.order.ship_name)} · ${esc(data.order.ship_city)} ${esc(data.order.ship_state)} ${esc(data.order.ship_postal)} · ${esc(label(data.order.status))}</p>
    <div class="row-actions"><a class="btn" target="_blank" href="/api/orders/${id}/slip?kind=pick">Pick list</a><a class="btn" target="_blank" href="/api/orders/${id}/slip">Packing slip</a></div>
    <section class="block"><h2>Lines</h2>${lines}</section>
    <section class="block"><h2>Pick, pack, ship</h2>${scan}</section>`;
}

export async function simpleList(kind: 'returns' | 'work' | 'tracking' | 'return-mail' | 'stock' | 'lots' | 'ledger', status: string): Promise<string> {
  const feature = kind === 'returns' ? 'receiving' : kind === 'stock' || kind === 'lots' || kind === 'ledger' ? 'inventory' : 'shipping';
  if (!allowed(feature, 'view')) return denied();
  const path = kind === 'work' ? '/api/work-orders' : kind === 'return-mail' ? '/api/return-mail' : kind === 'stock' ? '/api/stock-query' : kind === 'lots' ? '/api/lots' : kind === 'ledger' ? '/api/ledger' : `/api/${kind}`;
  const data = await api.send(`${path}?status=${encodeURIComponent(status)}`, undefined, 'GET') as { rows: Record<string, unknown>[]; tabs?: TabMap };
  const titles: Record<string, string> = { returns: 'Returns', work: 'Work orders', tracking: 'Tracking', 'return-mail': 'Return labels', stock: 'Stock', lots: 'Stock age', ledger: 'Stock ledger' };
  const cards = data.rows.map((row) => {
    const title = String(row.doc_no || row.sku || row.tracking_no || row.lot_code || '');
    const meta = [row.status, row.sku, row.name, row.customer_ref, row.order_no, row.movement_type, row.age_days != null ? `${row.age_days} days` : '', row.on_hand != null ? `${row.on_hand} on hand` : '', row.after_qty != null ? `balance ${row.after_qty}` : ''].filter(Boolean).map((item) => esc(label(String(item)))).join(' · ');
    return `<div class="card"><span class="card-body"><span class="sku">${esc(title)}</span><span class="meta">${meta}</span><span class="meta">${row.created_at ? esc(fmtWhen(String(row.created_at))) : ''}</span></span></div>`;
  }).join('');
  const tabHtml = data.tabs ? tabs(`/${kind}`, data.tabs, status) : '';
  return `${head(titles[kind] || kind)}${tabHtml}<div class="cards">${cards || '<p class="muted">Nothing here yet.</p>'}</div>
    ${kind === 'returns' && allowed('receiving', 'edit') ? returnForm((data as { bins?: { id: number; code: string }[] }).bins || []) : ''}
    ${kind === 'work' && allowed('shipping', 'edit') ? workForm() : ''}
    ${kind === 'tracking' && allowed('shipping', 'edit') ? trackingForm() : ''}
    ${kind === 'return-mail' && allowed('shipping', 'edit') ? mailForm() : ''}`;
}

function returnForm(binList: { id: number; code: string }[] = []): string {
  const options = binList.map((bin) => `<option value="${bin.id}">${esc(bin.code)}</option>`).join('');
  return `<form class="stack block" data-form="return"><h2>New return</h2>
    <label>Tracking <input name="tracking_no" required></label>
    <label>Carrier <input name="carrier"></label>
    <label>Part <input name="sku" required></label>
    <label>Quantity <input name="qty" value="1" inputmode="numeric"></label>
    <label>What to do <select name="disposition"><option value="restock">Put it back in a bin</option><option value="scrap">Scrap it</option></select></label>
    <label>Bin <select name="location_id">${options}</select></label>
    <label>Note <input name="note"></label>
    <button class="btn primary" type="submit">Submit return</button></form>`;
}

function workForm(): string {
  return `<form class="stack block" data-form="work"><h2>New work order</h2>
    <label>Job <select name="problem_type"><option value="relabel">Relabel</option><option value="split">Split a kit</option><option value="destroy">Destroy</option><option value="combo">Build a kit</option><option value="expedite">Rush putaway</option></select></label>
    <label>Priority <select name="priority"><option value="normal">Normal</option><option value="important">Important</option><option value="urgent">Urgent</option></select></label>
    <label>From part <input name="from_sku" placeholder="For relabel"></label>
    <label>To part <input name="to_sku"></label>
    <label>Quantity <input name="qty" value="1"></label>
    <label>Needed by <input name="due_on" type="date"></label>
    <label>Note <input name="note"></label>
    <button class="btn primary" type="submit">Submit</button></form>`;
}

function trackingForm(): string {
  return `<form class="stack block" data-form="tracking"><h2>Add tracking</h2>
    <label>Tracking number <input name="tracking_no" required></label>
    <label>Customer order <input name="customer_ref"></label>
    <label>Carrier <input name="carrier"></label>
    <label>Status <select name="status"><option value="info_received">Info received</option><option value="in_transit">In transit</option><option value="delivered">Delivered</option><option value="exception">Possible problem</option></select></label>
    <button class="btn primary" type="submit">Save</button></form>`;
}

function mailForm(): string {
  return `<form class="stack block" data-form="return-mail"><h2>New return label</h2>
    <label>Customer number <input name="customer_ref" required></label>
    <label>Sender <input name="from_name" required></label>
    <label>Phone <input name="from_phone"></label>
    <label>Street <input name="from_street"></label>
    <label>City <input name="from_city"></label>
    <label>State <input name="from_state"></label>
    <label>Postal code <input name="from_postal"></label>
    <label>Weight (grams) <input name="weight_g" inputmode="numeric"></label>
    <button class="btn primary" type="submit">Submit</button></form>`;
}

export async function deskBits(): Promise<string> {
  if (!allowed('inventory', 'view')) return '';
  try {
    const data = await api.send('/api/desk', undefined, 'GET') as { orders: number; inbound_open: number; inbound_exception: number; pending_orders: number; problem_orders: number; intercepting: number; shipped: number; by_country: { country: string; n: number }[] };
    const countries = data.by_country.map((row) => `<span class="meta">${esc(row.country || '—')} ${row.n}</span>`).join(' ');
    return `<div class="kpis">
      <a class="kpi" href="#/orders"><span>${data.orders}</span><small>Orders</small></a>
      <a class="kpi" href="#/orders?status=submitted"><span>${data.pending_orders}</span><small>To pick</small></a>
      <a class="kpi ${data.problem_orders ? 'warn' : ''}" href="#/orders?status=problem"><span>${data.problem_orders}</span><small>Problems</small></a>
      <a class="kpi" href="#/inbound"><span>${data.inbound_open}</span><small>Inbound open</small></a>
    </div>
    <p class="meta">Stopped ${data.intercepting} · shipped ${data.shipped} · inbound exceptions ${data.inbound_exception}</p>
    <p class="meta">Orders by country ${countries || '—'}</p>`;
  } catch {
    return '';
  }
}
