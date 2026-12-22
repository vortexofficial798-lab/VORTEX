// Checkout, card-to-card payment with receipt upload, my orders, order detail and tracking.

import { ApiError, get, post } from "../api.js";
import { cart } from "../state.js";
import {
  CATEGORY_LABEL,
  esc,
  errorCard,
  fmtDate,
  icon,
  money,
  num,
  setBusy,
  statusBadge,
  toast,
} from "../ui.js";

const RECEIPT_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
const RECEIPT_MAX_BYTES = 5 * 1024 * 1024;
const OPEN_FOR_RECEIPT = ["awaiting_payment", "receipt_submitted", "rejected"];

function paymentCard(payment) {
  if (!payment || !payment.configured) {
    return `
      <div class="notice tone-warn">
        <strong>اطلاعات کارت هنوز تنظیم نشده است.</strong>
        <p>لطفاً با پشتیبانی VORTEX تماس بگیرید تا شماره کارت برای پرداخت اعلام شود.</p>
      </div>`;
  }
  return `
    <div class="pay-card">
      <div class="pay-card-head">${icon("card")}<span>کارت به کارت</span></div>
      <dl class="pay-rows">
        <div><dt>بانک</dt><dd>${esc(payment.bank || "—")}</dd></div>
        <div><dt>به نام</dt><dd>${esc(payment.cardholder || "—")}</dd></div>
        <div class="card-number-row">
          <dt>شماره کارت</dt>
          <dd>
            <span class="card-number" dir="ltr" id="cardNumber">${esc(payment.cardNumber)}</span>
            <button class="btn btn-ghost btn-sm" type="button" id="copyCard">${icon("copy")}<span>کپی</span></button>
          </dd>
        </div>
      </dl>
      <p class="muted small">مبلغ دقیق هر سفارش را واریز کنید، سپس رسید پرداخت را آپلود کنید.</p>
    </div>`;
}

function bindCopy(root) {
  const btn = root.querySelector("#copyCard");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const number = root.querySelector("#cardNumber").textContent.replace(/\D/g, "");
    try {
      await navigator.clipboard.writeText(number);
      toast("شماره کارت کپی شد.", "ok");
    } catch (_err) {
      toast("کپی انجام نشد. شماره کارت را دستی انتخاب کنید.", "warn");
    }
  });
}

function receiptForm(orderIds, idPrefix = "receipt") {
  return `
    <form class="receipt-form" novalidate data-receipt-form>
      <h2>ارسال رسید پرداخت</h2>
      <p class="muted small">تصویر (JPG، PNG، WEBP) یا فایل PDF رسید، حداکثر ۵ مگابایت.
        ${orderIds.length > 1 ? "این رسید برای همه سفارش‌های این پرداخت ثبت می‌شود." : ""}</p>
      <label class="file-drop" for="${idPrefix}File">
        <span class="file-drop-icon">${icon("upload")}</span>
        <span data-file-label>فایل رسید را انتخاب کنید</span>
        <input id="${idPrefix}File" name="receipt" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" required>
      </label>
      <p class="field-error" data-form-error hidden></p>
      <p class="muted small" data-progress hidden></p>
      <button class="btn btn-primary btn-block" type="submit">ارسال رسید</button>
    </form>`;
}

