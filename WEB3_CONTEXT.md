# Web3Agent — MCP Proxy Context

All Web3 tools are accessible through a single `web3agent` MCP server entry.

## Tool Routing Guide

### Explorer tools (prefix: `explorer_`)

Indexed blockchain data from Blockscout and Etherscan. Blockscout needs no key and covers addresses, tokens, transactions, blocks, and contracts on the eight networks under Known Limitations. `ETHERSCAN_API_KEY` adds more networks, internal transactions, event logs, NFT transfers, token holders, historical balances, prices, and daily network statistics.

- Addresses: `explorer_get_address_info`, `explorer_get_tokens_by_address`, `explorer_get_tx_history`, `explorer_get_internal_txs`, `explorer_get_token_transfers`, `explorer_get_nft_inventory`, `explorer_get_nft_transfers`, `explorer_get_address_funded_by`, `explorer_get_historical_balance`, `explorer_get_historical_token_balance`
- Tokens: `explorer_get_token_info`, `explorer_get_token_supply`, `explorer_get_token_holders`, `explorer_get_top_token_holders`
- Transactions and blocks: `explorer_get_tx_details`, `explorer_get_tx_receipt`, `explorer_get_tx_execution_status`, `explorer_get_block`, `explorer_get_block_by_timestamp`, `explorer_get_block_rewards`, `explorer_get_blocks_by_validator`
- Contracts: `explorer_get_contract_abi`, `explorer_get_contract_source`, `explorer_get_contract_code`, `explorer_get_contract_creator`, `explorer_get_event_logs`, `explorer_get_event_logs_by_topics`
- Prices and network: `explorer_get_native_price`, `explorer_get_historical_price`, `explorer_get_native_supply`, `explorer_get_network_utilization`, `explorer_get_daily_tx_count`, `explorer_get_daily_gas_used`, `explorer_get_daily_new_addresses`, `explorer_get_daily_block_rewards`

### EVM tools (prefix: `evm_`)

Live on-chain state: current balances, contract reads, gas estimation, ENS resolution, multicall, signing. Writes require a configured wallet.

### Wallet tools (prefix: `wallet_`)

- `wallet_generate` — generate new wallet key material; disabled by default because the key would be visible to the agent/inference context. Prefer `web3agent wallet generate` locally, or set `WEB3AGENT_ALLOW_AGENT_VISIBLE_SECRETS=1` to opt in.
- `wallet_generate_mnemonic` — generate a BIP-39 mnemonic; disabled by default for the same agent-visible secret reason. Prefer `web3agent wallet generate --mnemonic` locally.
- `wallet_from_mnemonic` — derive address from mnemonic; disabled by default unless `WEB3AGENT_ALLOW_AGENT_VISIBLE_SECRETS=1` is set.
- `wallet_derive_addresses` — batch derive 1-20 addresses; disabled by default unless `WEB3AGENT_ALLOW_AGENT_VISIBLE_SECRETS=1` is set.
- `wallet_get_active` — get current wallet address, chain, mode
- `wallet_info` — inspect backend type, vault path, security posture, passphrase presence, and wallet state without secret material. In read-only mode the address may be an ephemeral non-persistent address.
- `wallet_activate` — activate wallet from private key or mnemonic; secret inputs are disabled by default unless `WEB3AGENT_ALLOW_AGENT_VISIBLE_SECRETS=1` is set. Prefer `web3agent wallet activate --from-file ...` locally for secrets.
- `wallet_deactivate` — session-local runtime deactivate; persisted wallet material remains intact and the runtime reverts to read-only ephemeral mode.
- `wallet_delete` — permanently delete persisted wallet material and revert to read-only mode; destructive and confirmation-gated.
- `wallet_set_confirmation` — toggle write confirmation at runtime (enabled/disabled)

### Transaction management

- `transaction_confirm(id)` — execute a queued write operation
- `transaction_deny(id)` — discard a queued operation
- `transaction_list()` — list pending operations
- `transaction_simulate()` — simulate an unsigned transaction, estimate gas, and preview balance changes

### Browser-wallet operations

- `operation_prepare` — prepare the next external-wallet actions plus opaque `resumeState`
- `operation_resume` — continue a prepared operation after signatures or transactions complete externally
- These are the primary MCP tools for browser-wallet flows across Orbs, LI.FI, 0x, and Uniswap v4

