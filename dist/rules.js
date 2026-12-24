import { amount, check } from './decimal.js';
export function globalName(productId) {
    const match = /^([A-Z0-9]+)-PERP-INTX$/.exec(productId);
    return match ? match[1] + '_USDC-PERPETUAL' : undefined;
}
export async function restProduct(client, productId) {
    const p = await client.advanced.getPublicProduct({ product_id: productId });
    check(p.product_id === productId, 'Coinbase returned a different product.');
    const futures = p.product_type === 'FUTURE' && p.product_venue === 'FCM';
    check(p.product_type === 'SPOT' || futures, 'Unsupported product type or venue.');
    const multiplier = amount(futures ? p.future_product_details?.contract_size : '1', 'contract size');
    return { p, futures, multiplier };
}
export async function rules(client, productId) {
    const instrumentName = globalName(productId);
    if (instrumentName) {
        const p = await client.global.getInstrument({ instrument_name: instrumentName });
        check(p.instrument_name === instrumentName &&
            p.base_currency === productId.split('-')[0] &&
            p.quote_currency === 'USDC' &&
            p.settlement_currency === 'USDC' &&
            p.kind === 'future' &&
            p.settlement_period === 'perpetual' &&
            (p.instrument_type ?? p.future_type) === 'linear', 'Unexpected perpetual instrument.');
        const bands = p.tick_size_steps;
        const steps = (Array.isArray(bands) ? bands : bands ? [bands] : [])
            .map((b) => ({
            above: amount(b.above_price, 'tick threshold', true).toFixed(),
            tick: amount(b.tick_size, 'price tick').toFixed(),
        }))
            .sort((a, b) => amount(a.above, 'threshold', true).cmp(b.above));
        return {
            productId,
            instrumentName,
            market: 'perpetual',
            quote: 'USDC',
            tickSize: amount(p.tick_size, 'price tick').toFixed(),
            tickSizeSteps: steps,
            qtyStep: amount(p.qty_tick_size ?? p.contract_size, 'base step').toFixed(),
            minQty: amount(p.min_trade_amount, 'minimum quantity').toFixed(),
            maxQty: null,
            contractSize: amount(p.contract_size, 'contract size').toFixed(),
            minNotional: null,
            maxNotional: null,
            status: p.state ?? (p.is_active ? 'open' : 'inactive'),
            tradable: p.is_active === true && (p.state === undefined || p.state === 'open'),
            postOnly: false,
            liveRoute: false,
        };
    }
    const { p, futures, multiplier } = await restProduct(client, productId);
    const step = amount(p.base_increment, 'quantity step');
    check(!futures || step.isInteger(), 'Expected whole-contract futures increments.');
    return {
        productId,
        instrumentName: productId,
        market: futures ? 'futures' : 'spot',
        quote: p.quote_currency_id,
        tickSize: amount(p.price_increment, 'price tick').toFixed(),
        tickSizeSteps: [],
        qtyStep: step.times(multiplier).toFixed(),
        minQty: amount(p.base_min_size, 'minimum quantity', true).times(multiplier).toFixed(),
        maxQty: amount(p.base_max_size, 'maximum quantity').times(multiplier).toFixed(),
        minNotional: amount(p.quote_min_size, 'minimum quote size', true).toFixed(),
        maxNotional: amount(p.quote_max_size, 'maximum quote size').toFixed(),
        contractSize: multiplier.toFixed(),
        status: p.status,
        postOnly: p.post_only,
        liveRoute: true,
        tradable: p.status?.toLowerCase() === 'online' &&
            p.is_disabled === false &&
            p.trading_disabled === false &&
            p.cancel_only === false &&
            p.view_only === false &&
            p.auction_mode === false &&
            typeof p.post_only === 'boolean',
    };
}
