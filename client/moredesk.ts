import { api } from './api.js';
import { allowed } from './access.js';
import { esc, fmtWhen } from './ui.js';

function head(title: string): string {
  return `<div class="page-head"><div><h1>${esc(title)}</h1></div></div>`;
}

function money(cents: unknown): string {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(Number(cents || 0) / 100);
}

export async function catalogExtra(): Promise<string> {
  if (!allowed('catalog', 'view')) return '<p>You do not have access to that.</p>';
  const [serials, barcodes, materials, stores, maps] = await Promise.all([
    api.send('/api/serials', undefined, 'GET'),
    api.send('/api/barcodes', undefined, 'GET'),
    api.send('/api/materials', undefined, 'GET'),
    api.send('/api/stores', undefined, 'GET'),
    api.send('/api/sku-maps', undefined, 'GET'),
  ]) as { rows: Record<string, unknown>[] }[];
  const list = (rows: Record<string, unknown>[], pick: (row: Record<string, unknown>) => string) =>
    rows.map((row) => `<div class="mini">${pick(row)}</div>`).join('') || '<p class="muted">None yet.</p>';
  const edit = allowed('catalog', 'edit');
  return `${head('Parts extras')}
    <section class="block"><h2>Shipping details on a part</h2>
      ${edit ? `<form class="stack" data-form="profile">
        <label>Part number <input name="sku" required></label>
        <label>Your code <input name="customer_code"></label>
        <label>Length mm <input name="length_mm" inputmode="numeric"></label>
        <label>Width mm <input name="width_mm" inputmode="numeric"></label>
        <label>Height mm <input name="height_mm" inputmode="numeric"></label>
        <label>Weight g <input name="weight_g" inputmode="numeric"></label>
        <label>Value cents <input name="value_cents" inputmode="numeric"></label>
        <label class="check"><input type="checkbox" name="sn_managed"> Track serial numbers</label>
        <label class="check"><input type="checkbox" name="lot_managed"> Track lots</label>
        <label class="check"><input type="checkbox" name="magnetic"> Magnetic</label>
        <label class="check"><input type="checkbox" name="battery"> Battery</label>
        <button class="btn" type="submit">Save details</button>
      </form>` : ''}
    </section>
    <section class="block"><h2>Serial numbers</h2>${list(serials.rows, (row) => `${esc(row.sn)} · ${esc(row.sku)}`)}
      ${edit ? `<form class="inline-form" data-form="serial"><input name="sku" placeholder="Part" required><input name="sn" placeholder="Serial" required><button class="btn" type="submit">Add</button></form>` : ''}</section>
    <section class="block"><h2>Extra barcodes</h2>${list(barcodes.rows, (row) => `${esc(row.barcode)} · ${esc(row.sku)} · ${esc(row.kind)}`)}
      ${edit ? `<form class="inline-form" data-form="barcode"><input name="sku" placeholder="Part" required><input name="barcode" placeholder="Barcode" required><button class="btn" type="submit">Add</button></form>` : ''}</section>
    <section class="block"><h2>Packaging</h2>${list(materials.rows, (row) => `${esc(row.code)} · ${esc(row.name)} · ${esc(row.length_mm)}×${esc(row.width_mm)}×${esc(row.height_mm)} mm`)}
      ${edit ? `<form class="stack" data-form="material"><label>Code <input name="code" required></label><label>Name <input name="name" required></label><button class="btn" type="submit">Add material</button></form>` : ''}</section>
    <section class="block"><h2>Stores</h2>${list(stores.rows, (row) => `${esc(row.platform)} · ${esc(row.store_name)}`)}
      ${edit ? `<form class="inline-form" data-form="store"><input name="platform" placeholder="Amazon" value="Shop"><input name="store_name" placeholder="Store name" required><button class="btn" type="submit">Add store</button></form>` : ''}</section>
    <section class="block"><h2>Platform SKUs</h2>${list(maps.rows, (row) => `${esc(row.platform_sku)} → ${esc(row.sku)} · ${esc(row.store_name || '')}`)}
      ${edit ? `<form class="inline-form" data-form="sku-map"><input name="sku" placeholder="Our part" required><input name="platform_sku" placeholder="Their SKU" required><button class="btn" type="submit">Map</button></form>` : ''}</section>`;
}

