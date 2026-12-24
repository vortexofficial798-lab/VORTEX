// Login, registration and the account overview.

import { get, post } from "../api.js";
import { setUser, state } from "../state.js";
import { esc, formError, icon, money, setBusy, toast } from "../ui.js";

function safeNext(next) {
  // Only allow in-app hash routes, never external URLs.
  if (typeof next === "string" && next.startsWith("#/")) return next;
  return "#/account";
}

export async function login(view, { query }) {
  const next = safeNext(query.next ? decodeURIComponent(query.next) : "");
  view.innerHTML = `
    <div class="auth-card">
      <h1>ورود به حساب</h1>
      <p class="muted">برای ثبت سفارش و پیگیری، وارد حساب خود شوید.</p>
      <form novalidate id="loginForm" class="form">
        <label for="loginEmail">ایمیل</label>
        <input id="loginEmail" class="input" type="email" name="email" autocomplete="email" dir="ltr" required>
        <label for="loginPass">رمز عبور</label>
        <input id="loginPass" class="input" type="password" name="password" autocomplete="current-password" dir="ltr" required>
        <p class="field-error" data-form-error hidden></p>
        <button class="btn btn-primary btn-block btn-lg" type="submit">ورود</button>
      </form>
      <p class="center mt-sm">حساب ندارید؟ <a href="#/register?next=${encodeURIComponent(next)}">ثبت‌نام</a></p>
    </div>`;

  const form = view.querySelector("#loginForm");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = form.email.value.trim();
    const password = form.password.value;
    if (!email || !password) return formError(form, "ایمیل و رمز عبور را وارد کنید.");
    formError(form, "");
    const btn = form.querySelector("button[type=submit]");
    setBusy(btn, true, "در حال ورود…");
    try {
      const res = await post("/api/login", { email, password });
      setUser(res.user);
      toast("خوش آمدید.", "ok");
      location.hash = next;
    } catch (err) {
      formError(form, err.message);
    } finally {
      setBusy(btn, false);
    }
  });
}

export async function register(view, { query }) {
  const next = safeNext(query.next ? decodeURIComponent(query.next) : "");
  view.innerHTML = `
    <div class="auth-card">
      <h1>ثبت‌نام</h1>
      <p class="muted">با ایمیل و رمز عبور حساب بسازید.</p>
      <form novalidate id="registerForm" class="form">
        <label for="regEmail">ایمیل</label>
        <input id="regEmail" class="input" type="email" name="email" autocomplete="email" dir="ltr" required>
        <label for="inviteCode">کد دعوت (اختیاری)</label>
        <input id="inviteCode" class="input" type="text" name="inviteCode" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" dir="ltr" placeholder="کد ۸ رقمی دوستتان">
        <p class="hint">اگر کد دعوت دارید، وارد کنید.</p>
        <label for="regPass">رمز عبور</label>
        <input id="regPass" class="input" type="password" name="password" autocomplete="new-password" dir="ltr" minlength="8" required>
        <p class="hint">حداقل ۸ کاراکتر.</p>
        <label for="regPass2">تکرار رمز عبور</label>
        <input id="regPass2" class="input" type="password" name="password2" autocomplete="new-password" dir="ltr" minlength="8" required>
        <p class="field-error" data-form-error hidden></p>
        <button class="btn btn-primary btn-block btn-lg" type="submit">ساخت حساب</button>
      </form>
      <p class="center mt-sm">حساب دارید؟ <a href="#/login?next=${encodeURIComponent(next)}">ورود</a></p>
    </div>`;

  const form = view.querySelector("#registerForm");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = form.email.value.trim();
    const password = form.password.value;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return formError(form, "ایمیل معتبر وارد کنید.");
    if (password.length < 8) return formError(form, "رمز عبور باید حداقل ۸ کاراکتر باشد.");
    if (password !== form.password2.value) return formError(form, "رمز عبور و تکرار آن یکسان نیستند.");
    formError(form, "");
    const btn = form.querySelector("button[type=submit]");
    setBusy(btn, true, "در حال ساخت حساب…");
    try {
      const inviteCode = (form.inviteCode.value || "").trim();
      if (inviteCode && !/^\d{8}$/.test(inviteCode)) {
        formError(form, "کد دعوت باید ۸ رقم باشد.");
        return;
      }
      const res = await post("/api/register", { email, password, inviteCode });
      setUser(res.user);
      toast("حساب شما ساخته شد.", "ok");
      location.hash = next;
    } catch (err) {
      formError(form, err.message);
    } finally {
      setBusy(btn, false);
    }
  });
}

