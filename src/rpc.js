import { RPC_ENDPOINTS, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, TX_LIMIT } from "./config.js";

const preferredByMethod = new Map();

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
    if (existing) {
      existing.amount += token.amount;
    } else {
      merged.set(token.mint, { ...token });
    }
  }
  return [...merged.values()];
}

export async function getRecentTransactions(wallet) {
  const result = await rpcCall("getSignaturesForAddress", [wallet, { limit: TX_LIMIT }]);
  return (result ?? [])
    .filter((item) => item.confirmationStatus !== "processed")
    .map((item) => ({
      signature: item.signature,
      blockTime: item.blockTime,
      slot: item.slot,
      failed: Boolean(item.err),
      confirmationStatus: item.confirmationStatus || "confirmed",
    }));
}
