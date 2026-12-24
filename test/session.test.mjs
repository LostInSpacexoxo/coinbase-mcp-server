import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { spawnSync } from 'node:child_process';
import { CBAdvancedTradeClient } from 'coinbase-api';
import { connect, call } from '../scripts/client.mjs';
import { fixture, orderId } from './fixture.mjs';

const names = [
  'get_ticker',
  'get_order_book',
  'get_candles',
  'get_funding_rate',
  'get_instrument_rules',
  'round_order',
  'estimate_slippage',
  'get_balances',
  'get_positions',
  'get_open_orders',
  'preview_order',
  'place_order',
  'cancel_order',
];
const spot = { productId: 'BTC-USD' },
  perp = { productId: 'BTC-PERP-INTX' },
  cfm = { productId: 'BIT-TEST-CDE' };
const order = { ...spot, side: 'buy', price: '100.099', quantity: '0.1999' };

function credentials() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    COINBASE_API_KEY: randomUUID(),
    COINBASE_API_SECRET: privateKey.export({ type: 'sec1', format: 'pem' }).replaceAll('\n', '\\n'),
  };
}

async function setup(t, mode, args = [], env = {}) {
  const f = await fixture();
  t.after(() => f.close());
  const s = await connect(mode, { args, env: { ...f.env, ...env } });
  t.after(() => s.close(mode === 'http' ? 'SIGINT' : undefined));
  const invoke = (name, args) => call(s.client, 'coinbase_' + name, args);
  return {
    ...f,
    ...s,
    invoke,
    async ok(name, args) {
      const result = await invoke(name, args);
      assert.equal(result.failed, false, name + ': ' + JSON.stringify(result.value));
      return result.value;
    },
    async error(name, args, pattern) {
      const r = await invoke(name, args);
      assert.equal(r.failed, true, name);
      assert.match(r.value, pattern);
    },
  };
}

