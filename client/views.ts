import { api, getSession, type Loc, type Movement, type Product, type StockLine } from './api.js';
import { allowed, jobTitle } from './access.js';
import { homeView } from './home.js';
import { esc, fmtQty, fmtWhen, hashPath, movementLine } from './ui.js';

export type ImportResult = { created: number; updated: number; errors: { line: number; error: string }[] };
let lastImport: ImportResult | null = null;
export function rememberImport(result: ImportResult): void {
  lastImport = result;
}

function pageHead(title: string, extra = ''): string {
  return `<div class="page-head"><div><h1>${esc(title)}</h1></div>${extra}</div>`;
}

function productCard(p: Product): string {
  const low = p.reorder_point != null && p.on_hand <= p.reorder_point;
  return `<a class="card ${low ? 'low' : ''}" href="#/parts/${p.id}">
    ${p.photo_url ? `<img class="thumb" alt="" src="${esc(p.photo_url)}">` : `<span class="thumb ph">${esc(p.sku.slice(0, 2))}</span>`}
    <span class="card-body">
      <span class="sku">${esc(p.sku)}</span>
      <span class="card-name">${esc(p.name)}</span>
      <span class="meta">${esc(p.category || 'Uncategorized')}${low ? ' · Low' : ''}</span>
    </span>
    <span class="qty">${fmtQty(p.on_hand)}<small>${esc(p.unit || 'on hand')}</small></span>
  </a>`;
}

function movementCard(m: Movement): string {
  return `<a class="history-item" href="#/parts/${m.product_id}">
    <span class="when">${esc(fmtWhen(m.created_at))}</span>
    <span class="sku">${esc(m.sku)}</span>
    <strong>${esc(m.product_name)}</strong>
    <span>${esc(movementLine(m))}</span>
    <span class="meta">${esc(m.who)}${m.reason ? ` · ${esc(m.reason)}` : ''}${m.note ? ` · ${esc(m.note)}` : ''}</span>
  </a>`;
}

function reasonFields(options: string[]): string {
  return `<label>Reason <select name="reason">${options.map((option) => `<option>${esc(option)}</option>`).join('')}</select></label>
    <label>Or type a reason <input name="reason_note" maxlength="200" placeholder="This replaces the choice above"></label>
    <label>Note <input name="note" maxlength="500" placeholder="Optional"></label>`;
}

function qtyField(): string {
  return `<label>Quantity <input name="qty" inputmode="numeric" required></label>`;
}

export { homeView };

export async function partsView(q: string, offset: number): Promise<string> {
  const data = await api.products({ q, limit: 48, offset }) as { products: Product[]; total: number };
  const rows = data.products.map((p, index) => `<tr>
    <td><input type="checkbox" aria-label="Select"></td>
    <td>${offset + index + 1}</td>
    <td><a class="id-main" href="#/parts/${p.id}">${esc(p.sku)}</a><div class="id-sub">${esc(p.barcode)}</div></td>
    <td>${esc(p.name)}</td>
    <td><span class="pill ${p.active ? 'good' : 'muted'}">${p.active ? 'Active' : 'Inactive'}</span></td>
    <td>${esc(p.category || '—')}</td>
    <td>${fmtQty(p.on_hand)}</td>
    <td><a class="act" href="#/parts/${p.id}">View</a>${allowed('catalog', 'edit') ? `<a class="act" href="#/parts/${p.id}/edit">Edit</a>` : ''}</td>
  </tr>`).join('');
  const add = allowed('catalog', 'edit') ? '<a class="btn primary" href="#/parts/new">New</a>' : '';
  return `${pageHead('Parts')}
    <div class="search-row"><form class="search-combo" data-form="part-search"><input name="q" value="${esc(q)}" placeholder="SKU / name / barcode"><button class="btn primary" type="submit">Search</button></form><a class="btn" href="#/parts">Reset</a></div>
    <div class="toolbar"><span style="flex:1"></span>${add}<a class="btn" href="#/import">Bulk import</a><a class="btn" href="/api/products.csv">Bulk export</a></div>
    <div class="table-wrap"><table class="grid"><thead><tr><th></th><th>#</th><th>SKU</th><th>Name</th><th>Status</th><th>Category</th><th>On hand</th><th>Actions</th></tr></thead><tbody>${rows || '<tr><td colspan="8">No parts yet.</td></tr>'}</tbody></table></div>
    ${pager('/parts', data.total, offset, 48, q)}`;
}

