// Public storefront pages: home, product list, product detail and cart.

import { get } from "../api.js";
import { cart } from "../state.js";
import { CATEGORY_LABEL, esc, errorCard, icon, money, num, toast } from "../ui.js";

const CATEGORIES = ["حجمی", "نامحدود"];

function productCard(p) {
  const inCart = cart.has(p.id);
  return `
    <article class="product-card">
      <div class="product-top">
        <span class="tag">${esc(CATEGORY_LABEL[p.category] || p.category)}</span>
      </div>
      <h3 class="product-name"><a href="#/product/${p.id}">${esc(p.name)}</a></h3>
      <p class="product-desc">${esc(p.description)}</p>
      <div class="product-foot">
        <div class="price">${money(p.price)}</div>
        <div class="product-actions">
          <a class="btn btn-ghost btn-sm" href="#/product/${p.id}">جزئیات</a>
          <button class="btn btn-primary btn-sm" type="button" data-add="${p.id}" ${inCart ? "disabled" : ""}>
            ${inCart ? "در سبد است" : "افزودن به سبد"}
          </button>
        </div>
      </div>
    </article>`;
}

function bindAdd(root) {
  root.querySelectorAll("[data-add]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const id = Number(btn.dataset.add);
      cart.add(id);
      btn.disabled = true;
      btn.textContent = "در سبد است";
      toast("به سبد خرید اضافه شد.", "ok");
    })
  );
}

export async function home(view) {
  let products;
  try {
    products = await get("/api/products");
  } catch (err) {
    view.innerHTML = errorCard(err.message, "#/");
    return;
  }

  const groups = CATEGORIES.map((cat) => {
    const items = products.filter((p) => p.category === cat);
    const min = items.length ? Math.min(...items.map((p) => p.price)) : 0;
    return { cat, count: items.length, min };
  }).filter((g) => g.count > 0);

  view.innerHTML = `
    <section class="hero">
      <div class="hero-glow" aria-hidden="true"></div>
      <p class="eyebrow">VORTEX · سرویس‌های دیجیتال</p>
      <h1>اشتراک امن و سریع، <span class="neon">بدون پیچیدگی</span></h1>
      <p class="lead">اشتراک VPN حجمی یا نامحدود را انتخاب کنید، با کارت به کارت پرداخت کنید، رسید را ارسال کنید و سفارش خود را با کد ۴ رقمی پیگیری کنید.</p>
      <div class="hero-actions">
        <a class="btn btn-primary btn-lg" href="#/products">مشاهده فروشگاه</a>
        <a class="btn btn-ghost btn-lg" href="#/track">پیگیری سفارش</a>
      </div>
    </section>

    <section class="section">
      <h2 class="section-title">دسته‌بندی سرویس‌ها</h2>
      <div class="grid grid-2">
        ${groups
          .map(
            (g) => `
          <a class="category-card" href="#/products?cat=${encodeURIComponent(g.cat)}">
            <div class="category-icon">${icon(g.cat === "حجمی" ? "data" : "infinity")}</div>
            <div>
              <h3>${esc(CATEGORY_LABEL[g.cat])}</h3>
              <p>${num(g.count)} پلن · از ${money(g.min)}</p>
            </div>
            <span class="chev" aria-hidden="true">${icon("arrow")}</span>
          </a>`
          )
          .join("")}
      </div>
    </section>

    <section class="section">
      <h2 class="section-title">نمونه پلن‌ها</h2>
      <div class="grid grid-3">
        ${products.slice(0, 3).map(productCard).join("")}
      </div>
      <div class="center mt"><a class="btn btn-ghost" href="#/products">همه پلن‌ها</a></div>
    </section>

    <section class="section steps">
      <h2 class="section-title">مراحل خرید</h2>
      <ol class="steps-list">
        <li><span>۱</span><div><h3>انتخاب پلن</h3><p>پلن مورد نظر را به سبد خرید اضافه کنید.</p></div></li>
        <li><span>۲</span><div><h3>پرداخت کارت به کارت</h3><p>مبلغ دقیق را به شماره کارت نمایش داده شده واریز کنید.</p></div></li>
        <li><span>۳</span><div><h3>ارسال رسید</h3><p>تصویر یا فایل PDF رسید پرداخت را در همان صفحه آپلود کنید.</p></div></li>
        <li><span>۴</span><div><h3>پیگیری با کد ۴ رقمی</h3><p>وضعیت سفارش را با کد ۴ رقمی سفارش دنبال کنید.</p></div></li>
      </ol>
    </section>`;
  bindAdd(view);
}