function bindReceiptForm(root, orderIds, onDone) {
  const form = root.querySelector("[data-receipt-form]");
  if (!form) return;
  const input = form.querySelector("input[type=file]");
  const label = form.querySelector("[data-file-label]");
  const err = form.querySelector("[data-form-error]");
  const progress = form.querySelector("[data-progress]");

  input.addEventListener("change", () => {
    const f = input.files[0];
    label.textContent = f ? f.name : "فایل رسید را انتخاب کنید";
    err.hidden = true;
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const file = input.files[0];
    if (!file) return showErr("لطفاً فایل رسید را انتخاب کنید.");
    if (!RECEIPT_TYPES.includes(file.type)) return showErr("فقط فایل JPG، PNG، WEBP یا PDF مجاز است.");
    if (file.size > RECEIPT_MAX_BYTES) return showErr("حجم فایل بیش از ۵ مگابایت است.");

    const submit = form.querySelector("button[type=submit]");
    setBusy(submit, true, "در حال ارسال…");
    progress.hidden = false;
    try {
      for (let i = 0; i < orderIds.length; i++) {
        progress.textContent = `ارسال رسید ${num(i + 1)} از ${num(orderIds.length)}…`;
        const data = new FormData();
        data.append("receipt", file, file.name);
        await post(`/api/orders/${orderIds[i]}/receipt`, undefined, { form: data });
      }
      toast("رسید با موفقیت ارسال شد.", "ok");
      onDone();
    } catch (error) {
      showErr(error.message);
    } finally {
      setBusy(submit, false);
      progress.hidden = true;
    }
  });

  function showErr(message) {
    err.textContent = message;
    err.hidden = false;
  }
}

// ---- checkout ----

export async function checkout(view) {
  const ids = cart.ids();
  if (!ids.length) {
    view.innerHTML = `
      <div class="empty-state"><p>سبد خرید شما خالی است.</p>
      <a class="btn btn-primary" href="#/products">انتخاب پلن</a></div>`;
    return;
  }

  let list;
  try {
    list = await get("/api/products");
  } catch (err) {
    view.innerHTML = errorCard(err.message, "#/checkout");
    return;
  }
  const items = ids.map((id) => list.find((p) => p.id === id)).filter(Boolean);
  if (items.length !== ids.length) cart.replace(items.map((p) => p.id));
  const total = items.reduce((s, p) => s + p.price, 0);

  view.innerHTML = `
    <header class="page-head"><h1>ثبت سفارش</h1><p>برای هر پلن یک سفارش با کد ۴ رقمی ثبت می‌شود.</p></header>
    <div class="cart-layout">
      <ul class="cart-list">
        ${items
          .map(
            (p) => `
          <li class="cart-item">
            <div><h3>${esc(p.name)}</h3><p class="muted small">${esc(CATEGORY_LABEL[p.category] || p.category)}</p></div>
            <strong>${money(p.price)}</strong>
          </li>`
          )
          .join("")}
      </ul>
      <aside class="summary-card">
        <h2>جمع پرداخت</h2>
        <dl class="summary-rows"><div class="total"><dt>مبلغ کل</dt><dd>${money(total)}</dd></div></dl>
        <button class="btn btn-primary btn-block btn-lg" type="button" id="placeOrder">ثبت سفارش و نمایش اطلاعات پرداخت</button>
        <p class="muted small mt-sm">با ثبت سفارش، هیچ مبلغی پرداخت نمی‌شود؛ پرداخت را در مرحله بعد انجام می‌دهید.</p>
      </aside>
    </div>`;

  view.querySelector("#placeOrder").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    setBusy(btn, true, "در حال ثبت سفارش…");
    const created = [];
    try {
      for (const p of items) {
        const res = await post("/api/orders", { productId: p.id });
        created.push(res.order.id);
        cart.remove(p.id);
      }
      location.hash = `#/pay?ids=${created.join(",")}`;
    } catch (error) {
      setBusy(btn, false);
      toast(error.message, "bad");
      if (created.length) location.hash = `#/pay?ids=${created.join(",")}`;
    }
  });
}

// ---- payment and receipt ----