### DeFi tools

**Uniswap v4 positions** (prefix: `uniswap_v4_`):

- `uniswap_v4_get_deployment`, `uniswap_v4_get_pool`, and `uniswap_v4_get_position` — verified deployment and point-in-time state reads (read-only)
- `uniswap_v4_get_events` — bounded event pages; callers must provide a finite block range and continue only with the returned cursor
- `uniswap_v4_calculate_position` — deterministic expected-delta calculation, not a quote or trading strategy
- `uniswap_v4_calculate` — exact price, liquidity, fee, quote-impact, and lifecycle-delta calculations
- `uniswap_v4_simulate_operation` — preflight a lifecycle operation before collecting signatures or submitting a transaction (read-only)
- `uniswap_v4_mint_position`, `uniswap_v4_increase_liquidity`, `uniswap_v4_decrease_liquidity`, `uniswap_v4_collect_fees`, and `uniswap_v4_burn_position` — write operations, confirmation-gated; use `operation_prepare` / `operation_resume` for an external signer

`collect` collects **all fees currently owed by the position at the pinned read state**; it is not a partial-collection, P&L, tax, or accounting endpoint. Uniswap v4 is selected only where web3agent has a verified deployment for the requested chain. A Robinhood same-chain swap uses 0x as its primary provider and may fall back to LI.FI only for a provider-unavailable or no-route outcome; the provider/provenance decision is returned to the caller.

**0x Robinhood swaps** (prefix: `zeroex_`):

- `zeroex_get_quote` — quote a Robinhood same-chain swap through the admitted 0x adapter (read-only)
- `zeroex_swap` — prepare a confirmation-gated 0x swap and persist immutable execution facts
- Public same-chain SDK inputs use `slippagePct`; the 0x boundary converts it to integer `slippageBps`, while any LI.FI fallback receives the equivalent percentage/fraction

**LI.FI cross-chain bridging** (prefix: `lifi_`):

- `lifi_get_chains` — list supported chains
- `lifi_get_quote` — get bridge/swap quote
- `lifi_execute_bridge` — execute cross-chain bridge (write, confirmation-gated)
- `lifi_prepare_bridge_intent` — prepare raw bridge transaction steps for an external wallet (read-only)
  Compatibility note: `operation_prepare` / `operation_resume` are the preferred generic MCP flow

**Orbs DeFi** (prefix: `orbs_`):

- `orbs_get_quote` — Liquidity Hub aggregated swap quote (chains: 137, 56, 146, 8453, 59144, 81457, 42161)
- `orbs_swap` — execute swap (write, confirmation-gated)
- `orbs_prepare_swap_intent` — prepare swap quote + EIP-712 payload for an external wallet (read-only)
- Slippage naming is explicit: quote/swap flows use `slippagePct`; Spot/TWAP/limit order flows use `slippageBps`
- `orbs_get_required_approvals` — check wrap / Permit2 approval steps before signing (read-only)
- `orbs_swap_status` — check status of a pending Liquidity Hub swap (takes chainId, sessionId, user)
- `orbs_place_twap` — place dTWAP order (write, confirmation-gated)
- `orbs_prepare_twap_intent` — prepare dTWAP order data for an external wallet (read-only)
- `orbs_place_limit` — place dLIMIT order (write, confirmation-gated)
- `orbs_prepare_limit_intent` — prepare dLIMIT order data for an external wallet (read-only)
- `orbs_submit_signed_swap` — submit an externally signed Orbs swap (write)
- `orbs_place_order` — place a gasless Spot order (market, limit, TWAP, stop-loss, take-profit). Write, confirmation-gated.
- `orbs_prepare_order_intent` — prepare a Spot order for external wallet signing (read-only)
- `orbs_submit_signed_order` — submit an externally signed Spot order (write)
- `orbs_query_orders` — query Spot orders by swapper address or order hash (read-only)
- `orbs_cancel_order` — cancel a Spot order on-chain (write, confirmation-gated)
  Compatibility note: these remain supported, but `operation_prepare` / `operation_resume` are the generic-first browser-wallet flow

### CCXT exchange tools (prefix: `ccxt_`)

