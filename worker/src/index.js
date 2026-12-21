const STATUSES = new Set(['pending', 'confirmed', 'paid', 'delivered', 'cancelled']);
const STATUS_LABELS = { pending: 'Pendiente', confirmed: 'Confirmado', paid: 'Pagado', delivered: 'Entregado', cancelled: 'Cancelado' };
const SALE_STATUSES = new Set(['in_progress', 'pending_shipping', 'delivered', 'cancelled']);
// SQL total of the `sales` row in scope: its shipping plus its lines.
const SALE_TOTAL = 'shipping_cents + COALESCE((SELECT SUM(quantity * unit_cents) FROM sale_items WHERE sale_id = sales.id), 0)';
const SALE_STATUS_LABELS ={ in_progress: 'En curso', pending_shipping: 'Pendiente de envío', delivered: 'Entregado', cancelled: 'Cancelado' };
const EXPENSE_TYPE_LABELS = { tool: 'Herramienta', consumable: 'Consumible', material: 'Material', shipping: 'Envío', loan: 'Préstamo' };
const MAX_ADVANCES = 24;
// Solo existe en las ventas, nunca en la web. Los códigos del catálogo no cambian: las ventas los referencian.
const PROVISIONAL_PRODUCT = { PROD_99: { name: 'Personalizado (provisional)', price: 0, priceLabel: '', extras: {} } };
const MAX_LINES = 30;
const MAX_CENTS = 10000000;
// Web orders stay at 99 units per line; real sales can be large batches (keyrings).
const MAX_SALE_QUANTITY = 9999;
const ADMIN_ERRORS = {
    invalid_contact: 'Pon un teléfono o un usuario de Instagram. El teléfono: un móvil español de 9 cifras o un número con su prefijo internacional (+…). Instagram: solo el nombre de usuario, sin la dirección.',
    invalid_advances: 'Revisa los plazos: cada uno necesita un mes y un importe, y entre todos deben sumar el importe total.',
    invalid_quantity: 'La cantidad de cada artículo debe ser un número entero entre 1 y 9.999.',
    invalid_unit_price: 'El precio por unidad debe estar entre 0 y 100.000 €.',
    invalid_lines: 'La venta debe tener entre 1 y 30 artículos.',
    invalid_product: 'Hay un artículo sin producto u opción, o que ya no está en el catálogo. Quítalo y vuelve a añadirlo.',
    invalid_shipping: 'El envío debe estar entre 0 y 100.000 €.',
    invalid_paid: 'Lo pagado debe estar entre 0 y 100.000 €.',
    invalid_notes: 'Las notas no pueden pasar de 1.000 caracteres.',
    invalid_deadline: 'La fecha límite no es válida.',
    invalid_figure: 'Los números de caja deben ser enteros entre 1 y 99.999. Si están bien, recarga la página: la venta puede haber cambiado.',
    invalid_merge: 'Selecciona entre 2 y 30 ventas para fusionar.',
    invalid_discount_target: 'Elige un producto de la lista. Si has cambiado el catálogo hace poco, recarga la página.',
    invalid_discount_price: 'Pon el precio rebajado de cada opción, menor que su precio normal. Los extras son opcionales y, si los rellenas, también deben ser menores.',
    invalid_discount_dates: 'Revisa las fechas: el descuento no puede empezar antes de hoy ni acabar antes de empezar.',
    invalid_gallery_product: 'Elige un producto con fotos. Si acabas de cambiar sus fotos en Pages CMS, recarga la página.',
    invalid_gallery_label: 'Ponle un nombre al grupo, de hasta 60 caracteres.',
    invalid_gallery_images: 'Marca al menos una foto del producto. Si acabas de cambiar sus fotos en Pages CMS, recarga la página.',
    invalid_gallery_option: 'Esa opción de compra ya no está en el producto. Recarga la página.',
    invalid_notice_message: 'Escribe el texto del aviso, de hasta 500 caracteres.',
    invalid_notice_dates: 'Revisa las fechas: el aviso no puede empezar antes de hoy ni acabar antes de empezar.'
};
const encoder = new TextEncoder();

function json(data, status = 200, headers = {}) {
    return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers } });
}

function cors(request, env) {
    const origin = request.headers.get('Origin');
    if (!origin) return request.method === 'GET' ? {} : null;
    const sameWorkerOrigin = origin === env.ALLOWED_WORKER_ORIGIN && origin === new URL(request.url).origin;
    if (origin !== env.ALLOWED_ORIGIN && !sameWorkerOrigin) return null;
    return { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS', 'access-control-allow-headers': 'content-type, cf-access-jwt-assertion', 'access-control-max-age': '86400', vary: 'Origin' };
}

async function sha256(value) {
    const hash = await crypto.subtle.digest('SHA-256', encoder.encode(value));
    return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function base64url(value) {
    return btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function accessEmail(request, env) {
    const token = request.headers.get('Cf-Access-Jwt-Assertion');
    if (!token || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || !env.ADMIN_EMAILS) return null;
    try {
        const [head, body, signature] = token.split('.');
        const decode = value => JSON.parse(atob(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=')));
        const header = decode(head);
        const claims = decode(body);
        const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
        const now = Date.now() / 1000;
        if (header.alg !== 'RS256' || !audiences.includes(env.ACCESS_AUD) || claims.iss !== `https://${env.ACCESS_TEAM_DOMAIN}` || !Number.isFinite(claims.exp) || claims.exp <= now || (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now)) || (claims.iat !== undefined && (!Number.isFinite(claims.iat) || claims.iat > now)) || typeof claims.email !== 'string' || !env.ADMIN_EMAILS.split(',').map(email => email.trim().toLowerCase()).includes(claims.email.toLowerCase())) return null;
        const keysResponse = await fetch(`https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`);
        if (!keysResponse.ok) return null;
        const keys = await keysResponse.json();
        const jwk = keys.keys?.find(key => key.kid === header.kid && key.kty === 'RSA' && key.use === 'sig' && key.alg === 'RS256');
        if (!jwk) return null;
        const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
        const signatureBytes = Uint8Array.from(atob(signature.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
        return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signatureBytes, encoder.encode(`${head}.${body}`)) ? claims.email : null;
    } catch {
        return null;
    }
}

// Web orders use CATALOG_URL (available products only); sales use SALES_CATALOG_URL, which also lists the unavailable ones.
async function loadCatalog(env, url = env.CATALOG_URL) {
    const response = await fetch(url, { cf: { cacheTtl: 300 } });
    if (!response.ok) throw new Error('catalog_unavailable');
    return response.json();
}

const madridToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });

// The product a discount row belongs to: «PROD_01» for «PROD_01/1-persona» or «PROD_01/1-persona:vehiculo-grande».
const DISCOUNT_PRODUCT = "CASE WHEN instr(target, '/') > 0 THEN substr(target, 1, instr(target, '/') - 1) WHEN instr(target, ':') > 0 THEN substr(target, 1, instr(target, ':') - 1) ELSE target END";

// What a discount can lower: products and options with a price, and their extras with a price. «A consultar» has none.
// label is the variant without the product name («1 persona», «1 persona (extra: vehículo grande)»; '' for a product without options).
export function discountTargets(catalog) {
    const targets = [];
    for (const [key, entry] of Object.entries(catalog)) {
        if (entry.unavailable) continue;
        const [product, option] = key.split('/');
        // shortcut: the option label is cut from the entry name («Producto – Opción») at its last « – », as the sales form does; add the label to catalog.json if a label ever contains one.
        const cut = option ? entry.name.lastIndexOf(' – ') : -1, productName = cut < 0 ? entry.name : entry.name.slice(0, cut), label = cut < 0 ? '' : entry.name.slice(cut + 3);
        if (Number(entry.price) > 0) targets.push({ key, product, productName, label, extra: false, name: entry.name, cents: Math.round(entry.price * 100) });
        for (const [id, extra] of Object.entries(entry.extras || {})) {
            const extraText = `extra: ${extra.label.charAt(0).toLowerCase() + extra.label.slice(1)}`;
            if (Number(extra.price) > 0) targets.push({ key: `${key}:${id}`, product, productName, label: label ? `${label} (${extraText})` : extraText.charAt(0).toUpperCase() + extraText.slice(1), extra: true, name: `${entry.name} (${extraText})`, cents: Math.round(extra.price * 100) });
        }
    }
    return targets;
}

// A copy of the catalog with the discounted prices. A discount never raises a price, even if the catalog has gone below it since.
export function applyDiscounts(catalog, discounts) {
    const result = structuredClone(catalog);
    for (const { target, price_cents } of discounts) {
        const [key, extraId] = target.split(':');
        const entry = Object.hasOwn(result, key) ? result[key] : null;
        const priced = extraId === undefined ? entry : entry && Object.hasOwn(entry.extras, extraId) ? entry.extras[extraId] : null;
        if (priced) priced.price = Math.min(Number(priced.price), price_cents / 100);
    }
    return result;
}

// Both days included, in Spain: it starts at 00:00 of the first and ends at 23:59 of the last.
async function activeDiscounts(env) {
    return (await env.DB.prepare('SELECT target, price_cents, ends_on FROM discounts WHERE starts_on <= ?1 AND ends_on >= ?1').bind(madridToday()).all()).results;
}

// Same days as the discounts. Several can be active at once; any one with close_sales closes them.
async function activeNotices(env) {
    return (await env.DB.prepare('SELECT message, close_sales FROM notices WHERE starts_on <= ?1 AND ends_on >= ?1 ORDER BY starts_on, id').bind(madridToday()).all()).results;
}

// body: { message, startsOn, endsOn, closeSales }.
export function parseNotice(body, today) {
    const message = typeof body?.message === 'string' ? body.message.trim() : '';
    if (!message || message.length > 500) throw new Error('invalid_notice_message');
    if (!validDate(body.startsOn) || !validDate(body.endsOn) || body.startsOn < today || body.startsOn > body.endsOn) throw new Error('invalid_notice_dates');
    return { message, startsOn: body.startsOn, endsOn: body.endsOn, closeSales: body.closeSales === true ? 1 : 0 };
}

// A product is discounted as a whole: every option needs its price, extras are optional (left out, they keep their normal price).
// body: { product, startsOn, endsOn, prices: { target: cents } }.
export function parseDiscount(body, catalog, today) {
    const targets = discountTargets(catalog).filter(item => item.product === body?.product), prices = body?.prices;
    if (!targets.length) throw new Error('invalid_discount_target');
    if (!prices || typeof prices !== 'object' || Array.isArray(prices) || Object.keys(prices).some(key => !targets.some(item => item.key === key))) throw new Error('invalid_discount_target');
    const items = targets.filter(item => !item.extra || Object.hasOwn(prices, item.key));
    if (items.some(item => !Object.hasOwn(prices, item.key) || !validCents(prices[item.key]) || prices[item.key] >= item.cents)) throw new Error('invalid_discount_price');
    if (!validDate(body.startsOn) || !validDate(body.endsOn) || body.startsOn < today || body.startsOn > body.endsOn) throw new Error('invalid_discount_dates');
    return { product: body.product, startsOn: body.startsOn, endsOn: body.endsOn, items: items.map(item => ({ target: item.key, name: item.name, priceCents: prices[item.key], regularCents: item.cents })) };
}

// The photos of each product, in the order of its page: { PROD_XX: { name, images: [...] } }. It sits next to catalog.json, so the local Worker reads the local site.
function loadGallery(env) {
    return loadCatalog(env, new URL('/gallery.json', env.CATALOG_URL).href);
}

// A gallery group: a name, some photos of its product page and, optionally, the purchase option it shows (optionId, null for none). productId comes from the body for a new group and from the saved group when editing.
export function parseGalleryGroup(body, gallery, productId = body?.productId) {
    const product = typeof productId === 'string' && Object.hasOwn(gallery, productId) ? gallery[productId] : null;
    if (!product) throw new Error('invalid_gallery_product');
    if (!validText(body.label, 60) || !body.label.trim()) throw new Error('invalid_gallery_label');
    if (!Array.isArray(body.images) || body.images.length < 1 || new Set(body.images).size !== body.images.length || body.images.some(image => !product.images.includes(image))) throw new Error('invalid_gallery_images');
    const optionId = body.optionId ?? null;
    if (optionId !== null && !(product.options || []).some(option => option.id === optionId)) throw new Error('invalid_gallery_option');
    return { productId, label: body.label.trim(), images: body.images, optionId };
}

// A photo belongs to one group at most, and a name to one group per product: the error to show, or null. id is the group being edited.
async function galleryConflict(db, group, id = 0) {
    if (await db.prepare('SELECT 1 FROM gallery_groups WHERE product_id = ? AND label = ? AND id != ?').bind(group.productId, group.label, id).first()) return `Ya hay un grupo «${group.label}» en este producto.`;
    const linked = group.optionId && await db.prepare('SELECT label FROM gallery_groups WHERE product_id = ? AND option_id = ? AND id != ?').bind(group.productId, group.optionId, id).first();
    if (linked) return `Esa opción de compra ya está enlazada al grupo «${linked.label}». Quítasela antes o elige otra.`;
    const taken = (await db.prepare(`SELECT i.image, g.label FROM gallery_images i JOIN gallery_groups g ON g.id = i.group_id WHERE i.group_id != ? AND i.image IN (${group.images.map(() => '?').join(',')})`).bind(id, ...group.images).all()).results;
    return taken.length ? `Estas fotos ya están en otro grupo: ${taken.map(row => `${row.image.split('/').pop()} (en «${row.label}»)`).join(', ')}. Una foto solo puede estar en un grupo.` : null;
}

export function orderPrefix(environment) {
    return environment === 'development' ? 'T' : 'P';
}

export function formatOrderNumber(prefix, date, counter) {
    if (!['P', 'T'].includes(prefix) || !/^\d{8}$/.test(date) || !Number.isInteger(counter) || counter < 1) throw new Error('invalid_order_number');
    return `${prefix}-${date}/${counter}`;
}

export async function allocateOrderNumber(db, prefix, date) {
    const row = await db.prepare('INSERT INTO order_counters (prefix, order_date, counter) VALUES (?, ?, 1) ON CONFLICT(prefix, order_date) DO UPDATE SET counter = counter + 1 RETURNING counter').bind(prefix, date).first();
    if (!row) throw new Error('order_number_unavailable');
    return formatOrderNumber(prefix, date, row.counter);
}

export function priceOrder(lines, catalog, maxQuantity = 99) {
    if (!Array.isArray(lines) || lines.length < 1 || lines.length > MAX_LINES) throw new Error('invalid_lines');
    let totalCents = 0;
    const items = lines.map(line => {
        if (!line || typeof line.id !== 'string') throw new Error('invalid_line');
        if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > maxQuantity) throw new Error('invalid_quantity');
        const [productId, ...extraIds] = line.id.split(':');
        const product = Object.hasOwn(catalog, productId) ? catalog[productId] : null;
        if (!product || new Set(extraIds).size !== extraIds.length || extraIds.some(id => !Object.hasOwn(product.extras, id))) throw new Error('invalid_product');
        const price = extraIds.reduce((sum, id) => sum + Number(product.extras[id].price), Number(product.price));
        if (!Number.isFinite(price) || price < 0) throw new Error('invalid_price');
        const unitCents = Math.round(price * 100);
        totalCents += unitCents * line.quantity;
        return { productId, extraIds: JSON.stringify(extraIds), name: extraIds.length ? `${product.name} (extra: ${extraIds.map(id => product.extras[id].label.charAt(0).toLowerCase() + product.extras[id].label.slice(1)).join(', ')})` : product.name, quantity: line.quantity, unitCents, priceLabel: product.priceLabel || '' };
    });
    return { items, totalCents };
}

const validCents = value => Number.isInteger(value) && value >= 0 && value <= MAX_CENTS;
const validText = (value, max) => typeof value === 'string' && value.length <= max;

// The phone is a Spanish mobile (kept as its 9 digits) or an international number with its +prefix; Instagram is the bare username. At least one is needed.
export function parseCustomer(body) {
    if (!body || !validText(body.name, 100) || !body.name.trim() || !validText(body.phone ?? '', 30) || !validText(body.instagram ?? '', 40) || (body.publish !== undefined && typeof body.publish !== 'boolean')) throw new Error('invalid_customer');
    const phone = body.phone?.replace(/[\s.()-]/g, '').replace(/^\+34(?=[67]\d{8}$)/, '') ?? '', instagram = body.instagram?.trim().replace(/^@/, '') ?? '';
    if ((!phone && !instagram) || (phone && !/^([67]\d{8}|\+\d{7,15})$/.test(phone)) || (instagram && !/^[A-Za-z0-9._]{1,30}$/.test(instagram))) throw new Error('invalid_contact');
    return { name: body.name.trim(), phone, instagram, publish: body.publish === false ? 0 : 1 };
}

// The privacy policy keeps a customer up to 3 years after their last sale (or after being added, if they have none).
const CUSTOMER_DELETE_ON = `date(COALESCE((SELECT MAX(sale_date) FROM sales WHERE customer_id = customers.id), substr(customers.created_at, 1, 10)), '+3 years')`;

// Nightly clean-up: expired web orders, customers past their 3 years, and sales past their 6 years, which keep only the date, status and amounts (one anonymous line with the old total) so the totals still add up.
export function purgeExpired(db) {
    const oldSales = `SELECT id FROM sales WHERE sale_date <= date('now', '-6 years')`;
    // Customers go first: once their sales lose the customer_id, their last sale date is gone.
    return db.batch([
        db.prepare('DELETE FROM orders WHERE expires_at <= ?').bind(new Date().toISOString()),
        db.prepare(`DELETE FROM customers WHERE ${CUSTOMER_DELETE_ON} <= date('now')`),
        db.prepare('UPDATE sales SET customer_id = NULL WHERE customer_id NOT IN (SELECT id FROM customers)'),
        db.prepare(`INSERT INTO sale_items (sale_id, product_id, name, quantity, unit_cents) SELECT sale_id, '', 'Venta anonimizada', 1, SUM(quantity * unit_cents) FROM sale_items WHERE product_id != '' AND sale_id IN (${oldSales}) GROUP BY sale_id`),
        db.prepare(`DELETE FROM sale_items WHERE product_id != '' AND sale_id IN (${oldSales})`),
        db.prepare(`UPDATE sales SET customer_id = NULL, notes = '' WHERE id IN (${oldSales})`)
    ]);
}

// The name, phone and Instagram user each point to one customer, so none may repeat. Compared here, not in SQL: NOCASE only folds ASCII, and «Ángel» must match «ángel» and «Angel». id is the customer being edited.
export async function duplicateCustomer(db, customer, id = 0) {
    const { results } = await db.prepare('SELECT name, phone, instagram FROM customers WHERE id != ?').bind(id).all();
    const same = (a, b) => a !== '' && a.localeCompare(b, 'es', { sensitivity: 'base' }) === 0;
    if (results.some(row => same(customer.name, row.name))) return `Ya hay un cliente llamado «${customer.name}». Añade algo al nombre para diferenciarlo, por ejemplo «${customer.name} 2» o su ciudad.`;
    if (results.some(row => customer.phone !== '' && customer.phone === row.phone)) return 'Ese teléfono ya es de otro cliente.';
    if (results.some(row => same(customer.instagram, row.instagram))) return 'Ese usuario de Instagram ya es de otro cliente.';
    return null;
}

const validMonth = month => typeof month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month);

// An expense is paid in one or more monthly instalments that must add up to its total; its stock year is the first instalment's.
export function parseExpense(body) {
    const advances = body?.advances;
    if (!body || !validText(body.name, 100) || !body.name.trim() || !Object.hasOwn(EXPENSE_TYPE_LABELS, body.type) || !Number.isInteger(body.quantity) || body.quantity < 1 || body.quantity > 100000 || !validCents(body.totalCents) || body.totalCents < 1) throw new Error('invalid_expense');
    if (!Array.isArray(advances) || advances.length < 1 || advances.length > MAX_ADVANCES || advances.some(advance => !validMonth(advance?.month) || !validCents(advance.amountCents) || advance.amountCents < 1) || advances.reduce((sum, advance) => sum + advance.amountCents, 0) !== body.totalCents) throw new Error('invalid_advances');
    const months = advances.map(advance => advance.month).sort();
    return { name: body.name.trim(), type: body.type, quantity: body.quantity, totalCents: body.totalCents, year: Number(months[0].slice(0, 4)), advances: advances.map(({ month, amountCents }) => ({ month, amountCents })) };
}

export function parseRecovery(body) {
    if (!body || !validMonth(body.month) || !validCents(body.amountCents) || body.amountCents < 1 || !validText(body.notes ?? '', 200)) throw new Error('invalid_recovery');
    return { month: body.month, amountCents: body.amountCents, notes: (body.notes ?? '').trim() };
}

const validDate = date => {
    const parsed = new Date(`${date}T00:00:00Z`);
    return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date);
};

// Copies each line's name and price into the sale, so later catalog changes never alter past sales.
// Only checks the fields that are present.
function checkSaleFields({ shippingCents, paidCents, notes, deadline }) {
    if (shippingCents !== undefined && !validCents(shippingCents)) throw new Error('invalid_shipping');
    if (paidCents !== undefined && !validCents(paidCents)) throw new Error('invalid_paid');
    if (notes !== undefined && !validText(notes, 1000)) throw new Error('invalid_notes');
    if (deadline !== undefined && deadline !== null && !validDate(deadline)) throw new Error('invalid_deadline');
}

// Lines of an edited or merged sale: those already in it keep their old name, whatever the catalog says now; new ones must match the catalog.
function editedLines(items, original, catalog) {
    if (!Array.isArray(items) || items.length < 1 || items.length > MAX_LINES) throw new Error('invalid_lines');
    const key = item => `${item.productId}\u0000${item.name}`, kept = new Set(original.map(key));
    return items.map(item => {
        if (!item || typeof item.productId !== 'string' || !item.productId || !validText(item.name, 200)) throw new Error('invalid_product');
        if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_SALE_QUANTITY) throw new Error('invalid_quantity');
        if (!validCents(item.unitCents)) throw new Error('invalid_unit_price');
        if (kept.has(key(item))) return item;
        const priced = priceOrder([{ id: item.productId, quantity: 1 }], { ...catalog, ...PROVISIONAL_PRODUCT }).items[0];
        if (priced.name !== item.name) throw new Error('invalid_product');
        return { ...item, productId: priced.productId };
    });
}