export async function shippingDesk(): Promise<string> {
  if (!allowed('shipping', 'view')) return '<p>You do not have access to that.</p>';
  const [carriers, addresses, shipments, fba] = await Promise.all([
    api.send('/api/carriers', undefined, 'GET'),
    api.send('/api/addresses', undefined, 'GET'),
    api.send('/api/shipments', undefined, 'GET'),
    api.send('/api/fba', undefined, 'GET'),
  ]) as [{ carriers: Record<string, unknown>[]; rates: Record<string, unknown>[] }, { rows: Record<string, unknown>[] }, { rows: Record<string, unknown>[] }, { rows: Record<string, unknown>[] }];
  const edit = allowed('shipping', 'edit');
  return `${head('Shipping')}
    <section class="block"><h2>Compare a rate</h2>
      <form class="stack" data-form="quote" id="quote-form">
        <label>Country <input name="country" value="US"></label>
        <label>Weight grams <input name="weight_g" value="2000" inputmode="numeric"></label>
        <label class="check"><input type="checkbox" name="residential"> Home address</label>
        <label class="check"><input type="checkbox" name="signature"> Signature</label>
        <button class="btn primary" type="submit">Compare</button>
      </form>
      <div id="quotes"></div>
    </section>
    <section class="block"><h2>Carriers</h2>
      ${carriers.carriers.map((row) => `<p class="meta">${esc(row.code)} · ${esc(row.name)}</p>`).join('') || '<p class="muted">No carriers yet.</p>'}
      ${carriers.rates.map((row) => `<p class="meta">${esc(row.carrier_code)} up to ${esc(row.max_weight_g)} g · ${money(row.price_cents)}</p>`).join('')}
      ${edit ? `<form class="inline-form" data-form="carrier"><input name="code" placeholder="UPS" required><input name="name" placeholder="UPS Ground" required><button class="btn" type="submit">Add</button></form>` : ''}
    </section>
    <section class="block"><h2>Saved addresses</h2>
      ${addresses.rows.map((row) => `<p>${esc(row.label)} · ${esc(row.kind)} · ${esc(row.city)} ${esc(row.state)} ${esc(row.postal)}</p>`).join('') || '<p class="muted">None saved.</p>'}
      ${edit ? `<form class="stack" data-form="address"><label>Kind <select name="kind"><option value="common">Common</option><option value="receiving">Receiving</option><option value="fba">FBA warehouse</option></select></label><label>Label <input name="label" required></label><label>City <input name="city"></label><label>State <input name="state"></label><label>Postal <input name="postal"></label><label>Street <input name="street"></label><button class="btn" type="submit">Save address</button></form>` : ''}
    </section>
    <section class="block"><h2>Shipments</h2>
      ${shipments.rows.map((row) => `<p class="sku">${esc(row.doc_no)}</p><p class="meta">${esc(row.status)} · ${esc(row.to_name)} · ${esc(row.to_city)}</p>`).join('') || '<p class="muted">No parcel shipments yet.</p>'}
      ${edit ? `<form class="stack" data-form="shipment"><label>Customer number <input name="customer_ref" required></label><label>Recipient <input name="to_name" required></label><label>City <input name="to_city"></label><label>Postal <input name="to_postal"></label><label>Street <input name="to_street"></label><label>Weight g <input name="weight_g" inputmode="numeric"></label><button class="btn primary" type="submit">Create shipment</button></form>` : ''}
    </section>
    <section class="block"><h2>FBA restock</h2>
      <p class="hint">Type the Amazon shipment numbers yourself. This app does not talk to Amazon.</p>
      ${fba.rows.map((row) => `<p><span class="sku">${esc(row.doc_no)}</span> ${esc(row.status)} · ${esc(row.shipment_id)} · ${esc(row.dest_label)}</p>`).join('') || '<p class="muted">No FBA restocks yet.</p>'}
      ${edit ? `<form class="stack" data-form="fba"><label>Your number <input name="customer_ref" required></label><label>Amazon shipment id <input name="shipment_id"></label><label>Destination name <input name="dest_label" placeholder="Northwind FC"></label><label>Part <input name="sku"></label><label>Cartons <input name="cartons" value="1"></label><button class="btn primary" type="submit">Create restock</button></form>` : ''}
    </section>`;
}

