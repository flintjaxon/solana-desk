import "./style.css";
import {
  DEFAULT_WALLET,
  DUST_USD,
  REFRESH_MS,
  STORAGE_KEYS,
  WSOL_MINT,
} from "./config.js";
import {
  escapeHtml,
  formatAmount,
  formatClock,
  formatCompact,
  formatPct,
  formatRelative,
  formatSol,
  formatTime,
  formatUsd,
  isSolanaAddress,
  pctClass,
  shortAddr,
} from "./format.js";
import { chartUrl, dexPageUrl, fetchMarketData } from "./market.js";
import { getRecentTransactions, getSolBalance, getTokenBalances } from "./rpc.js";

const state = {
  wallet: loadWallet(),
  showDust: localStorage.getItem(STORAGE_KEYS.showDust) === "1",
  loading: false,
  error: "",
  lastUpdated: null,
  solBalance: null,
  tokens: [],
  market: new Map(),
  txs: [],
  expandedMint: null,
  settingsOpen: false,
  bannerVisible: shouldShowBanner(),
  requestId: 0,
};

const app = document.querySelector("#app");

function loadWallet() {
  const stored = localStorage.getItem(STORAGE_KEYS.wallet);
  return isSolanaAddress(stored) ? stored : DEFAULT_WALLET;
}

function shouldShowBanner() {
  if (localStorage.getItem(STORAGE_KEYS.banner) === "1") return false;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = window.navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
  return ios && !standalone;
}

function marketFor(mint) {
  return state.market.get(mint) || null;
}

function solPrice() {
  return marketFor(WSOL_MINT)?.priceUsd ?? null;
}

function positions() {
  const price = solPrice();
  const rows = [];
  if (state.solBalance != null) {
    rows.push({
      mint: WSOL_MINT,
      symbol: "SOL",
      name: "Solana",
      amount: state.solBalance,
      program: "native",
      priceUsd: price,
      valueUsd: price == null ? null : state.solBalance * price,
      native: true,
    });
  }
  for (const token of state.tokens) {
    const market = marketFor(token.mint);
    const priceUsd = market?.priceUsd ?? null;
    rows.push({
      mint: token.mint,
      symbol: market?.symbol || shortAddr(token.mint, 3),
      name: market?.name || "Unknown token",
      amount: token.amount,
      program: token.program,
      priceUsd,
      valueUsd: priceUsd == null ? null : token.amount * priceUsd,
      native: false,
      market,
    });
  }
  return rows.sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1));
}

function visiblePositions() {
  return positions().filter((row) => {
    if (row.native) return true;
    if (state.showDust) return true;
    if (row.valueUsd == null) return true;
    return row.valueUsd >= DUST_USD;
  });
}

function totals() {
  const rows = positions();
  const usd = rows.reduce((sum, row) => sum + (row.valueUsd ?? 0), 0);
  const solPx = solPrice();
  const sol = solPx ? usd / solPx : state.solBalance;
  const activeTokens = state.tokens.length;
  return { usd, sol, activeTokens };
}

function renderChange(value) {
  return `<span class="chg ${pctClass(value)}">${escapeHtml(formatPct(value))}</span>`;
}

function renderBanner() {
  if (!state.bannerVisible) return "";
  return `
    <div class="banner" role="status">
      <p>Install Solana Desk: Tap Share → Add to Home Screen</p>
      <button type="button" class="icon-btn" data-action="dismiss-banner" aria-label="Dismiss install tip">✕</button>
    </div>
  `;
}

function renderSettings() {
  return `
    <section class="drawer ${state.settingsOpen ? "open" : ""}" aria-hidden="${state.settingsOpen ? "false" : "true"}">
      <button type="button" class="drawer-toggle" data-action="toggle-settings">
        <span>Wallet settings</span>
        <span>${state.settingsOpen ? "Hide" : "Switch"}</span>
      </button>
      <div class="drawer-body">
        <label for="wallet-input">Public Solana address</label>
        <input id="wallet-input" name="wallet" inputmode="text" autocomplete="off" spellcheck="false" value="${escapeHtml(state.wallet)}" />
        <p class="hint">Read-only. No private keys, signing, or secrets.</p>
        <div class="drawer-actions">
          <button type="button" class="primary" data-action="apply-wallet">Load wallet</button>
          <button type="button" class="ghost" data-action="reset-wallet">Default</button>
        </div>
      </div>
    </section>
  `;
}

