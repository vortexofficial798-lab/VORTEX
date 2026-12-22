// Shared UI helpers: escaping, Persian formatting, status labels, toasts and modals.

const faNumber = new Intl.NumberFormat("fa-IR");
const faDate = new Intl.DateTimeFormat("fa-IR", { dateStyle: "medium", timeStyle: "short" });

/** Escapes text that comes from the server or from users before it is put into HTML. */
export function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const num = (n) => faNumber.format(Number(n) || 0);

export function money(amount) {
  return `${num(amount)} تومان`;
}

/** Parses an ISO date from SQLite (UTC, "YYYY-MM-DD HH:MM:SS") and formats it in Persian. */
export function fmtDate(value) {
  if (!value) return "";
  const iso = String(value).includes("T") ? value : `${String(value).replace(" ", "T")}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : faDate.format(d);
}

export const ORDER_STATUS = {
  awaiting_payment: { label: "در انتظار پرداخت", tone: "warn" },
  receipt_submitted: { label: "رسید ارسال شد", tone: "info" },
  approved: { label: "تأیید شد", tone: "ok" },
  rejected: { label: "رد شد", tone: "bad" },
  delivered: { label: "تحویل داده شد", tone: "ok" },
};

export function statusBadge(status) {
  const s = ORDER_STATUS[status] || { label: status, tone: "info" };
  return `<span class="badge-status tone-${s.tone}">${esc(s.label)}</span>`;
}

export const CATEGORY_LABEL = {
  حجمی: "اشتراک حجمی",
  نامحدود: "اشتراک نامحدود",
};

export function icon(name) {
  return `<svg class="ico" aria-hidden="true" focusable="false"><use href="#i-${name}"/></svg>`;
}

const toastRoot = () => document.getElementById("toasts");

export function toast(message, tone = "info") {
  const root = toastRoot();
  if (!root) return;
  const el = document.createElement("div");
  el.className = `toast tone-${tone}`;
  el.setAttribute("role", tone === "bad" ? "alert" : "status");
  el.textContent = message;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add("show"));
  setTimeout(() => {
    el.classList.remove("show");
    setTimeout(() => el.remove(), 300);
  }, 4200);
}

/** Opens a modal with an HTML body. Returns a close function. */
export function openModal({ title, bodyHtml, onMount }) {
  const root = document.getElementById("modalRoot");
  const previous = document.activeElement;
  root.innerHTML = `
    <div class="modal-backdrop" data-close>
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
        <div class="modal-head">
          <h2 id="modalTitle">${esc(title)}</h2>
          <button class="icon-btn" type="button" data-close aria-label="بستن">${icon("x")}</button>
        </div>
        <div class="modal-body">${bodyHtml}</div>
      </div>
    </div>`;
  const close = () => {
    root.innerHTML = "";
    document.removeEventListener("keydown", onKey);
    if (previous && previous.focus) previous.focus();
  };
  const onKey = (e) => {
    if (e.key === "Escape") close();
  };
  root.querySelectorAll("[data-close]").forEach((el) =>
    el.addEventListener("click", (e) => {
      if (e.target === el) close();
    })
  );
  document.addEventListener("keydown", onKey);
  if (onMount) onMount(root.querySelector(".modal-body"), close);
  root.querySelector(".modal-head .icon-btn")?.focus();
  return close;
}

/** Shows a consistent error card with a retry button. */
export function errorCard(message, retryHash) {
  return `
    <div class="empty-state">
      <div class="empty-icon tone-bad">${icon("x")}</div>
      <p>${esc(message)}</p>
      ${retryHash ? `<a class="btn btn-ghost" href="${esc(retryHash)}">تلاش دوباره</a>` : ""}
    </div>`;
}

export function setBusy(button, busy, busyText = "لطفاً صبر کنید…") {
  if (!button) return;
  if (busy) {
    button.dataset.label = button.innerHTML;
    button.innerHTML = esc(busyText);
    button.disabled = true;
  } else {
    if (button.dataset.label !== undefined) button.innerHTML = button.dataset.label;
    button.disabled = false;
  }
}

export function formError(form, message) {
  const el = form.querySelector("[data-form-error]");
  if (!el) return;
  el.textContent = message || "";
  el.hidden = !message;
}