export function buildSale(body, catalog) {
    const date = body?.date;
    const deadline = body?.deadline ?? null;
    // A new sale always has a customer, existing or new; it only becomes customerless when that customer is deleted.
    const customerId = body?.customerId;
    const newCustomer = body?.newCustomer === undefined ? null : parseCustomer(body.newCustomer);
    if (!validDate(date) || !SALE_STATUSES.has(body.status) || body.shippingCents === undefined || body.paidCents === undefined || (newCustomer ? customerId !== undefined : !Number.isInteger(customerId))) throw new Error('invalid_sale');
    checkSaleFields({ ...body, notes: body.notes ?? '' });
    if (!Array.isArray(body.items)) throw new Error('invalid_lines');
    if (body.items.some(item => item?.unitCents !== undefined && !validCents(item.unitCents))) throw new Error('invalid_unit_price');
    const { items } = priceOrder(body.items.map(item => ({ id: item.id, quantity: item.quantity })), { ...catalog, ...PROVISIONAL_PRODUCT }, MAX_SALE_QUANTITY);
    return {
        sale: { customerId: customerId ?? null, newCustomer, date, deadline, status: body.status, shippingCents: body.shippingCents, paidCents: body.paidCents, notes: (body.notes ?? '').trim() },
        items: items.map((item, index) => ({ productId: item.productId, name: item.name, quantity: item.quantity, unitCents: body.items[index].unitCents ?? item.unitCents }))
    };
}

async function createOrder(request, env, headers) {
    const body = await request.json().catch(() => null);
    if (!body || !Array.isArray(body.lines) || typeof body.requestKey !== 'string' || !/^[0-9a-f-]{36}$/.test(body.requestKey)) return json({ error: 'Solicitud no válida.' }, 400, headers);
    if (typeof body.accessKey !== 'string' || !/^[A-Za-z0-9_-]{64}$/.test(body.accessKey)) return json({ error: 'Solicitud no válida.' }, 400, headers);
    if (typeof env.TURNSTILE_SECRET !== 'string' || !env.TURNSTILE_SECRET) return json({ error: 'El servicio de verificación no está configurado.' }, 503, headers);
    const now = Date.now();
    const requestHash = await sha256(JSON.stringify({ lines: body.lines, noPublish: body.noPublish === true }));
    const accessKeyHash = await sha256(body.accessKey);
    const existing = await env.DB.prepare('SELECT id, order_number, request_hash, access_key_hash FROM orders WHERE request_key = ?').bind(body.requestKey).first();
    if (existing) {
        if (existing.request_hash !== requestHash || existing.access_key_hash !== accessKeyHash) return json({ error: 'La referencia de envío ya se ha usado con otro contenido.' }, 409, headers);
        return json({ id: existing.id, orderNumber: existing.order_number, key: body.accessKey }, 200, headers);
    }
    // The cart already turns its button off; this stops an old tab or a direct call.
    if ((await activeNotices(env)).some(notice => notice.close_sales)) return json({ error: 'Ahora mismo no se aceptan pedidos. Mira el aviso de la parte de arriba de la web.' }, 409, headers);
    const turnstile =await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: String(body.turnstile || ''), remoteip: request.headers.get('CF-Connecting-IP') || '' }) }).then(response => response.json()).catch(() => null);
    const localTestTurnstile = env.ALLOW_TEST_TURNSTILE === 'true' && env.TURNSTILE_SECRET === '1x0000000000000000000000000000000AA' && env.TURNSTILE_HOSTNAME === 'localhost';
    const validTurnstile = turnstile?.success && (localTestTurnstile || (turnstile.hostname === env.TURNSTILE_HOSTNAME && turnstile.action === 'create_order'));
    if (!validTurnstile) return json({ error: 'No se pudo verificar la solicitud. Inténtalo de nuevo.' }, 403, headers);
    try {
        const catalog = applyDiscounts(await loadCatalog(env), await activeDiscounts(env));
        const { items, totalCents } = priceOrder(body.lines, catalog);
        const expiresAt = new Date(now + 15 * 86400000).toISOString();
        const prefix = orderPrefix(env.ENVIRONMENT);
        // Spanish date, not UTC: orders placed between midnight and 01:00/02:00 would otherwise get the previous day's number.
        const orderDate = new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' }).replaceAll('-', '');
        const itemsJson = JSON.stringify(items);
        // shortcut: a concurrent duplicate or failed insert leaves a gap in the day's counter, move both into one db.batch() if gaps ever matter.
        const orderNumber = await allocateOrderNumber(env.DB, prefix, orderDate);
        const created = await env.DB.prepare('INSERT INTO orders (order_number, request_key, request_hash, access_key_hash, no_publish, total_cents, items_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(request_key) DO NOTHING RETURNING id, order_number')
            .bind(orderNumber, body.requestKey, requestHash, accessKeyHash, body.noPublish === true ? 1 : 0, totalCents, itemsJson, expiresAt).first();
        if (!created) {
            const duplicate = await env.DB.prepare('SELECT id, order_number, request_hash, access_key_hash FROM orders WHERE request_key = ?').bind(body.requestKey).first();
            if (!duplicate || duplicate.request_hash !== requestHash || duplicate.access_key_hash !== accessKeyHash) return json({ error: 'La referencia de envío ya se ha usado con otro contenido.' }, 409, headers);
            return json({ id: duplicate.id, orderNumber: duplicate.order_number, key: body.accessKey }, 200, headers);
        }
        return json({ id: created.id, orderNumber: created.order_number, key: body.accessKey }, 201, headers);
    } catch (error) {
        if (error.message.startsWith('invalid_')) return json({ error: 'La cesta contiene un producto o una cantidad no válida.' }, 400, headers);
        return json({ error: 'No se ha podido registrar el pedido. La cesta sigue guardada.' }, 503, headers);
    }
}

async function getOrder(id, key, env, headers) {
    if (!/^\d+$/.test(id) || typeof key !== 'string' || key.length < 32) return json({ error: 'No encontrado.' }, 404, headers);
    const order = await env.DB.prepare('SELECT id, order_number, status, no_publish, total_cents, items_json, created_at FROM orders WHERE id = ? AND access_key_hash = ? AND expires_at > ?').bind(id, await sha256(key), new Date().toISOString()).first();
    if (!order) return json({ error: 'No encontrado.' }, 404, headers);
    return json({ ...order, items: JSON.parse(order.items_json) }, 200, headers);
}

async function adminRequest(request, env, path, headers) {
    if (!await accessEmail(request, env)) return json({ error: 'No autorizado.' }, 401, headers);
    if (path === '/api/admin/orders' && request.method === 'GET') {
        const { results } = await env.DB.prepare(`SELECT id, order_number, status, no_publish, total_cents, items_json, created_at, sale_id, (SELECT ${SALE_TOTAL} - paid_cents FROM sales WHERE sales.id = orders.sale_id) AS sale_pending_cents FROM orders WHERE expires_at > ? ORDER BY id DESC LIMIT 200`).bind(new Date().toISOString()).all();
        return json({ orders: results.map(order => ({ ...order, items: JSON.parse(order.items_json) })) }, 200, headers);
    }
    const match = path.match(/^\/api\/admin\/orders\/(\d+)$/);
    if (match && request.method === 'GET') {
        const order = await env.DB.prepare('SELECT id, order_number, status, no_publish, total_cents, items_json, created_at FROM orders WHERE id = ? AND expires_at > ?').bind(match[1], new Date().toISOString()).first();
        return order ? json({ ...order, items: JSON.parse(order.items_json) }, 200, headers) : json({ error: 'No encontrado.' }, 404, headers);
    }
    if (match && request.method === 'PATCH') {
        const body = await request.json().catch(() => null);
        if (!body || !STATUSES.has(body.status)) return json({ error: 'Estado no válido.' }, 400, headers);
        const result = await env.DB.prepare('UPDATE orders SET status = ? WHERE id = ? AND expires_at > ?').bind(body.status, match[1], new Date().toISOString()).run();
        return json({ updated: result.meta.changes === 1 }, 200, headers);
    }
    if (match && request.method === 'DELETE') {
        // A delivered order is kept unless its sale still owes something; without a sale there is no payment to check.
        if (await env.DB.prepare(`SELECT 1 FROM orders WHERE id = ? AND status = 'delivered' AND NOT EXISTS (SELECT 1 FROM sales WHERE sales.id = orders.sale_id AND paid_cents < ${SALE_TOTAL})`).bind(match[1]).first()) return json({ error: 'El pedido está entregado y pagado: no se puede eliminar.' }, 409, headers);
        const result = await env.DB.prepare('DELETE FROM orders WHERE id = ? AND expires_at > ?').bind(match[1], new Date().toISOString()).run();
        return result.meta.changes === 1 ? json({ deleted: true }, 200, headers) : json({ error: 'No encontrado.' }, 404, headers);
    }
    try {
        const response = await salesRequest(request, env, path, headers);
        if (response) return response;
    } catch (error) {
        if (error.message.startsWith('invalid_')) return json({ error: ADMIN_ERRORS[error.message] ?? 'Revisa los datos: hay un campo vacío o no válido.' }, 400, headers);
        if (error.message === 'catalog_unavailable') return json({ error: 'No se ha podido cargar el catálogo.' }, 503, headers);
        throw error;
    }
    return json({ error: 'No encontrado.' }, 404, headers);
}

// Figure boxes are numbered per type, like the Excel lists: one box, and one number, per unit.
export const FIGURE_SERIES = [
    { key: 'one', label: '1 persona', products: ['PROD_01/1-persona'] },
    { key: 'two', label: '2 personas', products: ['PROD_01/2-personas'] },
    { key: 'car', label: 'Coches', products: ['PROD_07/con-cabeza', 'PROD_07/sin-cabeza'] },
    { key: 'pet', label: 'Animales', products: ['PROD_01/mascota', 'PROD_01/familia-mascotas'] }
];

// Each box takes the lowest number still free in its type; `used` lists the numbers taken per type.
export function assignFigureNumbers(items, used) {
    const taken = Object.fromEntries(FIGURE_SERIES.map(({ key }) => [key, new Set(used[key])]));
    const figures = [];
    for (const item of items) {
        const series = FIGURE_SERIES.find(({ products }) => products.includes(item.productId));
        for (let box = 0; series && box < item.quantity; box++) {
            let number = 1;
            while (taken[series.key].has(number)) number++;
            taken[series.key].add(number);
            figures.push({ series: series.key, number });
        }
    }
    return figures;
}

// A cancelled sale frees its numbers but keeps them, so they come back if it is reopened; the Excel numbers have no sale.
const FIGURES_IN_USE = "LEFT JOIN sales s ON s.id = f.sale_id WHERE s.status IS NOT 'cancelled'";

// Manual sales and web orders passed to sales; `after` runs in the same transaction, once the sale and its lines exist.
async function insertSale(env, { sale, items }, headers, after = []) {
    const customer = sale.newCustomer;
    if (!customer && !await env.DB.prepare('SELECT 1 FROM customers WHERE id = ?').bind(sale.customerId).first()) return json({ error: 'El cliente ya no existe.' }, 400, headers);
    const duplicate = customer && await duplicateCustomer(env.DB, customer);
    if (duplicate) return json({ error: duplicate }, 409, headers);
    // A D1 batch is one transaction, so MAX(id) is the customer or sale inserted just before; if the sale fails, the new customer is not kept either.
    const createCustomer = customer ? [env.DB.prepare('INSERT INTO customers (name, phone, instagram, publish) VALUES (?, ?, ?, ?)').bind(customer.name, customer.phone, customer.instagram, customer.publish)] : [];
    // shortcut: two sales saved at the same instant could get the same number; it can be changed in «Ver detalle», move the check into the batch if it ever happens.
    const used = {};
    for (const row of (await env.DB.prepare(`SELECT f.series, f.number FROM figure_numbers f ${FIGURES_IN_USE}`).all()).results) (used[row.series] ??= []).push(row.number);
    const results = await env.DB.batch([
        ...createCustomer,
        env.DB.prepare('INSERT INTO sales (customer_id, sale_date, deadline, status, shipping_cents, paid_cents, notes) VALUES (COALESCE(?, (SELECT MAX(id) FROM customers)), ?, ?, ?, ?, ?, ?) RETURNING id').bind(sale.customerId, sale.date, sale.deadline, sale.status, sale.shippingCents, sale.paidCents, sale.notes),
        ...items.map(item => env.DB.prepare('INSERT INTO sale_items (sale_id, product_id, name, quantity, unit_cents) SELECT MAX(id), ?, ?, ?, ? FROM sales').bind(item.productId, item.name, item.quantity, item.unitCents)),
        ...assignFigureNumbers(items, used).map(figure => env.DB.prepare('INSERT INTO figure_numbers (series, number, sale_id) SELECT ?, ?, MAX(id) FROM sales').bind(figure.series, figure.number)),
        ...after
    ]);
    return json({ id: results[createCustomer.length].results[0].id }, 201, headers);
}