export async function account(view) {
  const user = state.user;
  if (!user) {
    location.hash = "#/login?next=%23%2Faccount";
    return;
  }
  const roleLabel = user.role === "owner" ? "مدیر" : "مشتری";
  view.innerHTML = `
    <header class="page-head"><h1>حساب کاربری</h1></header>
    <div class="account-grid">
      <section class="detail-card">
        <div class="avatar">${esc((user.email || "?").charAt(0).toUpperCase())}</div>
        <dl class="summary-rows">
          <div><dt>ایمیل</dt><dd dir="ltr">${esc(user.email)}</dd></div>
          <div><dt>نقش</dt><dd>${esc(roleLabel)}</dd></div>
        </dl>
      </section>
      <nav class="menu-list" aria-label="حساب کاربری">
        <a href="#/wallet">${icon("wallet")}<span>کیف پول من</span>${icon("arrow")}</a>
        <a href="#/referrals">${icon("users")}<span>دعوت دوستان و پاداش‌ها</span>${icon("arrow")}</a>
        <a href="#/orders">${icon("bag")}<span>سفارش‌های من</span>${icon("arrow")}</a>
        <a href="#/track">${icon("search")}<span>پیگیری سفارش با کد</span>${icon("arrow")}</a>
        <a href="#/cart">${icon("cart")}<span>سبد خرید</span>${icon("arrow")}</a>
        ${user.role === "owner" ? `<a href="#/admin">${icon("shield")}<span>پنل مدیریت</span>${icon("arrow")}</a>` : ""}
        <button class="menu-logout" type="button" id="logoutBtn">${icon("logout")}<span>خروج از حساب</span></button>
      </nav>
    </div>`;

  view.querySelector("#logoutBtn").addEventListener("click", async () => {
    try {
      await post("/api/logout", {});
    } finally {
      setUser(null);
      toast("از حساب خارج شدید.", "info");
      location.hash = "#/";
    }
  });
}



