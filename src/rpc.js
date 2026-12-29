import { RPC_ENDPOINTS, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, TX_LIMIT, WSOL_MINT } from "./config.js";

const preferredByMethod = new Map();
const txCache = new Map();

async function rpcCall(method, params) {
  const preferred = preferredByMethod.get(method) ?? 0;
  const order = [...RPC_ENDPOINTS.keys()].map((i) => (preferred + i) % RPC_ENDPOINTS.length);
  let lastError = new Error("RPC unavailable");

  for (const index of order) {
    const endpoint = RPC_ENDPOINTS[index];
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      if (!response.ok) throw new Error(`RPC ${response.status}`);
      const payload = await response.json();
      if (payload.error) throw new Error(payload.error.message || "RPC error");
      preferredByMethod.set(method, index);
      return payload.result;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError;
}

export async function getSolBalance(wallet) {
  const result = await rpcCall("getBalance", [wallet]);
  return (result?.value ?? 0) / 1e9;
}

async function getProgramTokens(wallet, programId) {
  const result = await rpcCall("getTokenAccountsByOwner", [
    wallet,
    { programId },
    { encoding: "jsonParsed" },
  ]);
  return (result?.value ?? []).map((entry) => {
    const info = entry.account.data.parsed.info;
    const amount = info.tokenAmount;
    return {
      mint: info.mint,
      amount: Number(amount.uiAmountString ?? amount.uiAmount ?? 0),
      decimals: amount.decimals,
      program: programId === TOKEN_2022_PROGRAM_ID ? "token-2022" : "spl",
    };
  });
}

export async function getTokenBalances(wallet) {
  const [spl, token2022] = await Promise.all([
    getProgramTokens(wallet, TOKEN_PROGRAM_ID),
    getProgramTokens(wallet, TOKEN_2022_PROGRAM_ID),
  ]);

  const merged = new Map();
  for (const token of [...spl, ...token2022]) {
    if (!token.mint || !(token.amount > 0)) continue;
    const existing = merged.get(token.mint);
    if (existing) existing.amount += token.amount;
    else merged.set(token.mint, { ...token });
  }
  return [...merged.values()];
}

function accountKey(entry) {
  return typeof entry === "string" ? entry : entry?.pubkey;
}

function tokenAmount(row) {
  return Number(row?.uiTokenAmount?.uiAmountString ?? row?.uiTokenAmount?.uiAmount ?? 0);
}

function classifyTransaction(tx, wallet, failedHint) {
  if (failedHint || tx?.meta?.err) {
    return { side: "failed", label: "Failed", mint: "", solDelta: 0 };
  }
  if (!tx?.meta || !tx?.transaction?.message) {
    return { side: "tx", label: "Tx", mint: "", solDelta: 0 };
  }

  const keys = (tx.transaction.message.accountKeys || []).map(accountKey);
  const index = keys.indexOf(wallet);
  const solDelta =
    index >= 0 ? ((tx.meta.postBalances?.[index] ?? 0) - (tx.meta.preBalances?.[index] ?? 0)) / 1e9 : 0;

  const deltas = new Map();
  for (const row of tx.meta.preTokenBalances || []) {
    if (row.owner !== wallet || row.mint === WSOL_MINT) continue;
    deltas.set(row.mint, (deltas.get(row.mint) || 0) - tokenAmount(row));
  }
  for (const row of tx.meta.postTokenBalances || []) {
    if (row.owner !== wallet || row.mint === WSOL_MINT) continue;
    deltas.set(row.mint, (deltas.get(row.mint) || 0) + tokenAmount(row));
  }

  let gainedMint = "";
  let lostMint = "";
  for (const [mint, delta] of deltas) {
    if (delta > 0) gainedMint = mint;
    if (delta < 0) lostMint = mint;
  }

  if (gainedMint && (solDelta < -0.000005 || lostMint)) {
    return { side: "buy", label: "Buy", mint: gainedMint, solDelta };
  }
  if (lostMint && (solDelta > 0.000005 || gainedMint)) {
    return { side: "sell", label: "Sell", mint: lostMint, solDelta };
  }
  if (solDelta > 0.000005) return { side: "in", label: "In", mint: "", solDelta };
  if (solDelta < -0.000005) return { side: "out", label: "Out", mint: "", solDelta };
  return { side: "tx", label: "Tx", mint: gainedMint || lostMint, solDelta };
}

async function mapPool(items, limit, mapper) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      out[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export async function getRecentTransactions(wallet) {
  const result = await rpcCall("getSignaturesForAddress", [wallet, { limit: TX_LIMIT }]);
  const signatures = (result ?? []).filter((item) => item.confirmationStatus !== "processed");

  return mapPool(signatures, 3, async (item) => {
    const cached = txCache.get(item.signature);
    if (cached) return { ...cached, blockTime: item.blockTime ?? cached.blockTime };

    let classified = {
      side: item.err ? "failed" : "tx",
      label: item.err ? "Failed" : "Tx",
      mint: "",
      solDelta: 0,
    };
    try {
      const tx = await rpcCall("getTransaction", [
        item.signature,
        { encoding: "jsonParsed", maxSupportedTransactionVersion: 0 },
      ]);
      classified = classifyTransaction(tx, wallet, Boolean(item.err));
    } catch {
      // Keep the signature row even if classification is unavailable.
    }

    const row = {
      signature: item.signature,
      blockTime: item.blockTime,
      slot: item.slot,
      failed: Boolean(item.err) || classified.side === "failed",
      confirmationStatus: item.confirmationStatus || "confirmed",
      ...classified,
    };
    txCache.set(item.signature, row);
    return row;
  });
}