export async function productFormView(id: number | null, presetSku: string): Promise<string> {
  if (!allowed('catalog', 'edit')) return `${pageHead('Part')}<p>You can look up parts, but you cannot change them.</p>`;
  const existing = id ? ((await api.product(id)) as { product: Product }).product : null;
  const categories = ((await api.categories()) as { categories: string[] }).categories;
  const p = existing;
  return `${pageHead(p ? `Edit ${p.sku}` : 'New part')}
    <form class="stack" data-form="product">
      ${p ? `<input type="hidden" name="id" value="${p.id}">` : ''}
      <div class="step"><span class="step-no">1</span><div><strong>Basics</strong><small>How the part is known in the shop</small></div></div>
      <div class="form-grid">
        <label class="upload-tile">Photo <input name="photo" type="file" accept="image/*"></label>
        <label>Part number<span class="req">*</span> <input name="sku" required value="${esc(p?.sku || presetSku)}" autocapitalize="characters" autocomplete="off"></label>
        <label>Name<span class="req">*</span> <input name="name" required value="${esc(p?.name || '')}"></label>
        <label>Category <input name="category" list="categories" value="${esc(p?.category || '')}"></label>
        <datalist id="categories">${categories.map((name) => `<option value="${esc(name)}"></option>`).join('')}</datalist>
        <label>Barcode <input name="barcode" value="${esc(p?.barcode || '')}" placeholder="Blank uses the part number" autocapitalize="characters" autocomplete="off"></label>
        <label>Description <textarea name="description" rows="3">${esc(p?.description || '')}</textarea></label>
      </div>
      <img id="photo-preview" class="photo" alt="" ${p?.photo_url ? `src="${esc(p.photo_url)}"` : 'hidden'}>
      <div class="step"><span class="step-no">2</span><div><strong>Stock watch</strong><small>Reorder when on-hand falls to this point</small></div></div>
      <div class="form-grid">
        <label>Unit <input name="unit" value="${esc(p?.unit || 'ea')}"></label>
        ${allowed('reorder', 'edit') ? `<label>Reorder point <input name="reorder_point" inputmode="numeric" value="${p?.reorder_point ?? ''}"></label>
        <label>Reorder quantity <input name="reorder_qty" inputmode="numeric" value="${p?.reorder_qty ?? ''}"></label>` : ''}
      </div>
      ${p ? `<label class="check"><input type="checkbox" name="active" ${p.active ? 'checked' : ''}> Active</label>` : ''}
      ${p?.photo_url ? `<button class="btn ghost" type="button" data-action="remove-photo" data-id="${p.id}">Remove photo</button>` : ''}
      <div class="form-bar"><a class="btn" href="#/parts">Cancel</a><button class="btn primary" type="submit">Save</button></div>
    </form>`;
}