- `ccxt_list_exchanges` — discover CCXT-supported exchanges and which ones have configured accounts
- `ccxt_describe_exchange` — inspect exchange capabilities, market types, timeframes, symbols, and supported invocation modes
- `ccxt_list_accounts` — list configured exchange accounts from `CCXT_CONFIG_PATH` with secrets redacted
- `ccxt_public_call` — invoke public CCXT unified or implicit methods like `fetchTicker`, `fetchOHLCV`, or `fetchOrderBook`
- `ccxt_private_read` — invoke authenticated read-only CCXT methods like `fetchBalance`, `fetchOrders`, `fetchMyTrades`, or private implicit GET methods
- `ccxt_private_write` — invoke authenticated mutating CCXT methods like `createOrder`, `cancelOrder`, `setLeverage`, `transfer`, or `withdraw`

The `ccxt_*` family is the preferred exchange interface across MCP, CLI, and runtime usage.

### Deprecated Binance market helpers

- `market_get_ticker`
- `market_get_klines`
- `market_get_order_book`
- `market_get_funding_rates`

These remain available for compatibility, but new exchange integrations should use the `ccxt_*` tools instead.

### Browser-wallet limitation

The browser-wallet tools are MCP-compatible, but generic MCP hosts cannot trigger browser wallet popups themselves. Use MCP to prepare, simulate, and resume operations; perform the actual wallet signing in the surrounding app or host integration.

For Uniswap v4, simulation is a recommended point-in-time preflight before a lifecycle execution flow; the runtime does not require proof that it ran. Display the prepared actions and obtain fresh wallet confirmation. A successful simulation cannot guarantee a later inclusion price, liquidity, hook behavior, gas cost, or transaction outcome.

### Token resolution (prefix: none)

- `resolve_token(symbol, chainId)` — resolve token symbol to contract address and decimals. Uses built-in registry with DexScreener fallback. ALWAYS use this before swaps/bridges.
- `list_chain_tokens(chainId)` — list all well-known tokens for a chain from the built-in registry

### Utilities

- `server_status` — wallet mode, active chain, confirmation setting, backend health
- `list_supported_chains` — chains with built-in swaps or orders

### Agentic Economy — x402 Payments (prefix: `x402_`)

HTTP-native stablecoin payments for AI agent services. Use `x402_check_requirements` first to preview cost, then `x402_fetch` to execute.

- `x402_check_requirements` — probe a URL for payment requirements (amount, token, network), or learn that no payment is needed. (read-only)
- `x402_fetch` — fetch a URL with automatic x402 payment. Shows the cost in the confirmation, then pays at most that amount, in the same token on the same network. Returns an error if the cost can't be checked or none of the offers can be paid. (write, confirmation-gated)

### Agentic Economy — Job Escrow / ERC-8183 (prefix: `erc8183_`)

EIP-8183 specification reference implementation (no canonical deployed contract). Job flow: create → setBudget → fund → submit → complete/reject. Expired jobs support `erc8183_claim_refund`. Distinct from `acp_*` tools which target the Virtuals production ACPRouter on Base.

- `erc8183_create_job` — create a new job specifying provider, evaluator, description, and expiry duration (write)
- `erc8183_set_budget` — set the budget for a job (write)
- `erc8183_fund_job` — approve token allowance + fund job escrow in one confirmation (write)
- `erc8183_submit_job` — submit a deliverable (string, gets keccak256-hashed on-chain) (write)
- `erc8183_complete_job` — mark job complete, release payment to provider (write)
- `erc8183_reject_job` — reject submitted deliverable, funds remain in escrow (write)
- `erc8183_claim_refund` — reclaim escrowed funds after job expiry (write)
- `erc8183_get_job` — read current job state: client, provider, budget, status, deliverable (read-only)

### Agentic Economy — Virtuals ACP / ACPRouter (prefix: `acp_`)

On-chain job lifecycle on the Virtuals ACPRouter V2 (Base mainnet and Base Sepolia). Uses a memo-based protocol: jobs progress through phases (Request → Negotiation → Transaction → Evaluation → Completed/Rejected) via memos that participants create and sign. No `ACP_CONTRACT_ADDRESS` env var needed — canonical addresses are hardcoded.

