import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { allocateOrderNumber, applyDiscounts, assignFigureNumbers, buildSale, discountTargets, duplicateCustomer, formatOrderNumber, orderPrefix, parseCustomer, parseDiscount, parseExpense, parseGalleryGroup, parseNotice, parseRecovery, priceOrder, purgeExpired } from './index.js';

// An in-memory SQLite with every migration, behind the few D1 methods the Worker uses.
function sqliteDb() {
    const raw = new DatabaseSync(':memory:'), folder = new URL('../migrations/', import.meta.url);
    raw.exec('PRAGMA foreign_keys = ON');
    for (const file of readdirSync(folder).sort()) raw.exec(readFileSync(new URL(file, folder), 'utf8'));
    const prepare = sql => {
        let args = [];
        const statement = { sql, bind: (...values) => { args = values; return statement; }, all: async () => ({ results: raw.prepare(sql).all(...args) }), first: async () => raw.prepare(sql).get(...args) ?? null, run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...args).changes) } }) };
        return statement;
    };
    const batch = async statements => {
        raw.exec('BEGIN');
        try { const results = []; for (const statement of statements) results.push(await (/^\s*SELECT|RETURNING/i.test(statement.sql) ? statement.all() : statement.run())); raw.exec('COMMIT'); return results; } catch (error) { raw.exec('ROLLBACK'); throw error; }
    };
    return { raw, prepare, batch };
}

const catalog = {
    PROD_01: { name: 'Funko', price: 20, priceLabel: '', extras: { vehiculo: { label: 'Vehículo grande', price: 5 } } },
    PROD_02: { name: 'Consulta', price: 0, priceLabel: 'Precio a consultar', extras: { nfc: { label: 'Chip NFC', price: 0 } } },
    'PROD_03/2-personas': { name: 'Figura – 2 personas', price: 35, priceLabel: '', extras: {} },
    'PROD_01/1-persona': { name: 'Cabezón – 1 persona', price: 20, priceLabel: '', extras: {} },
    'PROD_01/mascota': { name: 'Cabezón – Mascota (por animal)', price: 20, priceLabel: '', extras: {} }
};

const gallery = { PROD_01: { name: 'Cabezón', images: ['/img/PROD_01/1.jpg', '/img/PROD_01/2.jpg', '/img/PROD_01/3.jpg', '/img/PROD_01/4.jpg'], options: [{ id: '1-persona', label: '1 persona' }, { id: '2-personas', label: '2 personas' }] }, PROD_05: { name: 'Animales', images: ['/img/PROD_05/1.jpg'], options: [] } };

describe('parseGalleryGroup', () => {
    it('takes a name and some photos of the product page, each once', () => {
        assert.deepEqual(parseGalleryGroup({ productId: 'PROD_01', label: ' 2 personas ', images: ['/img/PROD_01/3.jpg', '/img/PROD_01/1.jpg'] }, gallery), { productId: 'PROD_01', label: '2 personas', images: ['/img/PROD_01/3.jpg', '/img/PROD_01/1.jpg'], optionId: null });
        assert.equal(parseGalleryGroup({ productId: 'PROD_01', label: 'x', images: ['/img/PROD_01/1.jpg'], optionId: '2-personas' }, gallery).optionId, '2-personas');
        for (const optionId of ['3-personas', '']) assert.throws(() => parseGalleryGroup({ productId: 'PROD_01', label: 'x', images: ['/img/PROD_01/1.jpg'], optionId }, gallery), { message: 'invalid_gallery_option' });
        assert.throws(() => parseGalleryGroup({ productId: 'PROD_05', label: 'x', images: ['/img/PROD_05/1.jpg'], optionId: '1-persona' }, gallery), { message: 'invalid_gallery_option' });
        for (const [body, error] of [[{ productId: 'PROD_99', label: 'x', images: ['/img/PROD_01/1.jpg'] }, 'invalid_gallery_product'], [{ productId: 'PROD_01', label: ' ', images: ['/img/PROD_01/1.jpg'] }, 'invalid_gallery_label'], [{ productId: 'PROD_01', label: 'x'.repeat(61), images: ['/img/PROD_01/1.jpg'] }, 'invalid_gallery_label'],
            [{ productId: 'PROD_01', label: 'x', images: [] }, 'invalid_gallery_images'], [{ productId: 'PROD_01', label: 'x', images: ['/img/PROD_05/1.jpg'] }, 'invalid_gallery_images'], [{ productId: 'PROD_01', label: 'x', images: ['/img/PROD_01/1.jpg', '/img/PROD_01/1.jpg'] }, 'invalid_gallery_images']]) {
            assert.throws(() => parseGalleryGroup(body, gallery), { message: error });
        }
        // Editing: the product is the saved group's, whatever the body says.
        assert.equal(parseGalleryGroup({ productId: 'PROD_05', label: 'x', images: ['/img/PROD_01/2.jpg'] }, gallery, 'PROD_01').productId, 'PROD_01');
    });
});

describe('assignFigureNumbers', () => {
    const used = { one: [...Array(31).keys()].map(n => n + 1).concat(40, 318), two: [1, 2, 3, 4, 5, 6, 50], car: [1, 2], pet: [1, 2, 3, 4, 5] };
    const line = (productId, quantity = 1) => ({ productId, quantity });
    it('gives each box the lowest free number of its own type', () => {
        assert.deepEqual(assignFigureNumbers([line('PROD_01/1-persona', 2)], used), [{ series: 'one', number: 32 }, { series: 'one', number: 33 }]);
        assert.deepEqual(assignFigureNumbers([line('PROD_01/1-persona'), line('PROD_01/2-personas')], used), [{ series: 'one', number: 32 }, { series: 'two', number: 7 }]);
        assert.deepEqual(assignFigureNumbers([line('PROD_07/sin-cabeza'), line('PROD_07/con-cabeza')], used), [{ series: 'car', number: 3 }, { series: 'car', number: 4 }]);
        assert.deepEqual(assignFigureNumbers([line('PROD_01/1-persona', 9)], used).map(figure => figure.number), [32, 33, 34, 35, 36, 37, 38, 39, 41]);
    });
    it('gives each pet and each pet family its own number, and none to products without a box', () => {
        assert.deepEqual(assignFigureNumbers([line('PROD_01/mascota', 3), line('PROD_01/familia-mascotas', 2)], used).map(figure => figure.series + figure.number), ['pet6', 'pet7', 'pet8', 'pet9', 'pet10']);
        assert.deepEqual(assignFigureNumbers([line('PROD_05'), line('PROD_02'), line('PROD_99')], used), []);
    });
});

describe('orderPrefix', () => {
    it('derives the test or production prefix from the server environment', () => {
        assert.equal(orderPrefix('development'), 'T');
        assert.equal(orderPrefix('production'), 'P');
        assert.equal(orderPrefix(undefined), 'P');
    });
});

describe('formatOrderNumber', () => {
    it('formats independent test and production identifiers without leading zeroes', () => {
        assert.equal(formatOrderNumber('T', '20261019', 1), 'T-20261019/1');
        assert.equal(formatOrderNumber('P', '20261103', 4), 'P-20261103/4');
    });
    it('rejects invalid prefixes, dates and counters', () => {
        for (const args of [['X', '20261019', 1], ['P', '2026-10-19', 1], ['T', '20261019', 0]]) {
            assert.throws(() => formatOrderNumber(...args));
        }
    });
});

describe('allocateOrderNumber', () => {
    it('keeps independent counters for each prefix and date', async () => {
        const counters = new Map();
        const db = { prepare: () => ({ bind: (prefix, date) => ({ first: async () => {
            const key = `${prefix}:${date}`;
            const counter = (counters.get(key) || 0) + 1;
            counters.set(key, counter);
            return { counter };
        } }) }) };
        assert.equal(await allocateOrderNumber(db, 'T', '20261019'), 'T-20261019/1');
        assert.equal(await allocateOrderNumber(db, 'T', '20261019'), 'T-20261019/2');
        assert.equal(await allocateOrderNumber(db, 'P', '20261019'), 'P-20261019/1');
        assert.equal(await allocateOrderNumber(db, 'T', '20261020'), 'T-20261020/1');
    });
});

