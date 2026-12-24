# coinbase-mcp-server

Install from GitHub with Node.js 20 or newer. The npm registry release is queued separately.

```sh
npm install -g github:LostInSpacexoxo/coinbase-mcp-server
coinbase-mcp-server --stdio
```

Or launch directly from GitHub.

```sh
npx --yes github:LostInSpacexoxo/coinbase-mcp-server --stdio
```

This MIT-licensed MCP server reads Coinbase spot, US futures and international perpetual markets. It previews GTC limit orders by default. Live placement and cancellation use the Siebly `coinbase-api` SDK's typed `CBAdvancedTradeClient.submitOrder` and `cancelOrders` methods. The SDK manages CDP JWT signing for Advanced Trade, HMAC signing for other Coinbase API families, and exchange error handling. The server preserves the SDK's generated client order IDs and default headers, including its User-Agent. [SDK on npm](https://www.npmjs.com/package/coinbase-api) · [SDK on GitHub](https://github.com/sieblyio/coinbase-api)

**International perpetuals support market data, private reads and previews.** Coinbase moved these products to Global Derivatives on October 1, 2026. For example, `BTC-PERP-INTX` resolves to the linear `BTC_USDC-PERPETUAL` instrument. Its preview shows the Global SDK method and numeric arguments with `liveRoute: false`. Live order entry is available for eligible Advanced Trade spot and US futures products. [Coinbase migration guide](https://docs.cdp.coinbase.com/coinbase-app/advanced-trade-apis/guides/derivatives/technical)

## CLI

| Option | Effect |
| --- | --- |
| `--stdio` | MCP on stdin/stdout. Default when no transport is specified. |
| `--http` | Stateless Streamable HTTP. POST MCP requests to `/mcp`, GET `/healthz` for liveness. |
| `--host HOST` | HTTP bind address. Defaults to `127.0.0.1`. |
| `--port N` | HTTP port. Defaults to `3000`. Use `0` for an OS-assigned port reported on stderr. |
| `--live` | Enable eligible placements and explicit cancellations using environment credentials. |
| `--max-notional-usd N` | Maximum rounded limit-price notional per preview or placement in USD or USDC. Defaults to `100`. |
| `--max-open-orders N` | Maximum open orders on the Advanced Trade REST account visible to the key. Defaults to `5`. |
| `--help`, `--version` | Print usage or version and exit. |

```sh
coinbase-mcp-server --http --port 3000 --host 127.0.0.1
```

HTTP clients connect to `http://127.0.0.1:3000/mcp`. The server validates Host and any supplied Origin against its listening address. Anyone who can reach the HTTP server can invoke its enabled tools. Keep it on loopback or provide authentication and access control at your boundary. Both transports handle SIGINT and SIGTERM. The CLI has no telemetry or install-time build hooks.

## MCP clients

After a global install, configure your client to run the binary. If a desktop app starts with a different PATH, use the absolute path from `command -v coinbase-mcp-server`.

**Claude Code** can register the stdio server from the command line.

```sh
claude mcp add --transport stdio coinbase -- coinbase-mcp-server --stdio
```

**Claude Desktop** (`claude_desktop_config.json`) and **Cursor** (`.cursor/mcp.json`) accept this configuration.

```json
{
  "mcpServers": {
    "coinbase": { "command": "coinbase-mcp-server", "args": ["--stdio"] }
  }
}
```

**Codex** uses TOML in `~/.codex/config.toml`.

```toml
[mcp_servers.coinbase]
command = "coinbase-mcp-server"
args = ["--stdio"]
env_vars = ["COINBASE_API_KEY", "COINBASE_API_SECRET"]
```

**OpenCode** uses the local server entry in `opencode.json`. [OpenCode MCP configuration](https://opencode.ai/docs/mcp-servers/)

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "coinbase": { "type": "local", "command": ["coinbase-mcp-server", "--stdio"] }
    }
  }
}
```

Ready-to-paste files are available for [Claude Code](mcp-configs/claude-code.json), [Claude Desktop](mcp-configs/claude-desktop.json), [Cursor](mcp-configs/cursor.json), [Codex](mcp-configs/codex.toml) and [OpenCode](mcp-configs/opencode.json).

## Tools and units

Pass `productId` such as `BTC-USD`, `BTC-USDC`, a current CFM contract ID, or `BTC-PERP-INTX`. Supply monetary inputs as unsigned decimal **strings**. For order tools, `quantity` always means underlying base units and `price` is quote per base unit.

| Tool | Inputs and result |
| --- | --- |
| `coinbase_get_ticker` | Product ID → last trade, best bid and best ask in quote per base. |
| `coinbase_get_order_book` | Product ID, optional `depth` (1–100 per side, default 20) → sorted `[price, base quantity]` levels. |
| `coinbase_get_candles` | Product ID, `interval` (1m, 5m, 15m, 30m, 1h, 2h, 6h, 1d) and `limit` (1–350) → ascending OHLCV bars. Time is Unix milliseconds. Volume is in native exchange units (base for spot and linear perpetuals, contracts for CFM). |
| `coinbase_get_funding_rate` | Perpetual product ID → funding as a fraction, plus eight-hour funding, mark and index prices where exposed. |
| `coinbase_get_instrument_rules` | Product ID → base step and bounds, price tick and tiers, quote notional bounds, base units per contract, status and route availability. Unavailable bounds are `null`. |
| `coinbase_round_order` | Product ID, `side` (buy/sell), `price`, `quantity` → rounded values, exchange-rule validation and quote notional. |
| `coinbase_estimate_slippage` | Product ID, side, depth and exactly one of `baseQty` or `quoteNotional` → filled base/quote, VWAP, mid, adverse slippage in basis points, levels consumed and remainder in the requested unit. A partial book fill sets `fullyFilled` to false. |
| `coinbase_get_balances` | Private. Optional `limit` (1–100) and `cursor` → accounts with available and held currency amounts and `nextCursor`. |
| `coinbase_get_positions` | Private. `market` is `futures` (default, CFM native position records) or `perpetual` (linear USDC perpetual records with exchange-native sizes). |
| `coinbase_get_open_orders` | Private. `market` is `advanced` (default) or `perpetual`. Optional zero-based `offset` and `limit` (1–100) → orders, total count and next offset. |
| `coinbase_preview_order` | Order inputs → local dry-run validation, rounded notional, SDK method and exact payload for that preview. |
| `coinbase_place_order` | Same inputs. Dry-run by default. Live success includes the exchange order ID and submitted payload. |
| `coinbase_cancel_order` | One explicit Advanced Trade REST `orderId` (UUID). Returns dry-run details or a live cancellation acknowledgment. |

## Order safeguards

- Public tools and previews work keylessly. Private reads and live writes use only `COINBASE_API_KEY` and `COINBASE_API_SECRET` from the server process environment. A CDP secret can contain literal PEM newlines or escaped `\n`. Configure credentials through the client's environment or a secret manager. Tool schemas reject credential arguments.
- Buy prices round down, sell prices round up and quantities round down to the exchange increment. Validation checks trading restrictions, rounded size and notional bounds. A post-only spot product produces a post-only payload. For US futures, the SDK receives whole contracts and the cap uses the underlying exposure.
- Preview and placement both calculate `rounded limit price × rounded base quantity` and enforce `--max-notional-usd`. The cap treats one USDC as one USD and covers submitted limit notional before fees. Each invocation gets its own SDK-generated ID. Previewing requires no order submission.
- Before a live placement the server checks all visible Advanced Trade REST open orders across products, following cursors until the count is complete or the cap is reached. A failed or incomplete count blocks submission. One process serializes checks and submissions across its sessions. Other processes and exchange-side changes can affect the count after the check.
- `--live` enables writes for every client of that server instance. Cancellation targets a single UUID and requires the SDK to acknowledge it. If placement returns an uncertain result, check the reported client order ID in order history before retrying.

## Captured live MCP output

Keyless stdio MCP session against live Coinbase Advanced Trade (`BTC-USD`) and Global Derivatives (`BTC-PERP-INTX`) endpoints (2026-12-24), calling `coinbase_get_ticker`, `coinbase_get_funding_rate`, and `coinbase_preview_order` (dry-run, no API keys, no order submitted). The SDK generates a fresh `cbnode` client order ID on each call.

```json
{
  "coinbase_get_ticker": {
    "productId": "BTC-USD",
    "last": "47135.85",
    "bid": "47135.85",
    "ask": "47135.86"
  },
  "coinbase_get_funding_rate": {
    "productId": "BTC-PERP-INTX",
    "fundingRate": "0.0",
    "funding8h": "8.04e-6",
    "markPrice": "47147.7",
    "indexPrice": "47136.78"
  },
  "coinbase_preview_order": {
    "mode": "dry-run",
    "productId": "BTC-USD",
    "side": "buy",
    "price": "45000",
    "quantity": "0.001",
    "notional": "45",
    "quote": "USD",
    "maxNotionalUsd": "500",
    "liveRoute": true,
    "method": "submitOrder",
    "payload": {
      "client_order_id": "cbnodetiFkKAV-68KONe",
      "product_id": "BTC-USD",
      "side": "BUY",
      "order_configuration": {
        "limit_limit_gtc": {
          "base_size": "0.001",
          "limit_price": "45000",
          "post_only": false
        }
      }
    }
  }
}
```

## Verification

From a source checkout, install the pinned dependencies and run the offline suite.

```sh
npm ci --ignore-scripts
npm run typecheck
npm run build
npm test
npm run test:live -- --fixture
npm run verify:package
git diff --check
```

The tests spawn the compiled CLI over stdio and Streamable HTTP, block external TCP connections, generate ephemeral EC keys and compare order requests with a direct SDK call. Package verification rebuilds into a temporary directory, checks the packed modules, manifest and five client configurations, scans content and executes the extracted CLI.

For an explicitly online check, `npm run test:live` starts both transports and calls public tools and local previews for BTC-USD and BTC-PERP-INTX. The probe launches its children keylessly, verifies their MCP responses and checks their exit status.