function renderSummary() {
  const { usd, sol, activeTokens } = totals();
  const solMarket = marketFor(WSOL_MINT);
  return `
    <section class="card summary">
      <div class="summary-top">
        <div>
          <p class="eyebrow">Portfolio</p>
          <h2>${escapeHtml(formatUsd(usd, 2))}</h2>
          <p class="sub">${escapeHtml(formatSol(sol))}</p>
        </div>
        <a class="chip" href="https://solscan.io/account/${encodeURIComponent(state.wallet)}" target="_blank" rel="noopener noreferrer">Solscan</a>
      </div>
      <div class="metrics">
        <div>
          <span>Free SOL</span>
          <strong>${escapeHtml(formatAmount(state.solBalance))}</strong>
        </div>
        <div>
          <span>SOL price</span>
          <strong>${escapeHtml(formatUsd(solMarket?.priceUsd))}</strong>
        </div>
        <div>
          <span>Tokens</span>
          <strong>${activeTokens}</strong>
        </div>
      </div>
      <div class="wallet-line">
        <span>${escapeHtml(shortAddr(state.wallet, 6))}</span>
        ${solMarket ? renderChange(solMarket.change24h) : ""}
      </div>
    </section>
  `;
}

function renderPosition(row) {
  const market = row.native ? marketFor(WSOL_MINT) : row.market;
  const expanded = state.expandedMint === row.mint;
  const mint = row.mint;
  return `
    <article class="position ${expanded ? "expanded" : ""}">
      <button type="button" class="position-main" data-action="toggle-chart" data-mint="${escapeHtml(mint)}">
        <div class="token-id">
          ${market?.imageUrl ? `<img src="${escapeHtml(market.imageUrl)}" alt="" width="36" height="36" />` : `<div class="token-fallback">${escapeHtml((row.symbol || "?").slice(0, 2))}</div>`}
          <div>
            <strong>${escapeHtml(row.symbol)}</strong>
            <span>${escapeHtml(row.name)}${row.program === "token-2022" ? " · Token-2022" : ""}</span>
          </div>
        </div>
        <div class="token-val">
          <strong>${escapeHtml(formatUsd(row.valueUsd))}</strong>
          <span>${escapeHtml(formatAmount(row.amount))}</span>
        </div>
      </button>
      <div class="position-meta">
        <span>${escapeHtml(formatUsd(row.priceUsd))}</span>
        ${renderChange(market?.change5m)} <em>5m</em>
        ${renderChange(market?.change1h)} <em>1h</em>
        ${renderChange(market?.change24h)} <em>24h</em>
      </div>
      <div class="position-meta muted">
        <span>MCap ${escapeHtml(formatCompact(market?.marketCap))}</span>
        <span>Liq ${escapeHtml(formatUsd(market?.liquidityUsd, 0))}</span>
        ${market?.dexUrl ? `<a href="${escapeHtml(market.dexUrl)}" target="_blank" rel="noopener noreferrer">DexScreener</a>` : ""}
      </div>
      ${
        expanded
          ? `<div class="chart-wrap">
              <iframe title="${escapeHtml(row.symbol)} chart" data-mint="${escapeHtml(mint)}" src="${escapeHtml(chartUrl(mint))}" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe>
              <a class="chart-fallback" href="${escapeHtml(dexPageUrl(mint))}" target="_blank" rel="noopener noreferrer">Open in DexScreener</a>
            </div>`
          : ""
      }
    </article>
  `;
}