- `acp_create_job` — create a job specifying provider, evaluator, description, expiry, and optional budget (write)
- `acp_set_budget` — set or update job budget with payment token (write)
- `acp_fund_job` — approve token allowance + fund job via payable escrow memo (write)
- `acp_submit_job` — submit deliverable as a memo, advancing job to evaluation phase (write)
- `acp_complete_job` — approve the latest pending memo (auto-resolved), completing the job (write)
- `acp_reject_job` — reject the latest pending memo (auto-resolved), rejecting the deliverable (write)
- `acp_claim_refund` — claim escrowed budget after job completion or expiry (write)
- `acp_get_job` — read job state with full memo history, phase, participants, and pending actions (read-only)

### Agentic Economy — Agent Marketplace / aGDP (prefix: `agdp_`)

Discover and hire agents on the Virtuals Protocol aGDP marketplace (`acpx.virtuals.io`). No wallet required for discovery.

- `agdp_get_offerings` — search agent marketplace by query string; returns name, wallet, offerings, metrics (read-only)
- `agdp_get_offering` — get details of a specific agent by ID (read-only)
- `agdp_get_my_jobs` — list active or completed jobs for the current wallet (read-only)
- `agdp_hire_agent` — hire an agent via aGDP API (write, confirmation-gated). For on-chain job creation, use `acp_create_job` separately.
- `agdp_create_offering` — register an agent offering on aGDP. Requires `LITE_AGENT_API_KEY` from Virtuals — visit agdp.io/join to register.

### Agentic Economy — Agent Identity / ERC-8004 (prefix: `erc8004_`)

On-chain agent identity (ERC-721) and reputation registry. Canonical contracts deployed on Base and Base Sepolia. Requires IPFS hosting or `PINATA_JWT` for registration JSON.

- `erc8004_register_agent` — register agent on-chain: checks for duplicate, validates JSON, pins to IPFS via Pinata or uses provided `agentURI` (write, confirmation-gated)
- `erc8004_get_agent` — get agent info by agentId or wallet address (read-only)
- `erc8004_update_agent` — update agent registration URI on-chain (write, confirmation-gated)
- `erc8004_submit_feedback` — submit reputation feedback (-100 to +100) for an agent (write, confirmation-gated)
- `erc8004_get_feedback` — get aggregated reputation summary for an agent (read-only)

## Chain Selection

Default chain: **Base (8453)**. Override per-call with `chainId` parameter.

The `evm_*` tools work on every EVM chain viem knows. Common chains:

| Chain | ID | Built-in swaps or orders |
|-------|-----|-----|
| Ethereum | 1 | yes |
| Base | 8453 | yes |
| Arbitrum | 42161 | yes |
| Polygon | 137 | yes |
| Linea | 59144 | yes |
| BSC | 56 | yes |
| Avalanche | 43114 | yes |
| Sonic | 146 | yes |
| Blast | 81457 | yes |
| Robinhood | 4663 | yes |
| Optimism | 10 | no |
| zkSync Era | 324 | no |
| Scroll | 534352 | no |
| Mode | 34443 | no |
| Mantle | 5000 | no |
| Celo | 42220 | no |
| Gnosis | 100 | no |
| Sepolia | 11155111 | no |
| Base Sepolia | 84532 | no |

## Confirmation Queue

Write operations (swaps, bridges, transfers) are queued by default. Show the user the `summary`, which has the amount and its dollar value, then use `transaction_confirm(id)` to execute. Disable with `CONFIRM_WRITES=false`.

## Spending Limits

Every write is checked against the user's spending limits when it is queued and again when it is confirmed. `policy_get` shows the limits and what is left.

- `POLICY_DENIED` means that a limit is reached. Only the user can change the limits, with the `POLICY_*` variables or `npx web3agent policy set`. Tell them, and don't split the amount to get around a limit.
- "value unknown" in a summary means that nobody could work out the dollar value, so the limits don't protect the user. Say so before you confirm. With confirmations off, such a write is refused.
- "but it can take more" means a market buy on an exchange, which has no upper price. With confirmations off it is refused, so use a limit order.
- `VALUE_UNAVAILABLE` on confirmation means that the price can't be looked up right now. The write keeps waiting, so try again in a minute.

## Environment Variables