// Ventas reales y clientes: tablas sin caducidad, separadas de los pedidos web de 15 días.
async function salesRequest(request, env, path, headers) {
    const method = request.method;
    let body = ['POST', 'PATCH'].includes(method) ? await request.json().catch(() => null) : null;
    const notFound = () => json({ error: 'No encontrado.' }, 404, headers);
    // With today's discounts, so a new sale starts from the price the web is showing.
    if (path === '/api/admin/catalog' && method === 'GET') return json({ catalog: { ...applyDiscounts(await loadCatalog(env, env.SALES_CATALOG_URL), await activeDiscounts(env)), ...PROVISIONAL_PRODUCT } }, 200, headers);
    if (path === '/api/admin/discounts' && method === 'GET') {
        const { results } = await env.DB.prepare(`SELECT id, target, ${DISCOUNT_PRODUCT} AS product, name, price_cents, regular_cents, starts_on, ends_on FROM discounts ORDER BY starts_on DESC, id LIMIT 500`).all();
        return json({ today: madridToday(), discounts: results, targets: discountTargets(await loadCatalog(env)) }, 200, headers);
    }
    if (path === '/api/admin/discounts' && method === 'POST') {
        const discount = parseDiscount(body, await loadCatalog(env), madridToday());
        // Any row of the same product within those dates, even of a variant left out this time: one discount per product at a time.
        // shortcut: two saves at the same instant could both pass this check; the button is disabled while saving, move it into the batch if it ever happens.
        if (await env.DB.prepare(`SELECT 1 FROM discounts WHERE ${DISCOUNT_PRODUCT} = ? AND starts_on <= ? AND ends_on >= ?`).bind(discount.product, discount.endsOn, discount.startsOn).first()) return json({ error: 'Ese producto ya tiene un descuento que coincide con esas fechas. Elimínalo antes o elige otras fechas.' }, 409, headers);
        await env.DB.batch(discount.items.map(item => env.DB.prepare('INSERT INTO discounts (target, name, price_cents, regular_cents, starts_on, ends_on) VALUES (?, ?, ?, ?, ?, ?)').bind(item.target, item.name, item.priceCents, item.regularCents, discount.startsOn, discount.endsOn)));
        return json({ created: discount.items.length }, 201, headers);
    }
    if (path === '/api/admin/notices' && method === 'GET') {
        const { results } = await env.DB.prepare('SELECT id, message, starts_on, ends_on, close_sales FROM notices ORDER BY starts_on DESC, id DESC LIMIT 200').all();
        return json({ today: madridToday(), notices: results }, 200, headers);
    }
    if (path === '/api/admin/notices' && method === 'POST') {
        const notice = parseNotice(body, madridToday());
        const row = await env.DB.prepare('INSERT INTO notices (message, starts_on, ends_on, close_sales) VALUES (?, ?, ?, ?) RETURNING id').bind(notice.message, notice.startsOn, notice.endsOn, notice.closeSales).first();
        return json({ id: row.id }, 201, headers);
    }
    const noticeMatch = path.match(/^\/api\/admin\/notices\/(\d+)$/);
    if (noticeMatch && method === 'DELETE') {
        // Unlike discounts, a notice is no record of what was charged: any of them can go.
        const result = await env.DB.prepare('DELETE FROM notices WHERE id = ?').bind(noticeMatch[1]).run();
        return result.meta.changes === 1 ? json({ deleted: true }, 200, headers) : notFound();
    }
    if (path === '/api/admin/gallery' && method === 'GET') {
        const { results } = await env.DB.prepare("SELECT g.id, g.product_id, g.label, g.option_id, (SELECT json_group_array(image) FROM gallery_images WHERE group_id = g.id) AS images_json FROM gallery_groups g ORDER BY g.product_id, g.id").all();
        return json({ site: new URL(env.CATALOG_URL).origin, products: await loadGallery(env), groups: results.map(({ images_json, ...group }) => ({ ...group, images: JSON.parse(images_json) })) }, 200, headers);
    }
    if (path === '/api/admin/gallery' && method === 'POST') {
        const group = parseGalleryGroup(body, await loadGallery(env)), conflict = await galleryConflict(env.DB, group);
        if (conflict) return json({ error: conflict }, 409, headers);
        // Same transaction trick as the sales: MAX(id) is the group inserted just before.
        const [created] = await env.DB.batch([env.DB.prepare('INSERT INTO gallery_groups (product_id, label, option_id) VALUES (?, ?, ?) RETURNING id').bind(group.productId, group.label, group.optionId), ...group.images.map(image => env.DB.prepare('INSERT INTO gallery_images (image, group_id) SELECT ?, MAX(id) FROM gallery_groups').bind(image))]);
        return json({ id: created.results[0].id }, 201, headers);
    }
    const galleryMatch = path.match(/^\/api\/admin\/gallery\/(\d+)$/);
    if (galleryMatch && method === 'PATCH') {
        const saved = await env.DB.prepare('SELECT product_id FROM gallery_groups WHERE id = ?').bind(galleryMatch[1]).first();
        if (!saved) return notFound();
        // The whole list is replaced, so photos no longer on the product page drop out when the group is saved.
        const group = parseGalleryGroup(body, await loadGallery(env), saved.product_id), conflict = await galleryConflict(env.DB, group, Number(galleryMatch[1]));
        if (conflict) return json({ error: conflict }, 409, headers);
        await env.DB.batch([env.DB.prepare('UPDATE gallery_groups SET label = ?, option_id = ? WHERE id = ?').bind(group.label, group.optionId, galleryMatch[1]), env.DB.prepare('DELETE FROM gallery_images WHERE group_id = ?').bind(galleryMatch[1]), ...group.images.map(image => env.DB.prepare('INSERT INTO gallery_images (image, group_id) VALUES (?, ?)').bind(image, galleryMatch[1]))]);
        return json({ updated: true }, 200, headers);
    }
    if (galleryMatch && method === 'DELETE') {
        // Explicit, as well as the foreign key: its photos go back to «Todo» only.
        const [, deleted] = await env.DB.batch([env.DB.prepare('DELETE FROM gallery_images WHERE group_id = ?').bind(galleryMatch[1]), env.DB.prepare('DELETE FROM gallery_groups WHERE id = ?').bind(galleryMatch[1])]);
        return deleted.meta.changes === 1 ? json({ deleted: true }, 200, headers) : notFound();
    }
    const discountMatch = path.match(/^\/api\/admin\/discounts\/(\d+)$/);
    if (discountMatch && method === 'DELETE') {
        // The whole discount goes: every row of that product with the same dates. Past ones are the record of what was charged; active and scheduled ones can go.
        const result = await env.DB.prepare(`DELETE FROM discounts WHERE ends_on >= ?2 AND (starts_on, ends_on, ${DISCOUNT_PRODUCT}) = (SELECT starts_on, ends_on, ${DISCOUNT_PRODUCT} FROM discounts WHERE id = ?1)`).bind(discountMatch[1], madridToday()).run();
        if (result.meta.changes > 0) return json({ deleted: true }, 200, headers);
        return await env.DB.prepare('SELECT 1 FROM discounts WHERE id = ?').bind(discountMatch[1]).first() ? json({ error: 'Un descuento que ya ha terminado no se puede eliminar.' }, 409, headers) : notFound();
    }
    if (path === '/api/admin/customers' && method === 'GET') {
        const { results } = await env.DB.prepare(`SELECT c.id, c.name, c.phone, c.instagram, c.publish, COUNT(s.id) AS orders, COALESCE(SUM(s.total_cents), 0) AS total_cents, COALESCE(SUM(s.paid_cents), 0) AS paid_cents,
            COALESCE(SUM(MAX(s.total_cents - s.paid_cents, 0)), 0) AS pending_cents, COALESCE(SUM(MAX(s.paid_cents - s.total_cents, 0)), 0) AS tip_cents
            FROM customers c LEFT JOIN (SELECT id, customer_id, paid_cents, shipping_cents + COALESCE((SELECT SUM(quantity * unit_cents) FROM sale_items WHERE sale_id = sales.id), 0) AS total_cents FROM sales WHERE status != 'cancelled') s ON s.customer_id = c.id
            GROUP BY c.id ORDER BY c.name COLLATE NOCASE`).all();
        return json({ customers: results }, 200, headers);
    }
    if (path === '/api/admin/customers' && method === 'POST') {
        const customer = parseCustomer(body), duplicate = await duplicateCustomer(env.DB, customer);
        if (duplicate) return json({ error: duplicate }, 409, headers);
        const row = await env.DB.prepare('INSERT INTO customers (name, phone, instagram, publish) VALUES (?, ?, ?, ?) RETURNING id').bind(customer.name, customer.phone, customer.instagram, customer.publish).first();
        return json({ id: row.id }, 201, headers);
    }
    const customerMatch = path.match(/^\/api\/admin\/customers\/(\d+)$/);
    if (customerMatch && method === 'PATCH') {
        const customer = parseCustomer(body), duplicate = await duplicateCustomer(env.DB, customer, Number(customerMatch[1]));
        if (duplicate) return json({ error: duplicate }, 409, headers);
        const result = await env.DB.prepare('UPDATE customers SET name = ?, phone = ?, instagram = ?, publish = ? WHERE id = ?').bind(customer.name, customer.phone, customer.instagram, customer.publish, customerMatch[1]).run();
        return result.meta.changes === 1 ? json({ updated: true }, 200, headers) : notFound();
    }
    if (customerMatch && method === 'DELETE') {
        // Explicit SET NULL as well as the foreign key: the sales stay, anonymous.
        const [, deleted] = await env.DB.batch([env.DB.prepare('UPDATE sales SET customer_id = NULL WHERE customer_id = ?').bind(customerMatch[1]), env.DB.prepare('DELETE FROM customers WHERE id = ?').bind(customerMatch[1])]);
        return deleted.meta.changes === 1 ? json({ deleted: true }, 200, headers) : notFound();
    }
    if (path === '/api/admin/sales' && method === 'GET') {
        const { results } = await env.DB.prepare(`SELECT s.id, s.customer_id, c.name AS customer_name, s.sale_date, s.deadline, s.status, s.shipping_cents, s.paid_cents, s.notes,
            s.created_at,
            (SELECT json_group_array(json_object('productId', product_id, 'name', name, 'quantity', quantity, 'unitCents', unit_cents)) FROM sale_items WHERE sale_id = s.id) AS items_json,
            (SELECT json_group_array(json_object('id', id, 'series', series, 'number', number)) FROM (SELECT id, series, number FROM figure_numbers WHERE sale_id = s.id ORDER BY id)) AS figures_json
            FROM sales s LEFT JOIN customers c ON c.id = s.customer_id ORDER BY s.sale_date DESC, s.id DESC LIMIT 500`).all();
        return json({ sales: results.map(({ items_json, figures_json, ...sale }) => {
            const items = JSON.parse(items_json);
            return { ...sale, items, figures: JSON.parse(figures_json), total_cents: sale.shipping_cents + items.reduce((sum, item) => sum + item.quantity * item.unitCents, 0) };
        }) }, 200, headers);
    }
    if (path === '/api/admin/sales' && method === 'POST') return insertSale(env, buildSale(body, await loadCatalog(env, env.SALES_CATALOG_URL)), headers);
    const orderSaleMatch = path.match(/^\/api\/admin\/orders\/(\d+)\/sale$/);
    if (orderSaleMatch && method === 'POST') {
        const order = await env.DB.prepare('SELECT order_number, items_json, sale_id FROM orders WHERE id = ? AND expires_at > ?').bind(orderSaleMatch[1], new Date().toISOString()).first();
        if (!order) return notFound();
        // shortcut: two simultaneous clicks could both pass this check; the button is disabled while saving, make the check part of the batch if it ever happens.
        if (order.sale_id !== null) return json({ error: `Este pedido ya se pasó a ventas (venta ${order.sale_id}).` }, 409, headers);
        const lines = JSON.parse(order.items_json);
        // The lines come from the order; only their prices («A consultar» arrives at 0), the shipping, the notes and the customer come from the form.
        if (!Array.isArray(body?.prices) || body.prices.length !== lines.length) throw new Error('invalid_sale');
        const built = buildSale({ customerId: body.customerId, newCustomer: body.newCustomer, date: new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' }), status: 'in_progress', shippingCents: body.shippingCents, paidCents: 0, notes: body.notes ?? `Pedido web ${order.order_number}`, deadline: body.deadline,
            items: lines.map((line, index) => ({ id: [line.productId, ...JSON.parse(line.extraIds)].join(':'), quantity: line.quantity, unitCents: body.prices[index] })) }, await loadCatalog(env, env.SALES_CATALOG_URL));
        return insertSale(env, built, headers, [env.DB.prepare("UPDATE orders SET sale_id = (SELECT MAX(id) FROM sales), status = CASE status WHEN 'pending' THEN 'confirmed' ELSE status END WHERE id = ?").bind(orderSaleMatch[1])]);
    }
    if (path === '/api/admin/summary' && method === 'GET') {
        // Overpaid sales count as 0 pending so they do not hide other customers' debts; sales of deleted customers group under a null name.
        // Per year, what was paid counts in the sale's year and each expense in its stock year (as the Gastos page groups them).
        const [{ results }, totals, expiring, years, upcoming] = await env.DB.batch([env.DB.prepare(`SELECT c.name, c.phone, c.instagram, SUM(s.paid_cents) AS paid_cents, SUM(MAX(s.total_cents - s.paid_cents, 0)) AS pending_cents
            FROM (SELECT customer_id, paid_cents, shipping_cents + COALESCE((SELECT SUM(quantity * unit_cents) FROM sale_items WHERE sale_id = sales.id), 0) AS total_cents FROM sales WHERE status != 'cancelled') s
            LEFT JOIN customers c ON c.id = s.customer_id GROUP BY s.customer_id ORDER BY pending_cents DESC`),
            env.DB.prepare(`SELECT (SELECT COALESCE(SUM(total_cents), 0) FROM expenses) AS expenses_cents, (SELECT COALESCE(SUM(amount_cents), 0) FROM recoveries) AS recovered_cents, (SELECT COUNT(*) FROM customers) AS customers_count, (SELECT COUNT(DISTINCT ${DISCOUNT_PRODUCT} || starts_on || ends_on) FROM discounts WHERE starts_on <= ?1 AND ends_on >= ?1) AS discounts_active, (SELECT COUNT(DISTINCT ${DISCOUNT_PRODUCT} || starts_on || ends_on) FROM discounts WHERE starts_on > ?1) AS discounts_scheduled`).bind(madridToday()),
            env.DB.prepare(`SELECT name, phone, instagram, ${CUSTOMER_DELETE_ON} AS delete_on FROM customers WHERE ${CUSTOMER_DELETE_ON} <= date('now', '+30 days') ORDER BY delete_on, name`),
            env.DB.prepare(`SELECT year, SUM(paid_cents) AS paid_cents, SUM(expenses_cents) AS expenses_cents FROM (SELECT CAST(substr(sale_date, 1, 4) AS INTEGER) AS year, paid_cents, 0 AS expenses_cents FROM sales WHERE status != 'cancelled'
                UNION ALL SELECT year, 0, total_cents FROM expenses) GROUP BY year ORDER BY year DESC`),
            // Sales not yet delivered whose deadline is in the next 7 days or already past; days counted in Spain, like the sale dates.
            env.DB.prepare(`SELECT s.id, s.deadline, s.notes, c.name FROM sales s LEFT JOIN customers c ON c.id = s.customer_id
                WHERE s.deadline <= date(?, '+7 days') AND s.status NOT IN ('delivered', 'cancelled') ORDER BY s.deadline, s.id`).bind(new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' }))]);
        const sum = key => results.reduce((total, row) => total + row[key], 0);
        return json({ paid_cents: sum('paid_cents'), pending_cents: sum('pending_cents'), ...totals.results[0], debtors: results.filter(row => row.pending_cents > 0).map(({ name, phone, instagram, pending_cents }) => ({ name, phone, instagram, pending_cents })), expiring: expiring.results, years: years.results, upcoming: upcoming.results }, 200, headers);
    }
    const mergeMatch = path.match(/^\/api\/admin\/sales\/(\d+)\/merge$/);
    if (mergeMatch && method === 'POST') {
        if (body && !body.saleIds && Number.isInteger(body.sourceId)) {
            const sourceId = body.sourceId, ids = [Number(mergeMatch[1]), sourceId];
            const existing = (await env.DB.prepare('SELECT id, notes, deadline FROM sales WHERE id IN (?, ?)').bind(...ids).all()).results;
            const items = (await env.DB.prepare(`SELECT product_id AS productId, name, quantity, unit_cents AS unitCents FROM sale_items WHERE sale_id IN (?, ?) ORDER BY id`).bind(...ids).all()).results;
            const figures = (await env.DB.prepare('SELECT id, number FROM figure_numbers WHERE sale_id IN (?, ?) ORDER BY id').bind(...ids).all()).results;
            body = { ...body, saleIds: ids, items, figures, notes: existing.map(row => row.notes && (row.id === Number(mergeMatch[1]) ? `Venta ${row.id}: ${row.notes}` : `Venta ${row.id} (fusionada): ${row.notes}`)).filter(Boolean).join('\n'), deadline: existing.find(row => row.id === Number(mergeMatch[1]))?.deadline ?? null };
        }
        const ids = body?.saleIds;
        if (!Array.isArray(ids) || !ids.includes(Number(mergeMatch[1])) || ids.length < 2 || ids.length > 30 || ids.some(id => !Number.isInteger(id) || id < 1) || new Set(ids).size !== ids.length) throw new Error('invalid_merge');
        if (!SALE_STATUSES.has(body.status) || [body.shippingCents, body.notes, body.deadline].includes(undefined)) throw new Error('invalid_sale');
        checkSaleFields(body);
        if (!Array.isArray(body.figures) || body.figures.some(figure => !Number.isInteger(figure?.id) || !Number.isInteger(figure.number) || figure.number < 1 || figure.number > 99999) || new Set(body.figures.map(figure => figure.id)).size !== body.figures.length) throw new Error('invalid_figure');
        const placeholders = ids.map(() => '?').join(',');
        const rows = (await env.DB.prepare(`SELECT s.id, s.customer_id, s.status, s.created_at, s.paid_cents,
            EXISTS(SELECT 1 FROM sale_items WHERE sale_id = s.id AND product_id = '') AS anonymised
            FROM sales s WHERE s.id IN (${placeholders})`).bind(...ids).all()).results;
        if (rows.length !== ids.length) return notFound();
        const ordered = [...rows].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id - b.id), primary = ordered[0], mergedIds = rows.map(row => row.id), sources = mergedIds.filter(id => id !== primary.id);
        if (primary.customer_id === null || rows.some(row => row.customer_id !== primary.customer_id || row.anonymised)) return json({ error: 'Solo se pueden fusionar ventas del mismo cliente que no estén anonimizadas.' }, 409, headers);
        if (Date.parse(ordered.at(-1).created_at) - Date.parse(primary.created_at) > 30 * 86400000) return json({ error: 'Las ventas deben haberse creado con un máximo de 30 días de diferencia.' }, 409, headers);
        const figureRows = (await env.DB.prepare(`SELECT id, sale_id FROM figure_numbers WHERE sale_id IN (${placeholders})`).bind(...ids).all()).results;
        if (body.figures.length !== figureRows.length || body.figures.some(figure => !figureRows.some(row => row.id === figure.id))) throw new Error('invalid_figure');
        const original = (await env.DB.prepare(`SELECT product_id AS productId, name FROM sale_items WHERE sale_id IN (${placeholders})`).bind(...ids).all()).results;
        const items = editedLines(body.items, original, await loadCatalog(env, env.SALES_CATALOG_URL));
        const paid = rows.reduce((sum, row) => sum + row.paid_cents, 0), statements = [
            env.DB.prepare('UPDATE sales SET shipping_cents = ?, paid_cents = ?, status = ?, notes = ?, deadline = ? WHERE id = ?').bind(body.shippingCents, paid, body.status, body.notes.trim(), body.deadline, primary.id),
            env.DB.prepare(`UPDATE sale_items SET sale_id = ? WHERE sale_id IN (${sources.map(() => '?').join(',')})`).bind(primary.id, ...sources),
            env.DB.prepare(`UPDATE figure_numbers SET sale_id = ? WHERE sale_id IN (${sources.map(() => '?').join(',')})`).bind(primary.id, ...sources),
            env.DB.prepare(`UPDATE orders SET sale_id = ? WHERE sale_id IN (${sources.map(() => '?').join(',')})`).bind(primary.id, ...sources),
            env.DB.prepare('DELETE FROM sale_items WHERE sale_id = ?').bind(primary.id),
            ...items.map(item => env.DB.prepare('INSERT INTO sale_items (sale_id, product_id, name, quantity, unit_cents) VALUES (?, ?, ?, ?, ?)').bind(primary.id, item.productId, item.name, item.quantity, item.unitCents)),
            ...body.figures.map(figure => env.DB.prepare(`UPDATE figure_numbers SET number = ? WHERE id = ? AND sale_id IN (${placeholders})`).bind(figure.number, figure.id, ...ids)),
            ...sources.map(id => env.DB.prepare('DELETE FROM sales WHERE id = ?').bind(id))
        ];
        await env.DB.batch(statements);
        return json({ merged: true, id: primary.id, paidCents: paid }, 200, headers);
    }
    const saleMatch = path.match(/^\/api\/admin\/sales\/(\d+)$/);
    // Sales anonymised after 6 years (their only line has no product) are a fixed record.
    if (saleMatch && (method === 'PATCH' || method === 'DELETE') && await env.DB.prepare("SELECT 1 FROM sale_items WHERE sale_id = ? AND product_id = ''").bind(saleMatch[1]).first()) return json({ error: 'Las ventas anonimizadas son un registro fijo: no se pueden cambiar ni eliminar.' }, 409, headers);
    // Delivered and fully paid: only the notes and the status can change.
    if (saleMatch && (method === 'DELETE' || (method === 'PATCH' && (body?.deadline !== undefined || body?.paidCents !== undefined))) && await env.DB.prepare(`SELECT 1 FROM sales WHERE id = ? AND status = 'delivered' AND paid_cents >= ${SALE_TOTAL}`).bind(saleMatch[1]).first()) return json({ error: 'La venta está entregada y pagada: solo se pueden cambiar las notas y el estado.' }, 409, headers);
    if (saleMatch && method === 'PATCH') {
        const has = key => body?.[key] !== undefined;
        const editingContents = has('items') || has('shippingCents');
        if (!body || !['status', 'paidCents', 'notes', 'deadline', 'items', 'shippingCents'].some(has) || (has('status') && !SALE_STATUSES.has(body.status))) throw new Error('invalid_sale');
        checkSaleFields(body);
        if (editingContents) {
            const sale = await env.DB.prepare('SELECT status, customer_id FROM sales WHERE id = ?').bind(saleMatch[1]).first();
            if (!sale) return notFound();
            if (sale.status === 'delivered' || sale.status === 'cancelled' || await env.DB.prepare("SELECT 1 FROM sale_items WHERE sale_id = ? AND product_id = ''").bind(saleMatch[1]).first()) return json({ error: 'Solo se pueden cambiar artículos y envío de ventas abiertas.' }, 409, headers);
            let items;
            if (has('items')) {
                const original = (await env.DB.prepare('SELECT product_id AS productId, name FROM sale_items WHERE sale_id = ?').bind(saleMatch[1]).all()).results;
                items = editedLines(body.items, original, await loadCatalog(env, env.SALES_CATALOG_URL));
            }
            if (editingContents && (await env.DB.prepare(`SELECT 1 FROM sales WHERE id = ? AND status = 'delivered' AND paid_cents >= ${SALE_TOTAL}`).bind(saleMatch[1]).first())) return json({ error: 'La venta está entregada y pagada y no se puede modificar.' }, 409, headers);
            const statements = [env.DB.prepare('UPDATE sales SET status = COALESCE(?1, status), paid_cents = COALESCE(?2, paid_cents), notes = COALESCE(?3, notes), deadline = CASE WHEN ?4 THEN ?5 ELSE deadline END, shipping_cents = COALESCE(?6, shipping_cents) WHERE id = ?7')
                .bind(body.status ?? null, body.paidCents ?? null, has('notes') ? body.notes.trim() : null, has('deadline') ? 1 : 0, body.deadline ?? null, body.shippingCents ?? null, saleMatch[1])];
            if (has('items')) {
                statements.push(env.DB.prepare('DELETE FROM sale_items WHERE sale_id = ?').bind(saleMatch[1]), ...items.map(item => env.DB.prepare('INSERT INTO sale_items (sale_id, product_id, name, quantity, unit_cents) VALUES (?, ?, ?, ?, ?)').bind(saleMatch[1], item.productId, item.name, item.quantity, item.unitCents)));
                const figures = (await env.DB.prepare('SELECT id, series, number FROM figure_numbers WHERE sale_id = ? ORDER BY id').bind(saleMatch[1]).all()).results;
                const required = Object.fromEntries(FIGURE_SERIES.map(({ key, products }) => [key, items.reduce((sum, item) => sum + (products.includes(item.productId) ? item.quantity : 0), 0)]));
                const usedBySeries = {};
                for (const { key } of FIGURE_SERIES) usedBySeries[key] = new Set((await env.DB.prepare(`SELECT f.number FROM figure_numbers f ${FIGURES_IN_USE} AND f.series = ?`).bind(key).all()).results.map(row => row.number));
                for (const { key } of FIGURE_SERIES) {
                    const existing = figures.filter(figure => figure.series === key);
                    statements.push(...existing.slice(required[key]).map(figure => env.DB.prepare('DELETE FROM figure_numbers WHERE id = ?').bind(figure.id)));
                    let extra = Math.max(0, required[key] - existing.length);
                    while (extra--) {
                        let number = 1; while (usedBySeries[key].has(number)) number++;
                        usedBySeries[key].add(number);
                        statements.push(env.DB.prepare('INSERT INTO figure_numbers (series, number, sale_id) VALUES (?, ?, ?)').bind(key, number, saleMatch[1]));
                    }
                }
            }
            await env.DB.batch(statements);
            return json({ updated: true }, 200, headers);
        }
        const result = await env.DB.prepare('UPDATE sales SET status = COALESCE(?1, status), paid_cents = COALESCE(?2, paid_cents), notes = COALESCE(?3, notes), deadline = CASE WHEN ?4 THEN ?5 ELSE deadline END WHERE id = ?6')
            .bind(body.status ?? null, body.paidCents ?? null, has('notes') ? body.notes.trim() : null, has('deadline') ? 1 : 0, body.deadline ?? null, saleMatch[1]).run();
        return result.meta.changes === 1 ? json({ updated: true }, 200, headers) : notFound();
    }
    if (saleMatch && method === 'DELETE') {
        // Its web order, if still there, can be passed to sales again, and its figure numbers are free again.
        const [, , deleted] = await env.DB.batch([env.DB.prepare('DELETE FROM sale_items WHERE sale_id = ?').bind(saleMatch[1]), env.DB.prepare('DELETE FROM figure_numbers WHERE sale_id = ?').bind(saleMatch[1]), env.DB.prepare('DELETE FROM sales WHERE id = ?').bind(saleMatch[1]), env.DB.prepare('UPDATE orders SET sale_id = NULL WHERE sale_id = ?').bind(saleMatch[1])]);
        return deleted.meta.changes === 1 ? json({ deleted: true }, 200, headers) : notFound();
    }
    if (path === '/api/admin/figure-numbers' && method === 'GET') {
        const { results } = await env.DB.prepare(`SELECT DISTINCT f.series, f.number FROM figure_numbers f ${FIGURES_IN_USE} ORDER BY f.number`).all();
        return json({ series: FIGURE_SERIES.map(({ key, label }) => ({ key, label, numbers: results.filter(row => row.series === key).map(row => row.number) })) }, 200, headers);
    }
    // Only the numbers of a sale change (the customer asked for another one); the ones from the Excel have no sale and stay.
    const figureMatch = path.match(/^\/api\/admin\/figure-numbers\/(\d+)$/);
    if (figureMatch && method === 'PATCH') {
        if (!Number.isInteger(body?.number) || body.number < 1 || body.number > 99999) throw new Error('invalid_figure');
        const result = await env.DB.prepare('UPDATE figure_numbers SET number = ? WHERE id = ? AND sale_id IS NOT NULL').bind(body.number, figureMatch[1]).run();
        return result.meta.changes === 1 ? json({ updated: true }, 200, headers) : notFound();
    }
    if (path === '/api/admin/expenses' && method === 'GET') {
        const { results } = await env.DB.prepare(`SELECT e.id, e.year, e.name, e.type, e.quantity, e.total_cents,
            (SELECT json_group_array(json_object('month', month, 'amountCents', amount_cents)) FROM (SELECT month, amount_cents FROM advances WHERE expense_id = e.id ORDER BY month, id)) AS advances_json
            FROM expenses e ORDER BY e.year DESC, e.name COLLATE NOCASE, e.id`).all();
        return json({ expenses: results.map(({ advances_json, ...expense }) => ({ ...expense, advances: JSON.parse(advances_json) })) }, 200, headers);
    }
    if (path === '/api/admin/expenses' && method === 'POST') {
        const expense = parseExpense(body);
        // Same transaction trick as the sales: MAX(id) is the expense inserted just before.
        const [created] = await env.DB.batch([
            env.DB.prepare('INSERT INTO expenses (year, name, type, quantity, total_cents) VALUES (?, ?, ?, ?, ?) RETURNING id').bind(expense.year, expense.name, expense.type, expense.quantity, expense.totalCents),
            ...expense.advances.map(advance => env.DB.prepare('INSERT INTO advances (expense_id, month, amount_cents) SELECT MAX(id), ?, ? FROM expenses').bind(advance.month, advance.amountCents))
        ]);
        return json({ id: created.results[0].id }, 201, headers);
    }
    const expenseMatch = path.match(/^\/api\/admin\/expenses\/(\d+)$/);
    if (expenseMatch && method === 'DELETE') {
        const [, deleted] = await env.DB.batch([env.DB.prepare('DELETE FROM advances WHERE expense_id = ?').bind(expenseMatch[1]), env.DB.prepare('DELETE FROM expenses WHERE id = ?').bind(expenseMatch[1])]);
        return deleted.meta.changes === 1 ? json({ deleted: true }, 200, headers) : notFound();
    }
    if (path === '/api/admin/amortization' && method === 'GET') {
        const [advances, recoveries, paid] = await env.DB.batch([
            env.DB.prepare("SELECT a.month, a.amount_cents, COALESCE(e.name, 'Histórico del Excel') AS name FROM advances a LEFT JOIN expenses e ON e.id = a.expense_id ORDER BY a.month, a.id"),
            env.DB.prepare('SELECT id, month, amount_cents, notes FROM recoveries ORDER BY month, id'),
            env.DB.prepare("SELECT COALESCE(SUM(paid_cents), 0) AS paid_cents FROM sales WHERE status != 'cancelled'")
        ]);
        return json({ advances: advances.results, recoveries: recoveries.results, paid_cents: paid.results[0].paid_cents }, 200, headers);
    }
    if (path === '/api/admin/recoveries' && method === 'POST') {
        const recovery = parseRecovery(body);
        // One statement, so the checks and the insert cannot race: never more than what is collected and not yet shared out, nor more than the month still has to recover.
        const row = await env.DB.prepare(`INSERT INTO recoveries (month, amount_cents, notes) SELECT ?1, ?2, ?3
            WHERE ?2 <= (SELECT COALESCE(SUM(paid_cents), 0) FROM sales WHERE status != 'cancelled') - (SELECT COALESCE(SUM(amount_cents), 0) FROM recoveries)
            AND ?2 <= (SELECT COALESCE(SUM(amount_cents), 0) FROM advances WHERE month = ?1) - (SELECT COALESCE(SUM(amount_cents), 0) FROM recoveries WHERE month = ?1) RETURNING id`).bind(recovery.month, recovery.amountCents, recovery.notes).first();
        if (!row) return json({ error: 'No se puede repartir más de lo cobrado sin repartir ni más de lo que queda por recuperar en ese mes.' }, 400, headers);
        return json({ id: row.id }, 201, headers);
    }
    const recoveryMatch = path.match(/^\/api\/admin\/recoveries\/(\d+)$/);
    if (recoveryMatch && method === 'DELETE') {
        const result = await env.DB.prepare('DELETE FROM recoveries WHERE id = ?').bind(recoveryMatch[1]).run();
        return result.meta.changes === 1 ? json({ deleted: true }, 200, headers) : notFound();
    }
    return null;
}

const CMS_URL = 'https://app.pagescms.org/Alpha-Dvlpr/aarontxu-3d/main';

// Portada del panel; las futuras secciones de gestión se añaden como tarjetas en .tiles.
function adminHome() {
    return adminPage('Panel de administración', '', `<section class="card intro with-action"><div><h2>Panel</h2><p>Pedidos de la web, ventas, gastos, descuentos, avisos y productos del catálogo.</p></div><a class="button" href="${CMS_URL}" target="_blank" rel="noopener">Abrir Pages CMS ↗</a></section><p id="error" class="notice" role="status" aria-live="polite"></p><div class="tiles"><section class="card tile global"><h3>Global</h3><div class="stats"><div class="stat"><span>Balance total</span><strong id="global-total" class="count">–</strong></div><div class="stat"><span>Por pagar</span><strong id="pending-total" class="count">–</strong><button id="show-debtors" class="primary" type="button" aria-label="Ver clientes con deudas" hidden>Ver</button></div><div class="stat"><span>Amortización</span><strong id="unassigned-total" class="count">–</strong><a class="button primary" href="/admin/amortization" aria-label="Ver amortización">Ver</a></div></div><div id="years" class="year-boxes"></div></section><section class="card tile split sales-tile"><h3>Pedidos, ventas y gastos</h3><div><strong id="new-orders" class="count" title="Pedidos web por confirmar (sin los de prueba)">–</strong><span class="split-note">Por confirmar</span><a class="button primary" href="/admin/orders">Pedidos</a></div><div class="upcoming"><strong id="upcoming-total" class="count" title="Ventas sin entregar con fecha límite en los próximos 7 días o ya pasada">–</strong><span class="split-note">Fecha límite próxima</span><button id="show-upcoming" type="button" aria-label="Ver ventas con fecha límite próxima" disabled>Ver</button></div><div><div class="stack"><a class="button primary" href="/admin/sales">Ventas</a><a class="button primary" href="/admin/expenses">Gastos</a></div></div></section><section class="card tile split"><div><h3>Clientes</h3><strong id="customers-total" class="count">–</strong><a class="button primary" href="/admin/customers">Clientes</a></div><div><h3>A borrar</h3><strong id="expiring-total" class="count" title="En los próximos 30 días, a los 3 años de su último pedido">–</strong><button id="show-expiring" type="button" aria-label="Ver clientes a borrar en los próximos 30 días" disabled>A borrar</button></div></section><section class="card tile split"><h3>Descuentos</h3><div><strong id="discounts-active" class="count" title="Descuentos que se ven hoy en la web">–</strong><span class="split-note">Activos</span><a class="button primary" href="/admin/discounts">Descuentos</a></div><div><strong id="discounts-scheduled" class="count" title="Descuentos que empiezan más adelante">–</strong><span class="split-note">Programados</span></div></section><section class="card tile split"><h3>Galerías</h3><div><strong id="gallery-loose" class="count" title="Fotos sin grupo en los productos que ya tienen grupos">–</strong><span class="split-note">Fotos sin grupo</span><a class="button primary" href="/admin/gallery">Galerías</a></div><div><strong id="gallery-groups" class="count" title="Grupos de fotos de todas las fichas">–</strong><span class="split-note">Grupos</span></div></section><section class="card tile split"><h3>Avisos</h3><div><strong id="notices-active" class="count" title="Avisos que se ven hoy en la web">–</strong><span class="split-note">Activos</span><a class="button primary" href="/admin/notices">Avisos</a></div><div><strong id="sales-state" class="count word" title="Si la cesta de la web acepta pedidos hoy">–</strong><span class="split-note">Ventas</span></div></section></div><dialog id="upcoming" aria-labelledby="upcoming-title"><h3 id="upcoming-title">Fechas límite próximas</h3><p class="item-meta">Ventas sin entregar con fecha límite en los próximos 7 días; en rojo, las que ya han pasado.</p><ul id="upcoming-list" class="items"></ul><form method="dialog" class="actions"><button class="primary">Cerrar</button></form></dialog><dialog id="debtors" aria-labelledby="debtors-title"><h3 id="debtors-title">Clientes con deudas</h3><ul id="debtors-list" class="items"></ul><div class="detail-total"><span>Total</span><span id="debtors-total"></span></div><form method="dialog" class="actions"><button class="primary">Cerrar</button></form></dialog><dialog id="expiring" aria-labelledby="expiring-title"><h3 id="expiring-title">Clientes a borrar</h3><p class="item-meta">Se borran solos ese día y sus ventas quedan sin cliente. Antes, borra sus diseños del disco duro.</p><ul id="expiring-list" class="items"></ul><form method="dialog" class="actions"><button class="primary">Cerrar</button></form></dialog>`,
        `const showError=error=>{document.querySelector('#error').textContent=error.message};api('/api/admin/orders').then(({orders})=>{document.querySelector('#new-orders').textContent=orders.filter(order=>order.status==='pending'&&order.order_number.startsWith('P-')).length}).catch(showError);/* Photos without a group only count in products that already have groups. */api('/api/admin/gallery').then(({products,groups})=>{let loose=0;for(const [id,product] of Object.entries(products)){const used=new Set(groups.filter(group=>group.product_id===id).flatMap(group=>group.images));if(used.size)loose+=product.images.filter(image=>!used.has(image)).length}const node=document.querySelector('#gallery-loose');node.textContent=loose;if(loose)node.classList.add('negative');document.querySelector('#gallery-groups').textContent=groups.length}).catch(showError);api('/api/admin/notices').then(({today,notices})=>{const active=notices.filter(notice=>notice.starts_on<=today&&notice.ends_on>=today),closed=active.some(notice=>notice.close_sales),state=document.querySelector('#sales-state');document.querySelector('#notices-active').textContent=active.length;state.textContent=closed?'Cerradas':'Abiertas';state.classList.add(closed?'negative':'positive')}).catch(showError);const amount=(selector,cents,balance)=>{const node=document.querySelector(selector);node.textContent=money(cents/100);node.classList.add(balance>0?'positive':balance<0?'negative':'zero')};api('/api/admin/summary').then(summary=>{const global=summary.paid_cents-summary.expenses_cents,unassigned=summary.paid_cents-summary.recovered_cents;amount('#global-total',global,global);amount('#unassigned-total',unassigned,unassigned);/* What is owed counts against the balance, so any debt shows in red. */amount('#pending-total',summary.pending_cents,-summary.pending_cents);document.querySelector('#debtors-total').textContent=money(summary.pending_cents/100);const list=document.querySelector('#debtors-list'),button=document.querySelector('#show-debtors');for(const debtor of summary.debtors){const item=element('li'),who=element('div');who.append(element('div','item-name',debtor.name??'Sin cliente'));if(debtor.name!==null)who.append(contact(debtor.phone,debtor.instagram));item.append(who,element('span','subtotal',money(debtor.pending_cents/100)));list.append(item)}button.hidden=summary.pending_cents<=0;button.addEventListener('click',()=>document.querySelector('#debtors').showModal());const year=new Date().getFullYear(),years=document.querySelector('#years');/* A purchase paid from 27 December counts in the next year: it joins the current one. */for(const [label,test] of [[String(year),value=>value>=year],[String(year-1),value=>value===year-1],['Hasta '+(year-2),value=>value<year-1]]){const rows=summary.years.filter(row=>test(row.year)),paid=rows.reduce((total,row)=>total+row.paid_cents,0),spent=rows.reduce((total,row)=>total+row.expenses_cents,0),box=element('div','year-box'),list=element('dl');for(const [name,cents,balance] of [['Ingresos',paid,0],['Gastos',spent,0],['Balance',paid-spent,paid-spent]]){const entry=element('div'),value=element('dd',balance>0?'positive':balance<0?'negative':'',money(cents/100));entry.append(element('dt','',name),value);list.append(entry)}box.append(element('h4','',label),list);years.append(box)}document.querySelector('#customers-total').textContent=summary.customers_count;document.querySelector('#discounts-active').textContent=summary.discounts_active;document.querySelector('#discounts-scheduled').textContent=summary.discounts_scheduled;document.querySelector('#expiring-total').textContent=summary.expiring.length;const expiring=document.querySelector('#expiring-list'),expiringButton=document.querySelector('#show-expiring');for(const customer of summary.expiring){const item=element('li'),who=element('div');who.append(element('div','item-name',customer.name),contact(customer.phone,customer.instagram));item.append(who,element('span','subtotal',new Date(customer.delete_on+'T12:00:00').toLocaleDateString('es-ES')));expiring.append(item)}expiringButton.disabled=!summary.expiring.length;expiringButton.addEventListener('click',()=>document.querySelector('#expiring').showModal());const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'}),upcoming=document.querySelector('#upcoming-list'),upcomingTotal=document.querySelector('#upcoming-total'),upcomingButton=document.querySelector('#show-upcoming');upcomingTotal.textContent=summary.upcoming.length;/* A deadline already past turns the count red. */if(summary.upcoming.some(sale=>sale.deadline<today))upcomingTotal.classList.add('negative');for(const sale of summary.upcoming){const item=element('li'),who=element('div');who.append(element('div','item-name',sale.name??'Sin cliente'),element('div','item-meta','Venta '+sale.id+(sale.notes?' · '+sale.notes:'')));item.append(who,element('span','subtotal'+(sale.deadline<today?' debt':''),new Date(sale.deadline+'T12:00:00').toLocaleDateString('es-ES')));upcoming.append(item)}upcomingButton.disabled=!summary.upcoming.length;upcomingButton.addEventListener('click',()=>document.querySelector('#upcoming').showModal())}).catch(showError);`);
}

function adminOrders() {
    return adminPage('Gestión de pedidos', '<a class="back" href="/admin">‹ Panel</a>', `<section class="card intro"><h2>Pedidos web</h2><p>Consulta las solicitudes recibidas, cambia su estado o elimina pedidos de prueba y solicitudes canceladas.</p></section><p id="error" class="notice" role="status" aria-live="polite"></p><section id="orders" class="card orders" aria-label="Lista de pedidos"></section><dialog id="to-sale" aria-labelledby="to-sale-title"><form id="sale-form" class="dialog-form"><h3 id="to-sale-title"></h3><p class="item-meta hint">La venta se crea con fecha de hoy, en curso y sin pagar. Revisa los precios: los productos a consultar necesitan el precio acordado.</p><label>Cliente<select id="customer" required><option value="" selected disabled>Elige un cliente</option><option value="new">Nuevo cliente</option></select></label><fieldset id="new-customer" hidden disabled><legend>Nuevo cliente</legend><div class="grid"><label>Nombre<input id="new-name" required maxlength="100" autocomplete="off"></label><label>Teléfono<input id="new-phone" type="tel" maxlength="30" autocomplete="off" placeholder="612 345 678 o +33 …"></label><label>Instagram<input id="new-instagram" maxlength="40" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="usuario, sin la dirección"></label></div><p class="item-meta hint">Hace falta el teléfono o el Instagram, al menos uno.</p></fieldset><ul id="sale-lines" class="items"></ul><label>Envío (€)<input id="shipping" type="number" min="0" step="0.01" value="0"></label><label>Notas<textarea id="notes" maxlength="1000" rows="2"></textarea></label><label class="check"><input id="has-deadline" type="checkbox"> Añadir fecha límite</label><label id="deadline-box" hidden>Fecha límite<input id="deadline" type="date" required disabled></label><p id="sale-error" class="notice" role="status" aria-live="polite"></p><div class="actions"><strong id="sale-total"></strong><button id="sale-cancel" type="button">Cancelar</button><button class="primary" type="submit">Crear venta</button></div></form></dialog>`,
        `const statuses=${JSON.stringify([...STATUSES])},labels=${JSON.stringify(STATUS_LABELS)},ordersNode=document.querySelector('#orders'),errorNode=document.querySelector('#error');
function orderTotal(order){return order.items.every(item=>item.priceLabel)?'A consultar':money(order.total_cents/100)}
function detailFor(order){const panel=element('div','detail');const list=element('ul','items');for(const item of order.items){const row=element('li'),description=element('div'),name=element('div','item-name',item.name),meta=element('div','item-meta',item.priceLabel||money(item.unitCents/100)+' por unidad'),quantity=element('span','item-meta','Cantidad: '+item.quantity),subtotal=element('strong','subtotal',item.priceLabel?'A consultar':money(item.unitCents*item.quantity/100));description.append(name,meta);row.append(description,quantity,subtotal);list.append(row)}panel.append(list);const total=element('div','detail-total');total.append(element('span','',(order.items.some(item=>item.priceLabel)&&!order.items.every(item=>item.priceLabel)?'Subtotal estimado':'Total')+(order.no_publish?' · no publicar':'')),element('span','',orderTotal(order)));panel.append(total);return panel}
function render(orders){ordersNode.replaceChildren();if(!orders.length){ordersNode.append(element('p','empty','No hay pedidos activos.'));return}for(const order of orders){const article=element('article','order'),row=element('div','row'),toggle=element('button','toggle'),chevron=element('span','chevron','›');toggle.type='button';toggle.append(chevron,element('span','',order.order_number));toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-label','Mostrar detalles de '+order.order_number);const date=element('span','date muted',new Date(order.created_at).toLocaleString('es-ES'));const total=element('strong','price',orderTotal(order));const actions=element('div','actions'),select=element('select');select.setAttribute('aria-label','Estado de '+order.order_number);for(const status of statuses){const option=element('option','',labels[status]);option.value=status;option.selected=status===order.status;select.append(option)}/* Delivered and with nothing owed by its sale (or without a sale): it can no longer be deleted. */
const lock=()=>{remove.disabled=order.status==='delivered'&&!(order.sale_pending_cents>0);remove.title=remove.disabled?'Entregado y pagado: no se puede eliminar':''};
select.addEventListener('change',async()=>{if(!confirmStatus('El pedido '+order.order_number,order.status,select.value,order.sale_pending_cents,labels)){select.value=order.status;return}select.disabled=true;try{await api('/api/admin/orders/'+order.id,{method:'PATCH',body:JSON.stringify({status:select.value})});order.status=select.value;lock();errorNode.textContent=''}catch(error){errorNode.textContent=error.message;select.value=order.status}finally{select.disabled=false}});const remove=element('button','delete','Eliminar');lock();remove.addEventListener('click',async()=>{if(!confirm('¿Eliminar definitivamente el pedido '+order.order_number+'? Esta acción no se puede deshacer.'))return;remove.disabled=true;try{await api('/api/admin/orders/'+order.id,{method:'DELETE'});errorNode.textContent='';loadOrders()}catch(error){errorNode.textContent=error.message;remove.disabled=false}});const toSale=order.sale_id?element('a','button to-sale','Venta '+order.sale_id):element('button','primary to-sale','Pasar a ventas');if(order.sale_id){toSale.href='/admin/sales';toSale.setAttribute('aria-label','Ver ventas: '+order.order_number+' es la venta '+order.sale_id)}else{toSale.type='button';toSale.addEventListener('click',()=>openSale(order))}actions.append(select,toSale,remove);row.append(toggle,date,total,actions);article.append(row);toggle.addEventListener('click',async()=>{const expanded=toggle.getAttribute('aria-expanded')==='true';if(expanded){article.classList.remove('open');article.lastElementChild.remove();toggle.setAttribute('aria-expanded','false');return}toggle.setAttribute('aria-expanded','true');article.classList.add('open');toggle.disabled=true;try{article.append(detailFor(await api('/api/admin/orders/'+order.id)))}catch(error){article.append(element('p','notice',error.message))}finally{toggle.disabled=false}});ordersNode.append(article)}}
async function loadOrders(){ordersNode.setAttribute('aria-busy','true');try{const {orders}=await api('/api/admin/orders');render(orders);errorNode.textContent=''}catch(error){errorNode.textContent=error.message;ordersNode.replaceChildren(element('p','empty','No se pudieron cargar los pedidos.'))}finally{ordersNode.removeAttribute('aria-busy')}}
/* «Pasar a ventas»: the same customer choice as a manual sale; the Worker takes the lines from the order and creates it in progress. */
const saleDialog=document.querySelector('#to-sale'),saleForm=document.querySelector('#sale-form'),saleError=document.querySelector('#sale-error'),field=id=>document.querySelector('#'+id),cents=input=>Math.round(Number(input.value||0)*100);let saleOrder=null;
function toggleNewCustomer(){const box=field('new-customer');box.hidden=box.disabled=field('customer').value!=='new';return !box.hidden}
field('customer').addEventListener('change',()=>{if(toggleNewCustomer())field('new-name').focus()});
function toggleDeadline(){field('deadline-box').hidden=field('deadline').disabled=!field('has-deadline').checked}
field('has-deadline').addEventListener('change',()=>{toggleDeadline();if(field('has-deadline').checked){field('deadline').value||=new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'});field('deadline').focus()}});
async function loadCustomers(){const select=field('customer'),{customers}=await api('/api/admin/customers');select.replaceChildren(select.options[0],select.options[1]);for(const customer of customers){const option=element('option','',customer.name);option.value=customer.id;select.append(option)}select.value=''}
function saleTotal(){let total=cents(field('shipping'));for(const input of field('sale-lines').querySelectorAll('input'))total+=cents(input)*Number(input.dataset.quantity);field('sale-total').textContent='Total: '+money(total/100)}
saleForm.addEventListener('input',saleTotal);field('sale-cancel').addEventListener('click',()=>saleDialog.close());
async function openSale(order){saleOrder=order;saleForm.reset();saleError.textContent='';toggleNewCustomer();toggleDeadline();field('notes').value='Pedido web '+order.order_number;field('to-sale-title').textContent='Pasar '+order.order_number+' a ventas';const lines=field('sale-lines');lines.replaceChildren();for(const item of order.items){const row=element('li'),description=element('div'),price=element('input');description.append(element('div','item-name',item.name),element('div','item-meta','Cantidad: '+item.quantity+(item.priceLabel?' · '+item.priceLabel:'')));price.type='number';price.min='0';price.step='0.01';price.required=true;price.value=item.priceLabel?'':item.unitCents/100;price.dataset.quantity=item.quantity;price.placeholder='€';price.setAttribute('aria-label','Precio por unidad (€) de '+item.name);row.append(description,price);lines.append(row)}saleTotal();saleDialog.showModal();try{await loadCustomers()}catch(error){saleError.textContent=error.message}}
saleForm.addEventListener('submit',async event=>{event.preventDefault();const submit=saleForm.querySelector('[type=submit]'),customer=field('customer').value==='new'?{newCustomer:{name:field('new-name').value,phone:field('new-phone').value,instagram:field('new-instagram').value}}:{customerId:Number(field('customer').value)};submit.disabled=true;try{await api('/api/admin/orders/'+saleOrder.id+'/sale',{method:'POST',body:JSON.stringify({...customer,shippingCents:cents(field('shipping')),notes:field('notes').value,deadline:field('has-deadline').checked?field('deadline').value:null,prices:[...field('sale-lines').querySelectorAll('input')].map(cents)})});saleDialog.close();loadOrders();errorNode.textContent=await offerShippingExpense(cents(field('shipping')))}catch(error){saleError.textContent=error.message}finally{submit.disabled=false}});
loadOrders();`);
}

function adminCustomers() {
    return adminPage('Clientes', '<a class="back" href="/admin">‹ Panel</a>', `<section class="card intro"><h2>Clientes</h2><p>Los pedidos, el importe y la deuda salen de las ventas no canceladas. La deuda se cuenta venta a venta, en rojo; lo pagado de más (propina) sale aparte, en verde. Al eliminar un cliente, sus ventas se conservan sin nombre.</p></section><p id="error" class="notice" role="status" aria-live="polite"></p><div id="stats" class="tiles" aria-label="Estadísticas de clientes"></div><form id="form" class="card form"><h3 id="form-title">Nuevo cliente</h3><div class="grid"><label>Nombre<input id="name" required maxlength="100" autocomplete="off"></label><label>Teléfono<input id="phone" type="tel" maxlength="30" autocomplete="off" placeholder="612 345 678 o +33 …"></label><label>Instagram<input id="instagram" maxlength="40" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="usuario, sin la dirección"></label></div><p class="item-meta hint">Hace falta el teléfono o el Instagram, al menos uno.</p><label class="check"><input id="publish" type="checkbox" checked> Permite publicar las fotos de sus pedidos</label><div class="actions"><button class="primary" type="submit">Guardar</button><button id="cancel" type="button" hidden>Cancelar</button></div></form><section class="card list" aria-label="Lista de clientes"><div class="search"><input id="search" type="search" placeholder="Buscar por nombre" aria-label="Buscar cliente por nombre" autocomplete="off"></div><div id="list"></div></section>`,
        `const form=document.querySelector('#form'),list=document.querySelector('#list'),errorNode=document.querySelector('#error'),cancel=document.querySelector('#cancel'),fields={name:document.querySelector('#name'),phone:document.querySelector('#phone'),instagram:document.querySelector('#instagram'),publish:document.querySelector('#publish')};let editing=null;
function reset(){editing=null;form.reset();document.querySelector('#form-title').textContent='Nuevo cliente';cancel.hidden=true}
cancel.addEventListener('click',reset);
form.addEventListener('submit',async event=>{event.preventDefault();try{await api(editing?'/api/admin/customers/'+editing:'/api/admin/customers',{method:editing?'PATCH':'POST',body:JSON.stringify({name:fields.name.value,phone:fields.phone.value,instagram:fields.instagram.value,publish:fields.publish.checked})});reset();errorNode.textContent='';load()}catch(error){errorNode.textContent=error.message}});
function stats(customers){const box=document.querySelector('#stats'),tile=(title,value,text)=>{const node=element('section','card tile'),p=element('p');p.append(element('strong','count',value),element('br'),text);node.append(element('h3','',title),p);box.append(node)};box.replaceChildren();
/* Ties share the tile; a long tie shows the first three names. */
const top=key=>{const best=Math.max(0,...customers.map(customer=>customer[key])),names=customers.filter(customer=>best&&customer[key]===best).map(customer=>customer.name);return[best,names.length>3?names.slice(0,3).join(', ')+' y '+(names.length-3)+' más':names.join(', ')]};
const [orders,ordersNames]=top('orders'),[total,totalNames]=top('total_cents'),[tip,tipNames]=top('tip_cents'),buyers=customers.filter(customer=>customer.orders>0).length;
if(orders)tile('Más pedidos',String(orders),ordersNames);if(total)tile('Mayor importe',money(total/100),totalNames);if(tip)tile('Mayor propina',money(tip/100),tipNames);if(buyers)tile('Repiten',String(customers.filter(customer=>customer.orders>1).length),'de '+buyers+' clientes con pedidos')}
let allCustomers=[];
document.querySelector('#search').addEventListener('input',()=>render());
function render(){const search=plain(document.querySelector('#search').value.trim()),customers=allCustomers.filter(customer=>plain(customer.name).includes(search));list.replaceChildren();if(!customers.length){list.append(element('p','empty',allCustomers.length?'Ningún cliente coincide con la búsqueda.':'Todavía no hay clientes.'));return}const wrap=element('div','table-wrap'),table=element('table'),head=element('tr');for(const label of ['Nombre','Contacto','Publicar','Pedidos','Importe','Pagado','Deuda',''])head.append(element('th','',label));table.append(head);for(const customer of customers){const row=element('tr'),debt=element('td','num'),actions=element('td'),buttons=element('div','actions'),edit=element('button','','Editar'),remove=element('button','delete','Eliminar');edit.type=remove.type='button';edit.addEventListener('click',()=>{editing=customer.id;fields.name.value=customer.name;fields.phone.value=customer.phone;fields.instagram.value=customer.instagram;fields.publish.checked=customer.publish===1;document.querySelector('#form-title').textContent='Editar cliente';cancel.hidden=false;fields.name.focus()});remove.addEventListener('click',async()=>{if(!confirm('¿Eliminar a '+customer.name+'? Sus ventas se conservan sin nombre.'))return;try{await api('/api/admin/customers/'+customer.id,{method:'DELETE'});if(editing===customer.id)reset();load()}catch(error){errorNode.textContent=error.message}});buttons.append(edit,remove);actions.append(buttons);if(customer.pending_cents)debt.append(element('div','debt',money(customer.pending_cents/100)));if(customer.tip_cents)debt.append(element('div','tip','+'+money(customer.tip_cents/100)));if(!debt.childElementCount)debt.textContent=money(0);const contactCell=element('td');contactCell.append(contact(customer.phone,customer.instagram));row.append(element('td','',customer.name),contactCell,element('td','',customer.publish?'Sí':'No'),element('td','num',String(customer.orders)),element('td','num',money(customer.total_cents/100)),element('td','num',money(customer.paid_cents/100)),debt,actions);table.append(row)}wrap.append(table);list.append(wrap)}
async function load(){try{allCustomers=(await api('/api/admin/customers')).customers;stats(allCustomers);render()}catch(error){errorNode.textContent=error.message}}load();`);
}

function adminSales() {
    return adminPage('Ventas', '<a class="back" href="/admin">‹ Panel</a>', `<section class="card intro"><h2>Ventas</h2><p>Pedidos reales y confirmados. Cada línea guarda el nombre y el precio del día de la venta, así que cambiar el catálogo no altera las ventas pasadas. PROD_99 es el personalizado provisional.</p></section><p id="error" class="notice" role="status" aria-live="polite"></p><form id="form" class="card form"><h3>Nueva venta</h3><div class="grid"><label>Cliente<select id="customer" required><option value="" selected disabled>Elige un cliente</option><option value="new">Nuevo cliente</option></select></label><label>Fecha<input id="date" type="date" required></label><label>Estado<select id="status"></select></label></div><fieldset id="new-customer" hidden disabled><legend>Nuevo cliente</legend><div class="grid"><label>Nombre<input id="new-name" required maxlength="100" autocomplete="off"></label><label>Teléfono<input id="new-phone" type="tel" maxlength="30" autocomplete="off" placeholder="612 345 678 o +33 …"></label><label>Instagram<input id="new-instagram" maxlength="40" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="usuario, sin la dirección"></label></div><p class="item-meta hint">Hace falta el teléfono o el Instagram, al menos uno.</p></fieldset><fieldset><legend>Productos</legend><div id="lines"></div><button id="add-line" type="button">Añadir producto</button></fieldset><div class="grid"><label>Envío (€)<input id="shipping" type="number" min="0" step="0.01" value="0"></label><label>Pagado (€)<input id="paid" type="number" min="0" step="0.01" value="0"></label></div><label>Notas<textarea id="notes" maxlength="1000" rows="2"></textarea></label><label class="check"><input id="has-deadline" type="checkbox"> Añadir fecha límite</label><label id="deadline-box" hidden>Fecha límite<input id="deadline" type="date" required disabled></label><div class="actions"><strong id="form-total">Total: 0,00 €</strong><button class="primary" type="submit">Guardar venta</button></div></form><section class="card form" aria-labelledby="figures-title"><h3 id="figures-title">Siguiente número de caja</h3><div class="table-wrap"><table id="figures"></table></div><p class="item-meta hint">Al guardar una venta, cada figura con caja recibe el número libre más bajo de su tipo. Si el cliente pide otro, cámbialo en «Ver detalle».</p></section><form id="filters" class="card form" role="search" aria-label="Filtros de búsqueda"><div class="filters-head"><div><h3>Filtros de búsqueda</h3><p id="filter-count" class="item-meta" role="status" aria-live="polite"></p></div><button id="toggle-filters" class="primary" type="button" aria-expanded="false" aria-controls="filter-fields">Ver filtros</button></div><div id="filter-fields" class="filter-fields" hidden><label>Texto<input id="f-text" type="search" placeholder="Cliente, notas o producto" autocomplete="off"></label><div class="grid"><label>Fecha desde<input id="f-from" type="date"></label><label>Fecha hasta<input id="f-to" type="date"></label><label>Importe desde (€)<input id="f-min" type="number" min="0" step="0.01" inputmode="decimal"></label><label>Importe hasta (€)<input id="f-max" type="number" min="0" step="0.01" inputmode="decimal"></label></div><div class="grid"><label>Estado<select id="f-status"><option value="">Todos los estados</option></select></label><div class="field"><span>Productos</span><details class="multi"><summary id="f-products-label">Todos los productos</summary><div id="f-products" class="extras"></div></details></div></div><div class="actions"><button id="clear-filters" type="button">Borrar filtros</button></div></div></form><section class="card form" aria-labelledby="merge-title"><div class="filters-head"><div><h3 id="merge-title">Fusión de ventas</h3><p id="merge-selection-status" class="item-meta" role="status" aria-live="polite"></p></div><div class="actions"><button id="start-merge" class="primary" type="button">Fusionar ventas</button><button id="cancel-selection" type="button" hidden>Cancelar selección</button><button id="review-merge" class="primary" type="button" hidden disabled>Revisar fusión</button></div></div></section><section id="list" class="card list" aria-label="Lista de ventas"></section><dialog id="detail" aria-labelledby="detail-title"><h3 id="detail-title"></h3><ul id="detail-items" class="items"></ul><div id="detail-error" class="notice" role="status" aria-live="polite"></div><fieldset id="edit-lines" hidden><legend>Artículos de la venta</legend><div id="edit-line-rows"></div><button id="edit-add-line" type="button">Añadir producto</button><label>Envío (€)<input id="detail-shipping" type="number" min="0" step="0.01"></label></fieldset><fieldset id="merge-fields" hidden><legend>Resultado de la fusión</legend><label>Estado final<select id="merge-status"></select></label><p class="item-meta hint">Los pagos se suman y no se editan. Se conservan las cajas originales aunque haya números repetidos. Revisa los datos antes de guardar; la fusión no se puede deshacer.</p></fieldset><div id="detail-extra"></div><div class="detail-total"><span>Total</span><span id="detail-total"></span></div><p id="paid-preview" class="item-meta" hidden></p><form id="detail-form" class="dialog-form"><div id="detail-figures" class="grid"></div><label>Notas<textarea id="detail-notes" maxlength="1000" rows="3"></textarea></label><label class="check"><input id="detail-has-deadline" type="checkbox"> Con fecha límite</label><label id="detail-deadline-box" hidden>Fecha límite<input id="detail-deadline" type="date" required disabled></label><div class="actions"><button id="detail-cancel" type="button">Cerrar</button><button id="confirm-merge" type="button" hidden>Guardar fusión</button><button class="primary" type="submit">Guardar</button></div></form><form id="detail-close" method="dialog" class="actions"><button class="primary">Cerrar</button></form></dialog>`,
        `const statuses=${JSON.stringify([...SALE_STATUSES])},labels=${JSON.stringify(SALE_STATUS_LABELS)},form=document.querySelector('#form'),lines=document.querySelector('#lines'),list=document.querySelector('#list'),errorNode=document.querySelector('#error'),field=id=>document.querySelector('#'+id),cents=input=>Math.round(Number(input.value||0)*100),today=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'}),dateText=value=>new Date(value+'T12:00:00').toLocaleDateString('es-ES'),groups=new Map(),filters=field('filters'),editRows=field('edit-line-rows'),figureLabels=${JSON.stringify(Object.fromEntries(FIGURE_SERIES.map(({ key, label }) => [key, label])))};
let allSales=[],mergeMode=false,selectedSales=new Set(),mergePreview=null;
/* The next number of each type is the lowest one not in use. */
async function loadFigures(){try{const {series}=await api('/api/admin/figure-numbers'),head=element('tr'),row=element('tr');for(const {label,numbers} of series){const used=new Set(numbers);let next=1;while(used.has(next))next++;head.append(element('th','',label));row.append(element('td','',String(next)))}field('figures').replaceChildren(head,row)}catch(error){errorNode.textContent=error.message}}
for(const status of statuses)for(const select of [field('status'),field('f-status'),field('merge-status')]){const option=element('option','',labels[status]);option.value=status;select.append(option)}
field('toggle-filters').addEventListener('click',event=>{const button=event.currentTarget,open=field('filter-fields').hidden;field('filter-fields').hidden=!open;button.textContent=open?'Ocultar filtros':'Ver filtros';button.setAttribute('aria-expanded',open);if(open)field('f-text').focus()});
filters.addEventListener('input',applyFilters);filters.addEventListener('submit',event=>event.preventDefault());field('clear-filters').addEventListener('click',()=>{filters.reset();applyFilters()});
/* Both ends of the date and amount ranges are inclusive and optional; products match on PROD_XX, ignoring options and extras. */
function applyFilters(){const text=plain(field('f-text').value.trim()),from=field('f-from').value,to=field('f-to').value,min=field('f-min').value,max=field('f-max').value,status=field('f-status').value,products=[...filters.querySelectorAll('#f-products :checked')].map(box=>box.value);field('f-products-label').textContent=products.length?products.join(', '):'Todos los productos';
const base=selectedSales.size?[...selectedSales].map(id=>allSales.find(s=>s.id===id)).filter(Boolean):[],times=base.map(s=>Date.parse(s.created_at));const shown=allSales.filter(sale=>(!mergeMode||(!selectedSales.has(sale.id)&&!sale.items.some(item=>item.productId==='')&&sale.customer_id!==null&&(!base.length||sale.customer_id===base[0].customer_id&&Math.max(...times,Date.parse(sale.created_at))-Math.min(...times,Date.parse(sale.created_at))<=30*86400000))||selectedSales.has(sale.id))&&(!text||plain([sale.customer_name||'Sin cliente',sale.notes||'',...sale.items.map(item=>item.name)].join(' ')).includes(text))&&(!from||sale.sale_date>=from)&&(!to||sale.sale_date<=to)&&(min===''||sale.total_cents>=cents(field('f-min')))&&(max===''||sale.total_cents<=cents(field('f-max')))&&(!status||sale.status===status)&&(!products.length||sale.items.some(item=>products.includes(item.productId.split(/[/:]/)[0]))));field('review-merge').hidden=!mergeMode;field('review-merge').disabled=selectedSales.size<2;field('merge-selection-status').textContent=mergeMode?(selectedSales.size?selectedSales.size+' ventas seleccionadas · principal: venta '+[...selectedSales].map(id=>allSales.find(s=>s.id===id)).filter(Boolean).sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at)||a.id-b.id)[0].id:'Selecciona una venta para filtrar las compatibles.') :'';
field('filter-count').textContent=shown.length===allSales.length?'':'Mostrando '+shown.length+' de '+allSales.length+' ventas';render(shown)}
function updateTotal(){let total=cents(field('shipping'));for(const line of lines.children)total+=cents(line.querySelector('.unit'))*Number(line.querySelector('.qty').value||0);field('form-total').textContent='Total: '+money(total/100)}
function updateEditTotal(){if(!detailSale)return;const total=cents(field('detail-shipping'))+[...editRows.children].reduce((sum,line)=>sum+cents(line.querySelector('.unit'))*Number(line.querySelector('.qty').value||0),0);field('detail-total').textContent=money(total/100)}
function placeholder(text){const node=element('option','',text);node.value='';node.disabled=node.selected=true;return node}
/* Like the web: product, then its option if it has any, then the extras as checkboxes. line.dataset.id is the id the Worker prices (PROD_XX[/opcion][:extra...]). */
function addLine(target=lines){const line=element('div','line'),product=element('select'),option=element('select'),extras=element('div','extras'),qty=element('input','qty'),unit=element('input','unit'),remove=element('button','delete','Quitar');let group=null,entry=null;product.setAttribute('aria-label','Producto');option.setAttribute('aria-label','Opción');product.required=option.required=true;option.hidden=option.disabled=extras.hidden=true;product.append(placeholder('Elige un producto'));for(const item of groups.values()){const node=element('option','',item.id+' · '+item.name+(item.unavailable?' (no disponible)':''));node.value=item.id;product.append(node)}
const price=()=>{const checked=[...extras.querySelectorAll(':checked')];unit.value=entry?(Math.round(entry.price*100)+checked.reduce((sum,box)=>sum+Math.round(entry.extras[box.value].price*100),0))/100:'';line.dataset.id=entry?entry.key+checked.map(box=>':'+box.value).join(''):'';line.dataset.name=entry?entry.name+(checked.length?' (extra: '+checked.map(box=>entry.extras[box.value].label).join(', ')+')':''):'';(target===lines?updateTotal:updateEditTotal)()};
const setEntry=next=>{entry=next;line.dataset.name=entry?.name||'';extras.replaceChildren();for(const [id,extra] of Object.entries(entry?.extras||{})){const label=element('label','check'),box=element('input');box.type='checkbox';box.value=id;box.addEventListener('change',price);label.append(box,' '+extra.label+(extra.price?' (+'+money(extra.price)+')':''));extras.append(label)}extras.hidden=!extras.children.length;price()};
product.addEventListener('change',()=>{group=groups.get(product.value);option.replaceChildren(placeholder('Elige una opción'));for(const item of group.options){const node=element('option','',item.label+' ('+money(item.price)+')');node.value=item.key;option.append(node)}option.hidden=option.disabled=!group.options.length;setEntry(group.options.length?null:group.entry);if(!option.hidden)option.focus()});
option.addEventListener('change',()=>setEntry(group.options.find(item=>item.key===option.value)));
qty.type=unit.type='number';qty.min='1';qty.max='${MAX_SALE_QUANTITY}';qty.value='1';qty.required=unit.required=true;qty.setAttribute('aria-label','Cantidad');unit.min='0';unit.step='0.01';unit.setAttribute('aria-label','Precio por unidad (€)');remove.type='button';remove.addEventListener('click',()=>{line.remove();(target===lines?updateTotal:updateEditTotal)()});line.append(product,option,extras,qty,unit,remove);target.append(line);product.focus();return line}
field('add-line').addEventListener('click',addLine);form.addEventListener('input',updateTotal);
function toggleNewCustomer(){const box=field('new-customer');box.hidden=box.disabled=field('customer').value!=='new';return !box.hidden}
field('customer').addEventListener('change',()=>{if(toggleNewCustomer())field('new-name').focus()});
async function loadCustomers(){const select=field('customer'),{customers}=await api('/api/admin/customers');select.replaceChildren(select.options[0],select.options[1]);for(const customer of customers){const option=element('option','',customer.name);option.value=customer.id;select.append(option)}}
/* prefix '' is the new sale form, 'detail-' the dialog that edits an existing sale. */
function toggleDeadline(prefix=''){field(prefix+'deadline-box').hidden=field(prefix+'deadline').disabled=!field(prefix+'has-deadline').checked}
for(const prefix of ['','detail-'])field(prefix+'has-deadline').addEventListener('change',()=>{toggleDeadline(prefix);if(field(prefix+'has-deadline').checked){field(prefix+'deadline').value||=today();field(prefix+'deadline').focus()}});
function resetForm(){form.reset();field('date').value=today();lines.replaceChildren();toggleNewCustomer();toggleDeadline();updateTotal()}
form.addEventListener('submit',async event=>{event.preventDefault();if(!lines.children.length){errorNode.textContent='Añade al menos un producto.';return}const items=[...lines.children].map(line=>({id:line.dataset.id,quantity:Number(line.querySelector('.qty').value),unitCents:cents(line.querySelector('.unit'))}));const isNew=field('customer').value==='new',customer=isNew?{newCustomer:{name:field('new-name').value,phone:field('new-phone').value,instagram:field('new-instagram').value}}:{customerId:Number(field('customer').value)};try{await api('/api/admin/sales',{method:'POST',body:JSON.stringify({...customer,date:field('date').value,deadline:field('has-deadline').checked?field('deadline').value:null,status:field('status').value,shippingCents:cents(field('shipping')),paidCents:cents(field('paid')),notes:field('notes').value,items})});const shipping=cents(field('shipping'));errorNode.textContent='';resetForm();loadSales();loadFigures();errorNode.textContent=await offerShippingExpense(shipping);if(isNew)await loadCustomers()}catch(error){errorNode.textContent=error.message}});
/* Delivered with nothing owed: only the notes and the status can change. */
const locked=sale=>sale.status==='delivered'&&sale.total_cents<=sale.paid_cents;
function render(sales){list.replaceChildren();if(!sales.length){list.append(element('p','empty',allSales.length?'Ninguna venta coincide con los filtros.':'Todavía no hay ventas.'));return}const wrap=element('div','table-wrap'),table=element('table'),head=element('tr');for(const label of ['Nº','Fecha','Cliente','Productos','Total','Pagado','Deuda','Estado',''])head.append(element('th','',label));table.append(head);const base=selectedSales.size?[...selectedSales].map(id=>allSales.find(s=>s.id===id)).filter(Boolean):[],baseDates=base.map(s=>Date.parse(s.created_at));for(const sale of sales){if(mergeMode&&!base.some(s=>s.id===sale.id)&&base.length&&!(sale.customer_id===base[0].customer_id&&!sale.items.some(item=>item.productId==='')&&Math.max(...baseDates,Date.parse(sale.created_at))-Math.min(...baseDates,Date.parse(sale.created_at))<=30*86400000))continue;const fixed=sale.items.some(item=>item.productId===''),row=element('tr'),numberCell=element('td'),itemsCell=element('td'),paidCell=element('td','num'),paid=element('input'),debtCell=element('td','num'),statusCell=element('td'),select=element('select'),removeCell=element('td'),remove=element('button','delete','Eliminar');if(mergeMode){const choose=element('input');choose.type='checkbox';choose.className='sale-select';choose.checked=selectedSales.has(sale.id);choose.setAttribute('aria-label','Seleccionar venta '+sale.id);const eligible=!fixed&&sale.customer_id!==null&&(!base.length||sale.customer_id===base[0].customer_id&&[...baseDates,Date.parse(sale.created_at)].every(time=>Math.max(...baseDates,Date.parse(sale.created_at))-Math.min(...baseDates,Date.parse(sale.created_at))<=30*86400000));choose.disabled=!eligible&&!choose.checked;choose.addEventListener('change',()=>{choose.checked?selectedSales.add(sale.id):selectedSales.delete(sale.id);applyFilters()});numberCell.append(choose)}numberCell.append(document.createTextNode(String(sale.id)));const view=element('button','','Ver detalle');view.type='button';view.setAttribute('aria-label','Ver detalle de la venta '+sale.id);view.addEventListener('click',()=>showDetail(sale));itemsCell.append(view);const showDebt=paidCents=>{const debt=sale.total_cents-paidCents,cancelled=sale.status==='cancelled';debtCell.textContent=cancelled?'—':debt<0?'+'+money(-debt/100):money(debt/100);debtCell.classList.toggle('debt',!cancelled&&debt>0);debtCell.classList.toggle('tip',!cancelled&&debt<0);remove.disabled=paid.disabled=locked(sale);remove.title=paid.title=remove.disabled?'Entregada y pagada: cambia antes el estado':''};paid.type='number';paid.min='0';paid.step='0.01';paid.value=sale.paid_cents/100;paid.setAttribute('aria-label','Pagado de la venta '+sale.id);paid.addEventListener('change',async()=>{paid.disabled=true;try{await api('/api/admin/sales/'+sale.id,{method:'PATCH',body:JSON.stringify({paidCents:cents(paid)})});sale.paid_cents=cents(paid);showDebt(sale.paid_cents);errorNode.textContent=''}catch(error){errorNode.textContent=error.message;paid.value=sale.paid_cents/100}finally{paid.disabled=locked(sale)}});paidCell.append(fixed?money(sale.paid_cents/100):paid);select.setAttribute('aria-label','Estado de la venta '+sale.id);for(const status of statuses){const option=element('option','',labels[status]);option.value=status;option.selected=status===sale.status;select.append(option)}select.addEventListener('change',async()=>{if(!confirmStatus('La venta '+sale.id,sale.status,select.value,sale.total_cents-sale.paid_cents,labels)){select.value=sale.status;return}select.disabled=true;try{await api('/api/admin/sales/'+sale.id,{method:'PATCH',body:JSON.stringify({status:select.value})});sale.status=select.value;showDebt(sale.paid_cents);errorNode.textContent='';loadFigures()}catch(error){errorNode.textContent=error.message;select.value=sale.status}finally{select.disabled=false}});statusCell.append(fixed?labels[sale.status]:select);remove.type='button';remove.addEventListener('click',async()=>{if(!confirm('¿Eliminar definitivamente la venta '+sale.id+'? Esta acción no se puede deshacer.'))return;try{await api('/api/admin/sales/'+sale.id,{method:'DELETE'});loadSales();loadFigures()}catch(error){errorNode.textContent=error.message}});removeCell.append(fixed?element('span','muted','Anonimizada'):remove);showDebt(sale.paid_cents);row.append(numberCell,element('td','',dateText(sale.sale_date)),element('td','',sale.customer_name||'Sin cliente'),itemsCell,element('td','num',money(sale.total_cents/100)),paidCell,debtCell,statusCell,removeCell);table.append(row)}wrap.append(table);list.append(wrap)}
field('start-merge').addEventListener('click',()=>{mergeMode=true;selectedSales.clear();field('start-merge').hidden=true;field('cancel-selection').hidden=false;field('merge-selection-status').textContent='Selecciona al menos dos ventas del mismo cliente creadas en un intervalo máximo de 30 días.';applyFilters()});field('cancel-selection').addEventListener('click',()=>{mergeMode=false;selectedSales.clear();field('start-merge').hidden=false;field('cancel-selection').hidden=true;field('review-merge').hidden=true;field('merge-selection-status').textContent='';applyFilters()});field('review-merge').addEventListener('click',()=>{const selected=[...selectedSales].map(id=>allSales.find(s=>s.id===id)).filter(Boolean).sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at)||a.id-b.id);if(selected.length<2)return;const primary=selected[0],items=selected.flatMap(s=>s.items),figures=selected.flatMap(s=>s.figures),notes=selected.map(s=>s.notes&&('Venta '+s.id+': '+s.notes)).filter(Boolean).join('\\n');mergePreview={ids:selected.map(s=>s.id),primaryId:primary.id,paid:selected.reduce((sum,s)=>sum+s.paid_cents,0),figures};const preview={...primary,items,figures,notes,total_cents:items.reduce((sum,item)=>sum+item.unitCents*item.quantity,primary.shipping_cents),paid_cents:mergePreview.paid};showDetail(preview);field('detail-title').textContent='Revisar fusión · principal: venta '+primary.id;field('merge-fields').hidden=false;/* The least advanced status of the group. */field('merge-status').value=statuses.find(status=>selected.some(s=>s.status===status));field('confirm-merge').hidden=false;field('detail-cancel').textContent='Volver';field('paid-preview').textContent='Pagado (no editable): '+money(mergePreview.paid/100)});field('confirm-merge').addEventListener('click',async()=>{if(!mergePreview)return;const submit=field('confirm-merge');submit.disabled=true;try{const figures=[...field('detail-figures').querySelectorAll('input')].map(input=>({id:Number(input.dataset.id),number:Number(input.value)})),items=[...editRows.children].map(line=>({productId:line.dataset.id,name:line.dataset.name,quantity:Number(line.querySelector('.qty').value),unitCents:cents(line.querySelector('.unit'))}));if(!items.length)throw new Error('La venta debe conservar al menos un artículo.');await api('/api/admin/sales/'+mergePreview.primaryId+'/merge',{method:'POST',body:JSON.stringify({saleIds:mergePreview.ids,shippingCents:cents(field('detail-shipping')),status:field('merge-status').value,notes:field('detail-notes').value,deadline:field('detail-has-deadline').checked?field('detail-deadline').value:null,items,figures})});mergePreview=null;field('detail').close();field('cancel-selection').click();loadSales();loadFigures()}catch(error){field('detail-error').textContent=error.message}finally{submit.disabled=false}});function showDetail(sale){field('detail-title').textContent='Venta '+sale.id+' · '+(sale.customer_name||'Sin cliente');const items=field('detail-items'),extra=field('detail-extra');items.replaceChildren();editRows.replaceChildren();for(const item of sale.items){const line=element('div','line detail-line'),name=element('span','item-name',item.name),qtyLabel=element('label','detail-line-field','Cantidad'),qty=element('input','qty'),unitLabel=element('label','detail-line-field','Precio por unidad (€)'),unit=element('input','unit'),remove=element('button','delete','Quitar');line.dataset.id=item.productId;line.dataset.name=item.name;qty.type='number';qty.min='1';qty.max='${MAX_SALE_QUANTITY}';qty.value=item.quantity;qty.required=true;qty.setAttribute('aria-label','Cantidad de '+item.name);qtyLabel.append(qty);unit.type='number';unit.min='0';unit.step='0.01';unit.value=item.unitCents/100;unit.readOnly=!mergePreview;unit.setAttribute('aria-label','Precio histórico por unidad de '+item.name);unitLabel.append(unit);remove.type='button';remove.addEventListener('click',()=>{line.remove();updateEditTotal()});qty.addEventListener('input',updateEditTotal);unit.addEventListener('input',updateEditTotal);line.append(name,qtyLabel,unitLabel,remove);editRows.append(line)}for(const item of sale.items){const row=element('li'),description=element('div'),[,name,extras]=item.name.match(/^(.*?)(?: \\(extra: (.*)\\))?$/);description.append(element('div','item-name',name));if(extras)description.append(element('div','item-meta',(extras.includes(', ')?'Extras: ':'Extra: ')+extras));row.append(description,element('span','item-meta','Cantidad: '+item.quantity),element('strong','subtotal',money(item.unitCents*item.quantity/100)));items.append(row)}/* Notes and deadline are editable, except in anonymised sales, which only show them. */
const fixed=sale.items.some(item=>item.productId===''),editable=mergePreview||(!fixed&&sale.status!=='delivered'&&sale.status!=='cancelled'&&!locked(sale));detailSale=sale;field('edit-lines').hidden=!editable;items.hidden=editable;field('edit-add-line').onclick=()=>addLine(editRows);field('detail-shipping').value=sale.shipping_cents/100;field('detail-shipping').disabled=!editable;field('detail-shipping').oninput=updateEditTotal;const figures=field('detail-figures');figures.replaceChildren();for(const figure of sale.figures){const label=element('label','','Nº caja · '+figureLabels[figure.series]),input=element('input');input.type='number';input.min='1';input.max='99999';input.step='1';input.required=true;input.value=figure.number;input.dataset.id=figure.id;label.append(input);figures.append(label)}figures.hidden=!sale.figures.length;field('detail-form').hidden=fixed;field('detail-close').hidden=!fixed;field('detail-error').textContent='';field('detail-notes').value=sale.notes||'';field('detail-has-deadline').checked=!!sale.deadline;field('detail-deadline').value=sale.deadline||'';toggleDeadline('detail-');const lock=!fixed&&!mergePreview&&locked(sale);field('detail-error').textContent='';field('merge-fields').hidden=true;field('paid-preview').hidden=!mergePreview;field('confirm-merge').hidden=!mergePreview;field('detail-form').querySelector('button.primary').hidden=!!mergePreview;field('detail-cancel').textContent=mergePreview?'Volver':'Cerrar';field('detail-has-deadline').parentElement.hidden=lock;if(lock)field('detail-deadline-box').hidden=field('detail-deadline').disabled=true;
extra.replaceChildren();if(fixed&&sale.figures.length)extra.append(element('p','','Nº caja: '+sale.figures.map(figure=>figureLabels[figure.series]+' '+figure.number).join(', ')));if(fixed&&sale.notes)extra.append(element('p','','Notas: '+sale.notes));if((fixed||lock)&&sale.deadline)extra.append(element('p','','Fecha límite: '+dateText(sale.deadline)));if(sale.shipping_cents){const shipping=element('div','detail-total');shipping.append(element('span','','Envío'),element('span','',money(sale.shipping_cents/100)));extra.append(shipping)}field('detail-total').textContent=money(sale.total_cents/100);field('detail').showModal()}
let detailSale=null;field('detail-cancel').addEventListener('click',()=>field('detail').close());field('detail').addEventListener('close',()=>{mergePreview=null;field('paid-preview').hidden=true;field('confirm-merge').hidden=true;field('detail-form').querySelector('button.primary').hidden=false;field('detail-cancel').textContent='Cerrar'});
field('detail-form').addEventListener('submit',async event=>{event.preventDefault();if(mergePreview)return;const submit=event.submitter;submit.disabled=true;try{for(const input of field('detail-figures').querySelectorAll('input')){const figure=detailSale.figures.find(item=>item.id===Number(input.dataset.id));if(Number(input.value)!==figure.number){await api('/api/admin/figure-numbers/'+figure.id,{method:'PATCH',body:JSON.stringify({number:Number(input.value)})});figure.number=Number(input.value)}}const body=locked(detailSale)?{notes:field('detail-notes').value}:{notes:field('detail-notes').value,deadline:field('detail-has-deadline').checked?field('detail-deadline').value:null};if(!field('edit-lines').hidden){body.shippingCents=cents(field('detail-shipping'));body.items=[...editRows.children].map(line=>({productId:line.dataset.id,name:line.dataset.name,quantity:Number(line.querySelector('.qty').value),unitCents:cents(line.querySelector('.unit'))}));if(!body.items.length)throw new Error('La venta debe conservar al menos un artículo.')}await api('/api/admin/sales/'+detailSale.id,{method:'PATCH',body:JSON.stringify(body)});field('detail').close();loadSales();loadFigures();/* Only a changed shipping asks again, for its whole new amount. */if(body.shippingCents!==undefined&&body.shippingCents!==detailSale.shipping_cents)errorNode.textContent=await offerShippingExpense(body.shippingCents)}catch(error){field('detail-error').textContent=error.message}finally{submit.disabled=false}});
async function loadSales(){try{allSales=(await api('/api/admin/sales')).sales;applyFilters()}catch(error){errorNode.textContent=error.message}}
/* shortcut: the option label is split from the entry name («Producto – Opción») at its last « – »; add the label to catalog.json if an option label ever contains one. */
Promise.all([api('/api/admin/catalog'),loadCustomers()]).then(([{catalog}])=>{for(const [key,entry] of Object.entries(catalog)){const [id,optionId]=key.split('/'),cut=entry.name.lastIndexOf(' – '),item={...entry,key,label:entry.name.slice(cut+3)};if(!groups.has(id))groups.set(id,{id,name:optionId?entry.name.slice(0,cut):entry.name,unavailable:entry.unavailable===true,options:[]});if(optionId)groups.get(id).options.push(item);else groups.get(id).entry=item}for(const item of [...groups.values()].sort((a,b)=>a.id.localeCompare(b.id))){const label=element('label','check'),box=element('input');box.type='checkbox';box.value=item.id;label.append(box,' '+item.id+' · '+item.name);field('f-products').append(label)}resetForm()}).catch(error=>{errorNode.textContent=error.message});loadSales();loadFigures();`);
}

// Months are YYYY-MM. payMonth: from payday (day 27) on, spending counts for the next month.
const MONTH_HELPERS = "const monthText=month=>{const text=new Date(month+'-15T12:00:00').toLocaleDateString('es-ES',{month:'long',year:'numeric'});return text[0].toUpperCase()+text.slice(1)},shiftMonth=(month,delta)=>{const [year,value]=month.split('-').map(Number),index=year*12+value-1+delta;return Math.floor(index/12)+'-'+String(index%12+1).padStart(2,'0')},payMonth=()=>{const [year,month,day]=new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'}).split('-');return shiftMonth(year+'-'+month,Number(day)>=27?1:0)},cents=input=>Math.round(Number(input.value||0)*100),field=id=>document.querySelector('#'+id),errorNode=field('error');";

function adminExpenses() {
    return adminPage('Gastos', '<a class="back" href="/admin">‹ Panel</a>', `<section class="card intro"><h2>Gastos</h2><p>Compras, envíos que pagas tú e intereses de préstamos. Cada gasto se reparte en plazos: el mes de cada plazo es el de la nómina (desde el día 27 cuenta el mes siguiente) y es el que aparece en Amortización.</p></section><p id="error" class="notice" role="status" aria-live="polite"></p><form id="form" class="card form"><h3>Nuevo gasto</h3><div class="grid"><div><label>Nombre<input id="name" required maxlength="100" autocomplete="off"></label><div id="suggestions" class="suggestions" role="group" aria-label="Gastos con un nombre parecido" hidden></div></div><label>Tipo<select id="type" required><option value="" selected disabled>Elige un tipo</option></select></label><label>Cantidad<input id="quantity" type="number" min="1" max="100000" step="1" value="1" required></label><label>Importe total (€)<input id="total" type="number" min="0.01" step="0.01" required></label></div><fieldset><legend>Plazos</legend><div id="advances"></div><p id="advances-sum" class="item-meta" hidden></p><button id="add-advance" type="button">Añadir plazo</button></fieldset><div class="actions"><button class="primary" type="submit">Guardar gasto</button></div></form><div class="card search"><input id="search" type="search" placeholder="Buscar por nombre" aria-label="Buscar gasto por nombre" autocomplete="off"></div><section id="list" class="list years" aria-label="Gastos por año"></section><dialog id="detail" aria-labelledby="detail-title"><h3 id="detail-title"></h3><ul id="detail-items" class="items"></ul><form id="add-form" class="dialog-form"><h4>Añadir compra</h4><p id="add-hint" class="item-meta hint"></p><div class="grid"><label>Cantidad<input id="add-quantity" type="number" min="1" max="100000" step="1" value="1" required></label><label>Importe (€)<input id="add-total" type="number" min="0.01" step="0.01" required></label></div><p id="add-error" class="notice" role="status" aria-live="polite"></p><div class="actions"><button id="detail-cancel" type="button" autofocus>Cerrar</button><button class="primary" type="submit">Añadir compra</button></div></form></dialog>`,
        `${MONTH_HELPERS}const types=${JSON.stringify(EXPENSE_TYPE_LABELS)},form=field('form'),rows=field('advances'),list=field('list'),months=[];
for(let month='2025-01';month<=shiftMonth(payMonth(),${MAX_ADVANCES});month=shiftMonth(month,1))months.push(month);
for(const [value,label] of Object.entries(types)){const option=element('option','',label);option.value=value;field('type').append(option)}
/* A single plazo always follows the total; with several, the user can adjust each amount and the sum must match. */
function check(){const single=rows.children.length===1,sum=[...rows.querySelectorAll('.amount')].reduce((total,input)=>total+cents(input),0),total=cents(field('total')),node=field('advances-sum');for(const row of rows.children){row.querySelector('.amount').readOnly=single;row.querySelector('.delete').hidden=single}node.hidden=single;node.textContent='Suma de los plazos: '+money(sum/100)+' de '+money(total/100);node.classList.toggle('debt',sum!==total);return sum===total}
function split(){const total=cents(field('total')),amounts=[...rows.querySelectorAll('.amount')],share=Math.floor(total/amounts.length);amounts.forEach((input,index)=>{input.value=total?(index===amounts.length-1?total-share*index:share)/100:''});check()}
function addAdvance(){const last=rows.lastElementChild,row=element('div','advance'),select=element('select','month'),amount=element('input','amount'),remove=element('button','delete','Quitar');select.setAttribute('aria-label','Mes del plazo');for(const month of months){const option=element('option','',monthText(month));option.value=month;select.append(option)}select.value=last?shiftMonth(last.querySelector('.month').value,1):payMonth();amount.type='number';amount.min='0.01';amount.step='0.01';amount.required=true;amount.setAttribute('aria-label','Importe del plazo (€)');remove.type='button';remove.addEventListener('click',()=>{row.remove();split()});row.append(select,amount,remove);rows.append(row);split()}
field('add-advance').addEventListener('click',addAdvance);field('total').addEventListener('input',split);rows.addEventListener('input',check);
function resetForm(){form.reset();rows.replaceChildren();addAdvance();field('suggestions').hidden=true}
/* Existing names with a word in common, so a typo does not start a second line for the same thing; picking one also fills its type. */
function suggest(){const box=field('suggestions'),words=plain(field('name').value).split(/\\s+/).filter(word=>word.length>=3),known=new Map();for(const expense of allExpenses){const key=plain(expense.name)+'|'+expense.type;if(!known.has(key)&&words.some(word=>plain(expense.name).includes(word)))known.set(key,expense)}box.replaceChildren();for(const expense of [...known.values()].slice(0,6)){const pick=element('button','',expense.name+' · '+types[expense.type]);pick.type='button';pick.addEventListener('click',()=>{field('name').value=expense.name;field('type').value=expense.type;box.hidden=true;field('quantity').focus()});box.append(pick)}box.hidden=!box.children.length}
field('name').addEventListener('input',suggest);field('search').addEventListener('input',()=>render());
form.addEventListener('submit',async event=>{event.preventDefault();if(!check()){errorNode.textContent='Los plazos deben sumar el importe total.';return}try{await api('/api/admin/expenses',{method:'POST',body:JSON.stringify({name:field('name').value,type:field('type').value,quantity:Number(field('quantity').value),totalCents:cents(field('total')),advances:[...rows.children].map(row=>({month:row.querySelector('.month').value,amountCents:cents(row.querySelector('.amount'))}))})});errorNode.textContent='';resetForm();load()}catch(error){errorNode.textContent=error.message}});
/* Like STOCK_AÑO in the Excel: one line per name and type in each year, adding up the purchases. */
let allExpenses=[],detailGroup=null;
function render(){const search=plain(field('search').value.trim()),expenses=allExpenses.filter(expense=>plain(expense.name).includes(search));list.replaceChildren();if(!expenses.length){list.append(element('p','card empty',allExpenses.length?'Ningún gasto coincide con la búsqueda.':'Todavía no hay gastos.'));return}const years=new Map();for(const expense of expenses){if(!years.has(expense.year))years.set(expense.year,new Map());const groups=years.get(expense.year),key=expense.name.toLowerCase()+'|'+expense.type;if(!groups.has(key))groups.set(key,{name:expense.name,type:expense.type,quantity:0,total:0,purchases:[]});const group=groups.get(key);group.quantity+=expense.quantity;group.total+=expense.total_cents;group.purchases.push(expense)}
for(const [year,groups] of years){const section=element('section','card'),heading=element('h3','year'),wrap=element('div','table-wrap'),table=element('table'),head=element('tr');let total=0;for(const group of groups.values())total+=group.total;heading.append(element('span','',String(year)),element('span','',money(total/100)));for(const label of ['Nombre','Tipo','Cantidad','Total','Precio/ud',''])head.append(element('th','',label));table.append(head);for(const group of groups.values()){const row=element('tr'),cell=element('td'),view=element('button','','Compras ('+group.purchases.length+')');view.type='button';view.addEventListener('click',()=>showDetail(year,group));cell.append(view);row.append(element('td','',group.name),element('td','',types[group.type]),element('td','num',String(group.quantity)),element('td','num',money(group.total/100)),element('td','num',(group.total/group.quantity/100).toLocaleString('es-ES',{style:'currency',currency:'EUR',maximumFractionDigits:4})),cell);table.append(row)}wrap.append(table);section.append(heading,wrap);list.append(section)}}
function showDetail(year,group){field('detail-title').textContent=group.name+' · '+year;detailGroup=group;field('add-form').reset();field('add-error').textContent='';const month=payMonth();field('add-hint').textContent='Se suma como una compra más, en un solo plazo: '+monthText(month)+(Number(month.slice(0,4))!==year?', así que aparecerá en la tarjeta de '+month.slice(0,4):'')+'. Para repartirla en varios plazos, usa «Nuevo gasto».';const items=field('detail-items');items.replaceChildren();for(const purchase of group.purchases){const row=element('li'),description=element('div'),remove=element('button','delete','Eliminar');remove.type='button';remove.addEventListener('click',async()=>{if(!confirm('¿Eliminar esta compra de '+group.name+' y sus plazos? Esta acción no se puede deshacer.'))return;field('detail').close();try{await api('/api/admin/expenses/'+purchase.id,{method:'DELETE'});load()}catch(error){errorNode.textContent=error.message}});description.append(element('div','item-name','Cantidad: '+purchase.quantity),element('div','item-meta',purchase.advances.map(advance=>monthText(advance.month)+': '+money(advance.amountCents/100)).join(' · ')),remove);row.append(description,element('strong','subtotal',money(purchase.total_cents/100)));items.append(row)}field('detail').showModal()}
field('detail-cancel').addEventListener('click',()=>field('detail').close());
field('add-form').addEventListener('submit',async event=>{event.preventDefault();const submit=event.submitter,totalCents=cents(field('add-total'));submit.disabled=true;try{await api('/api/admin/expenses',{method:'POST',body:JSON.stringify({name:detailGroup.name,type:detailGroup.type,quantity:Number(field('add-quantity').value),totalCents,advances:[{month:payMonth(),amountCents:totalCents}]})});field('detail').close();load()}catch(error){field('add-error').textContent=error.message}finally{submit.disabled=false}});
async function load(){try{allExpenses=(await api('/api/admin/expenses')).expenses;render()}catch(error){errorNode.textContent=error.message}}resetForm();load();`);
}

function adminAmortization() {
    return adminPage('Amortización', '<a class="back" href="/admin">‹ Panel</a>', `<section class="card intro"><h2>Amortización</h2><p>Lo adelantado cada mes en gastos y lo recuperado al repartir lo cobrado de las ventas. «Restante» es lo que falta por recuperar de ese mes.</p></section><p id="error" class="notice" role="status" aria-live="polite"></p><div class="tiles"><section class="card tile"><h3>Cobrado sin repartir</h3><p><strong id="unassigned" class="count">–</strong><br>cobrado de las ventas que aún no has repartido entre los meses</p></section><section class="card tile"><h3>Por recuperar</h3><p><strong id="pending" class="count">–</strong><br>suma de lo que queda en cada mes</p></section></div><form id="form" class="card form"><h3>Repartir cobro</h3><div class="grid"><label>Mes<select id="month" required><option value="" selected disabled>Elige un mes</option></select></label><label>Importe (€)<input id="amount" type="number" min="0.01" step="0.01" required></label><label>Nota<input id="notes" maxlength="200" autocomplete="off"></label></div><div class="actions"><span id="form-note" class="item-meta"></span><button class="primary" type="submit">Guardar</button></div></form><section id="list" class="list years" aria-label="Meses por año"></section><dialog id="detail" aria-labelledby="detail-title"><h3 id="detail-title"></h3><ul id="detail-items" class="items"></ul><div class="detail-total"><span>Restante</span><span id="detail-rest"></span></div><form method="dialog" class="actions"><button class="primary" autofocus>Cerrar</button></form></dialog>`,
        `${MONTH_HELPERS}const form=field('form'),list=field('list');let months=[],available=0;
const amount=(node,value,balance)=>{node.textContent=money(value/100);node.classList.remove('positive','zero','negative');node.classList.add(balance>0?'positive':balance<0?'negative':'zero')},rest=entry=>entry.advanced-entry.recovered;
function render({advances,recoveries,paid_cents}){const byMonth=new Map(),get=month=>{if(!byMonth.has(month))byMonth.set(month,{month,advanced:0,recovered:0,advances:[],recoveries:[]});return byMonth.get(month)};for(const advance of advances){const entry=get(advance.month);entry.advanced+=advance.amount_cents;entry.advances.push(advance)}for(const recovery of recoveries){const entry=get(recovery.month);entry.recovered+=recovery.amount_cents;entry.recoveries.push(recovery)}months=[...byMonth.values()].sort((a,b)=>b.month.localeCompare(a.month));
const recovered=recoveries.reduce((total,recovery)=>total+recovery.amount_cents,0),pending=months.reduce((total,entry)=>total+Math.max(rest(entry),0),0);available=paid_cents-recovered;amount(field('unassigned'),available,available);/* What is still to recover counts against the balance, like «Por pagar». */amount(field('pending'),pending,-pending);
/* Only months with something left, so a month cannot go negative; nothing can be shared out without collected money. */const select=field('month'),open=months.filter(entry=>rest(entry)>0).reverse();select.replaceChildren(select.options[0]);for(const control of form.elements)control.disabled=available<=0||!open.length;field('form-note').textContent=available<=0?'No hay cobrado sin repartir.':open.length?'Disponible para repartir: '+money(available/100)+'.':'No quedan meses por recuperar.';for(const entry of open){const option=element('option','',monthText(entry.month)+' · quedan '+money(rest(entry)/100));option.value=entry.month;select.append(option)}
list.replaceChildren();if(!months.length){list.append(element('p','card empty','Todavía no hay meses con gastos.'));return}const years=new Map();for(const entry of months){const year=entry.month.slice(0,4);if(!years.has(year))years.set(year,[]);years.get(year).push(entry)}
for(const [year,entries] of years){const section=element('section','card'),wrap=element('div','table-wrap'),table=element('table'),head=element('tr'),advanced=entries.reduce((total,entry)=>total+entry.advanced,0),recovered=entries.reduce((total,entry)=>total+entry.recovered,0);for(const label of ['Mes','Adelantado','Recuperado','Restante',''])head.append(element('th','',label));table.append(head);for(const entry of entries){const row=element('tr'),cell=element('td'),view=element('button','','Ver');view.type='button';view.setAttribute('aria-label','Ver '+monthText(entry.month));view.addEventListener('click',()=>showDetail(entry));cell.append(view);row.append(element('td','',monthText(entry.month).split(' ')[0]),element('td','num',money(entry.advanced/100)),element('td','num',money(entry.recovered/100)),element('td','num'+(rest(entry)>0?' debt':''),money(rest(entry)/100)),cell);table.append(row)}const heading=element('h3','year');heading.append(element('span','',year),element('span',advanced>recovered?'debt':'','Restante: '+money((advanced-recovered)/100)));wrap.append(table);section.append(heading,wrap);list.append(section)}}
function showDetail(entry){field('detail-title').textContent=monthText(entry.month);const items=field('detail-items');items.replaceChildren();for(const advance of entry.advances){const row=element('li'),description=element('div');description.append(element('div','item-name',advance.name),element('div','item-meta','Adelantado'));row.append(description,element('strong','subtotal',money(advance.amount_cents/100)));items.append(row)}for(const recovery of entry.recoveries){const row=element('li'),description=element('div'),remove=element('button','delete','Eliminar');remove.type='button';remove.addEventListener('click',async()=>{if(!confirm('¿Eliminar este reparto de '+money(recovery.amount_cents/100)+'?'))return;field('detail').close();try{await api('/api/admin/recoveries/'+recovery.id,{method:'DELETE'});load()}catch(error){errorNode.textContent=error.message}});description.append(element('div','item-name',recovery.notes||'Cobro repartido'),element('div','item-meta','Recuperado'),remove);row.append(description,element('strong','subtotal','−'+money(recovery.amount_cents/100)));items.append(row)}field('detail-rest').textContent=money(rest(entry)/100);field('detail').showModal()}
const limit=()=>{const entry=months.find(item=>item.month===field('month').value);return entry?Math.min(rest(entry),available):0};
field('month').addEventListener('change',()=>{field('amount').max=limit()/100;field('amount').value=limit()/100});
form.addEventListener('submit',async event=>{event.preventDefault();if(cents(field('amount'))>limit()){errorNode.textContent='Como mucho puedes repartir '+money(limit()/100)+' en ese mes.';return}try{await api('/api/admin/recoveries',{method:'POST',body:JSON.stringify({month:field('month').value,amountCents:cents(field('amount')),notes:field('notes').value})});errorNode.textContent='';form.reset();load()}catch(error){errorNode.textContent=error.message}});
async function load(){try{render(await api('/api/admin/amortization'))}catch(error){errorNode.textContent=error.message}}load();`);
}

function adminDiscounts() {
    return adminPage('Descuentos', '<a class="back" href="/admin">‹ Panel</a>', `<section class="card intro"><h2>Descuentos</h2><p>Un descuento baja el precio de un producto en todas sus opciones durante el mismo periodo; los extras son opcionales. La web muestra el precio rebajado y, debajo, hasta cuándo dura y el precio normal de después. Empieza a las 00:00 del primer día y acaba a las 23:59 del último, en hora de España. Los pasados se guardan como registro.</p></section><p id="error" class="notice" role="status" aria-live="polite"></p><form id="form" class="card form"><h3>Nuevo descuento</h3><div class="grid"><label>Producto<select id="product" required><option value="" selected disabled>Elige un producto</option></select></label><label>Periodo<select id="period"><option value="7">7 días</option><option value="15">15 días</option><option value="30">30 días</option><option value="custom">Personalizado</option></select></label></div><div id="custom" class="grid" hidden><label>Desde<input id="starts" type="date" required disabled></label><label>Hasta (incluido)<input id="ends" type="date" required disabled></label></div><fieldset id="variants" hidden><legend>Precio rebajado (€)</legend><div id="variant-rows"></div><p id="extras-hint" class="item-meta hint" hidden>Los extras son opcionales: si los dejas en blanco, mantienen su precio normal.</p></fieldset><p id="summary" class="item-meta hint" role="status" aria-live="polite"></p><div class="actions"><button class="primary" type="submit">Guardar descuento</button></div></form><section id="list" class="list years" aria-label="Descuentos"></section>`,
        `const field=id=>document.querySelector('#'+id),errorNode=field('error'),form=field('form'),list=field('list'),cents=input=>Math.round(Number(input.value||0)*100),dateText=value=>new Date(value+'T12:00:00').toLocaleDateString('es-ES'),addDays=(date,days)=>{const next=new Date(date+'T12:00:00Z');next.setUTCDate(next.getUTCDate()+days);return next.toISOString().slice(0,10)};let today='',targets=[];
/* 7, 15 or 30 days count today as the first one. */
function range(){return field('period').value==='custom'?[field('starts').value,field('ends').value]:[today,addDays(today,Number(field('period').value)-1)]}
function update(){const custom=field('period').value==='custom',[from,to]=range();field('custom').hidden=!custom;field('starts').disabled=field('ends').disabled=!custom;field('summary').textContent=from&&to?(from>to?'La fecha de inicio es posterior a la de fin.':'Del '+dateText(from)+' al '+dateText(to)+', ambos incluidos.'):''}
/* One line per option of the chosen product (required) and per paid extra (optional). */
function showVariants(){const rows=field('variant-rows'),items=targets.filter(item=>item.product===field('product').value);rows.replaceChildren();for(const item of items){const label=element('label','variant'),input=element('input');label.append(element('span','',item.label||'Precio'),element('span','item-meta','Normal: '+money(item.cents/100)));input.type='number';input.min='0';input.step='0.01';input.inputMode='decimal';input.max=(item.cents-1)/100;input.required=!item.extra;input.placeholder=item.extra?'Opcional':'€';input.dataset.key=item.key;input.setAttribute('aria-label','Precio rebajado (€) de '+(item.label||item.productName));label.append(input);rows.append(label)}field('variants').hidden=!items.length;field('extras-hint').hidden=!items.some(item=>item.extra)}
field('product').addEventListener('change',()=>{showVariants();field('variant-rows').querySelector('input')?.focus()});
form.addEventListener('input',update);
form.addEventListener('submit',async event=>{event.preventDefault();const submit=event.submitter,[startsOn,endsOn]=range(),prices=Object.fromEntries([...field('variant-rows').querySelectorAll('input')].filter(input=>input.value!=='').map(input=>[input.dataset.key,cents(input)]));submit.disabled=true;try{await api('/api/admin/discounts',{method:'POST',body:JSON.stringify({product:field('product').value,startsOn,endsOn,prices})});errorNode.textContent='';reset();load()}catch(error){errorNode.textContent=error.message}finally{submit.disabled=false}});
function reset(){form.reset();for(const id of ['starts','ends']){field(id).value=today;field(id).min=today}showVariants();update()}
/* The name comes from the catalog, or from the saved rows if the product is gone; each row shows its variant without the product name. */
const productName=group=>targets.find(item=>item.product===group.product)?.productName??group.rows[0].name.split(' – ')[0].replace(/ \\(extra: .*\\)$/,''),variantName=(row,name)=>row.name.startsWith(name+' – ')?row.name.slice(name.length+3):row.name===name?'Precio':row.name.startsWith(name+' (')?row.name.slice(name.length+2,-1).replace(/^e/,'E'):row.name;
/* A discount is every row of a product with the same dates; it is deleted as a whole. Scheduled ones first by the day they start; past ones are a record. */
function render(discounts){const groups=new Map();for(const row of discounts){const key=row.product+'|'+row.starts_on+'|'+row.ends_on;if(!groups.has(key))groups.set(key,{id:row.id,product:row.product,starts_on:row.starts_on,ends_on:row.ends_on,rows:[]});groups.get(key).rows.push(row)}list.replaceChildren();for(const [title,test,order] of [['Activos',item=>item.starts_on<=today&&item.ends_on>=today,(a,b)=>a.ends_on.localeCompare(b.ends_on)||a.product.localeCompare(b.product)],['Programados',item=>item.starts_on>today,(a,b)=>a.starts_on.localeCompare(b.starts_on)||a.product.localeCompare(b.product)],['Pasados',item=>item.ends_on<today,(a,b)=>b.ends_on.localeCompare(a.ends_on)||a.product.localeCompare(b.product)]]){const shown=[...groups.values()].filter(test).sort(order),section=element('section','card'),heading=element('h3','year');heading.append(element('span','',title),element('span','muted',String(shown.length)));section.append(heading);if(!shown.length)section.append(element('p','empty',title==='Pasados'?'Todavía no ha terminado ningún descuento.':'No hay ninguno.'));for(const group of shown){const name=productName(group),box=element('div','discount-group'),head=element('div','discount-head'),about=element('div'),items=element('ul','items');about.append(element('div','item-name',group.product+' · '+name),element('div','item-meta','Del '+dateText(group.starts_on)+' al '+dateText(group.ends_on)));head.append(about);if(group.ends_on>=today){const remove=element('button','delete','Eliminar');remove.type='button';remove.setAttribute('aria-label','Eliminar el descuento de '+name);remove.addEventListener('click',async()=>{if(!confirm('¿Eliminar el descuento de '+name+' en todas sus opciones? '+(group.starts_on<=today?'La web vuelve al precio normal en un minuto como mucho.':'No llegará a aplicarse.')))return;remove.disabled=true;try{await api('/api/admin/discounts/'+group.id,{method:'DELETE'});errorNode.textContent='';load()}catch(error){errorNode.textContent=error.message;remove.disabled=false}});head.append(remove)}for(const row of group.rows.sort((a,b)=>a.id-b.id)){const item=element('li');item.append(element('div','',variantName(row,name)),element('span','item-meta','Normal: '+money(row.regular_cents/100)),element('strong','subtotal',money(row.price_cents/100)));items.append(item)}box.append(head,items);section.append(box)}list.append(section)}}
async function load(){try{const data=await api('/api/admin/discounts'),select=field('product'),chosen=select.value,first=!today;today=data.today;targets=data.targets;select.replaceChildren(select.options[0]);for(const product of new Set(targets.map(item=>item.product))){const option=element('option','',product+' · '+targets.find(item=>item.product===product).productName);option.value=product;select.append(option)}select.value=targets.some(item=>item.product===chosen)?chosen:'';if(first)reset();else{showVariants();update()}render(data.discounts)}catch(error){errorNode.textContent=error.message}}
load();`);
}

function adminGallery() {
    return adminPage('Galerías', '<a class="back" href="/admin">‹ Panel</a>', `<section class="card intro"><h2>Galerías</h2><p>Agrupa las fotos de la ficha de un producto («1 persona», «2 personas»…) para que se puedan filtrar en la web. «Todo» las muestra todas, en el orden de la ficha. Cada foto puede estar en un solo grupo; las que no tienen grupo solo salen en «Todo». Las fotos se añaden, se quitan y se ordenan en Pages CMS.</p></section><p id="error" class="notice" role="status" aria-live="polite"></p><section class="card form"><label>Producto<select id="product"><option value="" selected disabled>Elige un producto</option></select></label><p id="status" class="item-meta hint" role="status" aria-live="polite"></p></section><section id="unassigned" class="card form" hidden><h3>Fotos sin grupo <span id="unassigned-count" class="debt"></span></h3><p class="item-meta hint">Solo salen en «Todo». Añádelas a un grupo, o déjalas así si no encajan en ninguno.</p><div id="unassigned-thumbs" class="thumbs"></div></section><div id="groups" class="list years"></div><form id="form" class="card form" hidden><h3 id="form-title">Nuevo grupo</h3><label>Nombre<input id="label" required maxlength="60" autocomplete="off" placeholder="Por ejemplo: 2 personas"></label><label id="option-box" hidden>Opción de compra<select id="option"><option value="">Ninguna</option></select></label><p id="option-hint" class="item-meta hint" hidden>Al elegir esta opción en la ficha, la galería pasa sola a este grupo. Cada opción puede estar en un solo grupo.</p><fieldset><legend>Fotos del grupo</legend><div id="pick" class="thumbs"></div><p class="item-meta hint">Las fotos atenuadas ya están en otro grupo; para pasarlas a este, quítalas antes de aquel.</p></fieldset><div class="actions"><button id="cancel" type="button" hidden>Cancelar</button><button class="primary" type="submit">Guardar grupo</button></div></form>`,
        `const field=id=>document.querySelector('#'+id),errorNode=field('error'),form=field('form'),select=field('product'),fileName=image=>image.split('/').pop();let site='',products={},groups=[],editing=null;
/* A photo thumbnail from the web; with a checkbox when choosing the photos of a group. */
function thumb(image,{checked=false,disabled=false,note=''}={},pick=false){const node=element(pick?'label':'div','thumb'),img=element('img');img.src=site+image;img.alt=fileName(image);img.loading='lazy';node.append(img);if(pick){const box=element('input');box.type='checkbox';box.value=image;box.checked=checked;box.disabled=disabled;box.setAttribute('aria-label','Foto '+fileName(image)+(note?', '+note:''));node.prepend(box)}if(note)node.append(element('small','',note));return node}
function resetForm(){editing=null;form.reset();field('form-title').textContent='Nuevo grupo';field('cancel').hidden=true}
function render(){const id=select.value,product=products[id],mine=groups.filter(group=>group.product_id===id),owner=new Map();for(const group of mine)for(const image of group.images)owner.set(image,group);form.hidden=!product;field('groups').replaceChildren();if(!product){field('unassigned').hidden=true;field('status').textContent='';return}
const loose=product.images.filter(image=>!owner.has(image));field('status').textContent=product.images.length+' fotos · '+(mine.length?mine.length+(mine.length===1?' grupo':' grupos')+(loose.length?' · '+loose.length+' sin grupo':' · todas con grupo'):'sin grupos: la ficha solo muestra «Todo»');
/* Only matters once the product has groups: without them, every photo is in «Todo» and nothing is filtered. */field('unassigned').hidden=!mine.length||!loose.length;field('unassigned-count').textContent='('+loose.length+')';field('unassigned-thumbs').replaceChildren(...loose.map(image=>thumb(image)));
for(const group of mine){const card=element('section','card'),head=element('div','discount-head gallery-head'),about=element('div'),actions=element('div','actions'),edit=element('button','','Editar'),remove=element('button','delete','Eliminar'),shown=product.images.filter(image=>group.images.includes(image)),gone=group.images.length-shown.length;const linked=(product.options||[]).find(option=>option.id===group.option_id);about.append(element('div','item-name',group.label),element('div','item-meta',shown.length+(shown.length===1?' foto':' fotos')+(linked?' · opción «'+linked.label+'»':'')+(gone?' · '+gone+' ya no están en la ficha: guarda el grupo para quitarlas':'')));edit.type=remove.type='button';edit.addEventListener('click',()=>{editing=group;field('label').value=group.label;field('form-title').textContent='Editar «'+group.label+'»';field('cancel').hidden=false;render();form.scrollIntoView({behavior:'smooth',block:'start'})});remove.addEventListener('click',async()=>{if(!confirm('¿Eliminar el grupo «'+group.label+'»? Sus fotos solo saldrán en «Todo».'))return;remove.disabled=true;try{await api('/api/admin/gallery/'+group.id,{method:'DELETE'});if(editing===group)resetForm();errorNode.textContent='';load()}catch(error){errorNode.textContent=error.message;remove.disabled=false}});actions.append(edit,remove);head.append(about,actions);const thumbs=element('div','thumbs');thumbs.append(...shown.map(image=>thumb(image)));card.append(head,thumbs);field('groups').append(card)}
field('pick').replaceChildren(...product.images.map(image=>{const other=owner.get(image);return thumb(image,{checked:!!editing&&other===editing,disabled:!!other&&other!==editing,note:other&&other!==editing?'en «'+other.label+'»':''},true)}));
/* The purchase options of the product; one already linked to another group cannot be picked. */const options=product.options||[],choose=field('option');field('option-box').hidden=field('option-hint').hidden=!options.length;choose.replaceChildren(choose.options[0]);for(const option of options){const other=mine.find(group=>group.option_id===option.id&&group!==editing),node=element('option','',option.label+(other?' (en «'+other.label+'»)':''));node.value=option.id;node.disabled=!!other;choose.append(node)}choose.value=editing?.option_id||''}
select.addEventListener('change',()=>{resetForm();render()});field('cancel').addEventListener('click',()=>{resetForm();render()});
form.addEventListener('submit',async event=>{event.preventDefault();const submit=event.submitter,images=[...field('pick').querySelectorAll('input:checked:not(:disabled)')].map(box=>box.value);if(!images.length){errorNode.textContent='Marca al menos una foto para el grupo.';return}submit.disabled=true;try{await api(editing?'/api/admin/gallery/'+editing.id:'/api/admin/gallery',{method:editing?'PATCH':'POST',body:JSON.stringify({productId:select.value,label:field('label').value,images,optionId:field('option').value||null})});errorNode.textContent='';resetForm();load()}catch(error){errorNode.textContent=error.message}finally{submit.disabled=false}});
async function load(){try{const data=await api('/api/admin/gallery'),chosen=select.value;site=data.site;products=data.products;groups=data.groups;select.replaceChildren(select.options[0]);for(const [id,product] of Object.entries(products)){const option=element('option','',id+' · '+product.name);option.value=id;select.append(option)}select.value=Object.hasOwn(products,chosen)?chosen:'';/* After saving, the group being edited is the fresh copy of itself. */if(editing)editing=groups.find(group=>group.id===editing.id)||null;render()}catch(error){errorNode.textContent=error.message}}
load();`);
}

function adminNotices() {
    return adminPage('Avisos', '<a class="back" href="/admin">‹ Panel</a>', `<section class="card intro"><h2>Avisos</h2><p>Un aviso sale arriba en todas las páginas de la web entre dos fechas, ambas incluidas, en hora de España: vacaciones, retrasos, novedades… Si marcas «Cerrar ventas», además se desactiva el botón «Crear orden de compra» de la cesta y no se registran pedidos; el resto de la web, con sus precios, sigue igual. Puede tardar un minuto en verse. Para quitar un aviso antes de tiempo, elimínalo.</p></section><p id="error" class="notice" role="status" aria-live="polite"></p><form id="form" class="card form"><h3>Nuevo aviso</h3><label>Texto del aviso<textarea id="message" required maxlength="500" rows="3" placeholder="Por ejemplo: del 21 de diciembre al 6 de enero no se aceptan pedidos."></textarea></label><div class="grid"><label>Desde<input id="starts" type="date" required></label><label>Hasta (incluido)<input id="ends" type="date" required></label></div><label class="check"><input id="close-sales" type="checkbox"> Cerrar ventas: desactiva el botón de pedir de la cesta</label><div class="actions"><button class="primary" type="submit">Guardar aviso</button></div></form><section id="list" class="list years" aria-label="Avisos"></section>`,
        `const field=id=>document.querySelector('#'+id),errorNode=field('error'),form=field('form'),list=field('list'),dateText=value=>new Date(value+'T12:00:00').toLocaleDateString('es-ES');let today='';
function reset(){form.reset();for(const id of ['starts','ends']){field(id).value=today;field(id).min=today}}
/* The end can't be before the start. */
field('starts').addEventListener('change',()=>{field('ends').min=field('starts').value;if(field('ends').value<field('starts').value)field('ends').value=field('starts').value});
form.addEventListener('submit',async event=>{event.preventDefault();const submit=event.submitter;submit.disabled=true;try{await api('/api/admin/notices',{method:'POST',body:JSON.stringify({message:field('message').value,startsOn:field('starts').value,endsOn:field('ends').value,closeSales:field('close-sales').checked})});errorNode.textContent='';reset();load()}catch(error){errorNode.textContent=error.message}finally{submit.disabled=false}});
function render(notices){list.replaceChildren();for(const [title,test,order] of [['Activos',item=>item.starts_on<=today&&item.ends_on>=today,(a,b)=>a.ends_on.localeCompare(b.ends_on)],['Programados',item=>item.starts_on>today,(a,b)=>a.starts_on.localeCompare(b.starts_on)],['Pasados',item=>item.ends_on<today,(a,b)=>b.ends_on.localeCompare(a.ends_on)]]){const shown=notices.filter(test).sort(order),section=element('section','card'),heading=element('h3','year');heading.append(element('span','',title),element('span','muted',String(shown.length)));section.append(heading);if(!shown.length)section.append(element('p','empty','No hay ninguno.'));for(const notice of shown){const active=title==='Activos',box=element('div','discount-group'),head=element('div','discount-head'),about=element('div'),meta=element('div','item-meta','Del '+dateText(notice.starts_on)+' al '+dateText(notice.ends_on)),remove=element('button','delete','Eliminar');if(notice.close_sales)meta.append(' · ',element('span','debt','Ventas cerradas'));about.append(element('div','item-name pre-line',notice.message),meta);remove.type='button';remove.setAttribute('aria-label','Eliminar el aviso');remove.addEventListener('click',async()=>{if(!confirm('¿Eliminar este aviso?'+(active?' Deja de verse en la web en un minuto como mucho'+(notice.close_sales?' y se vuelven a aceptar pedidos.':'.'):'')))return;remove.disabled=true;try{await api('/api/admin/notices/'+notice.id,{method:'DELETE'});errorNode.textContent='';load()}catch(error){errorNode.textContent=error.message;remove.disabled=false}});head.append(about,remove);box.append(head);section.append(box)}list.append(section)}}
async function load(){try{const data=await api('/api/admin/notices'),first=!today;today=data.today;if(first)reset();render(data.notices)}catch(error){errorNode.textContent=error.message}}
load();`);
}

function adminPage(title, back, main, script) {
    return new Response(`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta name="theme-color" content="#faf7f3"><title>${title} | Aarontxu 3D</title><script>let savedTheme;try{savedTheme=localStorage.getItem('theme')}catch{}document.documentElement.dataset.theme=savedTheme||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');</script><style>
:root{color-scheme:light;--canvas:#faf7f3;--surface:#fff;--fill:#f2ede7;--ink:#1d1d1f;--muted:#636366;--line:#e2dcd4;--brand:#b8420a;--danger:#c81818;--ok:#1a7f37;--warn:#9a6700}
:root[data-theme=dark]{color-scheme:dark;--canvas:#110f0e;--surface:#1d1b1a;--fill:#2c2927;--ink:#f5f5f7;--muted:#aca8a3;--line:#3e3a37;--brand:#fb923c;--danger:#ff6961;--ok:#30d158;--warn:#ffd60a}
*{box-sizing:border-box}body{margin:0;background:var(--canvas);color:var(--ink);font:16px -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}main{width:min(100% - 2rem,64rem);margin:0 auto;padding:2rem 0 4rem}header{position:sticky;top:0;border-bottom:1px solid var(--line);background:color-mix(in srgb,var(--canvas) 86%,transparent);backdrop-filter:blur(18px);z-index:1}header>div{width:min(100% - 2rem,64rem);margin:auto;padding:.8rem 0;display:flex;align-items:center;gap:1rem}h1{font-size:1.1rem;margin:0 auto 0 0}h2{font-size:1.8rem;margin:0 0 .4rem}p{color:var(--muted)}.card{background:var(--surface);border:1px solid var(--line);border-radius:1.5rem;box-shadow:0 8px 24px #0000000a;overflow:hidden}.intro{padding:1.5rem 1.7rem}.orders{margin-top:1rem}.order{border-top:1px solid var(--line)}.order:first-child{border-top:0}.row{display:grid;grid-template-columns:minmax(10rem,1.1fr) minmax(6rem,1fr) minmax(5.5rem,.8fr) 26rem;align-items:center;gap:.8rem;padding:1rem 1.2rem}.order.open>.row{background:var(--fill)}.toggle{display:flex;align-items:center;gap:.6rem;border:0;background:transparent;color:var(--brand);font:inherit;font-weight:700;text-align:left;cursor:pointer}.chevron{display:inline-block;transition:transform .18s}.open .chevron{transform:rotate(90deg)}.muted{color:var(--muted);font-size:.9rem}.price{font-weight:700}.actions{display:flex;align-items:center;gap:.5rem}select,button{min-height:2.75rem;border:1px solid var(--line);border-radius:999px;background:var(--surface);color:var(--ink);padding:.55rem .85rem;font:inherit}button{cursor:pointer}button:hover,select:hover{border-color:var(--brand)}.delete{color:var(--danger);border-color:color-mix(in srgb,var(--danger) 35%,var(--line))}.detail{padding:1rem 1.2rem 1.3rem 3rem;background:var(--surface);border-top:1px solid var(--line)}.items{list-style:none;margin:0;padding:0}.items li{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:1rem;padding:.7rem 0;border-bottom:1px solid var(--line)}.item-name{font-weight:600}.item-meta{color:var(--muted);font-size:.9rem}.detail-total{display:flex;justify-content:space-between;padding-top:1rem;font-weight:700}.notice{margin:1rem 0;color:var(--danger)}.empty{text-align:center;padding:2rem;color:var(--muted)}:focus-visible{outline:3px solid var(--brand);outline-offset:2px}.row>.actions{justify-content:flex-end}.to-sale{white-space:nowrap}@media(max-width:900px){.row>.actions .to-sale{grid-column:1/-1;order:1}main{padding-top:1.2rem}.row{grid-template-columns:1fr auto;gap:.65rem}.row>.date,.row>.price{grid-column:1}.row>.actions{grid-column:1/-1;display:grid;grid-template-columns:1fr auto}.row select{min-width:0;max-width:100%}.detail{padding-left:1rem}.items li{grid-template-columns:minmax(0,1fr) auto}.items li .item-meta{grid-column:1}.items li .subtotal{grid-column:2;grid-row:1/3;align-self:center}.intro{padding:1.25rem}}
.back{color:var(--brand);font-weight:700;text-decoration:none;min-height:2.75rem;display:inline-flex;align-items:center}.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(16rem,1fr));gap:1rem}.tile{padding:1.5rem 1.7rem;display:flex;flex-direction:column;gap:.5rem}h3{font-size:1.25rem;margin:0}.tile p{margin:0 0 .5rem;flex:1}.tile-actions{display:flex;flex-wrap:wrap;gap:.5rem}.tile.global{grid-column:1/-1}.tile.global>h3{text-align:center}.intro.with-action{display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap}.intro.with-action p{margin-bottom:0}.tile.sales-tile .upcoming{grid-column:1/-1;grid-row:3;border-left:0;padding-left:0;border-top:1px solid var(--line);padding-top:1rem}@media(min-width:761px){.tile.split.sales-tile{grid-column:span 2;grid-template-columns:repeat(3,1fr)}.tile.sales-tile .upcoming{grid-column:auto;grid-row:auto;border-top:0;padding-top:0;border-left:1px solid var(--line);padding-left:1rem}}.tile.split{display:grid;grid-template-columns:1fr 1fr;gap:1rem}.split>div{display:flex;flex-direction:column;align-items:center;text-align:center;gap:.5rem}.split>div+div{border-left:1px solid var(--line);padding-left:1rem}.split .button,.tile.split button{margin-top:auto;align-self:center}.split .stack{margin-top:auto;display:flex;flex-direction:column;gap:.5rem}.split .stack .button{margin-top:0;align-self:stretch}.split .count{font-size:2rem;white-space:nowrap}.split>h3{grid-column:1/-1;margin:0;text-align:center}.split-note{color:var(--muted);font-size:.9rem;margin-top:-.4rem}.stats,.year-boxes{display:grid;grid-template-columns:repeat(3,1fr);gap:1rem}.stat{display:grid;grid-template-columns:auto auto;justify-content:center;align-items:center;gap:.35rem 1rem}.stat:first-child{grid-template-columns:auto}.stat>span{grid-column:1/-1;text-align:center}.stat>span,.year-box dt{color:var(--muted);font-weight:600}.stat .button,.stat button{white-space:nowrap}.year-boxes{margin-top:.75rem}.year-box{border:1px solid var(--line);border-radius:1rem;padding:1rem 1.2rem}.year-box h4{margin:0 0 .5rem;text-align:center}.year-box dl{margin:0;display:grid;gap:.3rem}.year-box dl>div{display:flex;justify-content:space-between;gap:1rem}.year-box dd{margin:0;font-weight:700}@media(max-width:760px){.stats{grid-template-columns:1fr;gap:.9rem}.stat{grid-template-columns:1fr auto;justify-content:stretch;gap:0 .75rem}.stat>span{grid-column:1;text-align:left}.stat:first-child{justify-content:center}.stat:first-child>span{text-align:center}.stat .count{grid-column:1;font-size:1.6rem}.stat .button,.stat button{grid-column:2;grid-row:1/3;margin:0}.year-boxes{grid-template-columns:1fr;gap:.5rem}.year-box{padding:.6rem .9rem}.year-box h4{margin:0 0 .2rem}.year-box dl{grid-template-columns:repeat(3,1fr);gap:.5rem}.year-box dl>div{display:block;text-align:center}.year-box dt{font-size:.75rem}.year-box dd{font-size:.9rem}}.tile button{align-self:flex-start;padding:.55rem 1.1rem;font-weight:700}.count{font-size:2.5rem;line-height:1.1;color:var(--ink)}.count.positive,.year-box .positive{color:var(--ok)}.count.zero{color:var(--warn)}.count.negative,.year-box .negative{color:var(--danger)}a.button{display:inline-flex;align-items:center;justify-content:center;align-self:flex-start;min-height:2.75rem;border:1px solid var(--line);border-radius:999px;padding:.55rem 1.1rem;color:var(--ink);font-weight:700;text-decoration:none}a.button:hover{border-color:var(--brand)}a.button.primary{background:var(--brand);border-color:var(--brand);color:var(--canvas)}
.form,.list{margin-top:1rem}.form{padding:1.5rem 1.7rem;display:grid;gap:1rem}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(11rem,1fr));gap:.8rem}[hidden]{display:none!important}label{display:grid;gap:.35rem;font-weight:600}label:not(.check){text-indent:1.25rem}label>*{text-indent:0}input,textarea{min-height:2.75rem;width:100%;border:0;border-radius:999px;background:var(--fill);color:var(--ink);padding:.55rem 1.25rem;font:inherit}textarea{border-radius:1.25rem}input[type=date]{-webkit-appearance:none;appearance:none;min-width:0}input::-webkit-date-and-time-value{text-align:left}label select{width:100%}select,.multi summary{-webkit-appearance:none;appearance:none;border:0;background:var(--fill) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%238e8e93' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E") no-repeat right 1rem center/1.25rem;padding:.55rem 3rem .55rem 1.25rem;font-weight:500;cursor:pointer}select:hover{background-color:var(--line)}select:invalid{color:var(--muted)}td select{padding:.4rem 2.2rem .4rem .9rem;background-position:right .6rem center;background-size:1rem;font-size:.9rem}dialog{width:min(100% - 2rem,34rem);border:1px solid var(--line);border-radius:1.5rem;background:var(--surface);color:var(--ink);padding:1.5rem}dialog::backdrop{background:#0008}dialog .actions{justify-content:flex-end;margin-top:1rem}.check{display:flex;align-items:center;gap:.75rem;min-height:2.75rem;padding:0 1rem;border-radius:1rem;background:var(--fill);font-size:.875rem;font-weight:500;cursor:pointer}.check input{width:1.25rem;height:1.25rem;min-height:0;padding:0;flex-shrink:0;accent-color:var(--brand);cursor:pointer}fieldset{border:1px solid var(--line);border-radius:1rem;padding:1rem;display:grid;gap:.6rem;margin:0}legend{font-weight:600;padding:0 .4rem}#lines{display:grid;gap:1rem}.line{display:grid;grid-template-columns:1fr 1fr auto;gap:.5rem}.line select,.extras{grid-column:1/-1;min-width:0}.extras{display:grid;gap:.5rem}.line+.line{border-top:1px solid var(--line);padding-top:1rem}button.primary{background:var(--brand);border-color:var(--brand);color:var(--canvas);font-weight:700}.form .actions{justify-content:flex-end;gap:1rem;flex-wrap:wrap}.table-wrap{overflow-x:auto}table{width:100%;border-collapse:collapse}th,td{padding:.7rem .5rem;border-bottom:1px solid var(--line);text-align:center;vertical-align:middle}th{font-size:.85rem;color:var(--muted);white-space:nowrap}.num{white-space:nowrap}td input{width:5.5rem;text-align:center}td .actions{justify-content:center}td button{white-space:nowrap}.debt{color:var(--danger);font-weight:700}.tip{color:var(--ok);font-weight:700}.hint{margin:0}.search{padding:1rem 1.2rem .25rem}.contact{display:grid;gap:.15rem}.contact a{color:var(--brand);font-weight:600;text-decoration:none}.contact a:hover{text-decoration:underline}.filters-head{display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap}.filters-head h3{margin:0}.filters-head p{margin:.25rem 0 0}.filters-head p:empty{display:none}.filter-fields:not([hidden]){display:grid;gap:1rem}.filter-fields .grid{align-items:start}.field{display:grid;gap:.35rem;font-weight:600;align-content:start}.field>span{text-indent:1.25rem}.multi summary{display:flex;align-items:center;min-height:2.75rem;border-radius:999px;list-style:none}.multi summary::-webkit-details-marker{display:none}.multi[open] .extras{margin-top:.5rem}#advances{display:grid;gap:.5rem}.advance{display:grid;grid-template-columns:1fr 9rem auto;gap:.5rem}.advance select{min-width:0}.items li .delete{margin-top:.5rem}.years{display:grid;gap:1rem}.year{display:flex;justify-content:space-between;gap:1rem;padding:1.2rem 1.2rem .4rem}button:disabled{opacity:.45;cursor:not-allowed}.dialog-form{display:grid;gap:1rem}.items+.dialog-form{margin-top:1rem}.dialog-form h4{margin:0}.card.search{margin-top:1rem;padding:1rem 1.2rem}.grid:has(>div>.suggestions){align-items:start}.suggestions{display:flex;flex-wrap:wrap;gap:.4rem;margin-top:.5rem}.suggestions button{min-height:2.25rem;padding:.35rem .8rem;font-size:.9rem;font-weight:500}.detail-total+.dialog-form{margin-top:1rem}.discount-group{padding:.8rem 1.2rem 1rem;border-top:1px solid var(--line)}.discount-head{display:flex;justify-content:space-between;align-items:center;gap:1rem}.discount-head>div{min-width:0}.gallery-head{padding:1.2rem 1.2rem .6rem}.gallery-head+.thumbs{padding:0 1.2rem 1.2rem}.thumbs{display:grid;grid-template-columns:repeat(auto-fill,minmax(4.5rem,1fr));gap:.5rem}.thumb{position:relative;display:block;aspect-ratio:1;overflow:hidden;border-radius:.75rem;background:var(--fill);text-indent:0}label.thumb{cursor:pointer}.thumb img{display:block;width:100%;height:100%;object-fit:cover}.thumb input{position:absolute;top:.4rem;left:.4rem;width:1.25rem;height:1.25rem;min-height:0;padding:0;accent-color:var(--brand)}.thumb:has(input:checked){outline:3px solid var(--brand);outline-offset:-3px}.thumb:has(input:disabled){opacity:.4;cursor:not-allowed}.thumb small{position:absolute;inset:auto 0 0;padding:.15rem .35rem;background:#000a;color:#fff;font-size:.7rem;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.variant{display:grid;grid-template-columns:minmax(0,1fr) auto 8rem;align-items:center;gap:1rem;padding:.4rem 0;border-bottom:1px solid var(--line);font-weight:500}label.variant{text-indent:0}.variant input{text-align:center;-moz-appearance:textfield;appearance:textfield}.variant input::-webkit-inner-spin-button,.variant input::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}@media(max-width:760px){.variant{grid-template-columns:minmax(0,1fr) 7rem;gap:.2rem .75rem}.variant .item-meta{grid-row:2}.variant input{grid-row:1/3;grid-column:2}}.pre-line{white-space:pre-line;overflow-wrap:anywhere}.split .count.word{font-size:1.4rem;line-height:2.2rem}.dialog-form .notice{margin:0}.dialog-form .notice:empty{display:none}.items li input{width:7rem;text-align:center;align-self:center}#list .sale-select{width:1rem;height:1rem;min-height:0;margin:0 .4rem 0 0;padding:0;vertical-align:middle;accent-color:var(--brand)}#edit-lines{gap:1rem}#merge-fields{margin-top:1.5rem}.detail-line{grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;align-items:end;row-gap:.75rem;padding-bottom:.8rem}.detail-line>.item-name{grid-column:1/-1;overflow-wrap:anywhere;line-height:1.35}.detail-line-field{min-width:0;font-size:.85rem}.detail-line-field input{margin-top:.25rem;text-align:center}.detail-line>.delete{align-self:end;margin-bottom:.1rem}@media(max-width:760px){.form{padding:1.25rem}.line{grid-template-columns:1fr 1fr}.line select{grid-column:1/-1}.line .delete{grid-column:1/-1}.detail-line>.item-name{grid-column:1/-1}.detail-line-field{grid-column:auto}.detail-line>.delete{grid-column:auto;min-height:2.5rem;padding:.45rem .7rem}.advance{grid-template-columns:1fr 1fr}.advance select{grid-column:1/-1}}
</style></head><body><header><div>${back}<h1>Aarontxu 3D <span class="muted">/ ${title}</span></h1><button id="theme" type="button" aria-label="Cambiar tema">◐</button></div></header><main>${main}</main><script>
const money=value=>Number(value||0).toLocaleString('es-ES',{style:'currency',currency:'EUR'}),element=(tag,className,text)=>{const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=text;return node},
/* Compares names ignoring case and accents. */
plain=text=>text.normalize('NFD').replace(/[\\u0300-\\u036f]/g,'').toLowerCase(),
/* Phone opens a WhatsApp chat, like the web's contact link; Instagram opens the profile. Spanish mobiles are stored without +34. */
contact=(phone,instagram)=>{const node=element('div','contact'),link=(text,href,label)=>{const anchor=element('a','',text);anchor.href=href;anchor.target='_blank';anchor.rel='noopener';anchor.setAttribute('aria-label',label);node.append(anchor)};if(phone)link(phone,'https://wa.me/'+(phone.startsWith('+')?phone.slice(1):'34'+phone),'Escribir por WhatsApp al '+phone);if(instagram)link('Instagram','https://www.instagram.com/'+encodeURIComponent(instagram)+'/','Abrir el Instagram de @'+instagram);if(!phone&&!instagram)node.append(element('span','muted','Sin contacto'));return node};
document.querySelector('#theme').addEventListener('click',()=>{const dark=document.documentElement.dataset.theme!=='dark';document.documentElement.dataset.theme=dark?'dark':'light';try{localStorage.setItem('theme',dark?'dark':'light')}catch{}});
/* Orders and sales: leaving «Entregado» always asks, and so does marking it while something is still owed. */
function confirmStatus(what,from,to,debtCents,labels){if(from==='delivered'&&to!=='delivered')return confirm(what+' figura como «Entregado». ¿Cambiar su estado a «'+labels[to]+'»?');if(to==='delivered'&&debtCents>0)return confirm(what+': quedan '+money(debtCents/100)+' por pagar. ¿Marcar como «Entregado» igualmente?');return true}
/* The shipping is paid at the post office, maybe another month, so it only becomes an expense when confirmed: «Envío DD/MM/AAAA» of today, one instalment in the payday month (from day 27, the next one), like the ones entered by hand. Same name the same day: one line with several purchases. Returns the error to show, or ''. */
async function offerShippingExpense(cents){if(!(cents>0))return '';const [year,month,day]=new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'}).split('-').map(Number),name='Envío '+String(day).padStart(2,'0')+'/'+String(month).padStart(2,'0')+'/'+year;if(!confirm('¿Añadir '+money(cents/100)+' a Gastos como «'+name+'»?\\n\\nAcepta si pagas hoy el envío en la oficina. Si cancelas, el envío queda guardado en la venta, pero no se añade a Gastos.'))return '';const index=year*12+month-1+(day>=27?1:0),payMonth=Math.floor(index/12)+'-'+String(index%12+1).padStart(2,'0');try{await api('/api/admin/expenses',{method:'POST',body:JSON.stringify({name,type:'shipping',quantity:1,totalCents:cents,advances:[{month:payMonth,amountCents:cents}]})});return ''}catch(error){return 'La venta se ha guardado, pero el envío no se ha añadido a Gastos: '+error.message}}
async function api(path,options={}){const response=await fetch(path,{...options,headers:{'content-type':'application/json'}});const body=await response.json().catch(()=>({}));if(!response.ok)throw Error(body.error||'No se pudo completar la operación.');return body}
${script}
</script></body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' } });
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        const headers = cors(request, env);
        if (request.method === 'OPTIONS') return headers && headers['access-control-allow-origin'] ? new Response(null, { status: 204, headers }) : new Response(null, { status: 403 });
        if (url.pathname.startsWith('/api/') && !headers) return json({ error: 'Origen no permitido.' }, 403);
        try {
            if (url.pathname === '/api/orders' && request.method === 'POST') return await createOrder(request, env, headers);
            const orderMatch = url.pathname.match(/^\/api\/orders\/(\d+)$/);
            if (orderMatch && request.method === 'GET') return await getOrder(orderMatch[1], url.searchParams.get('key'), env, headers);
            // The web asks on every page; a minute of cache is at most a minute late when a discount starts or ends, and the order is always priced here.
            if (url.pathname === '/api/discounts' && request.method === 'GET') return json({ discounts: Object.fromEntries((await activeDiscounts(env)).map(row => [row.target, { price: row.price_cents / 100, until: row.ends_on }])) }, 200, { ...headers, 'cache-control': 'public, max-age=60' });
            // Every page asks; same minute of cache as the discounts. salesClosed only turns the cart button off, createOrder checks again.
            if (url.pathname === '/api/notices' && request.method === 'GET') {
                const notices = await activeNotices(env);
                return json({ notices: notices.map(notice => ({ message: notice.message })), salesClosed: notices.some(notice => notice.close_sales) }, 200, { ...headers, 'cache-control': 'public, max-age=60' });
            }
            // The groups of a product page, in the order they were created; photos without a group only show in «Todo».
            const galleryPublic = url.pathname.match(/^\/api\/gallery\/(PROD_\d+)$/);
            if (galleryPublic && request.method === 'GET') {
                const { results } = await env.DB.prepare("SELECT g.label, g.option_id, (SELECT json_group_array(image) FROM gallery_images WHERE group_id = g.id) AS images_json FROM gallery_groups g WHERE g.product_id = ? ORDER BY g.id").bind(galleryPublic[1]).all();
                return json({ groups: results.map(row => ({ label: row.label, option: row.option_id, images: JSON.parse(row.images_json) })).filter(group => group.images.length) }, 200, { ...headers, 'cache-control': 'public, max-age=60' });
            }
            if (url.pathname.startsWith('/api/admin/')) return await adminRequest(request, env, url.pathname, headers);
            const adminView = { '/admin': adminHome, '/admin/': adminHome, '/admin/orders': adminOrders, '/admin/customers': adminCustomers, '/admin/sales': adminSales, '/admin/expenses': adminExpenses, '/admin/amortization': adminAmortization, '/admin/discounts': adminDiscounts, '/admin/gallery': adminGallery, '/admin/notices': adminNotices }[url.pathname];
            if (adminView) {
                if (!await accessEmail(request, env)) return new Response('No autorizado', { status: 401, headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' } });
                return adminView();
            }
            return json({ error: 'No encontrado.' }, 404);
        } catch (error) {
            console.error('worker_request_failed', error);
            return json({ error: 'Error interno.' }, 500, headers || {});
        }
    },
    async scheduled(controller, env, ctx) {
        ctx.waitUntil(purgeExpired(env.DB));
    }
};