export async function pay(view, { query }) {
  const ids = String(query.ids || "")
    .split(",")
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
  if (!ids.length) {
    view.innerHTML = errorCard("سفارشی برای پرداخت انتخاب نشده است.", "#/orders");
    return;
  }

  let orders;
  let payment;
  try {
    [orders, payment] = await Promise.all([
      Promise.all(
        ids.map((id) =>
          get(`/api/orders/${id}`).catch((err) => ({ __error: err.status === 404 ? "سفارش پیدا نشد." : err.message, id }))
        )
      ),
      get("/api/payment-info"),
    ]);
  } catch (err) {
    view.innerHTML = errorCard(err.message, `#/pay?ids=${ids.join(",")}`);
    return;
  }

  const good = orders.filter((o) => !o.__error);
  const payable = good.filter((o) => OPEN_FOR_RECEIPT.includes(o.status));
  const total = good.reduce((s, o) => s + o.amount, 0);

  view.innerHTML = `
    <header class="page-head"><h1>پرداخت سفارش</h1><p>مبلغ کل را به کارت زیر واریز کنید و رسید را ارسال کنید.</p></header>
    <div class="cart-layout">
      <div>
        <ul class="order-list">
          ${orders
            .map((o) =>
              o.__error
                ? `<li class="order-card"><p class="muted">سفارش ${num(o.id)}: ${esc(o.__error)}</p></li>`
                : `<li class="order-card order-row">
                    <div class="order-main">
                      <span class="order-code" dir="ltr">${esc(o.code)}</span>
                      <div><h3>${esc(o.product_name)}</h3><p class="muted small">${money(o.amount)}</p></div>
                    </div>
                    ${statusBadge(o.status)}
                  </li>`
            )
            .join("")}
        </ul>
        <p class="total-line">جمع: <strong>${money(total)}</strong></p>
      </div>
      <aside class="side-stack">
        ${paymentCard(payment)}
        ${payable.length ? receiptForm(payable.map((o) => o.id)) : `<div class="notice tone-info">رسیدی برای ارسال لازم نیست.</div>`}
      </aside>
    </div>`;

  bindCopy(view);
  bindReceiptForm(view, payable.map((o) => o.id), () => {
    location.hash = "#/orders";
  });
}

// ---- my orders ----

export async function orders(view) {
  let list;
  try {
    list = await get("/api/my-orders");
  } catch (err) {
    view.innerHTML = errorCard(err.message, "#/orders");
    return;
  }
  view.innerHTML = `
    <header class="page-head"><h1>سفارش‌های من</h1><p>وضعیت سفارش‌های خود را ببینید.</p></header>
    ${
      list.length
        ? `<ul class="order-list">${list
            .map(
              (o) => `
          <li class="order-card">
            <a class="order-link" href="#/orders/${o.id}">
              <div class="order-main">
                <span class="order-code" dir="ltr">${esc(o.code)}</span>
                <div><h3>${esc(o.product_name)}</h3><p class="muted small">${money(o.amount)} · ${esc(fmtDate(o.created_at))}</p></div>
              </div>
              ${statusBadge(o.status)}
            </a>
          </li>`
            )
            .join("")}</ul>`
        : `<div class="empty-state"><div class="empty-icon">${icon("bag")}</div><p>هنوز سفارشی ثبت نکرده‌اید.</p>
           <a class="btn btn-primary" href="#/products">مشاهده فروشگاه</a></div>`
    }`;
}

const TIMELINE = ["awaiting_payment", "receipt_submitted", "approved", "delivered"];
const TIMELINE_LABEL = {
  awaiting_payment: "ثبت سفارش",
  receipt_submitted: "ارسال رسید",
  approved: "تأیید پرداخت",
  delivered: "تحویل سرویس",
};

function timeline(status) {
  if (status === "rejected") {
    return `<div class="notice tone-bad"><strong>این سفارش رد شد.</strong><p>اگر پرداخت انجام شده، رسید صحیح را دوباره آپلود کنید.</p></div>`;
  }
  const current = TIMELINE.indexOf(status);
  return `<ol class="timeline">${TIMELINE.map((s, i) => {
    const done = current >= i;
    return `<li class="${done ? "done" : ""} ${current === i ? "current" : ""}"><span></span>${esc(TIMELINE_LABEL[s])}</li>`;
  }).join("")}</ol>`;
}