export async function productView(id: number): Promise<string> {
  const { product } = await api.product(id) as { product: Product };
  const locations = allowed('locations', 'view')
    ? ((await api.locations()) as { locations: Loc[] }).locations
    : [];
  const bins = locations.filter((loc) => loc.kind === 'bin' && loc.active);
  const stock = product.stock || [];
  const low = product.reorder_point != null && product.on_hand <= product.reorder_point;
  const stockHtml = stock.length
    ? stock.map((line) => `<a class="stock-line" href="#/locations/${line.location_id}"><span><strong>${esc(line.code_path)}</strong><small>${esc(line.name_path)}</small></span><span class="qty">${fmtQty(line.qty)}</span></a>`).join('')
    : '<p class="muted">None on hand.</p>';
  const binOptions = (selected?: number) => bins.map((bin) => `<option value="${bin.id}" ${bin.id === selected ? 'selected' : ''}>${esc(bin.code_path)}${bin.name ? ` · ${esc(bin.name)}` : ''}</option>`).join('');
  const fromOptions = stock.map((line) => `<option value="${line.location_id}">${esc(line.code_path)} · ${fmtQty(line.qty)}</option>`).join('');
  const moveTarget = bins.find((bin) => bin.id !== stock[0]?.location_id)?.id;
  const adjustPanel = bins.length
    ? `<form class="stack" data-form="adjust">
        <input type="hidden" name="product_id" value="${product.id}">
        <label>Bin <select name="location_id">${binOptions(stock[0]?.location_id)}</select></label>
        <div class="choices">
          <label class="choice"><input type="radio" name="direction" value="in" checked> Add</label>
          <label class="choice"><input type="radio" name="direction" value="out"> Remove</label>
        </div>
        ${qtyField()}
        ${reasonFields(['Count correction', 'Received', 'Damaged', 'Found', 'Used in the shop'])}
        <button class="btn primary" type="submit">Save adjustment</button>
      </form>`
    : `<p>Add a bin before changing stock. <a href="#/locations/new">New bin</a></p>`;
  const movePanel = stock.length && bins.length > 1
    ? `<form class="stack" data-form="move">
        <input type="hidden" name="product_id" value="${product.id}">
        <label>From <select name="from_location_id">${fromOptions}</select></label>
        <label>To <select name="to_location_id">${binOptions(moveTarget)}</select></label>
        ${qtyField()}
        ${reasonFields(['Putaway', 'Restock a bin', 'Picking face', 'Sent to packing'])}
        <button class="btn primary" type="submit">Save move</button>
      </form>`
    : `<p class="muted">${bins.length < 2 ? 'Add another bin before you can move stock.' : 'Nothing on hand to move.'}</p>`;
  return `<p class="back"><a href="#/parts">Parts</a></p>
    <div class="page-head">
      <div>
        <p class="eyebrow">${esc(product.category || 'Uncategorized')}</p>
        <h1>${esc(product.name)}</h1>
        <p class="sku big">${esc(product.sku)}</p>
      </div>
      <div class="qty-hero ${low ? 'warn' : ''}"><span>${fmtQty(product.on_hand)}</span><small>on hand${low ? ' · low' : ''}</small></div>
    </div>
    <div class="split">
      <section class="block">
        ${product.photo_url ? `<img class="photo" alt="" src="${esc(product.photo_url)}">` : ''}
        ${product.description ? `<p>${esc(product.description)}</p>` : ''}
        <p class="meta">Barcode ${esc(product.barcode)} · ${esc(product.unit)}${product.reorder_point != null ? ` · reorder at ${fmtQty(product.reorder_point)}` : ''}</p>
        ${allowed('labels', 'view') ? `<img class="barcode-preview" alt="Barcode" src="/api/barcode.png?kind=code128&text=${encodeURIComponent(product.barcode)}">` : ''}
        <div class="row-actions">
          ${allowed('catalog', 'edit') ? `<a class="btn" href="#/parts/${product.id}/edit">Edit</a>` : ''}
          ${allowed('labels', 'edit') ? `<form data-native="1" target="_blank" method="get" action="/labels/product/${product.id}">
            <label>Copies <input name="copies" type="number" min="1" max="50" value="1"></label>
            <button class="btn" type="submit">Print label</button>
          </form>` : ''}
        </div>
      </section>
      <section class="block">
        <h2>Stock by bin</h2>
        ${stockHtml}
        <div class="row-actions">
          ${allowed('adjust', 'edit') ? '<button class="btn primary" type="button" data-action="toggle-panel" data-panel="panel-adjust">Adjust</button>' : ''}
          ${allowed('move', 'edit') ? '<button class="btn" type="button" data-action="toggle-panel" data-panel="panel-move">Move</button>' : ''}
        </div>
        ${allowed('adjust', 'edit') ? `<div id="panel-adjust" class="panel" hidden><h3>Adjust stock</h3>${adjustPanel}</div>` : ''}
        ${allowed('move', 'edit') ? `<div id="panel-move" class="panel" hidden><h3>Move between bins</h3>${movePanel}</div>` : ''}
      </section>
    </div>`;
}

