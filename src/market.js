import { DEXSCREENER_TOKENS, JUPITER_PRICE, WSOL_MINT } from "./config.js";
import { isSolanaAddress, safeHttpUrl } from "./format.js";

function chunk(list, size) {
  const groups = [];
  for (let i = 0; i < list.length; i += size) groups.push(list.slice(i, i + size));
  return groups;
}

function pairLiquidity(pair) {
  return Number(pair?.liquidity?.usd ?? 0);
}

function priceForMint(pair, mint) {
  const priceUsd = Number(pair?.priceUsd);
  if (!Number.isFinite(priceUsd)) return null;
  if (pair?.baseToken?.address === mint) return priceUsd;
  if (pair?.quoteToken?.address === mint) {
    const priceNative = Number(pair?.priceNative);
    if (Number.isFinite(priceNative) && priceNative > 0) return priceUsd / priceNative;
  }
  return null;
}

function tokenMeta(pair, mint) {
  if (pair?.baseToken?.address === mint) return pair.baseToken;
  if (pair?.quoteToken?.address === mint) return pair.quoteToken;
  return null;
}

export async function fetchMarketData(mints) {
  const unique = [...new Set([WSOL_MINT, ...mints.filter(isSolanaAddress)])];
  const others = unique.filter((mint) => mint !== WSOL_MINT);
  const groups = [[WSOL_MINT], ...chunk(others, 30)].filter((group) => group.length);

  const pairs = [];
  for (const group of groups) {
    const response = await fetch(`${DEXSCREENER_TOKENS}/${group.join(",")}`);
    if (!response.ok) throw new Error(`DexScreener ${response.status}`);
    const payload = await response.json();
    if (Array.isArray(payload)) pairs.push(...payload);
  }

  const best = new Map();
  for (const pair of pairs) {
    if (pair?.chainId && pair.chainId !== "solana") continue;
    for (const mint of unique) {
      const priceUsd = priceForMint(pair, mint);
      if (priceUsd == null) continue;
      const isBase = pair?.baseToken?.address === mint;
      const current = best.get(mint);
      const betterBase = isBase && current && !current.isBase;
      const betterLiquidity = current && isBase === current.isBase && pairLiquidity(pair) > current.liquidityUsd;
      if (!current || betterBase || betterLiquidity) {
        const meta = tokenMeta(pair, mint) || {};
        best.set(mint, {
          mint,
          isBase,
          name: meta.name || "",
          symbol: meta.symbol || "",
          priceUsd,
          change5m: isBase ? Number(pair.priceChange?.m5) : null,
          change1h: isBase ? Number(pair.priceChange?.h1) : null,
          change24h: isBase ? Number(pair.priceChange?.h24) : null,
          marketCap: isBase ? Number(pair.marketCap ?? pair.fdv) : null,
          liquidityUsd: pairLiquidity(pair),
          dexUrl: safeHttpUrl(pair.url) || `https://dexscreener.com/solana/${mint}`,
          imageUrl: isBase ? safeHttpUrl(pair.info?.imageUrl) : "",
        });
      }
    }
  }

  const missing = unique.filter((mint) => !best.get(mint)?.priceUsd);
  if (missing.length) {
    try {
      const response = await fetch(`${JUPITER_PRICE}?ids=${missing.join(",")}`);
      if (response.ok) {
        const payload = await response.json();
        for (const mint of missing) {
          const row = payload?.[mint];
          const priceUsd = Number(row?.usdPrice);
          if (!Number.isFinite(priceUsd)) continue;
          const current = best.get(mint) || { mint, name: "", symbol: "", dexUrl: `https://dexscreener.com/solana/${mint}` };
          best.set(mint, {
            ...current,
            priceUsd,
            change24h: Number.isFinite(Number(row.priceChange24h)) ? Number(row.priceChange24h) : current.change24h,
            liquidityUsd: Number(row.liquidity) || current.liquidityUsd || 0,
          });
        }
      }
    } catch {
      // DexScreener remains the primary market source.
    }
  }

  return best;
}

export function chartUrl(mint) {
  if (!isSolanaAddress(mint) || mint === WSOL_MINT) {
    return "https://dexscreener.com/solana/So11111111111111111111111111111111111111112?embed=1&theme=dark&trades=0&info=0";
  }
  return `https://dexscreener.com/solana/${mint}?embed=1&theme=dark&trades=0&info=0`;
}

export function dexPageUrl(mint) {
  if (!isSolanaAddress(mint)) return "https://dexscreener.com/solana";
  return `https://dexscreener.com/solana/${mint}`;
}

export function bubblemapsUrl(mint) {
  if (!isSolanaAddress(mint)) return "";
  return `https://app.bubblemaps.io/sol/token/${mint}`;
}
