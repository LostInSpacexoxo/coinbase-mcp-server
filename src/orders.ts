import type { AdvTradeGlobalPlaceOrderRequest, SubmitAdvTradeOrderRequest } from 'coinbase-api';
import { checkCapacity } from './account.js';
import { clients, type Clients } from './client.js';
import type { Config } from './config.js';
import { D, amount, check, ToolError } from './decimal.js';
import type { Side } from './market.js';
import { rules } from './rules.js';

interface Order {
  productId: string;
  price: string;
  quantity: string;
  side: Side;
}

function roundPrice(
  value: string,
  side: Side,
  rules: { tickSize: string; tickSizeSteps: { above: string; tick: string }[] },
) {
  const target = amount(value, 'price');
  const bands = [{ above: '0', tick: rules.tickSize }, ...rules.tickSizeSteps];
  let bestBid = new D(0);
  // Each tick grid applies only inside its own half-open price interval.
  for (const [index, band] of bands.entries()) {
    const upper = bands[index + 1]?.above;
    if (side === 'sell') {
      const offer = D.max(target, band.above).toNearest(band.tick, D.ROUND_CEIL);
      if (upper === undefined || offer.lt(upper)) return offer;
    } else {
      if (target.lt(band.above)) break;
      const bid =
        upper !== undefined && target.gte(upper)
          ? new D(upper).toNearest(band.tick, D.ROUND_CEIL).minus(band.tick)
          : target.toNearest(band.tick, D.ROUND_FLOOR);
      if (bid.gte(band.above)) bestBid = bid;
    }
  }
  return bestBid;
}

export async function round(client: Clients, input: Order) {
  const r = await rules(client, input.productId);
  check(r.tradable, 'Product is unavailable for limit orders.');
  const price = roundPrice(input.price, input.side, r);
  const qty = amount(input.quantity, 'quantity').toNearest(r.qtyStep, D.ROUND_FLOOR);
  const notional = price.times(qty);
  check(qty.gt(0) && price.gt(0), 'Price or quantity rounds to zero.');
  check(qty.gte(r.minQty) && (r.maxQty === null || qty.lte(r.maxQty)), 'Outside base quantity bounds.');
  check(r.minNotional === null || notional.gte(r.minNotional), 'Below minimum quote notional.');
  check(r.maxNotional === null || notional.lte(r.maxNotional), 'Above maximum quote notional.');
  return {
    productId: input.productId,
    side: input.side,
    price: price.toFixed(),
    quantity: qty.toFixed(),
    notional: notional.toFixed(),
    rules: r,
  };
}

function jsonNumber(value: string) {
  const n = Number(value);
  check(Number.isFinite(n) && new D(String(n)).eq(value), 'Global SDK number would lose precision.');
  return n;
}

export class Trading {
  readonly publicClient = clients();
  private tail: Promise<void> = Promise.resolve();
  constructor(readonly cfg: Config) {}

  async preview(input: Order) {
    const { rules: r, ...rounded } = await round(this.publicClient, input);
    check(['USD', 'USDC'].includes(r.quote), 'Order entry requires a USD or USDC quote.');
    check(new D(rounded.notional).lte(this.cfg.maxNotional), 'Rounded notional exceeds --max-notional-usd.');
    const common = {
      mode: 'dry-run' as const,
      ...rounded,
      quote: r.quote,
      maxNotionalUsd: this.cfg.maxNotional.toFixed(),
    };
    if (r.market === 'perpetual') {
      const payload: AdvTradeGlobalPlaceOrderRequest = {
        instrument_name: r.instrumentName,
        type: 'limit',
        time_in_force: 'good_til_cancelled',
        price: jsonNumber(rounded.price),
        amount: jsonNumber(rounded.quantity),
        label: this.publicClient.global.generateNewOrderId(),
      };
      return {
        ...common,
        liveRoute: false as const,
        method: input.side === 'buy' ? 'submitBuy' : 'submitSell',
        payload,
      };
    }
    const size = new D(rounded.quantity).div(r.contractSize);
    const payload: SubmitAdvTradeOrderRequest = {
      client_order_id: this.publicClient.advanced.generateNewOrderId(),
      product_id: input.productId,
      side: input.side === 'buy' ? 'BUY' : 'SELL',
      order_configuration: {
        limit_limit_gtc: { base_size: size.toFixed(), limit_price: rounded.price, post_only: r.postOnly },
      },
    };
    return { ...common, liveRoute: true as const, method: 'submitOrder', payload };
  }

  async place(input: Order, signal: AbortSignal) {
    if (!this.cfg.live) return this.preview(input);
    // All MCP sessions on this process share the same admission queue.
    const task = this.tail.then(async () => {
      signal.throwIfAborted();
      const client = clients(true);
      const prepared = await this.preview(input);
      check(prepared.liveRoute, 'Migrated Global Derivatives products support previews only.');
      await checkCapacity(client, this.cfg.maxOpenOrders);
      signal.throwIfAborted();
      try {
        const reply = await client.advanced.submitOrder(prepared.payload);
        const id = reply.success_response?.order_id;
        check(reply.success === true && typeof id === 'string' && id.length, 'Missing order acknowledgment.');
        return { ...prepared, mode: 'live', orderId: id };
      } catch {
        throw new ToolError(
          'Placement unconfirmed. Check order history for ' +
            prepared.payload.client_order_id +
            ' before retrying.',
        );
      }
    });
    this.tail = task.then(
      () => {},
      () => {},
    );
    return task;
  }

  async cancel(orderId: string, signal: AbortSignal) {
    if (!this.cfg.live) return { mode: 'dry-run', orderId };
    const client = clients(true);
    signal.throwIfAborted();
    try {
      const { results } = await client.advanced.cancelOrders({ order_ids: [orderId] });
      check(
        results.length === 1 && results[0]?.success === true && results[0].order_id === orderId,
        'Invalid cancel acknowledgment.',
      );
    } catch {
      throw new ToolError('Cancellation unconfirmed. Check the order status.');
    }
    return { mode: 'live', orderId };
  }
}
