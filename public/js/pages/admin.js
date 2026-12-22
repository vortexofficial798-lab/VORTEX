// Owner dashboard: summary, orders, receipt review, status actions and live notifications.

import { get, post } from "../api.js";
import { isOwner } from "../state.js";
import {
  ORDER_STATUS,
  esc,
  errorCard,
  fmtDate,
  icon,
  money,
  num,
  openModal,
  statusBadge,
  toast,
} from "../ui.js";

const FILTERS = [
  ["all", "همه"],
  ["receipt_submitted", "رسید جدید"],
  ["awaiting_payment", "در انتظار پرداخت"],
  ["approved", "تأیید شده"],
  ["delivered", "تحویل شده"],
  ["rejected", "رد شده"],
];

const NOTIFICATION_ICON = { new_order: "bag", receipt: "upload", order_status: "check" };

function summaryHtml(counts, unread) {
  const cards = [
    ["awaiting", "در انتظار پرداخت", "warn"],
    ["receipts", "رسید برای بررسی", "info"],
    ["approved", "تأیید شده", "ok"],
    ["delivered", "تحویل شده", "ok"],
    ["rejected", "رد شده", "bad"],
    ["total", "کل سفارش‌ها", "neutral"],
  ];
  return `
    <div class="stat-grid">
      ${cards
        .map(
          ([key, label, tone]) => `
        <div class="stat tone-${tone}">
          <span class="stat-label">${esc(label)}</span>
          <strong class="stat-value">${num(counts[key] || 0)}</strong>
        </div>`
        )
        .join("")}
      <div class="stat tone-neon">
        <span class="stat-label">اعلان خوانده‌نشده</span>
        <strong class="stat-value" id="unreadValue">${num(unread || 0)}</strong>
      </div>
    </div>`;
}

function actionsFor(status) {
  const buttons = [];
  if (status === "awaiting_payment" || status === "receipt_submitted") {
    buttons.push(`<button class="btn btn-primary btn-sm" data-act="approved">تأیید پرداخت</button>`);
    buttons.push(`<button class="btn btn-danger btn-sm" data-act="rejected">رد</button>`);
  }
  if (status === "approved") {
    buttons.push(`<button class="btn btn-primary btn-sm" data-act="delivered">ثبت تحویل</button>`);
  }
  return buttons.join("");
}

