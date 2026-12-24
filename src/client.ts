import { debuglog } from 'node:util';
import { CBAdvancedTradeClient, CBAdvancedTradeGlobalClient } from 'coinbase-api';
import { parse } from 'lossless-json';
import { check } from './decimal.js';

export function clients(authenticated = false) {
  check(
    !process.env.CBTRACE && !debuglog('http').enabled && !debuglog('https').enabled,
    'Disable HTTP tracing before starting the server.',
  );
  const baseUrl = process.env.COINBASE_TEST_ORIGIN;
  if (baseUrl !== undefined) {
    check(
      process.env.NODE_ENV === 'test' && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(baseUrl),
      'Invalid loopback fixture origin.',
    );
  }
  const apiKey = process.env.COINBASE_API_KEY;
  const apiSecret = process.env.COINBASE_API_SECRET;
  check(
    !authenticated || (apiKey?.trim() && apiSecret?.trim()),
    'Set COINBASE_API_KEY and COINBASE_API_SECRET for private access.',
  );
  const options = { baseUrl, ...(authenticated && { apiKey, apiSecret }) };
  const network = {
    timeout: 10000,
    maxContentLength: 8 * 1024 * 1024,
    maxRedirects: 0,
    ...(baseUrl && { proxy: false as const }),
    transformResponse(data: string) {
      // The global gateway sends decimals as JSON numbers. Keep the original token.
      return parse(data, undefined, (token) => {
        const n = Number(token);
        return /^-?\d+$/.test(token) && Number.isSafeInteger(n) ? n : token;
      });
    },
  };
  return {
    advanced: new CBAdvancedTradeClient(options, network),
    global: new CBAdvancedTradeGlobalClient(options, network),
  };
}
export type Clients = ReturnType<typeof clients>;