function renderPositions() {
  const rows = visiblePositions();
  const hidden = positions().filter((row) => !row.native).length - rows.filter((row) => !row.native).length;
  return `
    <section class="section">
      <div class="section-head">
        <h3>Open Positions</h3>
        <label class="toggle">
          <input type="checkbox" data-action="toggle-dust" ${state.showDust ? "checked" : ""} />
          Show dust
        </label>
      </div>
      ${rows.length ? rows.map(renderPosition).join("") : `<p class="empty">No positions above $0.05.</p>`}
      ${!state.showDust && hidden > 0 ? `<p class="hint">${hidden} dust token${hidden === 1 ? "" : "s"} hidden.</p>` : ""}
    </section>
  `;
}

function renderActivity() {
  return `
    <section class="section">
      <div class="section-head">
        <h3>Recent Activity</h3>
      </div>
      ${
        state.txs.length
          ? `<ul class="tx-list">${state.txs
              .map(
                (tx) => `
            <li>
              <a href="https://solscan.io/tx/${encodeURIComponent(tx.signature)}" target="_blank" rel="noopener noreferrer">
                <div>
                  <strong>${escapeHtml(shortAddr(tx.signature, 6))}</strong>
                  <span>${escapeHtml(formatTime(tx.blockTime))} · ${escapeHtml(formatRelative(tx.blockTime))}</span>
                </div>
                <em class="${tx.failed ? "down" : "up"}">${tx.failed ? "Failed" : "Confirmed"}</em>
              </a>
            </li>`
              )
              .join("")}</ul>`
          : `<p class="empty">No recent confirmed transactions.</p>`
      }
    </section>
  `;
}

function paint() {
  app.innerHTML = `
    <div class="shell">
      ${renderBanner()}
      <header class="topbar">
        <div class="brand">
          <img src="/icon-192.png" alt="" width="32" height="32" />
          <div>
            <h1>Solana Desk</h1>
            <p>Read-only mainnet</p>
          </div>
        </div>
        <button type="button" class="refresh ${state.loading ? "busy" : ""}" data-action="refresh" ${state.loading ? "disabled" : ""}>
          <span class="spinner" aria-hidden="true"></span>
          Refresh
        </button>
      </header>
      <p class="updated">Updated ${escapeHtml(formatClock(state.lastUpdated))}${state.loading ? " · Loading" : ""}</p>
      ${state.error ? `<p class="error">${escapeHtml(state.error)}</p>` : ""}
      ${renderSettings()}
      ${renderSummary()}
      ${renderPositions()}
      ${renderActivity()}
      <footer class="foot">Public data from Solana RPC and DexScreener. Auto-refresh every 15s.</footer>
    </div>
  `;
}

function patchLive() {
  const refreshBtn = app.querySelector(".refresh");
  if (refreshBtn) {
    refreshBtn.classList.toggle("busy", state.loading);
    refreshBtn.disabled = state.loading;
  }
  const updated = app.querySelector(".updated");
  if (updated) updated.textContent = `Updated ${formatClock(state.lastUpdated)}${state.loading ? " · Loading" : ""}`;

  const errorEl = app.querySelector(".error");
  if (state.error) {
    if (errorEl) errorEl.textContent = state.error;
    else updated?.insertAdjacentHTML("afterend", `<p class="error">${escapeHtml(state.error)}</p>`);
  } else if (errorEl) {
    errorEl.remove();
  }

  const summary = app.querySelector(".summary");
  if (summary) summary.outerHTML = renderSummary();

  const rows = visiblePositions();
  for (const row of rows) {
    const button = app.querySelector(`.position-main[data-mint="${row.mint}"]`);
    const article = button?.closest(".position");
    if (!article) continue;
    const market = row.native ? marketFor(WSOL_MINT) : row.market;
    const value = article.querySelector(".token-val");
    if (value) {
      value.innerHTML = `<strong>${escapeHtml(formatUsd(row.valueUsd))}</strong><span>${escapeHtml(formatAmount(row.amount))}</span>`;
    }
    const metas = article.querySelectorAll(".position-meta");
    if (metas[0]) {
      metas[0].innerHTML = `<span>${escapeHtml(formatUsd(row.priceUsd))}</span>
        ${renderChange(market?.change5m)} <em>5m</em>
        ${renderChange(market?.change1h)} <em>1h</em>
        ${renderChange(market?.change24h)} <em>24h</em>`;
    }
    if (metas[1]) {
      metas[1].innerHTML = `<span>MCap ${escapeHtml(formatCompact(market?.marketCap))}</span>
        <span>Liq ${escapeHtml(formatUsd(market?.liquidityUsd, 0))}</span>
        ${market?.dexUrl ? `<a href="${escapeHtml(market.dexUrl)}" target="_blank" rel="noopener noreferrer">DexScreener</a>` : ""}`;
    }
  }

  const activity = [...app.querySelectorAll(".section")].find((section) => section.querySelector("h3")?.textContent === "Recent Activity");
  if (activity) activity.outerHTML = renderActivity();
}