describe('priceOrder', () => {
    it('recalculates product and extra prices from the catalog', () => {
        assert.equal(priceOrder([{ id: 'PROD_01:vehiculo', quantity: 2 }], catalog).totalCents, 5000);
    });
    it('prices a product option by its own catalog entry', () => {
        assert.equal(priceOrder([{ id: 'PROD_03/2-personas', quantity: 1 }], catalog).totalCents, 3500);
        assert.throws(() => priceOrder([{ id: 'PROD_03', quantity: 1 }], catalog));
    });
    it('accepts quote products with zero price', () => {
        assert.equal(priceOrder([{ id: 'PROD_02', quantity: 1 }], catalog).items[0].priceLabel, 'Precio a consultar');
    });
    it('accepts zero-price extras and keeps acronyms in the line name', () => {
        const [item] = priceOrder([{ id: 'PROD_02:nfc', quantity: 1 }], catalog).items;
        assert.equal(item.unitCents, 0);
        assert.equal(item.name, 'Consulta (extra: chip NFC)');
    });
    it('rejects unknown products, extras and out-of-range quantities', () => {
        for (const line of [{ id: 'PROD_99', quantity: 1 }, { id: 'PROD_01:fake', quantity: 1 }, { id: 'PROD_01', quantity: 100 }, { id: 'PROD_01', quantity: 0 }]) {
            assert.throws(() => priceOrder([line], catalog));
        }
    });
    it('rejects repeated extras and invalid line counts', () => {
        assert.throws(() => priceOrder([{ id: 'PROD_01:vehiculo:vehiculo', quantity: 1 }], catalog));
        assert.throws(() => priceOrder([], catalog));
        assert.throws(() => priceOrder(Array.from({ length: 31 }, () => ({ id: 'PROD_01', quantity: 1 })), catalog));
    });
});

describe('parseCustomer', () => {
    it('trims the fields and defaults to allowing publication', () => {
        assert.deepEqual(parseCustomer({ name: ' Ana ', phone: ' 612 34 56 78 ' }), { name: 'Ana', phone: '612345678', instagram: '', publish: 1 });
        assert.equal(parseCustomer({ name: 'Ana', phone: '612345678', publish: false }).publish, 0);
    });
    it('keeps Spanish mobiles without +34, other countries with their prefix, and the bare Instagram user', () => {
        assert.equal(parseCustomer({ name: 'Ana', phone: '+34 712-345-678' }).phone, '712345678');
        assert.equal(parseCustomer({ name: 'Ana', phone: '+33 6 12 34 56 78' }).phone, '+33612345678');
        assert.deepEqual(parseCustomer({ name: 'Ana', instagram: ' @ana_3d.es ' }), { name: 'Ana', phone: '', instagram: 'ana_3d.es', publish: 1 });
    });
    it('rejects empty names, wrong types and customers without a valid phone or Instagram', () => {
        for (const body of [null, {}, { name: '  ', phone: '612345678' }, { name: 'Ana', phone: 612345678 }, { name: 'Ana', phone: '612345678', publish: 'no' }, { name: 'x'.repeat(101), phone: '612345678' }]) {
            assert.throws(() => parseCustomer(body), /invalid_customer/);
        }
        for (const contact of [{}, { phone: ' ', instagram: '@' }, { phone: 'Instagram' }, { phone: '600' }, { phone: '912345678' }, { phone: '+34 600' }, { instagram: 'instagram.com/ana' }, { instagram: 'ana 3d' }, { phone: '612345678', instagram: 'https://www.instagram.com/ana/' }]) {
            assert.throws(() => parseCustomer({ name: 'Ana', ...contact }), /invalid_contact/, JSON.stringify(contact));
        }
    });
});

describe('duplicateCustomer', () => {
    const rows = [{ name: 'Ángel', phone: '612345678', instagram: 'Ana.3D' }, { name: 'Luis', phone: '', instagram: '' }];
    const db = { prepare: sql => ({ bind: id => ({ all: async () => {
        assert.match(sql, /WHERE id != \?$/);
        return { results: id === 1 ? rows.slice(1) : rows };
    } }) }) };
    const check = (changes, id) => duplicateCustomer(db, { name: 'Nuevo', phone: '699999999', instagram: '', ...changes }, id);
    it('rejects a repeated name ignoring case and accents, a repeated phone or Instagram user', async () => {
        for (const name of ['ángel', 'ANGEL']) assert.match(await check({ name }), /Ya hay un cliente llamado/);
        assert.match(await check({ phone: '612345678' }), /teléfono/);
        assert.match(await check({ instagram: 'ana.3d' }), /Instagram/);
    });
    it('lets a customer keep their own data and ignores empty fields', async () => {
        assert.equal(await check({ name: 'Ángel', phone: '612345678', instagram: 'Ana.3D' }, 1), null);
        assert.equal(await check({ phone: '', instagram: 'otro' }), null);
    });
});

describe('purgeExpired', () => {
    it('deletes customers 3 years after their last sale and anonymises sales after 6 years, keeping their total', async () => {
        const db = sqliteDb(), sql = query => db.raw.exec(query), rows = query => db.raw.prepare(query).all();
        sql(`INSERT INTO customers (id, name, phone, created_at) VALUES (1, 'Caducado', '611111111', '2020-01-01'), (2, 'Repite', '622222222', '2020-01-01'), (3, 'Sin ventas viejo', '633333333', date('now', '-3 years', '-1 day')), (4, 'Sin ventas nuevo', '644444444', date('now'));
            INSERT INTO sales (id, customer_id, sale_date, shipping_cents, paid_cents, notes) VALUES (1, 1, date('now', '-3 years', '-1 day'), 0, 2000, 'Figura 12'), (2, 2, date('now', '-6 years', '-1 day'), 450, 4000, 'Figura 3'), (3, 2, date('now', '-1 year'), 0, 2000, '');
            INSERT INTO sale_items (sale_id, product_id, name, quantity, unit_cents) VALUES (1, 'PROD_01', 'Figura', 1, 2000), (2, 'PROD_01', 'Figura', 1, 2000), (2, 'PROD_03', 'Llavero', 3, 500), (3, 'PROD_01', 'Figura', 1, 2000);`);
        await purgeExpired(db);
        await purgeExpired(db);
        assert.deepEqual(rows('SELECT name FROM customers ORDER BY id').map(row => row.name), ['Repite', 'Sin ventas nuevo']);
        assert.deepEqual(rows('SELECT id, customer_id, notes, shipping_cents, paid_cents FROM sales ORDER BY id').map(row => ({ ...row })), [
            { id: 1, customer_id: null, notes: 'Figura 12', shipping_cents: 0, paid_cents: 2000 },
            { id: 2, customer_id: null, notes: '', shipping_cents: 450, paid_cents: 4000 },
            { id: 3, customer_id: 2, notes: '', shipping_cents: 0, paid_cents: 2000 }
        ]);
        assert.deepEqual(rows('SELECT sale_id, product_id, name, quantity, unit_cents FROM sale_items WHERE sale_id = 2').map(row => ({ ...row })), [{ sale_id: 2, product_id: '', name: 'Venta anonimizada', quantity: 1, unit_cents: 3500 }]);
    });
});

describe('parseExpense', () => {
    const expense = (changes = {}) => ({ name: ' Bambu P1S ', type: 'tool', quantity: 1, totalCents: 53789, advances: [{ month: '2026-08', amountCents: 17930 }, { month: '2026-06', amountCents: 17930 }, { month: '2026-07', amountCents: 17929 }], ...changes });
    it('takes the year from the earliest plazo and keeps every plazo', () => {
        const parsed = parseExpense(expense({ advances: [{ month: '2027-01', amountCents: 50000 }, { month: '2026-12', amountCents: 3789 }] }));
        assert.equal(parsed.year, 2026);
        assert.equal(parsed.name, 'Bambu P1S');
        assert.equal(parseExpense(expense()).advances.length, 3);
    });
    it('rejects plazos that do not add up to the total, bad months and bad fields', () => {
        for (const changes of [{ totalCents: 53790 }, { advances: [] }, { advances: [{ month: '2026-13', amountCents: 53789 }] }, { advances: [{ month: '2026-6', amountCents: 53789 }] }, { advances: [{ month: '2026-06', amountCents: 0 }, { month: '2026-07', amountCents: 53789 }] }, { type: 'food' }, { quantity: 0 }, { quantity: 1.5 }, { name: ' ' }]) {
            assert.throws(() => parseExpense(expense(changes)), JSON.stringify(changes));
        }
    });
});

describe('parseRecovery', () => {
    it('accepts a month, an amount and an optional note', () => {
        assert.deepEqual(parseRecovery({ month: '2026-11', amountCents: 2500 }), { month: '2026-11', amountCents: 2500, notes: '' });
        assert.equal(parseRecovery({ month: '2026-11', amountCents: 2500, notes: ' Venta 3 ' }).notes, 'Venta 3');
    });
    it('rejects bad months and amounts', () => {
        for (const body of [null, { month: '2026-00', amountCents: 1 }, { month: '2026-11', amountCents: 0 }, { month: '2026-11', amountCents: 1.5 }, { month: '2026-11', amountCents: 1, notes: 'x'.repeat(201) }]) {
            assert.throws(() => parseRecovery(body), JSON.stringify(body));
        }
    });
});