function tree(locs: Loc[], parent: number | null): string {
  const kids = locs
    .filter((loc) => loc.parent_id === parent && loc.active)
    .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
  if (!kids.length) return '';
  return kids.map((loc) => {
    if (loc.kind === 'bin') {
      return `<a class="bin-row" href="#/locations/${loc.id}">
        <span class="sku">${esc(loc.code)}</span>
        <span><strong>${esc(loc.name || loc.code)}</strong><small>${esc(loc.code_path)}</small></span>
        <span class="qty">${loc.sku_count} parts · ${fmtQty(loc.units)}</span>
      </a>`;
    }
    return `<details open class="tree"><summary><span class="kicker">${esc(loc.kind)}</span> ${esc(loc.code)} ${esc(loc.name)} <em>${fmtQty(loc.units)} on hand</em></summary>${tree(locs, loc.id) || '<p class="muted">Nothing inside yet.</p>'}</details>`;
  }).join('');
}

export async function locationsView(): Promise<string> {
  const { locations } = await api.locations() as { locations: Loc[] };
  const body = locations.some((loc) => loc.active)
    ? tree(locations, null)
    : '<div class="empty"><p>No locations yet. The first bin creates the warehouse, aisle, and shelf for you.</p></div>';
  const add = allowed('locations', 'edit') ? '<a class="btn primary" href="#/locations/new">New bin</a>' : '';
  return `${pageHead('Locations', add)}${body}`;
}

export async function binFormView(): Promise<string> {
  if (!allowed('locations', 'edit')) return `${pageHead('New bin')}<p>You can look at locations, but you cannot add bins.</p>`;
  return `${pageHead('New bin')}
    <p class="lede">Codes are short, like A, 01, and B1. The label becomes LOC-MAIN-A-01-B1. Existing aisles and shelves are reused.</p>
    <form class="stack" data-form="bin">
      <div class="grid-2">
        <label>Aisle code <input name="aisle_code" required placeholder="e.g. A" autocapitalize="characters"></label>
        <label>Aisle name <input name="aisle_name" placeholder="e.g. Hardware"></label>
        <label>Shelf code <input name="shelf_code" required placeholder="e.g. 01"></label>
        <label>Shelf name <input name="shelf_name" placeholder="e.g. Small parts"></label>
        <label>Bin code <input name="bin_code" required placeholder="e.g. B1" autocapitalize="characters"></label>
        <label>Bin name <input name="bin_name" placeholder="e.g. Guide blocks"></label>
      </div>
      <button class="btn primary" type="submit">Save bin</button>
    </form>`;
}