for (const mode of ['stdio', 'http']) {
  test(mode + ' initialization, schemas, public tools and dry-run defaults', async (t) => {
    const s = await setup(t, mode);
    assert.deepEqual(s.client.getServerVersion(), { name: 'coinbase-mcp-server', version: '0.1.0' });
    const { tools } = await s.client.listTools();
    assert.deepEqual(tools.map((x) => x.name).sort(), names.map((n) => 'coinbase_' + n).sort());
    for (const tool of tools) {
      const n = tool.name.slice('coinbase_'.length);
      const destructive = ['place_order', 'cancel_order'].includes(n);
      assert.deepEqual(tool.annotations, {
        readOnlyHint: !destructive && n !== 'preview_order',
        destructiveHint: destructive,
        idempotentHint: n !== 'place_order',
        openWorldHint: true,
      });
      assert.equal(tool.inputSchema.additionalProperties, false);
      assert.doesNotMatch(JSON.stringify(tool.inputSchema), /apiKey|apiSecret/i);
    }
    const schema = tools.find((t) => t.name === 'coinbase_place_order').inputSchema;
    assert.deepEqual(schema.required.sort(), ['price', 'productId', 'quantity', 'side']);
    assert.equal(schema.properties.quantity.type, 'string');
    for (const instrument of [spot, perp]) {
      assert.deepEqual(await s.ok('get_ticker', instrument), {
        ...instrument,
        last: '100',
        bid: '99',
        ask: '101',
      });
      assert.deepEqual((await s.ok('get_order_book', { ...instrument, depth: 1 })).asks, [['101', '1']]);
      assert.deepEqual((await s.ok('get_candles', { ...instrument, interval: '5m', limit: 1 })).candles, [
        { time: 1800000000000, open: '99', high: '102', low: '98', close: '101', volume: '2' },
      ]);
      const rules = await s.ok('get_instrument_rules', instrument);
      assert.equal(rules.tickSize, instrument === spot ? '0.1' : '0.25');
      assert.equal(rules.contractSize, instrument === spot ? '1' : '0.01');
      const rounded = await s.ok('round_order', { ...order, ...instrument, side: 'sell' });
      assert.equal(rounded.price, instrument === spot ? '100.1' : '100.25');
      assert.equal(rounded.quantity, instrument === spot ? '0.199' : '0.19');
      const buy = await s.ok('estimate_slippage', { ...instrument, side: 'buy', baseQty: '2' });
      assert.deepEqual(
        [buy.vwap, buy.mid, buy.slippageBps, buy.levelsConsumed, buy.fullyFilled],
        ['102', '100', '200', 2, true],
      );
      const sell = await s.ok('estimate_slippage', { ...instrument, side: 'sell', quoteNotional: '300' });
      assert.deepEqual(
        [sell.filledBase, sell.filledQuote, sell.remaining, sell.fullyFilled],
        ['3', '293', '7', false],
      );
      const preview = await s.ok('preview_order', { ...order, ...instrument });
      const dry = await s.ok('place_order', { ...order, ...instrument });
      assert.equal(dry.mode, 'dry-run');
      assert.equal(dry.notional, preview.notional);
      if (instrument === perp) {
        assert.equal(dry.liveRoute, false);
        assert.equal(dry.payload.amount, 0.19);
      }
    }
    assert.deepEqual(await s.ok('get_funding_rate', perp), {
      ...perp,
      fundingRate: '-0.0001',
      funding8h: '0.0003',
      markPrice: '100.1',
      indexPrice: '100',
    });
    assert.equal((await s.ok('get_order_book', { ...cfm, depth: 1 })).asks[0][1], '0.01');
    const contract = await s.ok('preview_order', { ...order, ...cfm });
    assert.equal(contract.payload.order_configuration.limit_limit_gtc.base_size, '19');
    assert.equal(contract.notional, '19');
    assert.deepEqual(await s.ok('cancel_order', { orderId }), { mode: 'dry-run', orderId });
    await s.error('cancel_order', {}, /Invalid arguments/);
    await s.error('get_balances', { apiKey: randomUUID() }, /Invalid arguments/);
    await s.error('place_order', { ...order, apiSecret: randomUUID() }, /Invalid arguments/);
    await s.error('get_balances', {}, /Set COINBASE_API_KEY/);
    await s.error('get_funding_rate', spot, /perpetual/);
    assert.equal((await s.ok('preview_order', { ...order, productId: 'BTC-USDC' })).quote, 'USDC');
    await s.error('round_order', { ...order, quantity: '0.0001' }, /zero/);
    await s.error('round_order', { ...order, quantity: '0.001' }, /minimum quote/);
    await s.error('preview_order', { ...order, quantity: '1.001' }, /max-notional-usd/);
    await s.error('place_order', { ...order, productId: 'BTC-EUR' }, /USD or USDC/);
    await s.error(
      'estimate_slippage',
      { ...spot, side: 'buy', baseQty: '1', quoteNotional: '10' },
      /exactly one/,
    );
    s.state.product.trading_disabled = true;
    await s.error('preview_order', order, /unavailable/);
    s.state.fail = '/api/v3/brokerage/market/products/BTC-USD/ticker';
    await s.error('get_ticker', spot, /Coinbase request failed/);
    assert.ok(
      s.requests.every(
        (r) => !r.signed && (r.path.includes('/market/') || r.rpcMethod?.startsWith('public/')),
      ),
    );
    if (s.url) {
      assert.deepEqual(await (await fetch(new URL('/healthz', s.url))).json(), { ok: true });
      assert.equal((await fetch(s.url)).status, 405);
      const status = await new Promise((resolve, reject) => {
        request(s.url, { headers: { Host: 'wrong.invalid' } }, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
          .on('error', reject)
          .end();
      });
      assert.equal(status, 403);
      assert.equal((await fetch(s.url, { headers: { origin: 'https://example.invalid' } })).status, 403);
    }
  });

  test(mode + ' credentials alone preserve dry-run and exact limits', async (t) => {
    const s = await setup(t, mode, [], credentials());
    s.state.product.price_increment = '0.0000000000000000001';
    const atLimit = { ...order, price: '100', quantity: '1' };
    assert.equal((await s.ok('place_order', atLimit)).mode, 'dry-run');
    assert.equal((await s.ok('cancel_order', { orderId })).mode, 'dry-run');
    await s.error('place_order', { ...atLimit, price: '100.0000000000000000001' }, /max-notional-usd/);
    s.state.bands = [
      { above_price: 50, tick_size: 4 },
      { above_price: 101, tick_size: 5 },
    ];
    for (const [side, price, expected] of [
      ['buy', '115', '115'],
      ['sell', '101.1', '105'],
      ['buy', '102', '100'],
    ]) {
      assert.equal((await s.ok('round_order', { ...order, ...perp, side, price })).price, expected);
    }
    assert.ok(
      s.requests.every(
        (r) => !r.signed && (r.path.includes('/market/') || r.rpcMethod?.startsWith('public/')),
      ),
    );
  });

  test(mode + ' authenticated private reads, pagination and wire attribution', async (t) => {
    const env = credentials();
    const s = await setup(t, mode, ['--live', '--max-notional-usd', '20', '--max-open-orders', '3'], env);
    assert.equal((await s.ok('get_balances', {})).accounts[0].currency, 'BTC');
    assert.equal((await s.ok('get_positions', { market: 'futures' })).positions[0].product_id, cfm.productId);
    assert.equal(
      (await s.ok('get_positions', { market: 'perpetual' })).positions[0].instrument_name,
      'BTC_USDC-PERPETUAL',
    );
    const perps = await s.ok('get_open_orders', { market: 'perpetual' });
    assert.equal(perps.totalCount, 1);
    assert.equal(perps.orders[0].instrument_name, 'BTC_USDC-PERPETUAL');
    s.state.open.push({ order_id: randomUUID() }, { order_id: randomUUID() });
    assert.deepEqual(await s.ok('get_open_orders', { offset: 1, limit: 1 }), {
      orders: [s.state.open[1]],
      totalCount: 2,
      nextOffset: null,
    });
    await s.error('place_order', { ...order, ...perp }, /previews only/);
    await s.error('place_order', { ...order, quantity: '0.201' }, /max-notional-usd/);
    s.state.badCursor = true;
    await s.error('place_order', order, /cursor/);
    s.state.badCursor = false;
    assert.equal(s.requests.filter((r) => r.path.endsWith('/orders')).length, 0);
    const results = await Promise.all([s.invoke('place_order', order), s.invoke('place_order', order)]);
    const placed = results.find((r) => !r.failed)?.value;
    assert.equal(placed?.orderId, orderId);
    assert.match(results.find((r) => r.failed)?.value, /max-open-orders/);
    const submissions = s.requests.filter((r) => r.path.endsWith('/orders'));
    assert.equal(submissions.length, 1);
    const wire = submissions[0];
    assert.ok(wire.signed);
    assert.deepEqual(wire.body, placed.payload);
    assert.deepEqual(wire.body.order_configuration.limit_limit_gtc, {
      limit_price: '100',
      base_size: '0.199',
      post_only: false,
    });

    const direct = new CBAdvancedTradeClient(
      {
        baseUrl: s.env.COINBASE_TEST_ORIGIN,
        apiKey: env.COINBASE_API_KEY,
        apiSecret: env.COINBASE_API_SECRET,
      },
      { proxy: false },
    );
    // With no client ID supplied the SDK generates its native attributed ID.
    const { client_order_id, ...args } = placed.payload;
    await direct.submitOrder(args);
    const baseline = s.requests.at(-1);
    assert.deepEqual(baseline.headers, wire.headers);
    assert.ok(baseline.headers['user-agent']);
    assert.match(client_order_id, /^cbnode/);
    assert.equal(client_order_id.slice(0, -14), baseline.body.client_order_id.slice(0, -14));
    assert.deepEqual({ ...baseline.body, client_order_id }, wire.body);
    // Compare every body byte-equivalent field using the same SDK-generated ID.
    await direct.submitOrder({ ...placed.payload });
    assert.deepEqual(s.requests.at(-1).body, wire.body);
    assert.equal((await s.ok('cancel_order', { orderId })).mode, 'live');
    const cancelled = s.requests.at(-1);
    assert.equal(cancelled.path, '/api/v3/brokerage/orders/batch_cancel');
    await direct.cancelOrders({ order_ids: [orderId] });
    assert.deepEqual(cancelled.headers, s.requests.at(-1).headers);
    assert.deepEqual(cancelled.body, s.requests.at(-1).body);
    assert.ok(cancelled.signed);

    s.state.open.length = 0;
    s.state.reject = true;
    await s.error('cancel_order', { orderId }, /unconfirmed/);
    await s.error('place_order', order, /unconfirmed.*history/);
    s.state.reject = false;
    const cfmOrder = await s.ok('place_order', { ...order, ...cfm, quantity: '0.20' });
    assert.equal(cfmOrder.notional, '20');
    assert.equal(s.requests.at(-1).body.order_configuration.limit_limit_gtc.base_size, '20');
    const history = s.requests.filter((r) => r.path.endsWith('/historical/batch'));
    assert.ok(history.every((r) => r.signed && r.query.get('order_status') === 'OPEN'));
  });

  test(mode + ' live flag requires environment credentials', async (t) => {
    const s = await setup(t, mode, ['--live']);
    await s.error('place_order', order, /Set COINBASE_API_KEY/);
    await s.error('cancel_order', { orderId }, /Set COINBASE_API_KEY/);
    assert.equal(s.requests.length, 0);
  });
}

test('invalid CLI settings exit before startup', () => {
  for (const args of [
    ['--stdio', '--http'],
    ['--max-open-orders', '-1'],
    ['--max-notional-usd', 'Infinity'],
    ['--unknown'],
  ]) {
    const r = spawnSync(process.execPath, ['dist/cli.js', ...args], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
  }
});