export async function wallet(view) {
  view.innerHTML = '<div class="loader">در حال بارگذاری کیف پول...</div>';
  try {
    const data = await get("/api/wallet");
    let rows = "";
    (data.transactions || []).forEach(function(t) {
      rows += "<tr><td>" + esc(t.type === "credit" ? "واریز" : "برداشت") +
        "</td><td>" + money(t.amount) +
        "</td><td>" + money(t.balance_after) +
        "</td><td>" + esc(t.note || "-") +
        "</td><td>" + esc(t.created_at) + "</td></tr>";
    });

    view.innerHTML =
      '<header class="page-head"><h1>کیف پول من</h1></header>' +
      '<section class="detail-card">' +
      '<p class="muted">موجودی قابل استفاده</p>' +
      '<h2 class="stat-value">' + money(data.balance) + ' تومان</h2>' +
      '<div class="summary-rows">' +
      '<div><dt>کد اختصاصی کیف پول</dt><dd dir="ltr">' + esc(data.code) + '</dd></div>' +
      '<div><dt>لینک اختصاصی</dt><dd dir="ltr" style="overflow-wrap:anywhere">' + esc(data.walletLink) + '</dd></div>' +
      '</div><div class="row-actions mt-sm">' +
      '<button class="btn btn-primary" id="copyWalletCode">کپی کد کیف پول</button>' +
      '<button class="btn btn-ghost" id="copyWalletLink">کپی لینک کیف پول</button>' +
      '</div><p class="hint">برای درخواست شارژ، کد یا لینک اختصاصی خود را برای مدیریت ارسال کنید.</p></section>' +
      '<section class="detail-card mt-sm"><h2>تاریخچه تراکنش‌ها</h2>' +
      (rows ? '<div class="table-wrap"><table class="table"><thead><tr><th>نوع</th><th>مبلغ</th><th>موجودی پس از تراکنش</th><th>توضیحات</th><th>تاریخ</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '<p class="muted">هنوز تراکنشی ثبت نشده است.</p>') +
      '</section><p class="center mt-sm"><a href="#/account">بازگشت به حساب کاربری</a></p>';

    document.getElementById("copyWalletCode").onclick = async function() {
      try {
        await navigator.clipboard.writeText(data.code);
        toast("کد کیف پول کپی شد.", "ok");
      } catch (_) {
        toast("کد کیف پول: " + data.code, "info");
      }
    };

    document.getElementById("copyWalletLink").onclick = async function() {
      try {
        await navigator.clipboard.writeText(data.walletLink);
        toast("لینک کیف پول کپی شد.", "ok");
      } catch (_) {
        toast("لینک کیف پول: " + data.walletLink, "info");
      }
    };
  } catch (err) {
    view.innerHTML = '<div class="empty-state"><p>' + esc(err.message) + '</p><a href="#/account">بازگشت</a></div>';
  }
}


export async function referrals(view) {
  view.innerHTML = `
    <header class="page-head"><h1>دعوت دوستان</h1></header>
    <section class="detail-card"><p>در حال دریافت اطلاعات دعوت‌ها...</p></section>`;
  try {
    const data = await get("/api/referrals");
    const rewards = (data.rewards || []).map(r => `
      <div class="summary-row">
        <span>${esc(r.note || (r.reward_type === "config" ? "جایزه حجم" : "پاداش کیف پول"))}</span>
        <strong>${r.reward_type === "wallet_credit" ? money(r.amount) : esc(String(r.amount) + " گیگ")} — ${r.status === "credited" ? "واریز شده" : r.status === "pending" ? "در انتظار تحویل" : esc(r.status)}</strong>
      </div>
    `).join("");

    view.innerHTML = `
      <header class="page-head"><h1>دعوت دوستان</h1></header>
      <section class="detail-card">
        <h2>کد دعوت شما</h2>
        <p class="muted">این کد را برای دوستانتان بفرستید تا هنگام ثبت‌نام وارد کنند.</p>
        <div class="summary-rows">
          <div><dt>کد اختصاصی</dt><dd dir="ltr"><strong>${esc(data.code || "هنوز ساخته نشده")}</strong></dd></div>
          <div><dt>کل دعوت‌ها</dt><dd>${Number(data.totalInvites || 0)}</dd></div>
          <div><dt>دعوت‌های دارای خرید موفق</dt><dd>${Number(data.successfulInvites || 0)}</dd></div>
        </div>
        <button class="btn btn-primary" type="button" id="copyReferralCode" ${data.code ? "" : "disabled"}>کپی کد دعوت</button>
      </section>
      <section class="detail-card">
        <h2>پاداش‌های شما</h2>
        ${rewards || '<p class="muted">هنوز پاداشی ثبت نشده است.</p>'}
      </section>
      <p class="muted">پاداش‌های حجمی تا زمان تحویل، با وضعیت «در انتظار تحویل» نمایش داده می‌شوند.</p>
    `;

    const copy = view.querySelector("#copyReferralCode");
    if (copy && data.code) {
      copy.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(String(data.code));
          toast("کد دعوت کپی شد.", "ok");
        } catch {
          toast("کپی خودکار انجام نشد؛ کد را دستی کپی کنید.", "error");
        }
      });
    }
  } catch (err) {
    view.innerHTML = `<section class="detail-card"><p class="field-error">${esc(err.message || "خطا در دریافت اطلاعات دعوت‌ها")}</p></section>`;
  }
}
