import "./style.css";
import {
  DEFAULT_WALLET,
  DUST_USD,
  FLOOR_SOL,
  GOAL_SOL,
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
  safeHttpUrl,
  shortAddr,
} from "./format.js";
import { bubblemapsUrl, chartUrl, dexPageUrl, fetchMarketData } from "./market.js";
import { getRecentTransactions, getSolBalance, getTokenBalances } from "./rpc.js";

const TABS = [
  { id: "portfolio", label: "Portfolio" },
  { id: "charts", label: "Charts" },
  { id: "activity", label: "Activity" },
  { id: "quick", label: "Quick Open" },
];

const state = {
  wallet: loadWallet(),
  showDust: localStorage.getItem(STORAGE_KEYS.showDust) === "1",
  autoRefresh: localStorage.getItem(STORAGE_KEYS.autoRefresh) !== "0",
  tab: TABS.some((tab) => tab.id === localStorage.getItem(STORAGE_KEYS.tab))
    ? localStorage.getItem(STORAGE_KEYS.tab)
    : "portfolio",
  loading: false,
  error: "",
  lastUpdated: null,
  solBalance: null,
  tokens: [],
  market: new Map(),
  txs: [],
  expandedMint: null,
  chartMint: WSOL_MINT,
  settingsOpen: false,
  bannerVisible: shouldShowBanner(),
  bookmarks: loadBookmarks(),
  quickInput: "",
  quickMint: "",
  quickMarket: null,
  quickUrl: "",
  quickError: "",
  requestId: 0,
};

const app = document.querySelector("#app");

function loadWallet() {
  const stored = localStorage.getItem(STORAGE_KEYS.wallet);
  return isSolanaAddress(stored) ? stored : DEFAULT_WALLET;
}

function loadBookmarks() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.bookmarks) || "[]");
    return Array.isArray(parsed) ? parsed.filter((item) => safeHttpUrl(item?.url)).slice(0, 30) : [];
  } catch {
    return [];
  }
}

function saveBookmarks() {
  localStorage.setItem(STORAGE_KEYS.bookmarks, JSON.stringify(state.bookmarks));
}

function shouldShowBanner() {
  if (localStorage.getItem(STORAGE_KEYS.banner) === "1") return false;
  const standalone = window.navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
  return !standalone;
}

function marketFor(mint) {
  return state.market.get(mint) || (state.quickMint === mint ? state.quickMarket : null);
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
  const sol = solPx ? usd / solPx : state.solBalance ?? 0;
  return { usd, sol, activeTokens: state.tokens.length };
}

function renderPnl(value) {
  return `<span class="pnl ${pctClass(value)}">${escapeHtml(formatPct(value))}</span>`;
}

function renderBubblemaps(mint) {
  const href = bubblemapsUrl(mint);
  if (!href) return "";
  return `<a class="bubble-btn" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">Bubblemaps</a>`;
}

function renderChartActions(mint, { chartToggle = false, expanded = false } = {}) {
  return `
    <div class="action-row">
      ${
        chartToggle
          ? `<button type="button" class="chart-toggle" data-action="toggle-chart" data-mint="${escapeHtml(mint)}">${expanded ? "Hide chart" : "Chart"}</button>`
          : `<a class="chart-fallback" href="${escapeHtml(dexPageUrl(mint))}" target="_blank" rel="noopener noreferrer">Open in DexScreener</a>`
      }
      ${renderBubblemaps(mint)}
    </div>
  `;
}

function parseQuickInput(raw) {
  const value = raw.trim();
  if (!value) return { error: "Paste a token mint or website URL." };
  if (isSolanaAddress(value)) return { mint: value };

  const withProtocol = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  const url = safeHttpUrl(withProtocol);
  if (!url) return { error: "Enter a valid mint or http(s) URL." };

  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split("/").filter(Boolean);
    const mint = parts.find((part) => isSolanaAddress(part));
    if (mint && /dexscreener\.com|pump\.fun|solscan\.io|birdeye\.so|jup\.ag/i.test(parsed.hostname)) {
      return { mint, url };
    }
  } catch {
    return { error: "Enter a valid mint or http(s) URL." };
  }
  return { url };
}