export async function financeView(): Promise<string> {
  if (!allowed('finance', 'view')) return '<p>You do not have access to accounts.</p>';
  const [accounts, billing, ledger, storage, requests, rates] = await Promise.all([
    api.send('/api/finance/accounts', undefined, 'GET'),
    api.send('/api/finance/billing', undefined, 'GET'),
    api.send('/api/finance/ledger', undefined, 'GET'),
    api.send('/api/finance/storage', undefined, 'GET'),
    api.send('/api/finance/requests', undefined, 'GET'),
    api.send('/api/finance/rates', undefined, 'GET'),
  ]) as [
    { rows: Record<string, unknown>[] },
    { rows: Record<string, unknown>[] },
    { rows: Record<string, unknown>[] },
    { rows: Record<string, unknown>[]; rate_cents: number; basis: string },
    { rows: Record<string, unknown>[] },
    { rows: Record<string, unknown>[] },
  ];
  const edit = allowed('finance', 'edit');
  return `${head('Finance')}
    <div class="toolbar"><div class="tabs"><a class="on" href="#/finance">All</a><a href="#/finance">Normal</a></div><span style="flex:1"></span>${edit ? '<a class="btn primary" href="#/finance">Offline top-up</a>' : ''}</div>
    <section class="block"><h2>Accounts</h2>
      <div class="table-wrap"><table class="grid"><thead><tr><th>Status</th><th>Type</th><th>Currency</th><th>Available</th><th>Credit</th><th>Locked</th><th>Deposit</th><th>Total</th></tr></thead>
      <tbody>${accounts.rows.map((row) => `<tr><td><span class="pill good">${esc(row.status)}</span></td><td>Warehouse</td><td class="id-main">${esc(row.currency)}</td><td>${money(row.available_cents)}</td><td>${money(row.credit_cents)}</td><td>${money(row.locked_cents)}</td><td>${money(row.deposit_cents)}</td><td class="id-main">${money(row.total_cents || row.available_cents)}</td></tr>`).join('') || '<tr><td colspan="8">No currency account yet.</td></tr>'}</tbody></table></div>
      ${edit ? `<form class="inline-form" data-form="account" style="margin-top:10px"><input name="currency" value="USD" required placeholder="Currency"><button class="btn" type="submit">Open account</button></form>` : ''}
    </section>
    <section class="block"><h2>Top-up and withdrawal</h2>
      ${requests.rows.map((row) => `<p>${esc(row.doc_no)} · ${esc(row.kind)} · ${esc(row.status)} · ${money(row.amount_cents)} ${edit && row.status === 'pending' ? `<button type="button" class="btn" data-action="money" data-id="${row.id}" data-decision="approve">Approve</button> <button type="button" class="btn" data-action="money" data-id="${row.id}" data-decision="reject">Reject</button>` : ''}</p>`).join('') || '<p class="muted">No requests.</p>'}
      ${edit ? `<form class="stack" data-form="money"><label>Kind <select name="kind"><option value="topup">Top-up</option><option value="withdrawal">Withdrawal</option></select></label><label>Currency <input name="currency" value="USD"></label><label>Amount <input name="amount" inputmode="decimal" required></label><label>Note <input name="note"></label><button class="btn primary" type="submit">Submit request</button></form>` : ''}
    </section>
    <section class="block"><h2>Storage</h2>
      <p class="meta">Rate ${storage.rate_cents} cents per ${esc(storage.basis)} per day.</p>
      ${storage.rows.map((row) => `<p>${esc(row.doc_no)} · ${money(row.amount_cents)} · ${esc(row.unit_count)} pieces</p>`).join('') || '<p class="muted">No storage bill yet.</p>'}
      ${edit ? `<form class="inline-form" data-form="storage"><input name="rate_cents" value="${storage.rate_cents}" inputmode="numeric"><select name="basis"><option value="unit">Per piece</option><option value="volume">Per cubic meter</option></select><button class="btn" type="submit">Post today's storage</button></form>` : ''}
    </section>
    <section class="block"><h2>Billing</h2>${billing.rows.slice(0, 12).map((row) => `<p class="meta">${esc(fmtWhen(String(row.created_at || '')))} ${esc(row.doc_type)} ${esc(row.doc_no)} ${money(row.amount_cents)}</p>`).join('') || '<p class="muted">No charges yet.</p>'}</section>
    <section class="block"><h2>Account ledger</h2>${ledger.rows.slice(0, 12).map((row) => `<p class="meta">${esc(row.fee_name)} ${money(row.amount_cents)} balance ${money(row.balance_cents)}</p>`).join('') || '<p class="muted">No ledger lines yet.</p>'}</section>
    <section class="block"><h2>Exchange rates</h2>
      ${rates.rows.map((row) => `<p>${esc(row.base_currency)} → ${esc(row.quote_currency)} ${esc(row.rate)} · ${esc(row.status)}</p>`).join('') || '<p class="muted">No rates yet.</p>'}
      ${edit ? `<form class="inline-form" data-form="fx"><input name="base_currency" value="USD"><input name="quote_currency" value="CAD"><input name="rate" value="1.35"><button class="btn" type="submit">Save rate</button></form>` : ''}
    </section>`;
}

export async function groupsView(): Promise<string> {
  if (!allowed('users', 'view')) return '<p>You do not have access to groups.</p>';
  const data = await api.send('/api/groups', undefined, 'GET') as { rows: Record<string, unknown>[]; features: { id: string; label: string }[] };
  const checks = data.features.map((feature) => `<label class="perm-row"><span>${esc(feature.label)}</span><select name="perm_${esc(feature.id)}"><option value="none">No access</option><option value="view">View</option><option value="edit">View and edit</option></select></label>`).join('');
  return `${head('User groups')}
    ${data.rows.map((row) => `<div class="card"><span class="card-body"><span class="card-name">${esc(row.name)}</span><span class="meta">${esc(row.description)}</span></span></div>`).join('') || '<p class="muted">No groups yet. A group adds access on top of a person’s own switches.</p>'}
    ${allowed('users', 'edit') ? `<form class="stack block" data-form="group"><label>Name <input name="name" required></label><label>Description <input name="description"></label><div class="perm-list">${checks}</div><button class="btn primary" type="submit">Save group</button></form>` : ''}`;
}

export async function downloadsView(): Promise<string> {
  if (!allowed('reports', 'view')) return '<p>You do not have access to downloads.</p>';
  const data = await api.send('/api/exports', undefined, 'GET') as { rows: Record<string, unknown>[] };
  return `${head('Downloads')}
    <form class="inline-form" data-form="export">
      <select name="kind"><option value="products">Parts</option><option value="orders">Orders</option><option value="inbound">Receiving</option><option value="stock">Stock</option><option value="ledger">Stock ledger</option><option value="billing">Billing</option></select>
      <button class="btn primary" type="submit">Start CSV</button>
    </form>
    ${data.rows.map((row) => `<p>${esc(row.batch_no)} · ${esc(row.kind)} · ${esc(row.status)} ${row.status === 'done' ? `<a href="/api/exports/${row.id}/file">Download</a>` : ''}</p>`).join('') || '<p class="muted">No exports yet.</p>'}`;
}

export async function apiKeysView(): Promise<string> {
  if (!allowed('settings', 'view')) return '<p>You do not have access to API keys.</p>';
  const data = await api.send('/api/api-keys', undefined, 'GET') as { rows: Record<string, unknown>[] };
  return `${head('API keys')}
    <p class="lede">A key lets another program on your network read parts, stock, and orders. It follows the same permissions as the person who created it. The full key is shown once.</p>
    <p><a href="/api/v1/docs">API notes</a></p>
    ${data.rows.map((row) => `<p>${esc(row.name)} · ${esc(row.prefix)}… · ${row.revoked_at ? 'revoked' : 'active'}</p>`).join('') || '<p class="muted">No keys yet.</p>'}
    ${allowed('settings', 'edit') ? `<form class="inline-form" data-form="api-key"><input name="name" placeholder="Label" required><button class="btn primary" type="submit">Create key</button></form><p id="new-key" class="sku"></p>` : ''}`;
}

export async function messageList(): Promise<string> {
  const data = await api.send('/api/messages', undefined, 'GET') as { rows: { id: number; title: string; body: string; created_at: string; read_at: string | null }[] };
  if (!data.rows.length) return '<p class="muted">No messages.</p>';
  return data.rows.map((row) => `<article class="history-item"><strong>${esc(row.title)}</strong><span>${esc(row.body)}</span><span class="meta">${esc(fmtWhen(row.created_at))}</span></article>`).join('');
}