describe('buildSale', () => {
    const sale = (changes = {}) => ({ customerId: 3, date: '2026-10-30', status: 'in_progress', shippingCents: 450, paidCents: 0, items: [{ id: 'PROD_01:vehiculo', quantity: 2 }], ...changes });
    it('copies the catalog name and price into each line', () => {
        const { items } = buildSale(sale(), catalog);
        assert.deepEqual(items, [{ productId: 'PROD_01', name: 'Funko (extra: vehículo grande)', quantity: 2, unitCents: 2500 }]);
    });
    it('keeps a manually agreed price instead of the catalog one', () => {
        assert.equal(buildSale(sale({ items: [{ id: 'PROD_01', quantity: 1, unitCents: 1800 }] }), catalog).items[0].unitCents, 1800);
    });
    it('accepts the provisional PROD_99 only for sales, never in web orders', () => {
        assert.equal(buildSale(sale({ items: [{ id: 'PROD_99', quantity: 1, unitCents: 3000 }] }), catalog).items[0].name, 'Personalizado (provisional)');
        assert.throws(() => priceOrder([{ id: 'PROD_99', quantity: 1 }], catalog));
    });
    it('accepts a new customer instead of an existing one, with a phone or an Instagram user', () => {
        const built = buildSale(sale({ customerId: undefined, newCustomer: { name: ' Ana ', phone: '612345678' } }), catalog).sale;
        assert.deepEqual([built.customerId, built.newCustomer], [null, { name: 'Ana', phone: '612345678', instagram: '', publish: 1 }]);
        assert.equal(buildSale(sale({ customerId: undefined, newCustomer: { name: 'Ana', instagram: 'ana.3d' } }), catalog).sale.newCustomer.instagram, 'ana.3d');
        for (const changes of [{ newCustomer: { name: 'Ana', phone: '612345678' } }, { customerId: undefined, newCustomer: { name: 'Ana', phone: ' ' } }, { customerId: undefined, newCustomer: { name: '', phone: '612345678' } }]) {
            assert.throws(() => buildSale(sale(changes), catalog), JSON.stringify(changes));
        }
    });
    it('keeps an optional deadline, null when there is none', () => {
        assert.equal(buildSale(sale(), catalog).sale.deadline, null);
        assert.equal(buildSale(sale({ deadline: '2026-12-20' }), catalog).sale.deadline, '2026-12-20');
    });
    it('rejects invalid dates, statuses, amounts, products and a missing customer', () => {
        for (const changes of [{ deadline: '2026-13-45' }, { deadline: '' }, { customerId: undefined }, { customerId: null }, { date: '2026-02-30' }, { date: '30/10/2026' }, { status: 'pending' }, { paidCents: -1 }, { shippingCents: 4.5 }, { customerId: '3' }, { items: [] }, { items: [{ id: 'PROD_42', quantity: 1 }] }, { items: [{ id: 'PROD_01', quantity: 1, unitCents: -5 }] }]) {
            assert.throws(() => buildSale(sale(changes), catalog), JSON.stringify(changes));
        }
    });
});

describe('discounts', () => {
    it('can lower products and options with a price and their paid extras, never «a consultar», each with its product and variant', () => {
        assert.deepEqual(discountTargets({ ...catalog, PROD_09: { name: 'Retirado', price: 31, unavailable: true, extras: {} } }).map(({ key, cents }) => key + '=' + cents), ['PROD_01=2000', 'PROD_01:vehiculo=500', 'PROD_03/2-personas=3500', 'PROD_01/1-persona=2000', 'PROD_01/mascota=2000']);
        assert.deepEqual(discountTargets(catalog).map(({ product, productName, label, extra }) => [product, productName, label, extra]), [['PROD_01', 'Funko', '', false], ['PROD_01', 'Funko', 'Extra: vehículo grande', true], ['PROD_03', 'Figura', '2 personas', false], ['PROD_01', 'Cabezón', '1 persona', false], ['PROD_01', 'Cabezón', 'Mascota (por animal)', false]]);
        assert.equal(discountTargets({ 'PROD_01/1-persona': { name: 'Cabezón – 1 persona', price: 25, extras: { v: { label: 'Vehículo grande', price: 6.5 } } } })[1].label, '1 persona (extra: vehículo grande)');
    });
    it('applies to the entry or the extra, on a copy, and never raises a price', () => {
        const discounted = applyDiscounts(catalog, [{ target: 'PROD_01/1-persona', price_cents: 1500 }, { target: 'PROD_01:vehiculo', price_cents: 400 }, { target: 'PROD_01/mascota', price_cents: 2500 }, { target: 'PROD_77', price_cents: 1 }, { target: 'PROD_01:nada', price_cents: 1 }]);
        assert.equal(discounted['PROD_01/1-persona'].price, 15);
        assert.equal(discounted.PROD_01.extras.vehiculo.price, 4);
        assert.equal(discounted['PROD_01/mascota'].price, 20);
        assert.equal(catalog['PROD_01/1-persona'].price, 20);
        assert.equal(priceOrder([{ id: 'PROD_01:vehiculo', quantity: 1 }], discounted).totalCents, 2400);
    });
    it('discounts a product in all its options, extras optional, with lower prices and dates from today on', () => {
        // PROD_01 here is a product with its own price and extra plus two options, like a product with options in catalog.json.
        const valid = { product: 'PROD_01', prices: { PROD_01: 1500, 'PROD_01/1-persona': 1500, 'PROD_01/mascota': 1800 }, startsOn: '2026-12-20', endsOn: '2026-12-31' };
        assert.deepEqual(parseDiscount(valid, catalog, '2026-12-20'), { product: 'PROD_01', startsOn: '2026-12-20', endsOn: '2026-12-31', items: [
            { target: 'PROD_01', name: 'Funko', priceCents: 1500, regularCents: 2000 }, { target: 'PROD_01/1-persona', name: 'Cabezón – 1 persona', priceCents: 1500, regularCents: 2000 }, { target: 'PROD_01/mascota', name: 'Cabezón – Mascota (por animal)', priceCents: 1800, regularCents: 2000 }] });
        assert.equal(parseDiscount({ ...valid, prices: { ...valid.prices, 'PROD_01:vehiculo': 300 } }, catalog, '2026-12-20').items[1].target, 'PROD_01:vehiculo');
        for (const [change, error] of [[{ product: 'PROD_02' }, 'invalid_discount_target'], [{ product: 'PROD_99' }, 'invalid_discount_target'], [{ prices: { ...valid.prices, 'PROD_03/2-personas': 100 } }, 'invalid_discount_target'], [{ prices: null }, 'invalid_discount_target'],
            [{ prices: { PROD_01: 1500, 'PROD_01/1-persona': 1500 } }, 'invalid_discount_price'], [{ prices: { ...valid.prices, 'PROD_01/mascota': 2000 } }, 'invalid_discount_price'], [{ prices: { ...valid.prices, 'PROD_01:vehiculo': 500 } }, 'invalid_discount_price'], [{ prices: { ...valid.prices, PROD_01: 15.5 } }, 'invalid_discount_price'],
            [{ startsOn: '2026-12-19' }, 'invalid_discount_dates'], [{ endsOn: '2026-12-19' }, 'invalid_discount_dates'], [{ endsOn: '2026-02-30' }, 'invalid_discount_dates']]) {
            assert.throws(() => parseDiscount({ ...valid, ...change }, catalog, '2026-12-20'), { message: error });
        }
    });
});