function ordersTable(orders, filter) {
  const rows = orders.filter((o) => filter === "all" || o.status === filter);
  if (!rows.length) return `<div class="empty-state"><p>سفارشی در این فیلتر وجود ندارد.</p></div>`;
  return `
    <div class="table-wrap">
      <table class="table">
        <thead>
          <tr><th>کد</th><th>ایمیل مشتری</th><th>پلن</th><th>مبلغ</th><th>وضعیت</th><th>ثبت</th><th>رسید</th><th>عملیات</th></tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (o) => `
            <tr data-order="${o.id}">
              <td data-label="کد"><span class="order-code" dir="ltr">${esc(o.code)}</span></td>
              <td data-label="مشتری" dir="ltr" class="email-cell">${esc(o.email)}</td>
              <td data-label="پلن">${esc(o.product_name)}</td>
              <td data-label="مبلغ">${money(o.amount)}</td>
              <td data-label="وضعیت">${statusBadge(o.status)}</td>
              <td data-label="ثبت" class="small">${esc(fmtDate(o.created_at))}</td>
              <td data-label="رسید">
                ${o.has_receipt
                  ? `<button class="btn btn-ghost btn-sm" data-view="${o.id}" data-code="${esc(o.code)}">${icon("eye")}<span>مشاهده</span></button>`
                  : `<span class="muted small">—</span>`}
              </td>
              <td data-label="عملیات"><div class="row-actions">${actionsFor(o.status) || `<span class="muted small">—</span>`}</div></td>
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
    </div>`;
}

function notificationsHtml(list) {
  if (!list.length) return `<div class="empty-state small"><p>اعلانی وجود ندارد.</p></div>`;
  return `<ul class="notif-list">${list
    .map(
      (n) => `
      <li class="notif ${n.is_read ? "" : "unread"}">
        <span class="notif-icon">${icon(NOTIFICATION_ICON[n.type] || "bell")}</span>
        <div>
          <strong>${esc(n.title)}</strong>
          <p>${esc(n.body)}</p>
          <time class="muted small">${esc(fmtDate(n.created_at))}</time>
        </div>
      </li>`
    )
    .join("")}</ul>`;
}

function receiptModal(orderId, code) {
  let objectUrl = null;
  let closeFn = null;
  openModal({
    title: `رسید سفارش ${code}`,
    bodyHtml: `<p class="muted">در حال بارگذاری رسید…</p>`,
    onMount(body, close) {
      closeFn = close;
      fetch(`/api/admin/receipt/${orderId}`, { credentials: "same-origin" })
        .then(async (res) => {
          if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            throw new Error(data.error || "رسید بارگذاری نشد.");
          }
          const blob = await res.blob();
          objectUrl = URL.createObjectURL(blob);
          const isPdf = blob.type === "application/pdf";
          body.innerHTML = `
            ${isPdf
              ? `<iframe class="receipt-frame" src="${objectUrl}" title="رسید PDF"></iframe>`
              : `<img class="receipt-img" src="${objectUrl}" alt="رسید پرداخت سفارش ${esc(code)}">`}
            <div class="center mt-sm">
              <a class="btn btn-ghost" href="${objectUrl}" download="receipt-${esc(code)}${isPdf ? ".pdf" : ""}">دانلود فایل</a>
            </div>`;
        })
        .catch((err) => {
          body.innerHTML = `<p class="field-error">${esc(err.message)}</p>`;
        });
    },
  });
  // Release the blob when the modal closes.
  const root = document.getElementById("modalRoot");
  const observer = new MutationObserver(() => {
    if (!root.querySelector(".modal")) {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      observer.disconnect();
    }
  });
  observer.observe(root, { childList: true });
  return closeFn;
}

export async function admin(view) {
  if (!isOwner()) {
    view.innerHTML = errorCard("این صفحه فقط برای مدیر در دسترس است.", "#/account");
    return undefined;
  }

  let filter = "all";
  let orders = [];
  let notifications = [];

  view.innerHTML = `
    <header class="admin-head">
      <div>
        <h1>پنل مدیریت</h1>
        <p class="muted small" id="liveState"><span class="dot"></span> در حال اتصال به اعلان‌های زنده…</p>
      </div>
      <button class="btn btn-ghost btn-sm" type="button" id="refreshBtn">${icon("refresh")}<span>به‌روزرسانی</span></button>
    </header>

    <div id="summary"></div>
    <section class="detail-card mt-sm" id="walletAdmin">
      <h2>مدیریت کیف پول مشتری</h2>
      <p class="muted small">کد اختصاصی ۱۰ رقمی مشتری را وارد کنید.</p>
      <form id="walletLookupForm" class="form">
        <label for="walletCode">کد کیف پول</label>
        <input class="input" id="walletCode" inputmode="numeric" maxlength="10" required>
        <button class="btn btn-ghost" type="submit">جست‌وجوی مشتری</button>
      </form>
      <div id="walletCustomer" class="mt-sm"></div>
    </section>
    <div class="admin-layout">
      <section class="admin-main">
        <div class="chips" role="tablist" aria-label="فیلتر وضعیت">
          ${FILTERS.map(([v, l]) => `<button class="chip" type="button" role="tab" data-filter="${v}">${esc(l)}</button>`).join("")}
        </div>
        <div id="ordersBox"><p class="muted">در حال بارگذاری…</p></div>
      </section>
      <aside class="admin-side">
        <div class="side-head">
          <h2>اعلان‌ها</h2>
          <button class="btn btn-ghost btn-sm" type="button" id="readAll">خواندن همه</button>
        </div>
        <div id="notifBox"></div>
      </aside>
    </div>`;

  const $ = (sel) => view.querySelector(sel);


  $("#walletLookupForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = $("#walletCode").value.trim();
    const box = $("#walletCustomer");
    box.innerHTML = '<p class="muted">در حال جست‌وجو...</p>';

    try {
      const customer = await get("/api/admin/wallet/lookup?code=" + encodeURIComponent(code));

      box.innerHTML =
        '<div class="summary-rows">' +
        '<div><dt>ایمیل مشتری</dt><dd dir="ltr">' + esc(customer.email) + '</dd></div>' +
        '<div><dt>کد کیف پول</dt><dd dir="ltr">' + esc(customer.code) + '</dd></div>' +
        '<div><dt>موجودی فعلی</dt><dd>' + money(customer.balance) + ' تومان</dd></div>' +
        '</div>' +
        '<form id="walletCreditForm" class="form mt-sm">' +
        '<label for="walletAmount">مبلغ شارژ به تومان</label>' +
        '<input class="input" id="walletAmount" type="number" min="1" max="100000000" step="1" required>' +
        '<label for="walletNote">توضیحات (اختیاری)</label>' +
        '<input class="input" id="walletNote" maxlength="200" value="شارژ توسط مدیریت">' +
        '<button class="btn btn-primary" type="submit">شارژ کیف پول مشتری</button>' +
        '</form>';

      $("#walletCreditForm").addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const amount = Number($("#walletAmount").value);
        const note = $("#walletNote").value.trim();

        if (!Number.isSafeInteger(amount) || amount <= 0) {
          return toast("مبلغ معتبر وارد کنید.", "bad");
        }

        if (!confirm("مبلغ " + amount.toLocaleString("en-US") +
          " تومان به کیف پول این مشتری اضافه شود؟")) return;

        const button = ev.submitter;
        button.disabled = true;

        try {
          const result = await post(
            "/api/admin/wallet/" + encodeURIComponent(customer.code) + "/credit",
            { amount, note }
          );
          toast("کیف پول شارژ شد. موجودی جدید: " +
            Number(result.balance).toLocaleString("en-US") + " تومان", "ok");

          const refreshed = await get(
            "/api/admin/wallet/lookup?code=" + encodeURIComponent(customer.code)
          );
          box.querySelector("dd:last-child").textContent =
            Number(refreshed.balance).toLocaleString("en-US") + " تومان";
        } catch (err) {
          toast(err.message, "bad");
          button.disabled = false;
        }
      });
    } catch (err) {
      box.innerHTML = '<p class="field-error">' + esc(err.message) + '</p>';
    }
  });

  const paintFilters = () => {
    view.querySelectorAll("[data-filter]").forEach((b) => {
      const on = b.dataset.filter === filter;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", String(on));
    });
  };

  const paintOrders = () => {
    $("#ordersBox").innerHTML = ordersTable(orders, filter);
    bindRows();
  };

  const loadSummary = async () => {
    const data = await get("/api/admin/summary");
    $("#summary").innerHTML = summaryHtml(data.counts, data.unread);
  };

  const loadOrders = async () => {
    orders = await get("/api/admin/orders");
    paintOrders();
  };

  const loadNotifications = async () => {
    notifications = await get("/api/admin/notifications");
    $("#notifBox").innerHTML = notificationsHtml(notifications);
  };

  const refreshAll = async () => {
    try {
      await Promise.all([loadSummary(), loadOrders(), loadNotifications()]);
    } catch (err) {
      toast(err.message, "bad");
    }
  };

  function bindRows() {
    view.querySelectorAll("[data-view]").forEach((btn) =>
      btn.addEventListener("click", () => receiptModal(Number(btn.dataset.view), btn.dataset.code))
    );
    view.querySelectorAll("[data-act]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const row = btn.closest("tr");
        const id = Number(row.dataset.order);
        const status = btn.dataset.act;
        if (status === "rejected" && !confirm("این سفارش رد شود؟ مشتری می‌تواند رسید جدید ارسال کند.")) return;
        btn.disabled = true;
        try {
          await post(`/api/admin/orders/${id}/status`, { status });
          toast(`وضعیت به «${ORDER_STATUS[status].label}» تغییر کرد.`, "ok");
          await refreshAll();
        } catch (err) {
          toast(err.message, "bad");
          btn.disabled = false;
        }
      })
    );
  }

  view.querySelectorAll("[data-filter]").forEach((b) =>
    b.addEventListener("click", () => {
      filter = b.dataset.filter;
      paintFilters();
      paintOrders();
    })
  );
  $("#refreshBtn").addEventListener("click", refreshAll);
  $("#readAll").addEventListener("click", async () => {
    try {
      await post("/api/admin/notifications/read", {});
      await Promise.all([loadNotifications(), loadSummary()]);
    } catch (err) {
      toast(err.message, "bad");
    }
  });

  paintFilters();
  await refreshAll();

  // Live updates: the server pushes each new notification over an event stream.
  let refreshTimer = null;
  const scheduleRefresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refreshAll, 400);
  };
  const es = new EventSource("/api/events");
  es.onopen = () => {
    $("#liveState").innerHTML = `<span class="dot live"></span> اعلان‌های زنده فعال است`;
  };
  es.onerror = () => {
    $("#liveState").innerHTML = `<span class="dot off"></span> اتصال قطع شد؛ در حال اتصال مجدد…`;
  };
  es.onmessage = (event) => {
    let n;
    try {
      n = JSON.parse(event.data);
    } catch (_err) {
      return;
    }
    notifications = [n, ...notifications].slice(0, 50);
    $("#notifBox").innerHTML = notificationsHtml(notifications);
    toast(n.title, "ok");
    scheduleRefresh();
  };

  // Teardown when the user leaves the page.
  return () => {
    clearTimeout(refreshTimer);
    es.close();
  };
}
