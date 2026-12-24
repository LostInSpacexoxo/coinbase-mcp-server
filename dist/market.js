import { D, amount, check } from './decimal.js';
import { globalName, restProduct } from './rules.js';
const intervals = {
    '1m': ['ONE_MINUTE', '1', 60],
    '5m': ['FIVE_MINUTE', '5', 300],
    '15m': ['FIFTEEN_MINUTE', '15', 900],
    '30m': ['THIRTY_MINUTE', '30', 1800],
    '1h': ['ONE_HOUR', '60', 3600],
    '2h': ['TWO_HOUR', '120', 7200],
    '6h': ['SIX_HOUR', '360', 21600],
    '1d': ['ONE_DAY', '1D', 86400],
};
export async function ticker(client, productId) {
    const name = globalName(productId);
    if (name) {
        const t = await client.global.getTicker({ instrument_name: name });
        check(t.instrument_name === name, 'Unexpected ticker instrument.');
        return {
            productId,
            last: t.last_price == null ? null : String(t.last_price),
            bid: t.best_bid_price == null ? null : String(t.best_bid_price),
            ask: t.best_ask_price == null ? null : String(t.best_ask_price),
        };
    }
    const t = await client.advanced.getPublicMarketTrades({ product_id: productId, limit: 1 });
    const trade = t.trades[0];
    check(!trade || trade.product_id === productId, 'Unexpected ticker product.');
    return { productId, last: trade?.price ?? null, bid: t.best_bid, ask: t.best_ask };
}
export async function funding(client, productId) {
    const name = globalName(productId);
    if (!name) {
        const { p } = await restProduct(client, productId);
        const details = p.future_product_details?.perpetual_details;
        check(details?.funding_rate, 'No perpetual funding rate is exposed for this product.');
        return {
            productId,
            fundingRate: details.funding_rate,
            fundingTime: details.funding_time || null,
            funding8h: null,
            markPrice: 'mark_price' in p ? p.mark_price : null,
            indexPrice: 'index_price' in p ? p.index_price : null,
        };
    }
    const t = await client.global.getTicker({ instrument_name: name });
    check(t.instrument_name === name && t.current_funding != null, 'Perpetual funding is unavailable.');
    return {
        productId,
        fundingRate: String(t.current_funding),
        funding8h: t.funding_8h == null ? null : String(t.funding_8h),
        markPrice: t.mark_price == null ? null : String(t.mark_price),
        indexPrice: t.index_price == null ? null : String(t.index_price),
    };
}
export async function candles(client, productId, interval, limit) {
    const [granularity, resolution, seconds] = intervals[interval];
    const end = Math.floor(Date.now() / 1000);
    const start = end - seconds * limit;
    const name = globalName(productId);
    let rows;
    if (name) {
        const params = {
            instrument_name: name,
            resolution,
            start_timestamp: start * 1000,
            end_timestamp: end * 1000,
        };
        let c;
        try {
            c = await client.global.getTradingviewChartData(params);
        }
        catch (err) {
            const rpcCode = err?.body?.error?.code;
            if (rpcCode !== -32601)
                throw err;
            c = await client.global.get('/api/v2/public/get_tradingview_chart_data', params);
        }
        check(c.status === 'ok' || c.status === 'no_data', 'Invalid candle response.');
        rows = (c.ticks ?? []).map((time, i) => ({
            time,
            open: amount(c.open?.[i], 'open').toFixed(),
            high: amount(c.high?.[i], 'high').toFixed(),
            low: amount(c.low?.[i], 'low').toFixed(),
            close: amount(c.close?.[i], 'close').toFixed(),
            volume: amount(c.volume?.[i], 'volume', true).toFixed(),
        }));
    }
    else {
        const c = await client.advanced.getPublicProductCandles({
            product_id: productId,
            granularity,
            start: String(start),
            end: String(end),
            limit,
        });
        rows = c.candles.map(({ start, open, high, low, close, volume }) => ({
            time: Number(start) * 1000,
            open,
            high,
            low,
            close,
            volume,
        }));
    }
    return { productId, interval, candles: rows.sort((a, b) => a.time - b.time).slice(-limit) };
}
export async function orderBook(client, productId, depth) {
    const name = globalName(productId);
    function levels(rows, multiplier, direction) {
        return rows
            .map(([p, q]) => [
            amount(p, 'book price').toFixed(),
            amount(q, 'book size').times(multiplier).toFixed(),
        ])
            .sort(([p], [other]) => direction * new D(p).cmp(other))
            .slice(0, depth);
    }
    if (name) {
        const bucket = [1, 5, 10, 20, 50, 100].find((n) => n >= depth);
        const b = await client.global.getOrderBook({ instrument_name: name, depth: bucket });
        check(b.instrument_name === name, 'Unexpected order book instrument.');
        return { productId, bids: levels(b.bids, '1', -1), asks: levels(b.asks, '1', 1) };
    }
    const [{ pricebook: b }, { multiplier }] = await Promise.all([
        client.advanced.getPublicProductBook({ product_id: productId, limit: depth }),
        restProduct(client, productId),
    ]);
    check(b.product_id === productId, 'Unexpected order book product.');
    return {
        productId,
        bids: levels(b.bids.map((x) => [x.price, x.size]), multiplier.toFixed(), -1),
        asks: levels(b.asks.map((x) => [x.price, x.size]), multiplier.toFixed(), 1),
    };
}
export function estimate(book, side, baseQty, quoteNotional) {
    let remaining = amount(baseQty ?? quoteNotional, 'target');
    const bid = book.bids[0]?.[0], ask = book.asks[0]?.[0];
    const mid = bid && ask ? new D(bid).plus(ask).div(2) : null;
    let base = new D(0), quote = new D(0), levelsConsumed = 0;
    const levels = side === 'buy' ? book.asks : book.bids;
    for (const [price, size] of levels) {
        const capacity = baseQty !== undefined ? new D(size) : new D(size).times(price);
        const take = D.min(remaining, capacity);
        base = base.plus(baseQty !== undefined ? take : take.eq(capacity) ? size : take.div(price));
        quote = quote.plus(baseQty !== undefined ? take.times(price) : take);
        levelsConsumed++;
        remaining = remaining.minus(take);
        if (remaining.isZero())
            break;
    }
    const vwap = levelsConsumed === 1 ? new D(levels[0][0]) : base.gt(0) ? quote.div(base) : null;
    const adverse = vwap && mid
        ? vwap
            .minus(mid)
            .times(side === 'buy' ? 10000 : -10000)
            .div(mid)
        : null;
    return {
        productId: book.productId,
        side,
        mid: mid?.toFixed() ?? null,
        vwap: vwap?.toSignificantDigits(40).toFixed() ?? null,
        slippageBps: adverse?.toSignificantDigits(40).toFixed() ?? null,
        filledBase: base.toSignificantDigits(40).toFixed(),
        filledQuote: quote.toSignificantDigits(40).toFixed(),
        levelsConsumed,
        fullyFilled: remaining.isZero(),
        remaining: remaining.toFixed(),
        remainingUnit: baseQty ? 'base' : 'quote',
    };
}