export async function locationView(id: number): Promise<string> {
  const data = await api.location(id) as { location: Loc; children: Loc[]; stock: StockLine[] };
  const loc = data.location;
  const stock = data.stock.length
    ? data.stock.map((line) => `<a class="stock-line" href="#/parts/${line.product_id}"><span><span class="sku">${esc(line.sku)}</span> ${esc(line.name)}</span><span class="meta">${esc(line.code_path)}</span><span class="qty">${fmtQty(line.qty)}</span></a>`).join('')
    : '<p class="muted">Nothing stored here.</p>';
  const quick = loc.kind === 'bin'
    ? `<form class="stack" data-form="bin-adjust">
        <input type="hidden" name="location_id" value="${loc.id}">
        <label>Part number <input name="sku" required data-scan="1" placeholder="Scan or type" autocapitalize="characters" autocomplete="off"></label>
        <div class="choices">
          <label class="choice"><input type="radio" name="direction" value="in" checked> Add</label>
          <label class="choice"><input type="radio" name="direction" value="out"> Remove</label>
        </div>
        ${qtyField()}
        ${reasonFields(['Count correction', 'Received', 'Putaway', 'Damaged'])}
        <button class="btn primary" type="submit">Save adjustment</button>
      </form>`
    : '';
  const print = loc.kind === 'bin'
    ? `<a class="btn" target="_blank" href="/labels/location/${loc.id}">Print bin label</a>`
    : `<a class="btn" target="_blank" href="/labels/locations/${loc.id}/bins">Print bin labels</a>`;
  return `<p class="back"><a href="#/locations">Locations</a></p>
    ${pageHead(loc.code_path)}
    <p class="lede">${esc(loc.name_path)}</p>
    <p class="meta">Barcode ${esc(loc.barcode)} · ${fmtQty(loc.units)} on hand</p>
    ${allowed('labels', 'view') ? `<img class="barcode-preview" alt="Location barcode" src="/api/barcode.png?kind=code128&text=${encodeURIComponent(loc.barcode)}">` : ''}
    <div class="row-actions">${allowed('labels', 'edit') ? print : ''}${allowed('locations', 'edit') ? '<a class="btn" href="#/locations/new">New bin</a>' : ''}</div>
    <section class="block"><h2>${loc.kind === 'bin' ? 'Contents' : 'Stock inside'}</h2>${stock}</section>
    ${quick && allowed('adjust', 'edit') ? `<section class="block"><h2>Change stock in this bin</h2>${quick}</section>` : ''}
    ${allowed('locations', 'edit') ? `<form class="stack" data-form="location-edit">
      <input type="hidden" name="id" value="${loc.id}">
      <h2>Label details</h2>
      <label>Name <input name="name" value="${esc(loc.name)}"></label>
      <label>Barcode <input name="barcode" value="${esc(loc.barcode)}" autocapitalize="characters"></label>
      <p class="hint">The barcode stays on printed labels even if you rename the bin. Old labels keep scanning.</p>
      <label class="check"><input type="checkbox" name="active" ${loc.active ? 'checked' : ''}> Active</label>
      <div class="row-actions">
        <button class="btn primary" type="submit">Save location</button>
        <button class="btn danger" type="button" data-action="delete-location" data-id="${loc.id}">Delete</button>
      </div>
    </form>` : ''}`;
}

function pager(path: string, total: number, offset: number, limit: number, q: string): string {
  if (total <= limit) return '';
  const from = offset + 1;
  const to = Math.min(total, offset + limit);
  const prev = offset > 0 ? `<a href="${hashPath(path, { q, offset: Math.max(0, offset - limit) })}">Previous</a>` : '<span></span>';
  const next = offset + limit < total ? `<a href="${hashPath(path, { q, offset: offset + limit })}">Next</a>` : '<span></span>';
  return `<div class="pager">${prev}<span>${from}–${to} of ${total}</span>${next}</div>`;
}

export async function historyView(q: string, offset: number): Promise<string> {
  if (!allowed('inventory', 'view')) return `${pageHead('History')}<p>You do not have access to stock history.</p>`;
  const data = await api.movements({ q, limit: 40, offset }) as { movements: Movement[]; total: number };
  const items = data.movements.length ? data.movements.map(movementCard).join('') : '<p class="muted">No movements match.</p>';
  return `${pageHead('History')}
    <form class="inline-form" data-form="history-search">
      <input name="q" value="${esc(q)}" placeholder="Part, person, or reason">
      <button class="btn" type="submit">Filter</button>
    </form>
    ${items}
    ${pager('/history', data.total, offset, 40, q)}`;
}

export async function lowStockView(): Promise<string> {
  if (!allowed('reorder', 'view')) return `${pageHead('Low stock')}<p>You do not have access to reorder settings.</p>`;
  const data = await api.products({ low_stock: 1, limit: 200 }) as { products: Product[] };
  const body = data.products.length
    ? `<div class="cards">${data.products.map(productCard).join('')}</div>`
    : '<div class="empty"><p>Nothing is at or below its reorder point. Set a reorder point on a part to watch it.</p></div>';
  return `${pageHead('Low stock')}<p class="lede">Parts whose on-hand quantity is at or below the reorder point.</p>${body}`;
}

