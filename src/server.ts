import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { balances, openOrders, positions } from './account.js';
import { clients } from './client.js';
import { version } from './config.js';
import { check, decimalPattern, ToolError } from './decimal.js';
import { candles, estimate, funding, orderBook, ticker } from './market.js';
import { round, type Trading } from './orders.js';
import { rules } from './rules.js';

const instrument = {
  productId: z
    .string()
    .max(80)
    .regex(/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/)
    .describe('Advanced Trade product ID such as BTC-USD, BTC-USDC or BTC-PERP-INTX'),
};
const decimal = z.string().max(81).regex(decimalPattern);
const side = z.enum(['buy', 'sell']);
const order = {
  ...instrument,
  side,
  price: decimal.describe('Limit price in quote currency per base unit'),
  quantity: decimal.describe('Quantity in underlying base currency, including futures'),
};
const depth = z.number().int().min(1).max(100).default(20);
const limit = z.number().int().min(1).max(100).default(100);

export function makeServer(trading: Trading) {
  const server = new McpServer({ name: 'coinbase-mcp-server', version });
  function tool<S extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: S,
    run: (args: z.infer<z.ZodObject<S>>, signal: AbortSignal) => unknown,
    access: 'read' | 'preview' | 'place' | 'cancel' = 'read',
  ) {
    const schema = z.strictObject(shape);
    server.registerTool(
      'coinbase_' + name,
      {
        description,
        inputSchema: schema,
        annotations: {
          readOnlyHint: access === 'read',
          destructiveHint: access === 'place' || access === 'cancel',
          idempotentHint: access !== 'place',
          openWorldHint: true,
        },
      },
      async (args: unknown, { signal }) => {
        try {
          const value = await run(schema.parse(args), signal);
          return { content: [{ type: 'text', text: JSON.stringify(value) }] };
        } catch (e) {
          const message =
            e instanceof ToolError
              ? e.message
              : 'Coinbase request failed. Check product, permissions and exchange availability.';
          return { isError: true, content: [{ type: 'text', text: message }] };
        }
      },
    );
  }
  const client = trading.publicClient;
  tool('get_ticker', 'Read last trade price and best bid/ask.', instrument, (a) =>
    ticker(client, a.productId),
  );
  tool(
    'get_order_book',
    'Read sorted [price, base quantity] levels on both sides.',
    { ...instrument, depth },
    (a) => orderBook(client, a.productId, a.depth),
  );
  tool(
    'get_candles',
    'Read recent OHLCV bars in ascending time order (Unix milliseconds, native volume).',
    {
      ...instrument,
      interval: z.enum(['1m', '5m', '15m', '30m', '1h', '2h', '6h', '1d']).default('1m'),
      limit: z.number().int().min(1).max(350).default(100),
    },
    (a) => candles(client, a.productId, a.interval, a.limit),
  );
  tool(
    'get_funding_rate',
    'Read perpetual instantaneous and eight-hour funding fractions, mark and index.',
    instrument,
    (a) => funding(client, a.productId),
  );
  tool(
    'get_instrument_rules',
    'Read price and base size increments, bounds, contract multiplier and trading status.',
    instrument,
    (a) => rules(client, a.productId),
  );
  tool('round_order', 'Round and validate a GTC limit order against exchange rules.', order, (a) =>
    round(client, a),
  );
  tool(
    'estimate_slippage',
    'Estimate depth available, VWAP and adverse basis points versus mid for exactly one target.',
    { ...instrument, side, depth, baseQty: decimal.optional(), quoteNotional: decimal.optional() },
    async (a) => {
      check(
        (a.baseQty === undefined) !== (a.quoteNotional === undefined),
        'Supply exactly one of baseQty and quoteNotional.',
      );
      return estimate(await orderBook(client, a.productId, a.depth), a.side, a.baseQty, a.quoteNotional);
    },
  );
  tool(
    'get_balances',
    'Read one page of Advanced Trade accounts and currency balances.',
    {
      limit,
      cursor: z.string().min(1).max(2048).optional(),
    },
    (a) => balances(clients(true), a.limit, a.cursor),
  );
  tool(
    'get_positions',
    'Read US futures or linear USDC perpetual positions in native SDK units.',
    { market: z.enum(['futures', 'perpetual']).default('futures') },
    (a) => positions(clients(true), a.market),
  );
  tool(
    'get_open_orders',
    'Page and count open orders on Advanced Trade REST or USDC perpetuals.',
    {
      market: z.enum(['advanced', 'perpetual']).default('advanced'),
      offset: z.number().int().nonnegative().default(0),
      limit,
    },
    (a) => openOrders(clients(true), a.offset, a.limit, a.market),
  );
  tool(
    'preview_order',
    'Preview the rounded SDK limit order payload and enforce the USD/USDC notional cap.',
    order,
    (a) => trading.preview(a),
    'preview',
  );
  tool(
    'place_order',
    'Preview by default. In live mode submit a supported Advanced Trade limit order after capacity checks.',
    order,
    (a, signal) => trading.place(a, signal),
    'place',
  );
  tool(
    'cancel_order',
    'Preview by default. In live mode cancel one explicit Advanced Trade REST order ID.',
    { orderId: z.uuid() },
    (a, signal) => trading.cancel(a.orderId, signal),
    'cancel',
  );
  return server;
}
