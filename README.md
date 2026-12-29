# Solana Desk

Mobile-first iPhone PWA for a **read-only** Solana wallet. No private keys, signing, or API secrets.

Default wallet: `HuEzrAbJNHo6RSaXFsGfRmVspssfDjr57sUYBichigWP`

## Features

- Live SOL and SPL / Token-2022 balances from public mainnet RPC, with automatic fallback across public endpoints
- Live prices, 5m / 1h / 24h change, market cap, and liquidity from DexScreener
- Open positions with dust hidden under $0.05, expandable DexScreener charts
- Recent confirmed transactions with Solscan links
- Auto-refresh every 15 seconds plus manual refresh
- iPhone Add to Home Screen metadata and install banner

## Run locally

```bash
npm install
npm run dev
```

Production build:

```bash
npm run build
npm run preview
```
