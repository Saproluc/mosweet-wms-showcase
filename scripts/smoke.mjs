const base = process.env.BASE_URL || 'http://localhost:8080';
const username = process.env.ADMIN_USERNAME || 'admin';
const password = process.env.ADMIN_PASSWORD || 'Showcase1!';

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

const auth = { cookie: '', csrf: '' };

async function json(path, opts = {}) {
  const headers = new Headers(opts.headers);
  if (opts.body && !(opts.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const method = (opts.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && auth.csrf) headers.set('X-CSRF-Token', auth.csrf);
  if (auth.cookie) headers.set('Cookie', auth.cookie);
  const res = await fetch(`${base}${path}`, { ...opts, headers });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  const nextCookie = cookieFrom(res);
  if (nextCookie) auth.cookie = nextCookie;
  if (data && typeof data.csrf_token === 'string') auth.csrf = data.csrf_token;
  return { res, data };
}

function cookieFrom(res) {
  const raw = res.headers.getSetCookie?.() || [];
  const line = raw.find((item) => item.startsWith('sid=')) || '';
  return line.split(';')[0];
}

const health = await json('/api/health');
assert(health.res.ok && health.data.ok, 'health failed');

const bad = await json('/api/login', { method: 'POST', body: JSON.stringify({ username, password: 'not-the-password' }) });
assert(bad.res.status === 401, 'bad password should be rejected');

let login = await json('/api/login', { method: 'POST', body: JSON.stringify({ username, password }) });
if (!login.res.ok) {
  auth.cookie = '';
  auth.csrf = '';
  login = await json('/api/login', { method: 'POST', body: JSON.stringify({ username, password: 'Warehouse1!' }) });
}
assert(login.res.ok, `login failed: ${JSON.stringify(login.data)}`);
assert(auth.cookie.startsWith('sid='), 'missing session cookie');
assert(typeof login.data.csrf_token === 'string' && login.data.csrf_token.length > 20, 'missing csrf token');

if (login.data.user.must_change_password) {
  const blocked = await json('/api/products', {
    method: 'POST',
    body: JSON.stringify({ sku: 'NOPE-1', name: 'Nope' }),
  });
  assert(blocked.res.status === 403, 'stock changes should wait until the password is changed');
  const changed = await json('/api/me/password', {
    method: 'POST',
    body: JSON.stringify({ current_password: password, new_password: 'Warehouse1!' }),
  });
  assert(changed.res.ok && changed.data.user.must_change_password === false, `password change failed ${JSON.stringify(changed.data)}`);
}

const staleCsrf = auth.csrf;
auth.csrf = 'not-the-token';
const badCsrf = await json('/api/products', {
  method: 'POST',
  body: JSON.stringify({ sku: 'NOPE-2', name: 'Nope' }),
});
assert(badCsrf.res.status === 403, 'a bad csrf token should be refused');
auth.csrf = staleCsrf;

const me = await json('/api/me');
assert(me.data.user.username === username, 'me mismatch');

const sku = `SMOKE-${Date.now().toString(36).toUpperCase()}`;
const created = await json('/api/products', {
  method: 'POST',
  body: JSON.stringify({
    sku,
    name: 'Smoke guide block',
    description: 'Created by the smoke test',
    category: 'Guide blocks',
    reorder_point: 4,
    reorder_qty: 8,
  }),
});
assert(created.res.status === 201, `create product failed ${JSON.stringify(created.data)}`);
const productId = created.data.product.id;

const dup = await json('/api/products', {
  method: 'POST',
  body: JSON.stringify({ sku, name: 'Again' }),
});
assert(dup.res.status === 409, 'duplicate sku should conflict');

const binA = await json('/api/locations/bins', {
  method: 'POST',
  body: JSON.stringify({
    aisle_code: 'Z', aisle_name: 'Smoke aisle',
    shelf_code: '9', shelf_name: 'Smoke shelf',
    bin_code: 'T1', bin_name: 'Smoke bin',
  }),
});
assert(binA.res.status === 201, `bin create failed ${JSON.stringify(binA.data)}`);
const binB = await json('/api/locations/bins', {
  method: 'POST',
  body: JSON.stringify({
    aisle_code: 'Z', shelf_code: '9', bin_code: 'T2', bin_name: 'Smoke bin 2',
  }),
});
assert(binB.res.status === 201, 'second bin failed');

const adjust = await json('/api/inventory/adjust', {
  method: 'POST',
  body: JSON.stringify({
    product_id: productId,
    location_id: binA.data.location.id,
    direction: 'in',
    qty: 7,
    reason: 'Smoke test',
  }),
});
assert(adjust.res.ok && adjust.data.bin_qty === 7, `adjust failed ${JSON.stringify(adjust.data)}`);

const tooMany = await json('/api/inventory/adjust', {
  method: 'POST',
  body: JSON.stringify({
    product_id: productId,
    location_id: binA.data.location.id,
    direction: 'out',
    qty: 100,
    reason: 'Too many',
  }),
});
assert(tooMany.res.status === 400, 'negative stock should be refused');

const move = await json('/api/inventory/move', {
  method: 'POST',
  body: JSON.stringify({
    product_id: productId,
    from_location_id: binA.data.location.id,
    to_location_id: binB.data.location.id,
    qty: 3,
    reason: 'Smoke move',
  }),
});
assert(move.res.ok && move.data.from_qty === 4 && move.data.to_qty === 3, `move failed ${JSON.stringify(move.data)}`);

const detail = await json(`/api/products/${productId}`, {});
assert(detail.data.product.on_hand === 7, 'on hand should stay 7');
const paths = detail.data.product.stock.map((line) => `${line.code_path}:${line.qty}`).sort();
assert(paths.some((line) => line.endsWith(':4')) && paths.some((line) => line.endsWith(':3')), `stock lines ${paths}`);

const history = await json(`/api/movements?q=${encodeURIComponent(sku)}`, {});
assert(history.data.movements.length >= 2, 'history missing');
assert(history.data.movements.some((row) => row.reason === 'Smoke test'), 'adjustment missing from history');
assert(history.data.movements.some((row) => row.movement_type === 'move'), 'move missing from history');

const resolved = await json(`/api/resolve?code=${encodeURIComponent(sku)}`, {});
assert(resolved.data.match === 'product', 'resolve product failed');
const resolvedBin = await json(`/api/resolve?code=${encodeURIComponent(binA.data.location.barcode)}`, {});
assert(resolvedBin.data.match === 'location', 'resolve bin failed');
assert(resolvedBin.data.stock.some((line) => line.sku === sku && line.qty === 4), 'bin contents wrong');

const barcode = await fetch(`${base}/api/barcode.png?kind=code128&text=${encodeURIComponent(sku)}`, { headers: { Cookie: auth.cookie } });
const bytes = new Uint8Array(await barcode.arrayBuffer());
assert(barcode.ok && bytes[0] === 0x89 && bytes[1] === 0x50, 'barcode png missing');

const tricky = await json('/api/products', {
  method: 'POST',
  body: JSON.stringify({ sku: `${sku}-EQ`, name: '=1+1' }),
});
assert(tricky.res.status === 201, 'formula-like name should still save as text');
const csv = await fetch(`${base}/api/products.csv`, { headers: { Cookie: auth.cookie } });
const csvText = await csv.text();
assert(csv.ok && csvText.includes(sku), 'csv export missing sku');
assert(csvText.includes("'=1+1"), 'csv export should neutralize spreadsheet formulas');

const importSku = `${sku}-CSV`;
const file = new Blob([
  'sku,name,description,category,barcode,unit,reorder_point,reorder_qty\n',
  `${importSku},"Smoke, csv","A ""quoted"" note",Hardware,,ea,5,10\n`,
], { type: 'text/csv' });
const body = new FormData();
body.append('file', file, 'parts.csv');
const imported = await json('/api/products/import', { method: 'POST', body });
assert(imported.res.ok && imported.data.created === 1, `import failed ${JSON.stringify(imported.data)}`);
const found = await json(`/api/products?q=${encodeURIComponent(importSku)}`, {});
assert(found.data.products[0]?.description === 'A "quoted" note', 'quoted csv description lost');

const staffName = `smoke${Date.now().toString(36)}`;
const staff = await json('/api/users', {
  method: 'POST',
  body: JSON.stringify({ username: staffName, display_name: 'Smoke Staff', password: 'staffpass1', template: 'staff' }),
});
assert(staff.res.status === 201, `staff create failed ${JSON.stringify(staff.data)}`);
assert(staff.data.user.must_change_password === true, 'new people must change the temporary password');
assert(staff.data.user.template === 'staff', 'staff template was not saved');
const adminAuth = { cookie: auth.cookie, csrf: auth.csrf };

async function signInAndChoosePassword(name, current, next) {
  const signedIn = await json('/api/login', { method: 'POST', body: JSON.stringify({ username: name, password: current }) });
  assert(signedIn.res.ok, `login failed for ${name}`);
  assert(signedIn.data.user.must_change_password === true, `${name} should be stopped until they choose a password`);
  const stillLocked = await json('/api/products');
  assert(stillLocked.res.status === 403, `${name} should not use the warehouse before choosing a password`);
  const changed = await json('/api/me/password', {
    method: 'POST',
    body: JSON.stringify({ current_password: current, new_password: next }),
  });
  assert(changed.res.ok && changed.data.user.must_change_password === false, `password change failed for ${name}`);
}

await signInAndChoosePassword(staffName, 'staffpass1', 'Staffpass1!');
const staffProducts = await json('/api/products');
assert(staffProducts.res.ok, 'warehouse staff should be able to look up parts');
const staffCreate = await json('/api/products', { method: 'POST', body: JSON.stringify({ sku: `NO-${staffName}`, name: 'Nope' }) });
assert(staffCreate.res.status === 403, 'warehouse staff should not add parts');
const staffTeam = await json('/api/team');
assert(staffTeam.res.status === 403, 'warehouse staff should not open the admin list');
const staffAudit = await json('/api/audit');
assert(staffAudit.res.status === 403, 'warehouse staff should not read the activity log');
const staffImport = await json('/api/products/import', { method: 'POST', body: new FormData() });
assert(staffImport.res.status === 403, 'warehouse staff should not import a spreadsheet');
const staffBackups = await json('/api/backups');
assert(staffBackups.res.status === 403, 'warehouse staff should not see backup notes');

auth.cookie = adminAuth.cookie;
auth.csrf = adminAuth.csrf;
const roName = `read${Date.now().toString(36)}`;
const readonly = await json('/api/users', {
  method: 'POST',
  body: JSON.stringify({ username: roName, display_name: 'Smoke Reader', password: 'readerpass1', template: 'readonly' }),
});
assert(readonly.res.status === 201, `reader create failed ${JSON.stringify(readonly.data)}`);
await signInAndChoosePassword(roName, 'readerpass1', 'Readerpass1!');
const readerList = await json('/api/products');
assert(readerList.res.ok, 'a read-only person should see parts');
const readerAdjust = await json('/api/inventory/adjust', {
  method: 'POST',
  body: JSON.stringify({ product_id: productId, location_id: binA.data.location.id, direction: 'in', qty: 1 }),
});
assert(readerAdjust.res.status === 403, 'a read-only person should not adjust stock');
const readerCsv = await json('/api/products.csv');
assert(readerCsv.res.ok, 'a read-only person with reports access should download the spreadsheet');

auth.cookie = adminAuth.cookie;
auth.csrf = adminAuth.csrf;
const leadName = `lead${Date.now().toString(36)}`;
const leadPerms = {
  catalog: 'view', locations: 'none', inventory: 'none', adjust: 'none', move: 'none',
  receiving: 'none', shipping: 'none', reports: 'none', reorder: 'none', labels: 'none',
  backups: 'none', settings: 'none', users: 'edit',
};
const lead = await json('/api/users', {
  method: 'POST',
  body: JSON.stringify({
    username: leadName,
    display_name: 'Smoke Lead',
    password: 'leadpass1',
    template: 'custom',
    permissions: leadPerms,
  }),
});
assert(lead.res.status === 201, `lead create failed ${JSON.stringify(lead.data)}`);
await signInAndChoosePassword(leadName, 'leadpass1', 'Leadpass1!');
const overGrant = await json('/api/users', {
  method: 'POST',
  body: JSON.stringify({
    username: `kid${Date.now().toString(36)}`,
    display_name: 'Too much',
    password: 'kidpass12',
    template: 'staff',
  }),
});
assert(overGrant.res.status === 403, 'a manager should not grant access they do not have');
const childName = `kid${Date.now().toString(36)}`;
const child = await json('/api/users', {
  method: 'POST',
  body: JSON.stringify({
    username: childName,
    display_name: 'Smoke Child',
    password: 'kidpass12',
    template: 'custom',
    permissions: { ...leadPerms, users: 'none' },
  }),
});
assert(child.res.status === 201, `child create failed ${JSON.stringify(child.data)}`);
assert(child.data.user.manager_id === lead.data.user.id, 'a new person should record who created them');
const leadTeam = await json('/api/team');
assert(leadTeam.res.ok && leadTeam.data.users.some((user) => user.id === child.data.user.id), 'a manager should see their own team');
assert(!leadTeam.data.users.some((user) => user.username === 'admin'), 'a manager should not see people outside their team');
const leadTouchOwner = await json('/api/users/1', { method: 'PATCH', body: JSON.stringify({ display_name: 'Nope' }) });
assert(leadTouchOwner.res.status === 403 || leadTouchOwner.res.status === 400, 'a manager should not change someone outside their team');

auth.cookie = adminAuth.cookie;
auth.csrf = adminAuth.csrf;
const backups = await json('/api/backups');
assert(backups.res.ok, 'the owner should be allowed to read the backup note');
const audit = await json('/api/audit');
assert(audit.res.ok && audit.data.events.some((event) => event.action === 'user_create'), 'activity should record who added a person');
const deactivated = await json(`/api/users/${staff.data.user.id}`, {
  method: 'PATCH',
  body: JSON.stringify({ active: false }),
});
assert(deactivated.res.ok && deactivated.data.user.active === false, 'could not deactivate staff');
const reactivated = await json(`/api/users/${staff.data.user.id}`, {
  method: 'PATCH',
  body: JSON.stringify({ active: true }),
});
assert(reactivated.res.ok && reactivated.data.user.active === true, 'could not turn staff back on');

const receipt = await json('/api/inbound', {
  method: 'POST',
  body: JSON.stringify({ customer_ref: `PO-${sku}`, tracking_no: 'TRUCK-1', submit: true, lines: [{ sku, cartons: 1, qty_per_carton: 2 }] }),
});
assert(receipt.res.status === 201, `inbound create failed ${JSON.stringify(receipt.data)}`);
const got = await json(`/api/inbound/${receipt.data.asn.id}/receive`, {
  method: 'POST',
  body: JSON.stringify({ sku, qty: 2, location_id: binA.data.location.id }),
});
assert(got.res.ok, `receive failed ${JSON.stringify(got.data)}`);
const sale = await json('/api/orders', {
  method: 'POST',
  body: JSON.stringify({
    customer_ref: `WEB-${sku}`, submit: true, ship_name: 'Jordan Hale', ship_city: 'Example City', ship_state: 'EX', ship_postal: '00000', ship_street: '100 Demo Lane',
    lines: [{ sku, qty: 1 }],
  }),
});
assert(sale.res.status === 201, `order create failed ${JSON.stringify(sale.data)}`);
const picked = await json(`/api/orders/${sale.data.order.id}/scan`, { method: 'POST', body: JSON.stringify({ code: sku, mode: 'pick' }) });
assert(picked.res.ok, `pick failed ${JSON.stringify(picked.data)}`);
const shipped = await json(`/api/orders/${sale.data.order.id}/ship`, { method: 'POST', body: JSON.stringify({ tracking_no: `DEMO${sku}`, carrier: 'DEMO' }) });
assert(shipped.res.ok, `ship failed ${JSON.stringify(shipped.data)}`);
const readerAgain = await json('/api/login', { method: 'POST', body: JSON.stringify({ username: roName, password: 'Readerpass1!' }) });
assert(readerAgain.res.ok, 'reader login failed');
const noFinance = await json('/api/finance/accounts');
assert(noFinance.res.status === 403, 'a read-only person should not see accounts');
const noShip = await json('/api/orders', { method: 'POST', body: JSON.stringify({ customer_ref: 'nope', ship_name: 'No', lines: [{ sku, qty: 1 }] }) });
assert(noShip.res.status === 403, 'a read-only person should not create an order');
auth.cookie = adminAuth.cookie;
auth.csrf = adminAuth.csrf;

await json(`/api/products/${productId}`, { method: 'PATCH', body: JSON.stringify({ active: false }) });
await json(`/api/products/${found.data.products[0].id}`, { method: 'PATCH', body: JSON.stringify({ active: false }) });
await json(`/api/products/${tricky.data.product.id}`, { method: 'PATCH', body: JSON.stringify({ active: false }) });

console.log('Smoke test passed.');