| Variable                                | Default                        | Description                                                                                                                                                                                 |
| --------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CHAIN_ID`                              | 8453                           | Default chain (Base)                                                                                                                                                                        |
| `PRIVATE_KEY`                           | —                              | Wallet private key                                                                                                                                                                          |
| `MNEMONIC`                              | —                              | BIP-39 mnemonic                                                                                                                                                                             |
| `WALLET_ACCOUNT_INDEX`                  | 0                              | HD account index                                                                                                                                                                            |
| `WALLET_ADDRESS_INDEX`                  | 0                              | HD address index                                                                                                                                                                            |
| `RPC_URL`                               | —                              | Custom RPC for default chain                                                                                                                                                                |
| `CONFIRM_WRITES`                        | true                           | Require confirmation for writes                                                                                                                                                             |
| `CONFIRM_TTL_MINUTES`                   | 30                             | Minutes until a queued write expires                                                                                                                                                        |
| `POLICY_ENABLED`                        | true                           | Spending limits. `false` turns all of them off                                                                                                                                              |
| `POLICY_MAX_SINGLE_TX_USD`              | 100                            | Most dollars one write may spend                                                                                                                                                            |
| `POLICY_MAX_HOURLY_USD`                 | 500                            | Most dollars all writes together may spend in an hour                                                                                                                                       |
| `POLICY_MAX_DAILY_USD`                  | 2000                           | Most dollars all writes together may spend in 24 hours                                                                                                                                      |
| `POLICY_MIN_RESERVE_USD`                | 10                             | Dollars that must stay in the wallet in the chain's own coin                                                                                                                                |
| `POLICY_MAX_X402_USD`                   | 5                              | Most dollars one x402 payment may spend                                                                                                                                                     |
| `OWS_PASSPHRASE`                        | —                              | Strongly recommended for persisted server-side wallets. Enables the OWS encrypted wallet vault on macOS/Linux when configured and OWS is available; OWS requires at least 12 characters and 16+ mixed characters are recommended. Configure it in each app/service/process that runs web3agent. |
| `OWS_FORCE_LEGACY`                      | —                              | Set `1` to force legacy filesystem-protected wallet storage instead of OWS                                                                                                                  |
| `WEB3AGENT_ALLOW_AGENT_VISIBLE_SECRETS` | —                              | Set `1` to allow MCP wallet tools to accept/return private keys or mnemonics visible to the agent                                                                                           |
| `WEB3AGENT_RESUME_STATE_SECRETS`        | generated key (macOS/Linux)    | Comma-separated secrets of at least 32 characters for Orbs/LI.FI/0x resume-state authentication. The first signs new states; the rest verify states created before rotation. Set the same ring on every replica. On macOS/Linux, an unset value generates a host-local `0600` key at `~/.web3agent/resume-state.key`; Windows requires this variable explicitly. |
| `ETHERSCAN_API_KEY`                     | —                              | Etherscan API key                                                                                                                                                                           |
| `LIFI_API_KEY`                          | —                              | LI.Fi API key                                                                                                                                                                               |
| `ZEROX_API_KEY`                         | —                              | 0x API key, required for swaps on Robinhood Chain                                                                                                                                           |
| `COINGECKO_API_KEY`                     | —                              | Optional CoinGecko Pro API key for higher-rate market data                                                                                                                                  |
| `CCXT_CONFIG_PATH`                      | —                              | Path to a JSON file of named CCXT exchange accounts used by `ccxt_list_accounts`, `ccxt_private_read`, `ccxt_private_write`, and `ccxt_describe_exchange` when the `account` field is used  |
| `ACP_PAYMENT_TOKEN`                     | —                              | ERC-20 token address for ACP escrow (defaults to USDC on active chain)                                                                                                                      |
| `PINATA_JWT`                            | —                              | Pinata JWT for auto-pinning ERC-8004 agent registration JSON to IPFS                                                                                                                        |
| `ERC8004_AGENT_URI`                     | —                              | Advertised MCP endpoint URI for ERC-8004 agent registration                                                                                                                                 |
| `AGDP_API_URL`                          | https://acpx.virtuals.io/api   | aGDP marketplace API base URL                                                                                                                                                               |

## Known Limitations

- **Blockscout chain coverage**: Blockscout hosted instances support only 8 chains (Ethereum, Polygon, Arbitrum, Optimism, Base, Gnosis, Scroll, zkSync Era). Other chains (BSC, Linea, Avalanche, Blast, Mantle, Mode) are NOT supported by Blockscout tools.
- **0x swaps**: Robinhood Chain only, and they require `ZEROX_API_KEY`.