describe('notices', () => {
    it('needs a text of up to 500 characters and dates from today on; sales stay open unless asked', () => {
        const valid = { message: '  Cerrado por vacaciones  ', startsOn: '2026-12-21', endsOn: '2027-01-06' };
        assert.deepEqual(parseNotice(valid, '2026-12-21'), { message: 'Cerrado por vacaciones', startsOn: '2026-12-21', endsOn: '2027-01-06', closeSales: 0 });
        assert.equal(parseNotice({ ...valid, closeSales: true }, '2026-12-21').closeSales, 1);
        for (const [change, error] of [[{ message: '   ' }, 'invalid_notice_message'], [{ message: 'x'.repeat(501) }, 'invalid_notice_message'], [{ message: 5 }, 'invalid_notice_message'],
            [{ startsOn: '2026-12-20' }, 'invalid_notice_dates'], [{ endsOn: '2026-12-20' }, 'invalid_notice_dates'], [{ endsOn: '2027-02-30' }, 'invalid_notice_dates']]) {
            assert.throws(() => parseNotice({ ...valid, ...change }, '2026-12-21'), { message: error });
        }
    });
    it('shows today\'s notices and, while one closes sales, refuses web orders before checking anything else', async () => {
        const origin = 'https://shop.test', env = { ALLOWED_ORIGIN: origin, TURNSTILE_SECRET: 'secret' }, DB = sqliteDb(), today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });
        const notices = async () => (await worker.fetch(new Request(`${origin}/api/notices`), { ...env, DB })).json();
        const order = () => worker.fetch(new Request(`${origin}/api/orders`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ lines: [{ id: 'PROD_01', quantity: 1 }], requestKey: crypto.randomUUID(), accessKey: 'a'.repeat(64) }) }), { ...env, DB });
        DB.raw.prepare("INSERT INTO notices (message, starts_on, ends_on, close_sales) VALUES ('Ayer', '2000-01-01', '2000-01-02', 1), ('Hoy', ?, ?, 0)").run(today, today);
        assert.deepEqual(await notices(), { notices: [{ message: 'Hoy' }], salesClosed: false });
        DB.raw.prepare("INSERT INTO notices (message, starts_on, ends_on, close_sales) VALUES ('Vacaciones', ?, '2999-12-31', 1)").run(today);
        assert.deepEqual(await notices(), { notices: [{ message: 'Hoy' }, { message: 'Vacaciones' }], salesClosed: true });
        const refused = await order();
        assert.equal(refused.status, 409);
        assert.match((await refused.json()).error, /no se aceptan pedidos/);
    });
});

