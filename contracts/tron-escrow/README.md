# Rayan TRON USDT escrow

This package contains the first non-upgradeable TRC20 escrow contract for Rayan Digital Market. It is an implementation artifact, **not an activated payment service**.

## Contract behavior

- Accepts only the configured TRC20 token address supplied at deployment. Production deployment must use the official TRON USDT contract `TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t`.
- Uses six-decimal integer base units. Never use floating-point amounts.
- Buyers fund one unique `bytes32` order key. The contract checks the exact balance delta and rejects fee-on-transfer behavior.
- Each seller address must first be enabled by the owner with a commission snapshot. The fee is copied into each escrow when funded; later changes do not rewrite existing orders.
- Buyer confirmation releases immediately. Otherwise the buyer has six hours to open a dispute; after the deadline, anyone may trigger release if no dispute exists.
- An arbitrator can resolve a dispute as full refund, full seller award, or an exact split. Platform commission is charged only on the seller's gross award.
- The treasury address is snapshotted per escrow. Treasury and arbitrator changes use two-step acceptance.
- There is no owner emergency withdrawal, sweep, upgrade, or arbitrary token recovery function.
- Outbound USDT transfers use OpenZeppelin `SafeTRC20.safeTransferChecked`, because TRON's USDT `transfer()` returns `false` even when it succeeds. `transferFrom` is handled with the library's `safeTransferFrom`.

## Build and tests

Node.js 22 LTS is recommended by the OpenZeppelin TRON Hardhat guide. Docker is required for the local TRE chain used by `npm test`.

```sh
npm install
npm run compile
npm test
```

The local test suite covers exact deposits, the TRON USDT false-return behavior, buyer-only early release, the six-hour deadline, disputes, full and partial refunds, commission snapshots, duplicate order keys, and arbitrator authorization.

## Nile deployment

Use a separate testnet account. Never use the platform's mainnet wallet key or recovery phrase for tests. The deploy script is intentionally restricted to Nile and requires the following environment values:

- `TRON_TESTNET_KEY` — test-only deployment signer; never commit or paste into chat.
- `TRON_TEST_USDT_CONTRACT` — testnet USDT contract address.
- `TRON_ESCROW_OWNER` — platform owner address (for this project, the owner's public TRON address).
- `TRON_ESCROW_ARBITRATOR` — dispute arbitrator address.
- `PLATFORM_USDT_REVENUE_WALLET` — platform commission destination.

The deployment script does not register sellers. After deployment, seller wallet/commission terms must be configured by the owner on-chain before an escrow can be opened.

## Production release gate

Do not deploy to Mainnet or enable checkout until all of these are complete:

1. Local TRE tests pass under a supported Node LTS and Docker runtime.
2. The contract is deployed and integration-tested on Nile with test TRX and test USDT, including the actual USDT-compatible `transfer()` return quirk.
3. An independent smart-contract security review is completed and all findings are resolved.
4. The production database migration and order/payment idempotency integration are deployed to the database actually bound to the public Worker.
5. The backend verifies the contract address, chain ID/network, token contract, exact amount, order key, and solidified transaction receipt before posting accounting entries.
6. Seller wallet registration, commission terms, dispute authorization, refund/payout reconciliation, and operational monitoring are verified end-to-end.
7. Mainnet deployment is explicitly approved and signed by the wallet owner. The application never stores a wallet private key or seed phrase.

A successful Solidity compile alone is not a security audit or production readiness sign-off.