function embedUrlFor(url) {
  try {
    const parsed = new URL(url);
    if (!/dexscreener\.com$/i.test(parsed.hostname) && !parsed.hostname.endsWith(".dexscreener.com")) return "";
    parsed.searchParams.set("embed", "1");
    parsed.searchParams.set("theme", "dark");
    parsed.searchParams.set("trades", "0");
    parsed.searchParams.set("info", "0");
    return parsed.href;
  } catch {
    return "";
  }
}

function renderBanner() {
  if (!state.bannerVisible) return "";
  return `
    <div class="banner" role="status">
      <div>
        <strong>Add to Home Screen</strong>
        <p>Tap Share, then Add to Home Screen.</p>
      </div>
      <button type="button" class="icon-btn" data-action="dismiss-banner" aria-label="Dismiss install tip">✕</button>
    </div>
  `;
}

function renderPasteBar() {
  return `
    <form class="paste-bar" data-action="quick-submit">
      <input id="quick-input" name="quick" inputmode="url" autocomplete="off" spellcheck="false" placeholder="Paste URL or token mint" value="${escapeHtml(state.quickInput)}" />
      <button type="submit" class="primary compact">Open</button>
    </form>
  `;
}

function renderGoal() {
  const { sol } = totals();
  const progress = Math.max(0, Math.min(100, ((sol || 0) / GOAL_SOL) * 100));
  const floorPct = (FLOOR_SOL / GOAL_SOL) * 100;
  const aboveFloor = (state.solBalance ?? 0) >= FLOOR_SOL;
  return `
    <div class="goal">
      <div class="goal-head">
        <span>10 SOL goal</span>
        <strong>${escapeHtml(formatAmount(sol))} / ${GOAL_SOL}</strong>
      </div>
      <div class="goal-track" aria-hidden="true">
        <div class="goal-fill" style="width:${progress.toFixed(2)}%"></div>
        <div class="goal-floor" style="left:${floorPct}%"></div>
      </div>
      <div class="goal-meta">
        <span class="${aboveFloor ? "up" : "down"}">${aboveFloor ? "Above" : "Below"} ${FLOOR_SOL.toFixed(2)} SOL floor</span>
        <span>${progress.toFixed(1)}%</span>
      </div>
    </div>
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
        <div><span>Free SOL</span><strong>${escapeHtml(formatAmount(state.solBalance))}</strong></div>
        <div><span>SOL price</span><strong>${escapeHtml(formatUsd(solMarket?.priceUsd))}</strong></div>
        <div><span>Tokens</span><strong>${activeTokens}</strong></div>
      </div>
      ${renderGoal()}
      <div class="wallet-line">
        <span>${escapeHtml(shortAddr(state.wallet, 6))}</span>
        ${solMarket ? renderPnl(solMarket.change24h) : ""}
      </div>
    </section>
  `;
}

function renderPosition(row, { expand = true } = {}) {
  const market = row.native ? marketFor(WSOL_MINT) : row.market;
  const expanded = expand && state.expandedMint === row.mint;
  return `
    <article class="position ${expanded ? "expanded" : ""}">
      <button type="button" class="position-main" data-action="${expand ? "toggle-chart" : "open-chart"}" data-mint="${escapeHtml(row.mint)}">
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
        ${renderPnl(market?.change24h)}
        <em>PnL</em>
      </div>
      <div class="position-meta muted">
        <span>5m ${escapeHtml(formatPct(market?.change5m))}</span>
        <span>1h ${escapeHtml(formatPct(market?.change1h))}</span>
        <span>MCap ${escapeHtml(formatCompact(market?.marketCap))}</span>
        <span>Liq ${escapeHtml(formatUsd(market?.liquidityUsd, 0))}</span>
      </div>
      ${renderChartActions(row.mint, { chartToggle: true, expanded })}
      ${
        expanded
          ? `<div class="chart-wrap">
              <iframe title="${escapeHtml(row.symbol)} chart" data-mint="${escapeHtml(row.mint)}" src="${escapeHtml(chartUrl(row.mint))}" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe>
              <a class="chart-fallback" href="${escapeHtml(dexPageUrl(row.mint))}" target="_blank" rel="noopener noreferrer">Open in DexScreener</a>
            </div>`
          : ""
      }
    </article>
  `;
}