export async function orderDetail(view, { params }) {
  const id = Number(params[0]);
  let order;
  let payment = null;
  try {
    order = await get(`/api/orders/${id}`);
  } catch (err) {
    view.innerHTML = err.status === 404
      ? errorCard("سفارش پیدا نشد.", "#/orders")
      : errorCard(err.message, `#/orders/${id}`);
    return;
  }
  const canPay = OPEN_FOR_RECEIPT.includes(order.status);
  if (canPay) {
    try {
      payment = await get("/api/payment-info");
    } catch (_err) {
      payment = null;
    }
  }

  view.innerHTML = `
    <nav class="crumbs" aria-label="مسیر"><a href="#/orders">سفارش‌ها</a> / <span dir="ltr">${esc(order.code)}</span></nav>
    <div class="cart-layout">
      <article class="detail-card">
        <div class="order-head">
          <span class="order-code big" dir="ltr">${esc(order.code)}</span>
          ${statusBadge(order.status)}
        </div>
        <h1>${esc(order.product_name)}</h1>
        <dl class="summary-rows">
          <div><dt>مبلغ</dt><dd>${money(order.amount)}</dd></div>
          <div><dt>ثبت سفارش</dt><dd>${esc(fmtDate(order.created_at))}</dd></div>
          <div><dt>آخرین تغییر</dt><dd>${esc(fmtDate(order.updated_at))}</dd></div>
        </dl>
        ${timeline(order.status)}
      </article>
      <aside class="side-stack">
        ${canPay ? paymentCard(payment) : ""}
        ${canPay ? receiptForm([order.id], "receipt" + order.id) : ""}
        ${!canPay && order.status !== "rejected" ? `<div class="notice tone-info">برای این سفارش نیازی به ارسال رسید نیست.</div>` : ""}
      </aside>
    </div>`;

  bindCopy(view);
  bindReceiptForm(view, [order.id], () => {
    orderDetail(view, { params });
  });
}

// ---- tracking ----

export async function track(view) {
  view.innerHTML = `
    <header class="page-head"><h1>پیگیری سفارش</h1><p>کد ۴ رقمی سفارش خود را وارد کنید.</p></header>
    <form class="track-form" novalidate id="trackForm">
      <label for="trackCode">کد پیگیری</label>
      <div class="track-row">
        <input id="trackCode" name="code" inputmode="numeric" autocomplete="off" maxlength="4" placeholder="مثلاً ۴۲۱۷" dir="ltr" class="input code-input" required>
        <button class="btn btn-primary" type="submit">پیگیری</button>
      </div>
      <p class="field-error" data-form-error hidden></p>
    </form>
    <div id="trackResult"></div>`;

  const form = view.querySelector("#trackForm");
  const input = view.querySelector("#trackCode");
  const result = view.querySelector("#trackResult");
  const err = view.querySelector("[data-form-error]");
  const digitsFromPersian = (s) =>
    s.replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = digitsFromPersian(input.value.trim());
    if (!/^\d{4}$/.test(code)) {
      err.textContent = "کد پیگیری باید ۴ رقم باشد.";
      err.hidden = false;
      return;
    }
    err.hidden = true;
    result.innerHTML = `<p class="muted">در حال جستجو…</p>`;
    try {
      const o = await get(`/api/track/${code}`);
      result.innerHTML = `
        <article class="detail-card track-result">
          <div class="order-head">
            <span class="order-code big" dir="ltr">${esc(o.code)}</span>
            ${statusBadge(o.status)}
          </div>
          <h2>${esc(o.product_name)}</h2>
          ${timeline(o.status)}
          <a class="btn btn-ghost" href="#/orders/${o.id}">جزئیات سفارش</a>
        </article>`;
    } catch (error) {
      result.innerHTML = errorCard(error.message);
      if (error instanceof ApiError && error.status === 401) location.hash = "#/login?next=%23%2Ftrack";
    }
  });
}