describe('admin order deletion', () => {
    const origin = 'https://orders.test';
    const env = { ALLOWED_WORKER_ORIGIN: origin, ACCESS_TEAM_DOMAIN: 'team.test', ACCESS_AUD: 'aud', ADMIN_EMAILS: 'admin@test.com', SALES_CATALOG_URL: 'https://shop.test/catalog-all.json' };
    const realFetch = globalThis.fetch;
    let token;
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const request = (id, headers = {}) => new Request(`${origin}/api/admin/orders/${id}`, { method: 'DELETE', headers: { origin, ...headers } });
    const db = rows => ({ prepare: sql => ({ bind: id => ({ run: async () => {
        assert.match(sql, /^DELETE FROM orders WHERE id = \? AND expires_at > \?$/);
        return { meta: { changes: rows.delete(id) ? 1 : 0 } };
    } }) }) });

    before(async () => {
        const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
        const jwk = { ...await crypto.subtle.exportKey('jwk', publicKey), kid: 'k1', use: 'sig', alg: 'RS256' };
        globalThis.fetch = async url => Response.json(String(url).includes('gallery') ? gallery : String(url).includes('catalog') ? catalog : { keys: [jwk] });
        const unsigned = `${encode({ alg: 'RS256', kid: 'k1' })}.${encode({ aud: 'aud', iss: 'https://team.test', email: 'admin@test.com', exp: Date.now() / 1000 + 60 })}`;
        token = `${unsigned}.${Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(unsigned))).toString('base64url')}`;
    });
    after(() => { globalThis.fetch = realFetch; });

    it('rejects requests without a valid Access token and keeps the order', async () => {
        const rows = new Set(['7']);
        for (const headers of [{}, { 'cf-access-jwt-assertion': `${token}x` }]) {
            assert.equal((await worker.fetch(request(7, headers), { ...env, DB: db(rows) })).status, 401);
        }
        assert.ok(rows.has('7'));
    });
    it('deletes an existing order once and returns 404 afterwards', async () => {
        const DB = sqliteDb(), send = () => worker.fetch(request(7, { 'cf-access-jwt-assertion': token }), { ...env, DB });
        DB.raw.exec("INSERT INTO orders (id, order_number, request_key, request_hash, access_key_hash, total_cents, items_json, expires_at) VALUES (7, 'P-20261102/1', 'k', 'h', 'a', 0, '[]', datetime('now', '+1 day'))");
        assert.deepEqual(await (await send()).json(), { deleted: true });
        assert.equal((await send()).status, 404);
    });
    it('keeps a delivered order or sale with nothing owed: no deleting, no deadline changes', async () => {
        const DB = sqliteDb(), send = (path, method, body) => worker.fetch(new Request(`${origin}${path}`, { method, body: body && JSON.stringify(body), headers: { origin, 'content-type': 'application/json', 'cf-access-jwt-assertion': token } }), { ...env, DB });
        DB.raw.exec(`INSERT INTO sales (id, sale_date, status, shipping_cents, paid_cents) VALUES (1, '2026-11-02', 'delivered', 500, 2000);
            INSERT INTO sale_items (sale_id, product_id, name, quantity, unit_cents) VALUES (1, 'PROD_01', 'Funko', 1, 2000);
            INSERT INTO orders (id, order_number, request_key, request_hash, access_key_hash, total_cents, items_json, expires_at, status, sale_id) VALUES (7, 'P-20261102/1', 'k', 'h', 'a', 2000, '[]', datetime('now', '+1 day'), 'delivered', 1), (8, 'P-20261102/2', 'k2', 'h2', 'a2', 0, '[]', datetime('now', '+1 day'), 'delivered', NULL);`);
        const pending = async () => (await (await send('/api/admin/orders', 'GET')).json()).orders.find(order => order.id === 7).sale_pending_cents;
        // 500 € still owed: everything stays editable.
        assert.equal(await pending(), 500);
        assert.equal((await send('/api/admin/sales/1', 'PATCH', { deadline: '2026-12-01' })).status, 200);
        assert.equal((await send('/api/admin/orders/8', 'DELETE')).status, 409);
        assert.equal((await send('/api/admin/sales/1', 'PATCH', { paidCents: 2500 })).status, 200);
        assert.equal(await pending(), 0);
        for (const [path, method, body] of [['/api/admin/sales/1', 'DELETE'], ['/api/admin/sales/1', 'PATCH', { deadline: null }], ['/api/admin/sales/1', 'PATCH', { paidCents: 2400 }], ['/api/admin/orders/7', 'DELETE']]) assert.equal((await send(path, method, body)).status, 409);
        // Only the notes and the status change; out of «Entregado», the paid amount can be lowered and the debt unlocks the order.
        for (const body of [{ notes: 'Figura 57' }, { status: 'in_progress' }, { paidCents: 2400 }]) assert.equal((await send('/api/admin/sales/1', 'PATCH', body)).status, 200);
        assert.equal((await send('/api/admin/orders/7', 'DELETE')).status, 200);
        assert.equal((await send('/api/admin/sales/1', 'DELETE')).status, 200);
    });
    it('numbers the boxes of a new sale, lets a sale number change and frees them when the sale is cancelled or deleted', async () => {
        const DB = sqliteDb(), send = async (path, method = 'GET', body) => worker.fetch(new Request(`${origin}${path}`, { method, body: body && JSON.stringify(body), headers: { origin, 'content-type': 'application/json', 'cf-access-jwt-assertion': token } }), { ...env, DB });
        const numbers = async () => Object.fromEntries((await (await send('/api/admin/figure-numbers')).json()).series.map(({ key, numbers }) => [key, numbers]));
        const excel = { one: [...Array(31).keys()].map(n => n + 1).concat(40, 318), two: [1, 2, 3, 4, 5, 6, 50], car: [1, 2], pet: [1, 2, 3, 4, 5] };
        DB.raw.exec("INSERT INTO customers (id, name, instagram) VALUES (1, 'Ana', 'ana')");
        assert.deepEqual((await numbers()).pet, [1, 2, 3, 4, 5]);
        const created = await send('/api/admin/sales', 'POST', { customerId: 1, date: '2026-11-05', status: 'in_progress', shippingCents: 0, paidCents: 0, items: [{ id: 'PROD_01/1-persona', quantity: 2 }, { id: 'PROD_01/mascota', quantity: 3 }, { id: 'PROD_01', quantity: 1 }] });
        assert.equal(created.status, 201);
        const { id } = await created.json(), sale = async () => (await (await send('/api/admin/sales')).json()).sales.find(row => row.id === id);
        assert.deepEqual((await sale()).figures.map(({ series, number }) => series + number), ['one32', 'one33', 'pet6', 'pet7', 'pet8']);
        // The customer asked for 40, already used: it repeats and 33 is free again.
        const [, second] = (await sale()).figures;
        assert.equal((await send(`/api/admin/figure-numbers/${second.id}`, 'PATCH', { number: 40 })).status, 200);
        assert.deepEqual((await numbers()).one.slice(30), [31, 32, 40, 318]);
        for (const number of [0, 1.5, '7', 100000]) assert.equal((await send(`/api/admin/figure-numbers/${second.id}`, 'PATCH', { number })).status, 400);
        // The Excel numbers have no sale and do not change.
        assert.equal((await send('/api/admin/figure-numbers/1', 'PATCH', { number: 99 })).status, 404);
        // Cancelled, its numbers are free; reopened, they count again.
        assert.equal((await send(`/api/admin/sales/${id}`, 'PATCH', { status: 'cancelled' })).status, 200);
        assert.deepEqual(await numbers(), excel);
        assert.equal((await send(`/api/admin/sales/${id}`, 'PATCH', { status: 'in_progress' })).status, 200);
        assert.deepEqual((await numbers()).pet, [1, 2, 3, 4, 5, 6, 7, 8]);
        assert.equal((await send(`/api/admin/sales/${id}`, 'DELETE')).status, 200);
        assert.deepEqual(await numbers(), excel);
    });
    it('lists in the summary the customers deleted within 30 days, with their deletion date', async () => {
        const DB = sqliteDb();
        DB.raw.exec(`INSERT INTO customers (id, name, instagram) VALUES (1, 'Pronto', 'pronto'), (2, 'Lejos', 'lejos'), (3, 'Sin ventas', 'nueva');
            INSERT INTO sales (customer_id, sale_date) VALUES (1, date('now', '-3 years', '+10 days')), (2, date('now', '-3 years', '+40 days')), (1, date('now', '-4 years'));`);
        const summary = await (await worker.fetch(new Request(`${origin}/api/admin/summary`, { headers: { origin, 'cf-access-jwt-assertion': token } }), { ...env, DB })).json();
        assert.equal(summary.customers_count, 3);
        assert.deepEqual(summary.expiring.map(row => ({ ...row })), [{ name: 'Pronto', phone: '', instagram: 'pronto', delete_on: DB.raw.prepare("SELECT date('now', '+10 days') AS day").get().day }]);
    });
    it('adds up in the summary what was paid and spent each year, without cancelled sales', async () => {
        const DB = sqliteDb();
        DB.raw.exec(`INSERT INTO sales (sale_date, status, paid_cents) VALUES ('2026-03-01', 'delivered', 2000), ('2026-10-01', 'in_progress', 500), ('2026-05-01', 'cancelled', 900), ('2024-01-01', 'delivered', 300);
            INSERT INTO expenses (year, name, type, quantity, total_cents) VALUES (2026, 'PLA', 'material', 1, 1500), (2025, 'Boquilla', 'tool', 1, 700);`);
        const summary = await (await worker.fetch(new Request(`${origin}/api/admin/summary`, { headers: { origin, 'cf-access-jwt-assertion': token } }), { ...env, DB })).json();
        assert.deepEqual(summary.years.map(row => ({ ...row })), [{ year: 2026, paid_cents: 2500, expenses_cents: 1500 }, { year: 2025, paid_cents: 0, expenses_cents: 700 }, { year: 2024, paid_cents: 300, expenses_cents: 0 }]);
    });
    it('lists in the summary the sales not delivered with a deadline within 7 days or already past', async () => {
        const DB = sqliteDb();
        DB.raw.exec(`INSERT INTO customers (id, name, instagram) VALUES (1, 'Ana', 'ana');
            INSERT INTO sales (id, customer_id, sale_date, status, deadline, notes) VALUES (1, 1, '2026-11-01', 'in_progress', date('now', '+3 days'), '32'), (2, NULL, '2026-11-01', 'pending_shipping', date('now', '-2 days'), ''),
            (3, 1, '2026-11-01', 'in_progress', date('now', '+20 days'), ''), (4, 1, '2026-11-01', 'delivered', date('now'), ''), (5, 1, '2026-11-01', 'cancelled', date('now'), ''), (6, 1, '2026-11-01', 'in_progress', NULL, '');`);
        const summary = await (await worker.fetch(new Request(`${origin}/api/admin/summary`, { headers: { origin, 'cf-access-jwt-assertion': token } }), { ...env, DB })).json();
        assert.deepEqual(summary.upcoming.map(({ id, name, notes }) => ({ id, name, notes })), [{ id: 2, name: null, notes: '' }, { id: 1, name: 'Ana', notes: '32' }]);
    });
    it('refuses to change or delete an anonymised sale', async () => {
        const DB = sqliteDb();
        DB.raw.exec(`INSERT INTO sales (id, sale_date, paid_cents) VALUES (1, '2020-01-01', 2000); INSERT INTO sale_items (sale_id, product_id, name, quantity, unit_cents) VALUES (1, '', 'Venta anonimizada', 1, 2000);`);
        for (const [method, body] of [['PATCH', '{"paidCents":0}'], ['DELETE']]) {
            const response = await worker.fetch(new Request(`${origin}/api/admin/sales/1`, { method, body, headers: { origin, 'content-type': 'application/json', 'cf-access-jwt-assertion': token } }), { ...env, DB });
            assert.equal(response.status, 409);
        }
        assert.deepEqual({ ...DB.raw.prepare('SELECT paid_cents, (SELECT COUNT(*) FROM sale_items) AS lines FROM sales').get() }, { paid_cents: 2000, lines: 1 });
    });
    it('edits the notes and deadline of a sale, removes the deadline with null and rejects invalid dates', async () => {
        const DB = sqliteDb(), patch = body => worker.fetch(new Request(`${origin}/api/admin/sales/1`, { method: 'PATCH', body: JSON.stringify(body), headers: { origin, 'content-type': 'application/json', 'cf-access-jwt-assertion': token } }), { ...env, DB });
        DB.raw.exec(`INSERT INTO sales (id, sale_date, status, paid_cents, notes) VALUES (1, '2026-11-02', 'in_progress', 500, 'Pedido web'); INSERT INTO sale_items (sale_id, product_id, name, quantity, unit_cents) VALUES (1, 'PROD_01', 'Funko', 1, 2000);`);
        const row = () => ({ ...DB.raw.prepare('SELECT status, paid_cents, notes, deadline FROM sales').get() });
        assert.equal((await patch({ notes: ' Figura 57 ', deadline: '2026-12-01' })).status, 200);
        assert.deepEqual(row(), { status: 'in_progress', paid_cents: 500, notes: 'Figura 57', deadline: '2026-12-01' });
        for (const body of [{ deadline: '2026-02-30' }, { notes: 5 }, {}]) assert.equal((await patch(body)).status, 400);
        assert.equal((await patch({ deadline: null })).status, 200);
        assert.deepEqual(row(), { status: 'in_progress', paid_cents: 500, notes: 'Figura 57', deadline: null });
    });
    it('edits open sale items and shipping, keeps historical prices and reconciles figure numbers', async () => {
        const DB = sqliteDb(), send = (path, method, body) => worker.fetch(new Request(`${origin}${path}`, { method, body: body && JSON.stringify(body), headers: { origin, 'content-type': 'application/json', 'cf-access-jwt-assertion': token } }), { ...env, DB });
        DB.raw.exec(`INSERT INTO customers (id, name, instagram) VALUES (1, 'Ana', 'ana');
            INSERT INTO sales (id, customer_id, sale_date, status, shipping_cents, paid_cents) VALUES (1, 1, '2026-11-02', 'in_progress', 0, 0);
            INSERT INTO sale_items (sale_id, product_id, name, quantity, unit_cents) VALUES (1, 'PROD_01/1-persona', 'Nombre histórico', 2, 2000);
            INSERT INTO figure_numbers (series, number, sale_id) VALUES ('one', 60, 1), ('one', 61, 1);`);
        assert.equal((await send('/api/admin/sales/1', 'PATCH', { shippingCents: 450, items: [{ productId: 'PROD_01/1-persona', name: 'Nombre histórico', quantity: 1, unitCents: 2000 }, { productId: 'PROD_01:vehiculo', name: 'Funko (extra: vehículo grande)', quantity: 1, unitCents: 2500 }] })).status, 200);
        assert.deepEqual(DB.raw.prepare('SELECT product_id, name, quantity, unit_cents FROM sale_items ORDER BY id').all().map(row => ({ ...row })), [{ product_id: 'PROD_01/1-persona', name: 'Nombre histórico', quantity: 1, unit_cents: 2000 }, { product_id: 'PROD_01', name: 'Funko (extra: vehículo grande)', quantity: 1, unit_cents: 2500 }]);
        assert.equal(DB.raw.prepare('SELECT shipping_cents FROM sales WHERE id=1').get().shipping_cents, 450);
        assert.deepEqual(DB.raw.prepare('SELECT series, number FROM figure_numbers WHERE sale_id=1').all().map(row => ({ ...row })), [{ series: 'one', number: 60 }]);
        assert.equal((await send('/api/admin/sales/1', 'PATCH', { items: [{ productId: 'PROD_99', name: 'Falso', quantity: 1, unitCents: 1 }] })).status, 400);
    });
    it('merges sales through 30 days, including a 19-day extension, but rejects older sales', async () => {
        const DB = sqliteDb(), send = (path, body) => worker.fetch(new Request(`${origin}${path}`, { method: 'POST', body: JSON.stringify(body), headers: { origin, 'content-type': 'application/json', 'cf-access-jwt-assertion': token } }), { ...env, DB });
        DB.raw.exec(`INSERT INTO customers (id, name, instagram) VALUES (1, 'Ana', 'ana');
            INSERT INTO sales (id, customer_id, sale_date, status, shipping_cents, paid_cents, notes, created_at) VALUES (1, 1, '2026-11-02', 'in_progress', 100, 500, 'Principal', '2026-11-01T10:00:00.000Z'), (2, 1, '2026-11-03', 'pending_shipping', 200, 750, 'Ampliación', '2026-11-20T10:00:00.000Z');
            INSERT INTO sale_items (sale_id, product_id, name, quantity, unit_cents) VALUES (1, 'PROD_01', 'Funko', 1, 2000), (2, 'PROD_02', 'Consulta', 1, 1200);
            INSERT INTO figure_numbers (series, number, sale_id) VALUES ('one', 70, 2);
            INSERT INTO orders (id, order_number, request_key, request_hash, access_key_hash, total_cents, items_json, expires_at, sale_id) VALUES (7, 'P-20261102/1', 'k', 'h', 'a', 0, '[]', datetime('now', '+1 day'), 2);`);
        const response = await send('/api/admin/sales/1/merge', { sourceId: 2, shippingCents: 450, status: 'pending_shipping' });
        assert.equal(response.status, 200, await response.clone().text());
        assert.deepEqual({ ...DB.raw.prepare('SELECT shipping_cents, paid_cents, status, notes FROM sales WHERE id=1').get() }, { shipping_cents: 450, paid_cents: 1250, status: 'pending_shipping', notes: 'Venta 1: Principal\nVenta 2 (fusionada): Ampliación' });
        assert.equal(DB.raw.prepare('SELECT COUNT(*) AS count FROM sales').get().count, 1);
        assert.equal(DB.raw.prepare('SELECT COUNT(*) AS count FROM sale_items WHERE sale_id=1').get().count, 2);
        assert.equal(DB.raw.prepare('SELECT sale_id FROM figure_numbers WHERE number=70').get().sale_id, 1);
        assert.equal(DB.raw.prepare('SELECT sale_id FROM orders WHERE id=7').get().sale_id, 1);
        const rejected = await send('/api/admin/sales/1/merge', { sourceId: 99, shippingCents: 0, status: 'in_progress' });
        assert.equal(rejected.status, 404);
        DB.raw.exec("INSERT INTO sales (id, customer_id, sale_date, status, shipping_cents, paid_cents, created_at) VALUES (3, 1, '2026-12-01', 'in_progress', 0, 0, '2026-12-01T10:00:00.000Z')");
        assert.equal((await send('/api/admin/sales/1/merge', { sourceId: 3, shippingCents: 0, status: 'in_progress' })).status, 200);
        DB.raw.exec("INSERT INTO sales (id, customer_id, sale_date, status, shipping_cents, paid_cents, created_at) VALUES (4, 1, '2026-12-02', 'in_progress', 0, 0, '2026-12-02T10:00:00.000Z')");
        assert.equal((await send('/api/admin/sales/1/merge', { sourceId: 4, shippingCents: 0, status: 'in_progress' })).status, 409);
    });
    it('merges a selected group atomically into its oldest sale with editable fields, summed payments and duplicate figure numbers', async () => {
        const DB = sqliteDb(), send = body => worker.fetch(new Request(`${origin}/api/admin/sales/2/merge`, { method: 'POST', body: JSON.stringify(body), headers: { origin, 'content-type': 'application/json', 'cf-access-jwt-assertion': token } }), { ...env, DB });
        DB.raw.exec(`INSERT INTO customers (id, name, instagram) VALUES (1, 'Ana', 'ana');
            INSERT INTO sales (id, customer_id, sale_date, status, shipping_cents, paid_cents, notes, created_at) VALUES
                (1, 1, '2026-11-01', 'in_progress', 100, 100, 'Primera', '2026-11-01T10:00:00.000Z'),
                (2, 1, '2026-11-02', 'in_progress', 200, 200, 'Segunda', '2026-11-02T10:00:00.000Z'),
                (3, 1, '2026-11-03', 'pending_shipping', 300, 300, 'Tercera', '2026-11-03T10:00:00.000Z');
            INSERT INTO sale_items (sale_id, product_id, name, quantity, unit_cents) VALUES (1, 'PROD_01', 'Funko', 1, 2000), (2, 'PROD_02', 'Consulta', 1, 1200), (3, 'PROD_01', 'Funko', 2, 2000);
            INSERT INTO figure_numbers (series, number, sale_id) VALUES ('one', 57, 1), ('one', 57, 2), ('two', 8, 3);
            INSERT INTO orders (id, order_number, request_key, request_hash, access_key_hash, total_cents, items_json, expires_at, sale_id) VALUES (7, 'P-20261102/1', 'k', 'h', 'a', 0, '[]', datetime('now', '+1 day'), 3);`);
        const [figure1, figure2, figure3] = DB.raw.prepare('SELECT id FROM figure_numbers WHERE sale_id IS NOT NULL ORDER BY id').all().map(row => row.id);
        const response = await send({ saleIds: [3, 2, 1], shippingCents: 450, status: 'pending_shipping', notes: 'Notas revisadas', deadline: '2026-12-01', items: [{ productId: 'PROD_01', name: 'Funko', quantity: 3, unitCents: 2000 }], figures: [{ id: figure1, number: 58 }, { id: figure2, number: 57 }, { id: figure3, number: 9 }] });
        assert.equal(response.status, 200, await response.clone().text());
        assert.deepEqual({ ...DB.raw.prepare('SELECT id, shipping_cents, paid_cents, status, notes, deadline FROM sales').get() }, { id: 1, shipping_cents: 450, paid_cents: 600, status: 'pending_shipping', notes: 'Notas revisadas', deadline: '2026-12-01' });
        assert.deepEqual(DB.raw.prepare('SELECT product_id, name, quantity, unit_cents FROM sale_items WHERE sale_id=1').all().map(row => ({ ...row })), [{ product_id: 'PROD_01', name: 'Funko', quantity: 3, unit_cents: 2000 }]);
        assert.deepEqual(DB.raw.prepare('SELECT id, series, number FROM figure_numbers WHERE sale_id=1 ORDER BY id').all().map(row => ({ ...row })), [{ id: figure1, series: 'one', number: 58 }, { id: figure2, series: 'one', number: 57 }, { id: figure3, series: 'two', number: 9 }]);
        assert.equal(DB.raw.prepare('SELECT sale_id FROM orders WHERE id=7').get().sale_id, 1);
        assert.equal((await send({ saleIds: [2, 99], shippingCents: 0, status: 'in_progress', notes: '', deadline: null, items: [{ productId: 'PROD_01', name: 'Funko', quantity: 1, unitCents: 2000 }], figures: [] })).status, 404);
    });
    it('merges large batches and reprices lines with extras, and says which field is wrong', async () => {
        const DB = sqliteDb(), send = changes => worker.fetch(new Request(`${origin}/api/admin/sales/1/merge`, { method: 'POST', body: JSON.stringify({ saleIds: [1, 2], shippingCents: 0, status: 'in_progress', notes: '', deadline: null, figures: [], ...changes }), headers: { origin, 'content-type': 'application/json', 'cf-access-jwt-assertion': token } }), { ...env, DB });
        DB.raw.exec(`INSERT INTO customers (id, name, instagram) VALUES (1, 'Ana', 'ana');
            INSERT INTO sales (id, customer_id, sale_date, status, shipping_cents, paid_cents, created_at) VALUES (1, 1, '2026-11-01', 'in_progress', 0, 0, '2026-11-01T10:00:00.000Z'), (2, 1, '2026-11-02', 'in_progress', 0, 0, '2026-11-02T10:00:00.000Z');
            INSERT INTO sale_items (sale_id, product_id, name, quantity, unit_cents) VALUES (1, 'PROD_02', 'Nombre antiguo', 1, 9000), (2, 'PROD_01', 'Funko (extra: vehículo grande)', 1, 2500);`);
        const line = { productId: 'PROD_02', name: 'Nombre antiguo', quantity: 180, unitCents: 60 }, extra = { productId: 'PROD_01', name: 'Funko (extra: vehículo grande)', quantity: 1, unitCents: 2000 };
        for (const [changes, message] of [[{ items: [{ ...line, quantity: 10000 }] }, /cantidad/], [{ items: [{ ...line, unitCents: -1 }] }, /precio por unidad/], [{ items: [{ ...line, name: 'Falso' }] }, /catálogo/], [{ items: [] }, /entre 1 y 30 artículos/], [{ items: [line], notes: 'a'.repeat(1001) }, /notas/], [{ items: [line], shippingCents: -1 }, /envío/], [{ items: [line], deadline: '2026-02-31' }, /fecha límite/]]) {
            const response = await send(changes);
            assert.equal(response.status, 400);
            assert.match((await response.json()).error, message);
        }
        assert.equal((await send({ items: [line, extra] })).status, 200);
        assert.deepEqual(DB.raw.prepare('SELECT quantity, unit_cents FROM sale_items WHERE sale_id = 1 ORDER BY id').all().map(row => ({ ...row })), [{ quantity: 180, unit_cents: 60 }, { quantity: 1, unit_cents: 2000 }]);
    });
    it('merges sales in any status, also delivered and paid, but never anonymised ones', async () => {
        const DB = sqliteDb(), send = body => worker.fetch(new Request(`${origin}/api/admin/sales/1/merge`, { method: 'POST', body: JSON.stringify(body), headers: { origin, 'content-type': 'application/json', 'cf-access-jwt-assertion': token } }), { ...env, DB });
        DB.raw.exec(`INSERT INTO customers (id, name, instagram) VALUES (1, 'Ana', 'ana');
            INSERT INTO sales (id, customer_id, sale_date, status, shipping_cents, paid_cents, created_at) VALUES
                (1, 1, '2026-11-01', 'delivered', 0, 2000, '2026-11-01T10:00:00.000Z'),
                (2, 1, '2026-11-02', 'delivered', 0, 1200, '2026-11-02T10:00:00.000Z'),
                (3, 1, '2026-11-03', 'cancelled', 0, 0, '2026-11-03T10:00:00.000Z'),
                (4, 1, '2026-11-04', 'delivered', 0, 500, '2026-11-04T10:00:00.000Z');
            INSERT INTO sale_items (sale_id, product_id, name, quantity, unit_cents) VALUES (1, 'PROD_01', 'Funko', 1, 2000), (2, 'PROD_02', 'Consulta', 1, 1200), (3, 'PROD_02', 'Consulta', 1, 1200), (4, '', 'Anonimizada', 1, 500);`);
        assert.equal((await send({ sourceId: 4, shippingCents: 0, status: 'delivered' })).status, 409);
        assert.equal((await send({ sourceId: 2, shippingCents: 0, status: 'otro' })).status, 400);
        for (const sourceId of [2, 3]) assert.equal((await send({ sourceId, shippingCents: 0, status: 'delivered' })).status, 200);
        assert.deepEqual(DB.raw.prepare('SELECT id, status, paid_cents FROM sales ORDER BY id').all().map(row => ({ ...row })), [{ id: 1, status: 'delivered', paid_cents: 3200 }, { id: 4, status: 'delivered', paid_cents: 500 }]);
    });
    it('passes a web order to sales once, in progress, with the agreed prices and the same customer checks', async () => {
        const DB = sqliteDb(), send = (path, method, body) => worker.fetch(new Request(`${origin}${path}`, { method, body: body && JSON.stringify(body), headers: { origin, 'content-type': 'application/json', 'cf-access-jwt-assertion': token } }), { ...env, DB });
        const { items } = priceOrder([{ id: 'PROD_01:vehiculo', quantity: 2 }, { id: 'PROD_02', quantity: 1 }], catalog);
        DB.raw.prepare("INSERT INTO orders (id, order_number, request_key, request_hash, access_key_hash, total_cents, items_json, expires_at) VALUES (7, 'P-20261102/1', 'k', 'h', 'a', 5000, ?, datetime('now', '+1 day'))").run(JSON.stringify(items));
        DB.raw.exec("INSERT INTO customers (id, name, phone) VALUES (1, 'Ana', '612345678')");
        const body = { newCustomer: { name: 'ána', instagram: 'otra' }, shippingCents: 450, prices: [2500, 1200] };
        assert.equal((await send('/api/admin/orders/7/sale', 'POST', body)).status, 409);
        assert.equal((await send('/api/admin/orders/7/sale', 'POST', { ...body, prices: [2500] })).status, 400);
        assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0);
        const created = await send('/api/admin/orders/7/sale', 'POST', { ...body, newCustomer: { name: 'Bea', instagram: 'bea' }, notes: ' Pedido web P-20261102/1 · figura 57 ', deadline: '2026-12-01' });
        assert.equal(created.status, 201);
        const { id } = await created.json();
        assert.deepEqual({ ...DB.raw.prepare('SELECT c.name, s.status, s.notes, s.deadline, s.shipping_cents, s.paid_cents FROM sales s JOIN customers c ON c.id = s.customer_id WHERE s.id = ?').get(id) }, { name: 'Bea', status: 'in_progress', notes: 'Pedido web P-20261102/1 · figura 57', deadline: '2026-12-01', shipping_cents: 450, paid_cents: 0 });
        assert.deepEqual(DB.raw.prepare('SELECT product_id, name, quantity, unit_cents FROM sale_items ORDER BY id').all().map(row => ({ ...row })), [{ product_id: 'PROD_01', name: 'Funko (extra: vehículo grande)', quantity: 2, unit_cents: 2500 }, { product_id: 'PROD_02', name: 'Consulta', quantity: 1, unit_cents: 1200 }]);
        assert.deepEqual({ ...DB.raw.prepare('SELECT sale_id, status FROM orders').get() }, { sale_id: id, status: 'confirmed' });
        assert.equal((await send('/api/admin/orders/7/sale', 'POST', { customerId: 1, shippingCents: 0, prices: [2500, 1200] })).status, 409);
        // Deleting the sale frees the order again.
        await send(`/api/admin/sales/${id}`, 'DELETE');
        assert.equal(DB.raw.prepare('SELECT sale_id FROM orders').get().sale_id, null);
        assert.equal((await send('/api/admin/orders/7/sale', 'POST', { customerId: 1, shippingCents: 0, prices: [2500, 1200] })).status, 201);
    });
    it('serves the admin home and orders pages only with a valid Access token', async () => {
        const page = (path, headers = {}) => worker.fetch(new Request(`${origin}${path}`, { headers }), env);
        const paths = ['/admin', '/admin/orders', '/admin/sales', '/admin/customers', '/admin/expenses', '/admin/amortization', '/admin/discounts', '/admin/gallery'];
        for (const path of paths) assert.equal((await page(path)).status, 401);
        const [home, orders, ...others] = await Promise.all(paths.map(async path => (await page(path, { 'cf-access-jwt-assertion': token })).text()));
        for (const path of paths.slice(2)) assert.match(home, new RegExp(`href="${path.replaceAll('/', '\\/')}"`));
        assert.match(home, /href="\/admin\/orders"/);
        assert.match(home, /app\.pagescms\.org/);
        assert.match(home, /id="global-total"[\s\S]*id="pending-total"[\s\S]*id="unassigned-total"[\s\S]*\/api\/admin\/summary/);
        assert.match(orders, /id="orders"/);
        assert.match(orders, /href="\/admin"/);
        assert.match(others[0], /class="primary" type="button">Fusionar ventas<\/button>[\s\S]*id="cancel-selection"[\s\S]*id="review-merge"/);
        assert.match(others[0], /id="paid-preview"[\s\S]*id="confirm-merge"/);
        assert.match(others[0], /<h3 id="merge-title">Fusión de ventas<\/h3>/);
        assert.match(others[0], /choose\.className='sale-select'[\s\S]*numberCell\.append\(choose\)/);
        assert.match(others[0], /detail-line-field','Cantidad'[\s\S]*detail-line-field','Precio por unidad/);
        assert.match(others[0], /items\.hidden=editable/);
        assert.match(others[0], /#merge-fields\{margin-top:1\.5rem\}/);
        // Each page's inline script must parse.
        for (const html of [home, orders, ...others]) new Function(html.split('<script>').pop().split('</script>')[0]);
    });
    it('offers to add the shipping to the expenses as «Envío» of today, in the payday month, only when accepted', async () => {
        const html = await (await worker.fetch(new Request(`${origin}/admin/sales`, { headers: { 'cf-access-jwt-assertion': token } }), env)).text();
        const source = html.match(/async function offerShippingExpense[^\n]*/)[0];
        const run = async (cents, accept, today, fail = false) => {
            const sent = [], RealDate = Date;
            globalThis.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [`${today}T12:00:00Z`])); } };
            try {
                const offer = new Function('confirm', 'api', 'money', `${source}; return offerShippingExpense;`)(() => accept, async (path, options) => { if (fail) throw new Error('caído'); sent.push([path, JSON.parse(options.body)]); }, value => `${value} €`);
                return { error: await offer(cents), sent };
            } finally { globalThis.Date = RealDate; }
        };
        assert.deepEqual(await run(564, true, '2026-12-20'), { error: '', sent: [['/api/admin/expenses', { name: 'Envío 20/12/2026', type: 'shipping', quantity: 1, totalCents: 564, advances: [{ month: '2026-12', amountCents: 564 }] }]] });
        // From day 27 it counts for the next month, also across the year.
        assert.equal((await run(500, true, '2026-12-28')).sent[0][1].advances[0].month, '2027-01');
        assert.equal((await run(500, true, '2027-03-05')).sent[0][1].name, 'Envío 05/03/2027');
        assert.deepEqual(await run(500, false, '2026-12-20'), { error: '', sent: [] });
        assert.deepEqual(await run(0, true, '2026-12-20'), { error: '', sent: [] });
        assert.match((await run(500, true, '2026-12-20', true)).error, /La venta se ha guardado, pero el envío no se ha añadido a Gastos: caído/);
    });
    it('groups the photos of a product, each photo in one group only, and gives the web only the groups with photos', async () => {
        const DB = sqliteDb();
        const send = async (path, method = 'GET', body) => worker.fetch(new Request(`${origin}${path}`, { method, body: body && JSON.stringify(body), headers: { origin, 'content-type': 'application/json', 'cf-access-jwt-assertion': token } }), { ...env, CATALOG_URL: 'https://shop.test/catalog.json', DB });
        const create = (label, images, productId = 'PROD_01', optionId) => send('/api/admin/gallery', 'POST', { productId, label, images, optionId });
        const one = await create('1 persona', ['/img/PROD_01/1.jpg', '/img/PROD_01/2.jpg'], 'PROD_01', '1-persona');
        assert.equal(one.status, 201);
        const { id } = await one.json();
        const taken = await create('2 personas', ['/img/PROD_01/2.jpg', '/img/PROD_01/3.jpg']);
        assert.equal(taken.status, 409);
        assert.match((await taken.json()).error, /2\.jpg \(en «1 persona»\)/);
        assert.equal((await create('1 PERSONA', ['/img/PROD_01/3.jpg'])).status, 409);
        // One group per purchase option.
        const sameOption = await create('Otra', ['/img/PROD_01/4.jpg'], 'PROD_01', '1-persona');
        assert.equal(sameOption.status, 409);
        assert.match((await sameOption.json()).error, /enlazada al grupo «1 persona»/);
        assert.equal((await create('2 personas', ['/img/PROD_01/3.jpg'], 'PROD_01', '2-personas')).status, 201);
        // The same name in another product is fine.
        assert.equal((await create('1 persona', ['/img/PROD_05/1.jpg'], 'PROD_05')).status, 201);
        const list = await (await send('/api/admin/gallery')).json();
        assert.equal(list.site, 'https://shop.test');
        assert.deepEqual(list.products, gallery);
        assert.deepEqual(list.groups.map(group => [group.product_id, group.label, group.option_id, group.images]), [['PROD_01', '1 persona', '1-persona', ['/img/PROD_01/1.jpg', '/img/PROD_01/2.jpg']], ['PROD_01', '2 personas', '2-personas', ['/img/PROD_01/3.jpg']], ['PROD_05', '1 persona', null, ['/img/PROD_05/1.jpg']]]);
        // Editing replaces the photos, so 2.jpg is free again for the other group.
        assert.equal((await send(`/api/admin/gallery/${id}`, 'PATCH', { label: '1 persona', images: ['/img/PROD_01/1.jpg'], optionId: '1-persona' })).status, 200);
        assert.equal((await send(`/api/admin/gallery/${id + 1}`, 'PATCH', { label: '2 personas', images: ['/img/PROD_01/3.jpg', '/img/PROD_01/2.jpg'], optionId: '1-persona' })).status, 409);
        assert.equal((await send(`/api/admin/gallery/${id + 1}`, 'PATCH', { label: '2 personas', images: ['/img/PROD_01/3.jpg', '/img/PROD_01/2.jpg'], optionId: '2-personas' })).status, 200);
        assert.equal((await send(`/api/admin/gallery/${id}`, 'PATCH', { label: '2 personas', images: ['/img/PROD_01/1.jpg'] })).status, 409);
        const web = await worker.fetch(new Request(`${origin}/api/gallery/PROD_01`), { ...env, DB });
        assert.equal(web.headers.get('cache-control'), 'public, max-age=60');
        assert.deepEqual((await web.json()).groups, [{ label: '1 persona', option: '1-persona', images: ['/img/PROD_01/1.jpg'] }, { label: '2 personas', option: '2-personas', images: ['/img/PROD_01/3.jpg', '/img/PROD_01/2.jpg'] }]);
        assert.equal((await send(`/api/admin/gallery/${id}`, 'DELETE')).status, 200);
        assert.equal((await send(`/api/admin/gallery/${id}`, 'DELETE')).status, 404);
        assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM gallery_images WHERE image = '/img/PROD_01/1.jpg'").get().n, 0);
        assert.deepEqual((await (await worker.fetch(new Request(`${origin}/api/gallery/PROD_07`), { ...env, DB })).json()).groups, []);
    });
    it('creates a discount per product in all its options, without overlaps, shows only the active ones to the web and keeps the past ones', async () => {
        const DB = sqliteDb(), day = offset => { const date = new Date(); date.setUTCDate(date.getUTCDate() + offset); return date.toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' }); };
        const send = async (path, method = 'GET', body) => worker.fetch(new Request(`${origin}${path}`, { method, body: body && JSON.stringify(body), headers: { origin, 'content-type': 'application/json', 'cf-access-jwt-assertion': token } }), { ...env, CATALOG_URL: 'https://shop.test/catalog.json', DB });
        const all = { PROD_01: 1500, 'PROD_01/1-persona': 1500, 'PROD_01/mascota': 1800 };
        const create = (prices, startsOn, endsOn, product = 'PROD_01') => send('/api/admin/discounts', 'POST', { product, prices, startsOn, endsOn });
        const created = await create({ ...all, 'PROD_01:vehiculo': 400 }, day(0), day(6));
        assert.equal(created.status, 201);
        assert.deepEqual(await created.json(), { created: 4 });
        // Same product on a day already taken: refused, whatever the variants; right after it: fine.
        assert.equal((await create(all, day(6), day(10))).status, 409);
        assert.equal((await create(all, day(7), day(10))).status, 201);
        const missing = await create({ PROD_01: 1500, 'PROD_01/1-persona': 1500 }, day(20), day(21));
        assert.equal(missing.status, 400);
        assert.match((await missing.json()).error, /cada opción/);
        DB.raw.exec(`INSERT INTO discounts (id, target, name, price_cents, regular_cents, starts_on, ends_on) VALUES (99, 'PROD_03/2-personas', 'Figura – 2 personas', 3000, 3500, '${day(-10)}', '${day(-1)}')`);
        const web = await worker.fetch(new Request(`${origin}/api/discounts`), { ...env, DB });
        assert.equal(web.headers.get('cache-control'), 'public, max-age=60');
        assert.deepEqual((await web.json()).discounts, { PROD_01: { price: 15, until: day(6) }, 'PROD_01/1-persona': { price: 15, until: day(6) }, 'PROD_01/mascota': { price: 18, until: day(6) }, 'PROD_01:vehiculo': { price: 4, until: day(6) } });
        const list = await (await send('/api/admin/discounts')).json();
        assert.equal(list.today, day(0));
        assert.deepEqual([...new Set(list.discounts.map(row => row.product))], ['PROD_01', 'PROD_03']);
        assert.equal(list.discounts.length, 8);
        assert.equal(list.targets.length, 5);
        // A new sale starts from today's price.
        assert.equal((await (await send('/api/admin/catalog')).json()).catalog['PROD_01/1-persona'].price, 15);
        // The home page counts discounts, not rows.
        const summary = await (await send('/api/admin/summary')).json();
        assert.deepEqual([summary.discounts_active, summary.discounts_scheduled], [1, 1]);
        assert.equal((await send('/api/admin/discounts/99', 'DELETE')).status, 409);
        // Deleting by any of its rows takes the whole discount, and only that one.
        const activeId = list.discounts.find(row => row.target === 'PROD_01/mascota' && row.starts_on === day(0)).id;
        assert.equal((await send(`/api/admin/discounts/${activeId}`, 'DELETE')).status, 200);
        assert.equal((await send(`/api/admin/discounts/${activeId}`, 'DELETE')).status, 404);
        assert.deepEqual(DB.raw.prepare('SELECT starts_on, COUNT(*) AS rows FROM discounts GROUP BY starts_on ORDER BY starts_on').all().map(row => ({ ...row })), [{ starts_on: day(-10), rows: 1 }, { starts_on: day(7), rows: 3 }]);
    });
});