function renderPortfolio() {
  const rows = visiblePositions();
  const hidden = positions().filter((row) => !row.native).length - rows.filter((row) => !row.native).length;
  return `
    <section class="panel ${state.tab === "portfolio" ? "active" : ""}" data-panel="portfolio">
      ${renderSummary()}
      <section class="section">
        <div class="section-head">
          <h3>Open Positions</h3>
          <label class="toggle">
            <input type="checkbox" data-action="toggle-dust" ${state.showDust ? "checked" : ""} />
            Show dust
          </label>
        </div>
        ${rows.length ? rows.map((row) => renderPosition(row)).join("") : `<p class="empty">No positions above $0.05.</p>`}
        ${!state.showDust && hidden > 0 ? `<p class="hint">${hidden} dust token${hidden === 1 ? "" : "s"} hidden.</p>` : ""}
      </section>
    </section>
  `;
}

function renderCharts() {
  const rows = visiblePositions();
  const selected = rows.find((row) => row.mint === state.chartMint) || rows[0];
  const mint = selected?.mint || WSOL_MINT;
  const market = marketFor(mint);
  return `
    <section class="panel ${state.tab === "charts" ? "active" : ""}" data-panel="charts">
      <div class="chip-row">
        ${rows
          .map(
            (row) =>
              `<button type="button" class="chip ${row.mint === mint ? "on" : ""}" data-action="select-chart" data-mint="${escapeHtml(row.mint)}">${escapeHtml(row.symbol)}</button>`
          )
          .join("")}
      </div>
      <section class="card chart-card">
        <div class="summary-top">
          <div>
            <p class="eyebrow">${escapeHtml(selected?.symbol || "SOL")}</p>
            <h2>${escapeHtml(formatUsd(market?.priceUsd))}</h2>
            <p class="sub">${escapeHtml(selected?.name || "Solana")}</p>
          </div>
          ${renderPnl(market?.change24h)}
        </div>
        <div class="metrics">
          <div><span>5m</span><strong>${escapeHtml(formatPct(market?.change5m))}</strong></div>
          <div><span>1h</span><strong>${escapeHtml(formatPct(market?.change1h))}</strong></div>
          <div><span>MCap</span><strong>${escapeHtml(formatCompact(market?.marketCap))}</strong></div>
        </div>
        <div class="chart-wrap">
          <iframe title="Selected chart" data-chart-panel="1" data-mint="${escapeHtml(mint)}" src="${escapeHtml(chartUrl(mint))}" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe>
          ${renderChartActions(mint)}
        </div>
      </section>
    </section>
  `;
}

function renderActivity() {
  return `
    <section class="panel ${state.tab === "activity" ? "active" : ""}" data-panel="activity">
      <div class="section-head">
        <h3>Recent Trades</h3>
        <label class="toggle">
          <input type="checkbox" data-action="toggle-auto" ${state.autoRefresh ? "checked" : ""} />
          Auto-refresh
        </label>
      </div>
      ${
        state.txs.length
          ? `<ul class="tx-list">${state.txs
              .map(
                (tx) => `
            <li>
              <div class="tx-row">
                <a href="https://solscan.io/tx/${encodeURIComponent(tx.signature)}" target="_blank" rel="noopener noreferrer">
                  <span class="badge ${escapeHtml(tx.side || "tx")}">${escapeHtml(tx.label || "Tx")}</span>
                  <div>
                    <strong>${escapeHtml(shortAddr(tx.signature, 4))}</strong>
                    <span>${escapeHtml(formatTime(tx.blockTime))} · ${escapeHtml(formatRelative(tx.blockTime))}</span>
                  </div>
                </a>
                ${tx.mint ? renderBubblemaps(tx.mint) : ""}
              </div>
            </li>`
              )
              .join("")}</ul>`
          : `<p class="empty">No recent confirmed transactions.</p>`
      }
    </section>
  `;
}

