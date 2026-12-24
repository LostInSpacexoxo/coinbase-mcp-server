import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';

export const orderId = '00000000-0000-4000-8000-000000000001';
const name = 'BTC_USDC-PERPETUAL';
const levels = {
  bids: [
    [99, 1],
    [97, 2],
  ],
  asks: [
    [101, 1],
    [103, 2],
  ],
};
const candle = { start: '1800000000', open: '99', high: '102', low: '98', close: '101', volume: '2' };

export async function fixture() {
  const requests = [];
  const state = { open: [], fail: '', badCursor: false, product: {}, bands: [], reject: false };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    const { authorization, ...headers } = req.headers;
    requests.push({
      path,
      method: req.method,
      query: url.searchParams,
      headers,
      signed: !!authorization,
      rpcMethod: body.method,
      body: body.method === 'public/auth' ? {} : body,
    });
    function send(data, status = 200) {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    }
    if (path === state.fail) return send({ error: 'fixture failure' }, 503);
    if (path === '/api/v2' || path === '/api/v2/public/auth') {
      if (body.method?.startsWith('private/') && !authorization) return send({}, 401);
      const rpc = (result) => send({ jsonrpc: '2.0', id: body.id, result });
      switch (body.method?.split('/').pop()) {
        case 'get_instrument':
          return rpc({
            instrument_name: name,
            base_currency: 'BTC',
            quote_currency: 'USDC',
            settlement_currency: 'USDC',
            settlement_period: 'perpetual',
            kind: 'future',
            instrument_type: 'linear',
            is_active: true,
            state: 'open',
            contract_size: 0.01,
            tick_size: 0.25,
            tick_size_steps: state.bands,
            min_trade_amount: 0.01,
          });
        case 'ticker':
          return rpc({
            instrument_name: name,
            last_price: 100,
            best_bid_price: 99,
            best_ask_price: 101,
            index_price: 100,
            mark_price: 100.1,
            current_funding: -0.0001,
            funding_8h: 0.0003,
          });
        case 'get_order_book':
          return rpc({ instrument_name: name, ...levels });
        case 'get_tradingview_chart_data':
          return rpc({
            status: 'ok',
            ticks: [1800000000000],
            open: [99],
            high: [102],
            low: [98],
            close: [101],
            volume: [2],
          });
        case 'auth':
          return rpc({ access_token: randomUUID(), expires_in: 300, token_type: 'bearer' });
        case 'get_open_orders_by_currency':
          return rpc([{ instrument_name: name, order_id: orderId }]);
        case 'get_positions':
          return rpc([{ instrument_name: name, size_currency: 0.02 }]);
      }
    }
    if (path.includes('/market/')) {
      const parts = path.split('/');
      const product_id = parts[6] ?? url.searchParams.get('product_id');
      const futures = product_id?.endsWith('-CDE');
      if (path.endsWith('/product_book')) {
        const rows = (side) => levels[side].map(([p, q]) => ({ price: String(p), size: String(q) }));
        return send({ pricebook: { product_id, bids: rows('bids'), asks: rows('asks') } });
      }
      if (path.endsWith('/candles')) return send({ candles: [candle] });
      if (path.endsWith('/ticker'))
        return send({ trades: [{ product_id, price: '100' }], best_bid: '99', best_ask: '101' });
      return send({
        product_id,
        product_type: futures ? 'FUTURE' : 'SPOT',
        product_venue: futures ? 'FCM' : 'CBE',
        base_currency_id: 'BTC',
        quote_currency_id: futures ? 'USD' : product_id.split('-').at(-1),
        price_increment: '0.1',
        base_increment: futures ? '1' : '0.001',
        base_min_size: futures ? '1' : '0.001',
        base_max_size: '1000',
        quote_min_size: '1',
        quote_max_size: '1000000',
        status: 'online',
        is_disabled: false,
        trading_disabled: false,
        cancel_only: false,
        post_only: false,
        view_only: false,
        auction_mode: false,
        limit_only: false,
        ...(futures && { future_product_details: { contract_size: '0.01' } }),
        ...state.product,
      });
    }
    if (!authorization) return send({}, 401);
    if (path.endsWith('/accounts'))
      return send({ accounts: [{ currency: 'BTC' }], cursor: '', has_next: false });
    if (path.endsWith('/cfm/positions')) return send({ positions: [{ product_id: 'BIT-TEST-CDE' }] });
    if (path.endsWith('/historical/batch')) {
      const start = Number(url.searchParams.get('cursor') ?? 0);
      // Deliberately return short pages to exercise admission checks across cursors.
      return send({
        orders: state.open.slice(start, start + 1),
        has_next: state.badCursor || start + 1 < state.open.length,
        cursor: state.badCursor ? '1' : String(start + 1),
      });
    }
    if (path.endsWith('/batch_cancel'))
      return send({ results: [{ success: !state.reject, order_id: body.order_ids[0] }] });
    if (path.endsWith('/orders') && req.method === 'POST') {
      if (state.reject) return send({ success: false });
      state.open.push({ order_id: orderId });
      return send({
        success: true,
        success_response: { order_id: orderId, client_order_id: body.client_order_id },
      });
    }
    return send({}, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    requests,
    state,
    env: {
      NODE_ENV: 'test',
      COINBASE_TEST_ORIGIN: 'http://127.0.0.1:' + server.address().port,
      NODE_OPTIONS: '--import=' + new URL('./offline.mjs', import.meta.url).href,
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