export async function products(view, { query }) {
  const active = CATEGORIES.includes(query.cat) ? query.cat : "";
  let list;
  try {
    list = await get("/api/products");
  } catch (err) {
    view.innerHTML = errorCard(err.message, "#/products");
    return;
  }
  const shown = active ? list.filter((p) => p.category === active) : list;

  view.innerHTML = `
    <header class="page-head">
      <h1>فروشگاه</h1>
      <p>پلن مورد نظر خود را انتخاب کنید.</p>
    </header>
    <div class="chips" role="tablist" aria-label="فیلتر دسته‌بندی">
      <a class="chip ${!active ? "active" : ""}" href="#/products" role="tab" aria-selected="${!active}">همه</a>
      ${CATEGORIES.map(
        (c) =>
          `<a class="chip ${active === c ? "active" : ""}" href="#/products?cat=${encodeURIComponent(c)}" role="tab" aria-selected="${active === c}">${esc(CATEGORY_LABEL[c])}</a>`
      ).join("")}
    </div>
    ${
      shown.length
        ? `<div class="grid grid-3">${shown.map(productCard).join("")}</div>`
        : `<div class="empty-state"><p>در این دسته پلنی وجود ندارد.</p></div>`
    }`;
  bindAdd(view);
}

export async function product(view, { params }) {
  const id = Number(params[0]);
  let p;
  try {
    p = await get(`/api/products/${id}`);
  } catch (err) {
    view.innerHTML = err.status === 404
      ? errorCard("این پلن پیدا نشد یا دیگر در دسترس نیست.", "#/products")
      : errorCard(err.message, `#/product/${id}`);
    return;
  }
  const inCart = cart.has(p.id);
  view.innerHTML = `
    <nav class="crumbs" aria-label="مسیر"><a href="#/products">فروشگاه</a> / <span>${esc(p.name)}</span></nav>
    <article class="detail-card">
      <span class="tag">${esc(CATEGORY_LABEL[p.category] || p.category)}</span>
      <h1>${esc(p.name)}</h1>
      <p class="lead">${esc(p.description)}</p>
      <div class="detail-price">
        <span>قیمت</span>
        <strong class="price-big">${money(p.price)}</strong>
      </div>
      <div class="detail-actions">
        <button class="btn btn-primary btn-lg" type="button" id="addBtn" ${inCart ? "disabled" : ""}>
          ${inCart ? "در سبد خرید است" : "افزودن به سبد خرید"}
        </button>
        <a class="btn btn-ghost btn-lg" href="#/cart">مشاهده سبد</a>
      </div>
      <p class="muted small">پس از ثبت سفارش، اطلاعات کارت برای پرداخت نمایش داده می‌شود و باید رسید را آپلود کنید.</p>
    </article>`;
  view.querySelector("#addBtn")?.addEventListener("click", (e) => {
    cart.add(p.id);
    e.currentTarget.disabled = true;
    e.currentTarget.textContent = "در سبد خرید است";
    toast("به سبد خرید اضافه شد.", "ok");
  });
}

export async function cartPage(view) {
  const ids = cart.ids();
  if (!ids.length) {
    view.innerHTML = `
      <header class="page-head"><h1>سبد خرید</h1></header>
      <div class="empty-state">
        <div class="empty-icon">${icon("cart")}</div>
        <p>سبد خرید شما خالی است.</p>
        <a class="btn btn-primary" href="#/products">انتخاب پلن</a>
      </div>`;
    return;
  }

  let list;
  try {
    list = await get("/api/products");
  } catch (err) {
    view.innerHTML = errorCard(err.message, "#/cart");
    return;
  }
  const items = ids.map((id) => list.find((p) => p.id === id)).filter(Boolean);
  if (items.length !== ids.length) cart.replace(items.map((p) => p.id));
  const total = items.reduce((sum, p) => sum + p.price, 0);

  view.innerHTML = `
    <header class="page-head"><h1>سبد خرید</h1><p>هر پلن یک سفارش جداگانه با کد پیگیری خود دارد.</p></header>
    <div class="cart-layout">
      <ul class="cart-list">
        ${items
          .map(
            (p) => `
          <li class="cart-item">
            <div>
              <h3><a href="#/product/${p.id}">${esc(p.name)}</a></h3>
              <p class="muted small">${esc(CATEGORY_LABEL[p.category] || p.category)}</p>
            </div>
            <div class="cart-item-end">
              <strong>${money(p.price)}</strong>
              <button class="icon-btn danger" type="button" data-remove="${p.id}" aria-label="حذف ${esc(p.name)}">${icon("x")}</button>
            </div>
          </li>`
          )
          .join("")}
      </ul>
      <aside class="summary-card">
        <h2>خلاصه سفارش</h2>
        <dl class="summary-rows">
          <div><dt>تعداد پلن</dt><dd>${num(items.length)}</dd></div>
          <div class="total"><dt>جمع کل</dt><dd>${money(total)}</dd></div>
        </dl>
        <a class="btn btn-primary btn-block" href="#/checkout">ادامه و ثبت سفارش</a>
      </aside>
    </div>`;

  view.querySelectorAll("[data-remove]").forEach((btn) =>
    btn.addEventListener("click", () => {
      cart.remove(Number(btn.dataset.remove));
      cartPage(view);
    })
  );
}