function renderQuick() {
  const market = state.quickMarket;
  const embed = state.quickUrl ? embedUrlFor(state.quickUrl) : "";
  return `
    <section class="panel ${state.tab === "quick" ? "active" : ""}" data-panel="quick">
      <section class="card">
        <p class="eyebrow">Quick Open</p>
        <p class="hint">Paste a mint for an inline chart, or any https link to save a bookmark.</p>
        ${state.quickError ? `<p class="error">${escapeHtml(state.quickError)}</p>` : ""}
      </section>
      ${
        state.quickMint
          ? `<section class="card chart-card">
              <div class="summary-top">
                <div>
                  <p class="eyebrow">${escapeHtml(market?.symbol || shortAddr(state.quickMint, 4))}</p>
                  <h2>${escapeHtml(formatUsd(market?.priceUsd))}</h2>
                  <p class="sub">${escapeHtml(market?.name || state.quickMint)}</p>
                </div>
                ${renderPnl(market?.change24h)}
              </div>
              <div class="metrics">
                <div><span>MCap</span><strong>${escapeHtml(formatCompact(market?.marketCap))}</strong></div>
                <div><span>Liq</span><strong>${escapeHtml(formatUsd(market?.liquidityUsd, 0))}</strong></div>
                <div><span>24h</span><strong>${escapeHtml(formatPct(market?.change24h))}</strong></div>
              </div>
              <div class="chart-wrap">
                <iframe title="Quick chart" data-quick-chart="1" data-mint="${escapeHtml(state.quickMint)}" src="${escapeHtml(chartUrl(state.quickMint))}" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe>
                ${renderChartActions(state.quickMint)}
              </div>
            </section>`
          : ""
      }
      ${
        state.quickUrl && !state.quickMint
          ? `<section class="card">
              <p class="eyebrow">Saved link</p>
              <p class="break">${escapeHtml(state.quickUrl)}</p>
              <a class="chart-fallback" href="${escapeHtml(state.quickUrl)}" target="_blank" rel="noopener noreferrer">Open link</a>
              ${
                embed
                  ? `<div class="chart-wrap"><iframe title="Link preview" src="${escapeHtml(embed)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe></div>`
                  : ""
              }
            </section>`
          : ""
      }
      <section class="section">
        <div class="section-head"><h3>Bookmarks</h3></div>
        ${
          state.bookmarks.length
            ? `<ul class="tx-list">${state.bookmarks
                .map(
                  (item, index) => `
              <li>
                <div class="bookmark">
                  <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">
                    <strong>${escapeHtml(item.title || item.url)}</strong>
                    <span>${escapeHtml(item.url)}</span>
                  </a>
                  <button type="button" class="ghost compact" data-action="remove-bookmark" data-index="${index}">Remove</button>
                </div>
              </li>`
                )
                .join("")}</ul>`
            : `<p class="empty">No bookmarks yet.</p>`
        }
      </section>
    </section>
  `;
}

function renderSettings() {
  return `
    <section class="drawer ${state.settingsOpen ? "open" : ""}">
      <button type="button" class="drawer-toggle" data-action="toggle-settings">
        <span>Wallet</span>
        <span>${escapeHtml(shortAddr(state.wallet, 4))}</span>
      </button>
      <div class="drawer-body">
        <label for="wallet-input">Public Solana address</label>
        <input id="wallet-input" inputmode="text" autocomplete="off" spellcheck="false" value="${escapeHtml(state.wallet)}" />
        <p class="hint">Read-only. No private keys, signing, or secrets.</p>
        <div class="drawer-actions">
          <button type="button" class="primary" data-action="apply-wallet">Load wallet</button>
          <button type="button" class="ghost" data-action="reset-wallet">Default</button>
        </div>
      </div>
    </section>
  `;
}

