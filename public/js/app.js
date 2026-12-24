// VORTEX website entry point: router, navigation shell, install prompt and service worker.

import { cart, isOwner, loadUser, onChange, state } from "./state.js";
import { errorCard, icon, num, toast } from "./ui.js";
import * as store from "./pages/storefront.js";
import * as commerce from "./pages/commerce.js";
import * as account from "./pages/account.js";
import { admin } from "./pages/admin.js";

const routes = [
  { re: /^\/$/, page: store.home, name: "home" },
  { re: /^\/products$/, page: store.products, name: "products" },
  { re: /^\/product\/(\d+)$/, page: store.product, name: "products" },
  { re: /^\/cart$/, page: store.cartPage, name: "cart" },
  { re: /^\/checkout$/, page: commerce.checkout, name: "cart", auth: true },
  { re: /^\/pay$/, page: commerce.pay, name: "orders", auth: true },
  { re: /^\/login$/, page: account.login, name: "account" },
  { re: /^\/register$/, page: account.register, name: "account" },
  { re: /^\/account$/, page: account.account, name: "account", auth: true },
  { re: /^\/wallet$/, page: account.wallet, name: "account", auth: true },
  { re: /^\/referrals$/, page: account.referrals, name: "account", auth: true },
  { re: /^\/orders$/, page: commerce.orders, name: "orders", auth: true },
  { re: /^\/orders\/(\d+)$/, page: commerce.orderDetail, name: "orders", auth: true },
  { re: /^\/track$/, page: commerce.track, name: "track", auth: true },
  { re: /^\/admin$/, page: admin, name: "admin", auth: true, owner: true },
];

const view = document.getElementById("app");
let renderToken = 0;
let teardown = null;
let deferredInstall = null;

function parseHash() {
  const raw = location.hash.replace(/^#/, "") || "/";
  const q = raw.indexOf("?");
  const path = q === -1 ? raw : raw.slice(0, q);
  const query = q === -1 ? {} : Object.fromEntries(new URLSearchParams(raw.slice(q + 1)));
  return { path: path.startsWith("/") ? path : `/${path}`, query };
}

function matchRoute(path) {
  for (const route of routes) {
    const m = route.re.exec(path);
    if (m) return { route, params: m.slice(1) };
  }
  return null;
}

// ---- navigation shell ----

const NAV = [
  { key: "home", href: "#/", label: "خانه", icon: "home" },
  { key: "products", href: "#/products", label: "فروشگاه", icon: "grid" },
  { key: "track", href: "#/track", label: "پیگیری", icon: "search" },
  { key: "orders", href: "#/orders", label: "سفارش‌ها", icon: "bag", auth: true },
  { key: "account", href: "#/account", label: "حساب", icon: "user" },
];

function navItems() {
  return NAV.filter((i) => !i.auth || state.user);
}

function renderNav(activeName) {
  const items = navItems();
  const desktop = document.getElementById("navDesktop");
  const tabbar = document.getElementById("tabbar");
  const extra = isOwner() ? [{ key: "admin", href: "#/admin", label: "پنل مدیریت", icon: "shield" }] : [];
  desktop.innerHTML = [...items, ...extra]
    .map(
      (i) =>
        `<a href="${i.href}" class="${i.key === activeName ? "active" : ""}" ${i.key === activeName ? 'aria-current="page"' : ""}>${icon(i.icon)}<span>${i.label}</span></a>`
    )
    .join("");
  tabbar.innerHTML = items
    .map(
      (i) =>
        `<a href="${i.href}" class="${i.key === activeName ? "active" : ""}" ${i.key === activeName ? 'aria-current="page"' : ""}>${icon(i.icon)}<span>${i.label}</span></a>`
    )
    .join("");
}

function renderCartBadge() {
  const count = cart.count();
  const badge = document.getElementById("cartBadge");
  badge.hidden = count === 0;
  badge.textContent = num(count);
  const label = count ? `سبد خرید، ${num(count)} پلن` : "سبد خرید";
  document.querySelector(".cart-link")?.setAttribute("aria-label", label);
}

// ---- router ----

async function render() {
  const token = ++renderToken;
  const { path, query } = parseHash();

  if (teardown) {
    try {
      teardown();
    } catch (_err) {
      // A failed teardown must not block navigation.
    }
    teardown = null;
  }

  if (!state.ready) await loadUser();
  if (token !== renderToken) return;

  const found = matchRoute(path);
  renderNav(found ? found.route.name : "");

  if (!found) {
    view.innerHTML = errorCard("صفحه‌ای با این آدرس پیدا نشد.", "#/");
    return;
  }

  const { route, params } = found;
  if (route.auth && !state.user) {
    const next = encodeURIComponent(location.hash || "#/");
    location.hash = `#/login?next=${next}`;
    return;
  }

  view.innerHTML = `<div class="loader" role="status">در حال بارگذاری…</div>`;
  window.scrollTo({ top: 0, behavior: "auto" });

  try {
    const result = await route.page(view, { params, query, path });
    if (token !== renderToken) {
      if (typeof result === "function") result();
      return;
    }
    if (typeof result === "function") teardown = result;
  } catch (err) {
    if (token !== renderToken) return;
    view.innerHTML = errorCard(err.message || "خطای ناشناخته‌ای رخ داد.", location.hash || "#/");
  }
}

// ---- boot ----

function setupInstallPrompt() {
  const btn = document.getElementById("installBtn");
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstall = e;
    btn.hidden = false;
  });
  btn.addEventListener("click", async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    await deferredInstall.userChoice.catch(() => null);
    deferredInstall = null;
    btn.hidden = true;
  });
  window.addEventListener("appinstalled", () => {
    btn.hidden = true;
    toast("VORTEX روی گوشی شما نصب شد.", "ok");
  });
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // The site works without offline support.
    });
  });
}

// Re-draw the header when the user or the cart changes.
onChange(() => {
  const found = matchRoute(parseHash().path);
  renderNav(found ? found.route.name : "");
  renderCartBadge();
});

window.addEventListener("hashchange", () => {
  render();
});

setupInstallPrompt();
registerServiceWorker();

loadUser().then(() => {
  renderCartBadge();
  render();
});