function render() {
  const shell = app.querySelector(".shell");
  const currentMints = [...app.querySelectorAll(".position-main")].map((el) => el.dataset.mint).join(",");
  const nextMints = visiblePositions().map((row) => row.mint).join(",");
  const expandedNow = app.querySelector(".position.expanded .position-main")?.dataset.mint || "";
  const settingsOpen = Boolean(app.querySelector(".drawer.open"));
  const dustOn = Boolean(app.querySelector('[data-action="toggle-dust"]')?.checked);
  const bannerOn = Boolean(app.querySelector(".banner"));
  const canPatch =
    shell &&
    currentMints === nextMints &&
    expandedNow === (state.expandedMint || "") &&
    settingsOpen === state.settingsOpen &&
    dustOn === state.showDust &&
    bannerOn === state.bannerVisible;

  if (canPatch) patchLive();
  else paint();
}

async function refresh({ silent } = {}) {
  const requestId = ++state.requestId;
  state.loading = true;
  if (!silent) state.error = "";
  if (!silent) render();

  try {
    const [solBalance, tokens, txs] = await Promise.all([
      getSolBalance(state.wallet),
      getTokenBalances(state.wallet),
      getRecentTransactions(state.wallet),
    ]);
    const market = await fetchMarketData(tokens.map((token) => token.mint));
    if (requestId !== state.requestId) return;
    state.solBalance = solBalance;
    state.tokens = tokens;
    state.txs = txs;
    state.market = market;
    state.lastUpdated = new Date();
    state.error = "";
  } catch (error) {
    if (requestId !== state.requestId) return;
    state.error = error?.message ? `Could not refresh live data: ${error.message}` : "Could not refresh live data.";
  } finally {
    if (requestId === state.requestId) {
      state.loading = false;
      render();
    }
  }
}

function applyWallet(next) {
  const wallet = next.trim();
  if (!isSolanaAddress(wallet)) {
    state.error = "Enter a valid public Solana wallet address.";
    render();
    return;
  }
  state.wallet = wallet;
  localStorage.setItem(STORAGE_KEYS.wallet, wallet);
  state.expandedMint = null;
  state.settingsOpen = false;
  refresh();
}

app.addEventListener("click", (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action;
  if (action === "refresh") refresh();
  if (action === "toggle-settings") {
    state.settingsOpen = !state.settingsOpen;
    render();
  }
  if (action === "apply-wallet") {
    const input = document.querySelector("#wallet-input");
    applyWallet(input?.value || "");
  }
  if (action === "reset-wallet") applyWallet(DEFAULT_WALLET);
  if (action === "toggle-chart") {
    const mint = target.dataset.mint;
    state.expandedMint = state.expandedMint === mint ? null : mint;
    render();
  }
  if (action === "dismiss-banner") {
    state.bannerVisible = false;
    localStorage.setItem(STORAGE_KEYS.banner, "1");
    render();
  }
});

app.addEventListener("change", (event) => {
  if (event.target?.dataset?.action === "toggle-dust") {
    state.showDust = event.target.checked;
    localStorage.setItem(STORAGE_KEYS.showDust, state.showDust ? "1" : "0");
    render();
  }
});

app.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && event.target?.id === "wallet-input") {
    applyWallet(event.target.value);
  }
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

render();
refresh();
setInterval(() => {
  if (document.visibilityState === "visible" && !state.loading) refresh({ silent: true });
}, REFRESH_MS);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refresh({ silent: true });
});
