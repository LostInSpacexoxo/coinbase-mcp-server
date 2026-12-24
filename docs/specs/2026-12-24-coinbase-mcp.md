# Coinbase MCP server v0.1.0

## Goal

Provide guarded access to Coinbase Advanced Trade spot and derivatives through thirteen MCP tools, a stdio CLI and a loopback-default Streamable HTTP endpoint.

## Decisions

- Use strict tool schemas, decimal strings, the public product metadata and a separate environment-authenticated CBAdvancedTradeClient. Submit and cancel exclusively through the SDK. Leave attribution to the SDK.
- Support GTC limit orders. Round buys down, sells up and quantities down. Report sizing units and contract multipliers. Fail closed on ambiguous product rules or valuation. Enforce the configured USD/USDC cap after rounding.
- Coinbase migrated international perpetuals to Global Derivatives. Resolve the legacy alias to the linear USDC instrument for data and previews. Only spot and CFM contracts are live eligible through the mandated CBAdvancedTradeClient. Test the updated public probe against both SDK protocols.
- Default to previews. Serialize live admission checks and submissions within a process. Count open orders across pages on the Advanced Trade REST account used for live writes. Expose a separate private read for current Global Derivatives perpetual orders. Report exchange failures without exposing credentials.
- Commit compiled ESM and provide GitHub-install client examples and a package verifier.

## Acceptance criteria and test plan

Exercise all tools and annotations over real MCP client sessions against loopback Coinbase fixtures on both transports. Verify price/quantity rules, funding and depth arithmetic, private pagination, live gates, concurrent submissions, error handling, HTTP Host/Origin checks and shutdown. Compare wire attribution to a direct SDK submission with ephemeral credentials. Run typecheck, build, offline tests, package verification and git diff --check. Provide a separate keyless live probe for both transports. The build and its verification must never contact production exchange services.