export function importView(): string {
  if (!allowed('catalog', 'edit') && !allowed('reports', 'view')) {
    return `${pageHead('Import and export')}<p>You do not have access to that.</p>`;
  }
  const result = lastImport
    ? `<div class="banner ${lastImport.errors.length ? 'warn' : 'good'}">
        Added ${lastImport.created}, updated ${lastImport.updated}${lastImport.errors.length ? `, ${lastImport.errors.length} not imported` : ''}.
        ${lastImport.errors.slice(0, 8).map((error) => `<div>Line ${error.line}: ${esc(error.error)}</div>`).join('')}
      </div>`
    : '';
  const bringIn = allowed('catalog', 'edit')
    ? `<section class="block">
      <h2>Bring in a spreadsheet</h2>
      <p>Use a CSV with columns <span class="sku">sku</span> and <span class="sku">name</span>. Optional columns: description, category, barcode, unit, reorder_point, reorder_qty. A blank cell leaves the current value alone. The same part number updates the existing part.</p>
      <p><a href="/examples/products-template.csv" download>Download the template</a></p>
      <form class="stack" data-form="import">
        <label>CSV file <input name="file" type="file" accept=".csv,text/csv" required></label>
        <button class="btn primary" type="submit">Import</button>
      </form>
    </section>`
    : '';
  const download = allowed('reports', 'view')
    ? `<section class="block">
      <h2>Download the catalog</h2>
      <p>Excel-friendly CSV, including how many are on hand. On-hand is not imported back in.</p>
      <a class="btn" href="/api/products.csv">Download parts CSV</a>
    </section>`
    : '';
  return `${pageHead('Import and export')}${result}${bringIn}${download}`;
}

export function accountView(): string {
  const session = getSession();
  const user = session?.user;
  return `${pageHead('Account')}
    <section class="block">
      <p class="sku">${esc(user?.username || '')}</p>
      <p>${esc(user?.display_name || '')} · ${esc(jobTitle(user?.template, user?.is_owner))}</p>
      <p class="meta">Version ${esc(session?.version || '')}</p>
    </section>
    <form class="stack block" data-form="timezone">
      <h2>Timezone</h2>
      <label>Timezone <select name="timezone">
        <option value="America/New_York">Eastern — New York</option>
        <option value="America/Chicago">Central — Chicago</option>
        <option value="America/Denver">Mountain — Denver</option>
        <option value="America/Los_Angeles">Pacific — Los Angeles</option>
        <option value="UTC">UTC</option>
      </select></label>
      <button class="btn" type="submit">Save timezone</button>
    </form>
    <form class="stack block" data-form="password">
      <h2>Change password</h2>
      <label>Current password <input name="current_password" type="password" autocomplete="current-password" required></label>
      <label>New password <input name="new_password" type="password" autocomplete="new-password" required></label>
      <label>Confirm new password <input name="confirm" type="password" autocomplete="new-password" required></label>
      <button class="btn primary" type="submit">Update password</button>
    </form>
    <section class="block">
      <h2>Your records</h2>
      <p>Stock, photos, and sign-ins live in the <span class="sku">data</span> folder next to this app. Stop the app before you copy that folder. The README explains backup and moving the folder to a NAS.</p>
    </section>`;
}

export async function searchView(q: string): Promise<string> {
  const result = await api.resolve(q);
  if (result.match === 'product') {
    location.hash = `#/parts/${result.product.id}`;
    return '<p class="muted">Opening that part…</p>';
  }
  if (result.match === 'location') {
    location.hash = `#/locations/${result.location.id}`;
    return '<p class="muted">Opening that bin…</p>';
  }
  const products = (result.products || []).map(productCard).join('');
  const locations = (result.locations || []).map((loc) => `<a class="mini" href="#/locations/${loc.id}"><span class="sku">${esc(loc.kind)}</span><span>${esc(loc.code_path)}</span><span class="meta">${esc(loc.name || loc.barcode)}</span></a>`).join('');
  const empty = !products && !locations;
  return `${pageHead(`Search “${q}”`)}
    ${empty ? `<div class="empty"><p>No part or bin uses that code.</p><a class="btn primary" href="${hashPath('/parts/new', { sku: q })}">Create part ${esc(q)}</a></div>` : ''}
    ${products ? `<section class="block"><h2>Parts</h2><div class="cards">${products}</div></section>` : ''}
    ${locations ? `<section class="block"><h2>Locations</h2>${locations}</section>` : ''}
    ${!empty ? `<p><a href="${hashPath('/parts/new', { sku: q })}">Create part ${esc(q)}</a> if this is a new number.</p>` : ''}`;
}
