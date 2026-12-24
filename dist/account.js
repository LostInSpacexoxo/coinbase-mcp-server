import { check } from './decimal.js';
// A short page may still have a successor. Only an explicit has_next=false ends the scan.
async function* pages(read) {
    const seen = new Set();
    let cursor;
    while (true) {
        const page = await read(cursor);
        check(Array.isArray(page.rows) && typeof page.has_next === 'boolean', 'Invalid private API page.');
        yield page.rows;
        if (!page.has_next)
            return;
        cursor = page.cursor;
        check(typeof cursor === 'string' && cursor.length > 0 && !seen.has(cursor) && seen.size < 1000, 'Incomplete or repeated private API cursor.');
        seen.add(cursor);
    }
}
export async function balances(client, limit, cursor) {
    const page = await client.advanced.getAccounts({ cursor, limit });
    check(Array.isArray(page.accounts) &&
        typeof page.has_next === 'boolean' &&
        (!page.has_next || (page.cursor && page.cursor !== cursor)), 'Invalid accounts page.');
    return { accounts: page.accounts, nextCursor: page.has_next ? page.cursor : null };
}
function orderPages(client) {
    return pages(async (cursor) => {
        const p = await client.advanced.getOrders({ order_status: ['OPEN'], cursor, limit: 100 });
        return { rows: p.orders, has_next: p.has_next, cursor: p.cursor };
    });
}
export async function checkCapacity(client, maximum) {
    let count = 0;
    for await (const orders of orderPages(client)) {
        count += orders.length;
        check(count < maximum, 'Open order count reached --max-open-orders.');
    }
}
export async function openOrders(client, offset, limit, market) {
    if (market === 'perpetual') {
        const all = await client.global.getOpenOrdersByCurrency({ currency: 'USDC', kind: 'future' });
        check(Array.isArray(all), 'Invalid perpetual orders response.');
        const orders = all.filter((order) => order.instrument_name.endsWith('_USDC-PERPETUAL'));
        return {
            orders: orders.slice(offset, offset + limit),
            totalCount: orders.length,
            nextOffset: offset + limit < orders.length ? offset + limit : null,
        };
    }
    const orders = [];
    let totalCount = 0;
    for await (const rows of orderPages(client)) {
        for (const order of rows) {
            if (totalCount >= offset && orders.length < limit)
                orders.push(order);
            totalCount++;
        }
    }
    return { orders, totalCount, nextOffset: offset + limit < totalCount ? offset + limit : null };
}
export async function positions(client, market) {
    const rows = market === 'futures'
        ? (await client.advanced.getFuturesPositions()).positions
        : await client.global.getPositions({ currency: 'USDC', kind: 'future' });
    check(Array.isArray(rows), 'Invalid positions response.');
    return {
        market,
        positions: market === 'perpetual'
            ? rows.filter((p) => 'instrument_name' in p && p.instrument_name?.endsWith('_USDC-PERPETUAL'))
            : rows,
    };
}