function paint() {
  const kept = [...app.querySelectorAll("iframe[data-mint]")].map((frame) => ({
    mint: frame.dataset.mint,
    panel: frame.dataset.chartPanel || "",
    quick: frame.dataset.quickChart || "",
    node: frame,
  }));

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
      ${renderPasteBar()}
      <p class="updated">Updated ${escapeHtml(formatClock(state.lastUpdated))}${state.loading ? " · Loading" : ""}</p>
      ${state.error ? `<p class="error">${escapeHtml(state.error)}</p>` : ""}
      ${renderSettings()}
      <main class="views">
        ${renderPortfolio()}
        ${renderCharts()}
        ${renderActivity()}
        ${renderQuick()}
      </main>
    </div>
    <nav class="tabbar" aria-label="Primary">
      ${TABS.map(
        (tab) =>
          `<button type="button" class="tab ${state.tab === tab.id ? "on" : ""}" data-action="set-tab" data-tab="${tab.id}">${tab.label}</button>`
      ).join("")}
    </nav>
  `;

  for (const item of kept) {
    const selector = item.quick
      ? `iframe[data-quick-chart="1"][data-mint="${item.mint}"]`
      : item.panel
        ? `iframe[data-chart-panel="1"][data-mint="${item.mint}"]`
        : `.chart-wrap iframe[data-mint="${item.mint}"]:not([data-chart-panel]):not([data-quick-chart])`;
    const fresh = app.querySelector(selector);
    if (fresh) fresh.replaceWith(item.node);
  }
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

  for (const row of visiblePositions()) {
    const article = app.querySelector(`.position-main[data-mint="${row.mint}"]`)?.closest(".position");
    if (!article) continue;
    const market = row.native ? marketFor(WSOL_MINT) : row.market;
    const value = article.querySelector(".token-val");
    if (value) {
      value.innerHTML = `<strong>${escapeHtml(formatUsd(row.valueUsd))}</strong><span>${escapeHtml(formatAmount(row.amount))}</span>`;
    }
    const metas = article.querySelectorAll(".position-meta");
    if (metas[0]) {
      metas[0].innerHTML = `<span>${escapeHtml(formatUsd(row.priceUsd))}</span>${renderPnl(market?.change24h)}<em>PnL</em>`;
    }
    if (metas[1]) {
      metas[1].innerHTML = `<span>5m ${escapeHtml(formatPct(market?.change5m))}</span>
        <span>1h ${escapeHtml(formatPct(market?.change1h))}</span>
        <span>MCap ${escapeHtml(formatCompact(market?.marketCap))}</span>
        <span>Liq ${escapeHtml(formatUsd(market?.liquidityUsd, 0))}</span>`;
    }
  }

  const activity = app.querySelector('[data-panel="activity"]');
  if (activity) activity.outerHTML = renderActivity();

  const chartCard = app.querySelector(".chart-card .summary-top h2");
  const selected = visiblePositions().find((row) => row.mint === state.chartMint) || visiblePositions()[0];
  const chartMarket = marketFor(selected?.mint || WSOL_MINT);
  if (chartCard) chartCard.textContent = formatUsd(chartMarket?.priceUsd);

  if (state.quickMint) {
    const quickPrice = app.querySelector('[data-panel="quick"] .chart-card h2');
    if (quickPrice) quickPrice.textContent = formatUsd(state.quickMarket?.priceUsd);
  }
}

function structureKey() {
  return [
    state.tab,
    state.expandedMint || "",
    state.chartMint,
    state.quickMint,
    state.quickUrl,
    state.showDust ? "1" : "0",
    state.settingsOpen ? "1" : "0",
    state.bannerVisible ? "1" : "0",
    state.autoRefresh ? "1" : "0",
    visiblePositions().map((row) => row.mint).join(","),
    state.bookmarks.map((item) => item.url).join(","),
  ].join("|");
}

function render() {
  if (app.querySelector(".shell") && app.dataset.structure === structureKey()) {
    patchLive();
    return;
  }
  paint();
  app.dataset.structure = structureKey();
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
    const market = await fetchMarketData([
      ...tokens.map((token) => token.mint),
      state.quickMint,
      state.chartMint,
    ].filter(Boolean));
    if (requestId !== state.requestId) return;
    state.solBalance = solBalance;
    state.tokens = tokens;
    state.txs = txs;
    state.market = market;
    if (state.quickMint) state.quickMarket = market.get(state.quickMint) || state.quickMarket;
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

async function handleQuick(raw) {
  state.quickInput = raw;
  state.quickError = "";
  const parsed = parseQuickInput(raw);
  if (parsed.error) {
    state.quickError = parsed.error;
    state.tab = "quick";
    render();
    return;
  }

  if (parsed.mint) {
    state.quickMint = parsed.mint;
    state.quickUrl = parsed.url || "";
    state.chartMint = parsed.mint;
    state.tab = "quick";
    render();
    try {
      const market = await fetchMarketData([parsed.mint]);
      state.quickMarket = market.get(parsed.mint) || { mint: parsed.mint };
      state.market = new Map([...state.market, ...market]);
    } catch (error) {
      state.quickError = error?.message || "Could not load token market data.";
    }
    app.dataset.structure = "";
    render();
    return;
  }

  const url = parsed.url;
  state.quickMint = "";
  state.quickMarket = null;
  state.quickUrl = url;
  if (!state.bookmarks.some((item) => item.url === url)) {
    let title = url;
    try {
      title = new URL(url).hostname.replace(/^www\./, "");
    } catch {
      title = url;
    }
    state.bookmarks.unshift({ url, title, addedAt: Date.now() });
    saveBookmarks();
  }
  state.tab = "quick";
  render();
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
  if (action === "apply-wallet") applyWallet(document.querySelector("#wallet-input")?.value || "");
  if (action === "reset-wallet") applyWallet(DEFAULT_WALLET);
  if (action === "toggle-chart") {
    state.expandedMint = state.expandedMint === target.dataset.mint ? null : target.dataset.mint;
    render();
  }
  if (action === "open-chart") {
    state.chartMint = target.dataset.mint;
    state.tab = "charts";
    localStorage.setItem(STORAGE_KEYS.tab, state.tab);
    render();
  }
  if (action === "select-chart") {
    state.chartMint = target.dataset.mint;
    render();
  }
  if (action === "set-tab") {
    state.tab = target.dataset.tab;
    localStorage.setItem(STORAGE_KEYS.tab, state.tab);
    render();
  }
  if (action === "dismiss-banner") {
    state.bannerVisible = false;
    localStorage.setItem(STORAGE_KEYS.banner, "1");
    render();
  }
  if (action === "remove-bookmark") {
    state.bookmarks.splice(Number(target.dataset.index), 1);
    saveBookmarks();
    render();
  }
});

app.addEventListener("submit", (event) => {
  if (event.target?.matches("[data-action='quick-submit']")) {
    event.preventDefault();
    handleQuick(document.querySelector("#quick-input")?.value || "");
  }
});

app.addEventListener("change", (event) => {
  if (event.target?.dataset?.action === "toggle-dust") {
    state.showDust = event.target.checked;
    localStorage.setItem(STORAGE_KEYS.showDust, state.showDust ? "1" : "0");
    render();
  }
  if (event.target?.dataset?.action === "toggle-auto") {
    state.autoRefresh = event.target.checked;
    localStorage.setItem(STORAGE_KEYS.autoRefresh, state.autoRefresh ? "1" : "0");
    render();
  }
});

app.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && event.target?.id === "wallet-input") applyWallet(event.target.value);
});

app.addEventListener("input", (event) => {
  if (event.target?.id === "quick-input") state.quickInput = event.target.value;
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

render();
refresh();
setInterval(() => {
  if (state.autoRefresh && document.visibilityState === "visible" && !state.loading) refresh({ silent: true });
}, REFRESH_MS);
document.addEventListener("visibilitychange", () => {
  if (state.autoRefresh && document.visibilityState === "visible") refresh({ silent: true });
});
