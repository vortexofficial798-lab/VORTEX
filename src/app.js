"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");

const { loadConfig } = require("./config");
const { openDatabase } = require("./db");
const { SqliteSessionStore } = require("./session-store");
const { securityHeaders, rateLimit } = require("./security");
const { receiptUpload, httpError } = require("./upload");

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ADMIN_STATUS_TARGETS = ["approved", "rejected", "delivered"];
const RECEIPT_ALLOWED_STATUSES = ["awaiting_payment", "receipt_submitted", "rejected"];
const STATUS_LABELS_FA = {
  approved: "تأیید شده",
  rejected: "رد شده",
  delivered: "تحویل داده شده",
};

// Columns returned to customers. receipt_path is never exposed; only has_receipt is.
const ORDER_VIEW = `
SELECT o.id, o.code, o.amount, o.status, o.created_at, o.updated_at,
       (o.receipt_path IS NOT NULL) AS has_receipt, p.name AS product_name
FROM orders o JOIN products p ON p.id = o.product_id`;

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function parseId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function toOrder(row) {
  return { ...row, has_receipt: Boolean(row.has_receipt) };
}

function parseTrustProxy(value) {
  if (value === "true") return true;
  if (value === "false" || value === "" || value === undefined) return false;
  const n = Number(value);
  return Number.isInteger(n) ? n : value;
}

function paymentInfo(config) {
  const { bank, cardholder, cardNumber } = config.payment;
  return {
    configured: Boolean(cardNumber),
    bank,
    cardholder,
    cardNumber,
  };
}

/** Creates the owner account from OWNER_EMAIL / OWNER_PASSWORD (idempotent). */
function ensureOwner(db, config) {
  if (!config.ownerEmail || !config.ownerPassword) return;
  const existing = db.prepare("SELECT id, password_hash, role FROM users WHERE email = ?").get(config.ownerEmail);
  if (!existing) {
    const hash = bcrypt.hashSync(config.ownerPassword, config.bcryptRounds);
    db.prepare("INSERT INTO users(email, password_hash, role) VALUES(?, ?, 'owner')").run(config.ownerEmail, hash);
    return;
  }
  if (existing.role !== "owner") {
    db.prepare("UPDATE users SET role = 'owner' WHERE id = ?").run(existing.id);
  }
  if (!bcrypt.compareSync(config.ownerPassword, existing.password_hash)) {
    const hash = bcrypt.hashSync(config.ownerPassword, config.bcryptRounds);
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, existing.id);
  }
}

/** Picks an unused 4-digit order code (1000-9999). */
function allocateOrderCode(db) {
  const exists = db.prepare("SELECT 1 FROM orders WHERE code = ?");
  for (let i = 0; i < 50; i++) {
    const code = String(1000 + crypto.randomInt(9000));
    if (!exists.get(code)) return code;
  }
  const start = crypto.randomInt(9000);
  for (let i = 0; i < 9000; i++) {
    const code = String(1000 + ((start + i) % 9000));
    if (!exists.get(code)) return code;
  }
  throw httpError(503, "ظرفیت ثبت سفارش جدید موقتاً پر است. لطفاً با پشتیبانی تماس بگیرید.");
}

/**
 * Builds the Express app. `options.env` and the other options are used by tests;
 * in production the app is created from process.env only.
 */
function createApp(options = {}) {
  const config = loadConfig({ ...process.env, ...(options.env || {}) }, options);
  const DUMMY_HASH = bcrypt.hashSync("vortex-timing-filler", 10);

  fs.mkdirSync(config.uploadDir, { recursive: true });
  const db = openDatabase(config.dbFile);
  const store = new SqliteSessionStore(db);
  ensureOwner(db, config);

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", parseTrustProxy(config.trustProxy));

  const notify = (type, title, body, orderId = null) => {
    db.prepare("INSERT INTO notifications(type, title, body, order_id) VALUES(?, ?, ?, ?)").run(
      type,
      title,
      body,
      orderId
    );
  };


  function ensureWallet(userId) {
    let wallet = db.prepare("SELECT * FROM wallets WHERE user_id = ?").get(userId);
    if (wallet) return wallet;

    for (let attempt = 0; attempt < 30; attempt++) {
      const code = String(crypto.randomInt(1000000000, 10000000000));
      try {
        db.prepare("INSERT INTO wallets(user_id, code) VALUES(?, ?)").run(userId, code);
        return db.prepare("SELECT * FROM wallets WHERE user_id = ?").get(userId);
      } catch (err) {
        if (!String(err.message).includes("UNIQUE")) throw err;
      }
    }
    throw httpError(503, "ساخت کیف پول موقتاً ممکن نیست.");
  }

  const requireAuth = (req, res, next) => {
    if (!req.session.user) return res.status(401).json({ error: "ابتدا وارد حساب شوید." });
    next();
  };
  const requireOwner = (req, res, next) => {
    if (!req.session.user) return res.status(401).json({ error: "ابتدا وارد حساب شوید." });
    if (req.session.user.role !== "owner") return res.status(403).json({ error: "دسترسی مدیر لازم است." });
    next();
  };

  const authLimiter = rateLimit({
    windowMs: config.authRateLimit.windowMs,
    max: config.authRateLimit.max,
  });

  const startSession = (req, user, done) => {
    // A fresh session id on login prevents session fixation.
    req.session.regenerate((err) => {
      if (err) return done(err);
      req.session.user = user;
      req.session.save(done);
    });
  };

  // ---- global middleware ----
  app.use(securityHeaders({ isProd: config.isProd }));
  app.use(express.json({ limit: "100kb" }));
  app.use(express.urlencoded({ extended: true, limit: "100kb" }));
  app.use(
    session({
      name: "vortex.sid",
      secret: config.sessionSecret,
      resave: false,
      saveUninitialized: false,
      store,
      cookie: {
        httpOnly: true,
        sameSite: "lax",
        secure: config.isProd,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      },
    })
  );

  // ---- health ----
  app.get("/api/health", (req, res) => res.json({ ok: true }));

  // ---- auth ----
  app.post("/api/register", authLimiter, (req, res, next) => {
    const body = req.body || {};
    const email = normalizeEmail(body.email);
    const password = String(body.password || "");
    if (!EMAIL_RE.test(email) || email.length > 254 || password.length < 8 || password.length > 200) {
      return res.status(400).json({ error: "ایمیل معتبر و رمز حداقل ۸ کاراکتری وارد کنید." });
    }
    if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) {
      return res.status(409).json({ error: "این ایمیل قبلاً ثبت شده است." });
    }
    const inviteCode = String(body.inviteCode || "").trim();
    let inviter = null;

    if (inviteCode) {
      if (!/^\d{8}$/.test(inviteCode)) {
        return res.status(400).json({ error: "کد دعوت باید ۸ رقم باشد." });
      }
      inviter = db.prepare("SELECT id FROM users WHERE referral_code = ?").get(inviteCode);
      if (!inviter) {
        return res.status(400).json({ error: "کد دعوت معتبر نیست." });
      }
    }

    const hash = bcrypt.hashSync(password, config.bcryptRounds);
    const createCustomer = db.transaction(() => {
      const info = db.prepare(
        "INSERT INTO users(email, password_hash, referred_by_user_id) VALUES(?, ?, ?)"
      ).run(email, hash, inviter ? inviter.id : null);

      const userId = Number(info.lastInsertRowid);
      ensureWallet(userId);

      let referralCode;
      do {
        referralCode = String(crypto.randomInt(10000000, 100000000));
      } while (db.prepare("SELECT 1 FROM users WHERE referral_code = ?").get(referralCode));

      db.prepare("UPDATE users SET referral_code = ? WHERE id = ?").run(referralCode, userId);

      if (inviter) {
        db.prepare(
          "INSERT INTO referrals(inviter_user_id, invitee_user_id) VALUES(?, ?)"
        ).run(inviter.id, userId);
      }

      return userId;
    });

    const userId = createCustomer();
    const user = { id: userId, email, role: "customer" };
    startSession(req, user, (err) => {
      if (err) return next(err);
      res.json({ ok: true, user });
    });
  });

  // Per-account login protection: five failed attempts trigger a 15-minute lock.
  const loginFailures = new Map();
  const LOGIN_MAX_FAILURES = 5;
  const LOGIN_LOCK_MS = 15 * 60 * 1000;

  function recordLoginFailure(email) {
    const now = Date.now();

    for (const [key, value] of loginFailures) {
      if (now - value.updatedAt > LOGIN_LOCK_MS) loginFailures.delete(key);
    }

    let entry = loginFailures.get(email);
    if (!entry || now - entry.updatedAt > LOGIN_LOCK_MS) {
      entry = { failures: 0, lockedUntil: 0, updatedAt: now };
    }

    entry.failures += 1;
    entry.updatedAt = now;
    if (entry.failures >= LOGIN_MAX_FAILURES) {
      entry.lockedUntil = now + LOGIN_LOCK_MS;
    }
    loginFailures.set(email, entry);
  }

  app.post("/api/login", authLimiter, (req, res, next) => {
    const body = req.body || {};
    const email = normalizeEmail(body.email);
    const password = String(body.password || "");
    const u = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
    const now = Date.now();
    const attempts = loginFailures.get(email);

    // Always run bcrypt comparison, including for locked or unknown accounts.
    const valid = bcrypt.compareSync(password, u ? u.password_hash : DUMMY_HASH);

    if (attempts && attempts.lockedUntil > now) {
      return res.status(401).json({ error: "ایمیل یا رمز عبور اشتباه است." });
    }

    if (attempts && now - attempts.updatedAt > LOGIN_LOCK_MS) {
      loginFailures.delete(email);
    }

    if (!u || !valid) {
      recordLoginFailure(email);
      return res.status(401).json({ error: "ایمیل یا رمز عبور اشتباه است." });
    }

    loginFailures.delete(email);
    const user = { id: u.id, email: u.email, role: u.role };
    startSession(req, user, (err) => {
      if (err) return next(err);
      res.json({ ok: true, user });
    });
  });

  app.post("/api/logout", (req, res) => {
    req.session.destroy(() => {
      res.clearCookie("vortex.sid");
      res.json({ ok: true });
    });
  });

  app.get("/api/me", (req, res) => res.json({ user: req.session.user || null }));

  // ---- products ----
  app.get("/api/products", (req, res) => {
    res.json(
      db.prepare("SELECT id, name, category, description, price FROM products WHERE active = 1 ORDER BY id").all()
    );
  });

  app.get("/api/products/:id", (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "شناسه محصول نامعتبر است." });
    const product = db
      .prepare("SELECT id, name, category, description, price FROM products WHERE id = ? AND active = 1")
      .get(id);
    if (!product) return res.status(404).json({ error: "محصول پیدا نشد." });
    res.json(product);
  });

  app.get("/api/payment-info", requireAuth, (req, res) => res.json(paymentInfo(config)));


  // ---- customer wallet ----

  // ---- customer referrals ----
  app.get("/api/referrals", requireAuth, (req, res) => {
    const userId = req.session.user.id;
    let user = db.prepare("SELECT referral_code FROM users WHERE id = ?").get(userId);
    if (!user || !user.referral_code) {
      let code;
      do { code = String(crypto.randomInt(10000000, 100000000)); }
      while (db.prepare("SELECT 1 FROM users WHERE referral_code = ?").get(code));
      db.prepare("UPDATE users SET referral_code = ? WHERE id = ?").run(code, userId);
      user = { referral_code: code };
    }
    const counts = db.prepare(`
      SELECT COUNT(*) AS total,
      SUM(CASE WHEN EXISTS (
        SELECT 1 FROM orders o WHERE o.user_id = r.invitee_user_id
        AND o.status IN ('approved', 'delivered')
      ) THEN 1 ELSE 0 END) AS successful
      FROM referrals r WHERE r.inviter_user_id = ?
    `).get(userId);
    const rewards = db.prepare(`
      SELECT reward_type, amount, status, note, created_at
      FROM referral_rewards WHERE user_id = ? ORDER BY id DESC
    `).all(userId);
    res.json({
      code: user.referral_code,
      totalInvites: counts.total || 0,
      successfulInvites: counts.successful || 0,
      rewards
    });
  });

  app.get("/api/wallet", requireAuth, (req, res) => {
    const wallet = ensureWallet(req.session.user.id);
    const transactions = db.prepare(
      "SELECT id, type, amount, balance_after, note, created_at FROM wallet_transactions WHERE wallet_id = ? ORDER BY id DESC LIMIT 30"
    ).all(wallet.id);

    res.json({
      code: wallet.code,
      balance: wallet.balance,
      walletLink: req.protocol + "://" + req.get("host") + "/#/wallet?code=" + wallet.code,
      transactions
    });
  });

  app.get("/api/notifications/me", requireAuth, (req, res) => {
    res.json(db.prepare(
      "SELECT id, title, body, is_read, created_at FROM user_notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50"
    ).all(req.session.user.id));
  });

  app.post("/api/notifications/me/read", requireAuth, (req, res) => {
    db.prepare("UPDATE user_notifications SET is_read = 1 WHERE user_id = ?").run(req.session.user.id);
    res.json({ ok: true });
  });


  // ---- wallet withdrawal requests ----
  app.get("/api/wallet/withdrawals", requireAuth, (req, res) => {
    const wallet = ensureWallet(req.session.user.id);
    const rows = db.prepare(
      "SELECT id, amount, card_number, cardholder, status, admin_note, created_at FROM wallet_withdrawals WHERE wallet_id = ? ORDER BY id DESC LIMIT 50"
    ).all(wallet.id);
    const reserved = db.prepare(
      "SELECT COALESCE(SUM(amount), 0) AS total FROM wallet_withdrawals WHERE wallet_id = ? AND status = 'pending'"
    ).get(wallet.id).total;
    res.json({ withdrawals: rows, reserved });
  });

  app.post("/api/wallet/withdrawals", requireAuth, (req, res) => {
    const body = req.body || {};
    const amount = Number(body.amount);
    const card = String(body.cardNumber || "").replace(/\s+/g, "");
    const holder = String(body.cardholder || "").trim().slice(0, 100);

    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 100000000)
      return res.status(400).json({ error: "مبلغ برداشت معتبر نیست." });
    if (!/^\d{16}$/.test(card))
      return res.status(400).json({ error: "شماره کارت باید ۱۶ رقم باشد." });
    if (holder.length < 3)
      return res.status(400).json({ error: "نام صاحب کارت را کامل وارد کنید." });

    const wallet = ensureWallet(req.session.user.id);
    try {
      const create = db.transaction(() => {
        const current = db.prepare("SELECT * FROM wallets WHERE id = ?").get(wallet.id);
        const reserved = db.prepare(
          "SELECT COALESCE(SUM(amount), 0) AS total FROM wallet_withdrawals WHERE wallet_id = ? AND status = 'pending'"
        ).get(wallet.id).total;
        if (amount > current.balance - reserved) {
          throw new Error("موجودی قابل برداشت کافی نیست.");
        }
        const result = db.prepare(
          "INSERT INTO wallet_withdrawals(wallet_id, user_id, amount, card_number, cardholder) VALUES(?, ?, ?, ?, ?)"
        ).run(wallet.id, req.session.user.id, amount, card, holder);
        db.prepare(
          "INSERT INTO user_notifications(user_id, title, body) VALUES(?, ?, ?)"
        ).run(req.session.user.id, "درخواست برداشت ثبت شد", "درخواست برداشت شما در انتظار بررسی مدیریت است.");
        notify("wallet_withdrawal", "درخواست برداشت جدید", "درخواست برداشت به مبلغ " + amount + " تومان ثبت شد.");
        return Number(result.lastInsertRowid);
      });
      const id = create();
      res.status(201).json({ ok: true, id, message: "درخواست برداشت ثبت شد." });
    } catch (err) {
      res.status(400).json({ error: err.message || "ثبت درخواست ناموفق بود." });
    }
  });

  app.get("/api/admin/wallet/withdrawals", requireOwner, (req, res) => {
    const rows = db.prepare(
      "SELECT x.id, x.amount, x.card_number, x.cardholder, x.status, x.admin_note, x.created_at, u.email, w.code AS wallet_code FROM wallet_withdrawals x JOIN users u ON u.id = x.user_id JOIN wallets w ON w.id = x.wallet_id ORDER BY CASE WHEN x.status = 'pending' THEN 0 ELSE 1 END, x.id DESC LIMIT 200"
    ).all();
    res.json({ withdrawals: rows });
  });

  app.post("/api/admin/wallet/withdrawals/:id/review", requireOwner, (req, res) => {
    const id = parseId(req.params.id);
    const action = String((req.body || {}).action || "");
    const note = String((req.body || {}).note || "").trim().slice(0, 200);
    if (!id || !["approve", "reject"].includes(action))
      return res.status(400).json({ error: "درخواست یا عملیات نامعتبر است." });

    try {
      const review = db.transaction(() => {
        const item = db.prepare("SELECT * FROM wallet_withdrawals WHERE id = ?").get(id);
        if (!item) throw new Error("درخواست پیدا نشد.");
        if (item.status !== "pending") throw new Error("این درخواست قبلاً بررسی شده است.");

        if (action === "approve") {
          const wallet = db.prepare("SELECT * FROM wallets WHERE id = ?").get(item.wallet_id);
          const reserved = db.prepare(
            "SELECT COALESCE(SUM(amount), 0) AS total FROM wallet_withdrawals WHERE wallet_id = ? AND status = 'pending'"
          ).get(item.wallet_id).total;
          if (!wallet || wallet.balance < item.amount || reserved > wallet.balance)
            throw new Error("موجودی کیف پول برای تأیید کافی نیست.");

          const balance = wallet.balance - item.amount;
          db.prepare("UPDATE wallets SET balance = ? WHERE id = ?").run(balance, wallet.id);
          db.prepare(
            "INSERT INTO wallet_transactions(wallet_id, type, amount, balance_after, note, actor_user_id) VALUES(?, 'withdrawal', ?, ?, ?, ?)"
          ).run(wallet.id, item.amount, balance, "برداشت تأییدشده شماره " + id, req.session.user.id);
          db.prepare(
            "UPDATE wallet_withdrawals SET status = 'approved', admin_note = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
          ).run(note, id);
          db.prepare(
            "INSERT INTO user_notifications(user_id, title, body) VALUES(?, ?, ?)"
          ).run(item.user_id, "برداشت تأیید شد", "درخواست برداشت " + item.amount.toLocaleString("en-US") + " تومان تأیید شد.");
          return { status: "approved", balance };
        }

        db.prepare(
          "UPDATE wallet_withdrawals SET status = 'rejected', admin_note = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
        ).run(note, id);
        db.prepare(
          "INSERT INTO user_notifications(user_id, title, body) VALUES(?, ?, ?)"
        ).run(item.user_id, "درخواست برداشت رد شد", "درخواست برداشت شما رد شد. مبلغ رزروشده دوباره قابل استفاده است." + (note ? " توضیح: " + note : ""));
        return { status: "rejected" };
      });
      res.json({ ok: true, ...review });
    } catch (err) {
      res.status(400).json({ error: err.message || "بررسی درخواست ناموفق بود." });
    }
  });

  // ---- owner wallet tools ----
  app.get("/api/admin/wallet/lookup", requireOwner, (req, res) => {
    const code = String(req.query.code || "").trim();
    if (!/^\d{10}$/.test(code)) {
      return res.status(400).json({ error: "کد کیف پول باید ۱۰ رقم باشد." });
    }

    const wallet = db.prepare(
      "SELECT w.code, w.balance, u.id AS user_id, u.email FROM wallets w JOIN users u ON u.id = w.user_id WHERE w.code = ?"
    ).get(code);

    if (!wallet) return res.status(404).json({ error: "کیف پولی با این کد پیدا نشد." });
    res.json(wallet);
  });

  app.post("/api/admin/wallet/:code/credit", requireOwner, (req, res) => {
    const code = String(req.params.code || "").trim();
    const amount = Number((req.body || {}).amount);
    const note = String((req.body || {}).note || "شارژ توسط مدیریت").trim().slice(0, 200);

    if (!/^\d{10}$/.test(code)) {
      return res.status(400).json({ error: "کد کیف پول نامعتبر است." });
    }
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 100000000) {
      return res.status(400).json({ error: "مبلغ شارژ باید عددی مثبت و حداکثر ۱۰۰ میلیون تومان باشد." });
    }

    const wallet = db.prepare("SELECT * FROM wallets WHERE code = ?").get(code);
    if (!wallet) return res.status(404).json({ error: "کیف پول پیدا نشد." });

    const credit = db.transaction(() => {
      const balance = wallet.balance + amount;
      db.prepare("UPDATE wallets SET balance = ? WHERE id = ?").run(balance, wallet.id);
      db.prepare(
        "INSERT INTO wallet_transactions(wallet_id, type, amount, balance_after, note, actor_user_id) VALUES(?, 'credit', ?, ?, ?, ?)"
      ).run(wallet.id, amount, balance, note || "شارژ توسط مدیریت", req.session.user.id);

      db.prepare(
        "INSERT INTO user_notifications(user_id, title, body) VALUES(?, ?, ?)"
      ).run(wallet.user_id, "کیف پول شارژ شد", "مبلغ " + amount.toLocaleString("en-US") + " تومان به کیف پول شما اضافه شد.");

      return balance;
    });

    const balance = credit();
    notify("wallet_credit", "شارژ کیف پول مشتری", "کیف پول با کد " + code + " به مبلغ " + amount + " تومان شارژ شد.");
    res.json({ ok: true, code, amount, balance });
  });

  // ---- customer orders ----
  app.post("/api/orders", requireAuth, (req, res) => {
    const productId = parseId((req.body || {}).productId);
    if (!productId) return res.status(400).json({ error: "شناسه محصول نامعتبر است." });
    const product = db.prepare("SELECT * FROM products WHERE id = ? AND active = 1").get(productId);
    if (!product) return res.status(404).json({ error: "محصول پیدا نشد." });

    const create = db.transaction(() => {
      const code = allocateOrderCode(db);
      const info = db
        .prepare("INSERT INTO orders(code, user_id, product_id, amount) VALUES(?, ?, ?, ?)")
        .run(code, req.session.user.id, product.id, product.price);
      notify("new_order", "سفارش جدید", `سفارش ${code} برای ${product.name} ثبت شد.`, Number(info.lastInsertRowid));
      return { id: Number(info.lastInsertRowid), code };
    });
    const created = create();
    res.json({
      ok: true,
      order: { id: created.id, code: created.code, amount: product.price, product_name: product.name },
      payment: paymentInfo(config),
    });
  });

  app.get("/api/my-orders", requireAuth, (req, res) => {
    const rows = db.prepare(`${ORDER_VIEW} WHERE o.user_id = ? ORDER BY o.id DESC`).all(req.session.user.id);
    res.json(rows.map(toOrder));
  });

  app.get("/api/orders/:id", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "شناسه سفارش نامعتبر است." });
    const row = db.prepare(`${ORDER_VIEW} WHERE o.id = ? AND o.user_id = ?`).get(id, req.session.user.id);
    if (!row) return res.status(404).json({ error: "سفارش پیدا نشد." });
    res.json(toOrder(row));
  });

  app.get("/api/track/:code", requireAuth, (req, res) => {
    const code = String(req.params.code || "");
    if (!/^\d{4}$/.test(code)) return res.status(400).json({ error: "کد پیگیری باید ۴ رقمی باشد." });
    const row = db.prepare(`${ORDER_VIEW} WHERE o.code = ? AND o.user_id = ?`).get(code, req.session.user.id);
    if (!row) return res.status(404).json({ error: "سفارشی با این کد پیدا نشد." });
    res.json(toOrder(row));
  });

  // Checks run before the file body is read, so rejected requests never write to disk.
  const loadOwnOrderForReceipt = (req, res, next) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "شناسه سفارش نامعتبر است." });
    const order = db.prepare("SELECT id, status FROM orders WHERE id = ? AND user_id = ?").get(id, req.session.user.id);
    if (!order) return res.status(404).json({ error: "سفارش پیدا نشد." });
    if (!RECEIPT_ALLOWED_STATUSES.includes(order.status)) {
      return res.status(409).json({ error: "برای این سفارش دیگر نمی‌توان رسید ارسال کرد." });
    }
    req.order = order;
    next();
  };

  app.post(
    "/api/orders/:id/receipt",
    requireAuth,
    loadOwnOrderForReceipt,
    receiptUpload({ uploadDir: config.uploadDir, maxBytes: config.maxReceiptBytes }),
    (req, res) => {
      const order = db
        .prepare("SELECT code FROM orders WHERE id = ? AND user_id = ?")
        .get(req.order.id, req.session.user.id);
      db.prepare(
        "UPDATE orders SET receipt_path = ?, status = 'receipt_submitted', updated_at = CURRENT_TIMESTAMP WHERE id = ?"
      ).run(req.file.filename, req.order.id);
      notify("receipt", "رسید پرداخت دریافت شد", `رسید سفارش ${order.code} ارسال شد.`, req.order.id);
      res.json({ ok: true, message: "رسید ارسال شد." });
    }
  );

  // ---- owner administration ----
  app.get("/api/admin/summary", requireOwner, (req, res) => {
    const counts = db
      .prepare(
        `SELECT
         COALESCE(SUM(CASE WHEN status = 'awaiting_payment' THEN 1 ELSE 0 END), 0) AS awaiting,
         COALESCE(SUM(CASE WHEN status = 'receipt_submitted' THEN 1 ELSE 0 END), 0) AS receipts,
         COALESCE(SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END), 0) AS approved,
         COALESCE(SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END), 0) AS rejected,
         COALESCE(SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END), 0) AS delivered,
         COUNT(*) AS total
         FROM orders`
      )
      .get();
    const unread = db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE is_read = 0").get().n;
    res.json({ counts, unread });
  });

  app.get("/api/admin/notifications", requireOwner, (req, res) => {
    res.json(db.prepare("SELECT * FROM notifications ORDER BY id DESC LIMIT 50").all());
  });

  app.post("/api/admin/notifications/read", requireOwner, (req, res) => {
    db.prepare("UPDATE notifications SET is_read = 1 WHERE is_read = 0").run();
    res.json({ ok: true });
  });

  app.get("/api/admin/orders", requireOwner, (req, res) => {
    const rows = db
      .prepare(
        `SELECT o.id, o.code, o.amount, o.status, o.created_at, o.updated_at,
                (o.receipt_path IS NOT NULL) AS has_receipt, u.email, p.name AS product_name
         FROM orders o
         JOIN users u ON u.id = o.user_id
         JOIN products p ON p.id = o.product_id
         ORDER BY o.id DESC LIMIT 200`
      )
      .all();
    res.json(rows.map(toOrder));
  });

  app.get("/api/admin/receipt/:id", requireOwner, (req, res) => {
    const id = parseId(req.params.id);
    const o = id ? db.prepare("SELECT receipt_path FROM orders WHERE id = ?").get(id) : null;
    if (!o || !o.receipt_path) return res.status(404).json({ error: "رسیدی ثبت نشده است." });
    const name = path.basename(o.receipt_path);
    const candidates = [path.join(config.uploadDir, name), path.join(config.legacyUploadDir, name)];
    const file = candidates.find((f) => fs.existsSync(f));
    if (!file) return res.status(404).json({ error: "فایل رسید پیدا نشد." });
    res.sendFile(file, {
      headers: {
        "Content-Disposition": "inline",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox"
      }
    });
  });


  function processReferralRewards(buyerUserId) {
    const process = db.transaction(() => {
      const referral = db.prepare(
        "SELECT inviter_user_id FROM referrals WHERE invitee_user_id = ?"
      ).get(buyerUserId);

      if (!referral) return;

      const inviterId = referral.inviter_user_id;

      const successfulCount = db.prepare(`
        SELECT COUNT(*) AS n
        FROM referrals r
        WHERE r.inviter_user_id = ?
          AND EXISTS (
            SELECT 1 FROM orders o
            WHERE o.user_id = r.invitee_user_id
              AND o.status IN ('approved', 'delivered')
          )
      `).get(inviterId).n;

      if (successfulCount >= 3) {
        const inserted = db.prepare(`
          INSERT OR IGNORE INTO referral_rewards
          (user_id, reward_key, reward_type, amount, status, note)
          VALUES (?, 'direct-3-wallet', 'wallet_credit', 150000, 'credited',
                  'پاداش سه خرید موفق دعوت‌شدگان')
        `).run(inviterId);

        if (inserted.changes === 1) {
          const wallet = db.prepare(
            "SELECT id, balance FROM wallets WHERE user_id = ?"
          ).get(inviterId);

          if (!wallet) throw new Error("کیف پول دعوت‌کننده پیدا نشد.");

          const newBalance = wallet.balance + 150000;
          db.prepare("UPDATE wallets SET balance = ? WHERE id = ?")
            .run(newBalance, wallet.id);

          db.prepare(`
            INSERT INTO wallet_transactions
            (wallet_id, type, amount, balance_after, note)
            VALUES (?, 'credit', 150000, ?, 'پاداش دعوت سه مشتری با خرید موفق')
          `).run(wallet.id, newBalance);

          db.prepare(`
            INSERT INTO user_notifications (user_id, title, body)
            VALUES (?, 'پاداش دعوت', '۱۵۰ هزار تومان به کیف پول شما اضافه شد.')
          `).run(inviterId);

          db.prepare(`
            INSERT OR IGNORE INTO referral_rewards
            (user_id, reward_key, reward_type, amount, status, note)
            VALUES (?, 'direct-3-config-10gb', 'config', 10, 'pending',
                    'جایزه ۱۰ گیگ؛ در انتظار تحویل')
          `).run(inviterId);
        }
      }

      const tierTwo = db.prepare(`
        SELECT r.invitee_user_id AS child_id
        FROM referrals r
        WHERE r.inviter_user_id = ?
          AND (
            SELECT COUNT(*)
            FROM referrals rr
            WHERE rr.inviter_user_id = r.invitee_user_id
              AND EXISTS (
                SELECT 1 FROM orders o
                WHERE o.user_id = rr.invitee_user_id
                  AND o.status IN ('approved', 'delivered')
              )
          ) >= 3
        LIMIT 1
      `).get(inviterId);

      if (tierTwo) {
        const inserted = db.prepare(`
          INSERT OR IGNORE INTO referral_rewards
          (user_id, reward_key, reward_type, amount, status, note)
          VALUES (?, 'tier2-20gb', 'config', 20, 'pending',
                  'جایزه سطح دوم ۲۰ گیگ؛ در انتظار تحویل')
        `).run(inviterId);

        if (inserted.changes === 1) {
          db.prepare(`
            INSERT INTO user_notifications (user_id, title, body)
            VALUES (?, 'پاداش دعوت سطح دوم', 'جایزه ۲۰ گیگ شما ثبت شد و در انتظار تحویل است.')
          `).run(inviterId);
        }
      }
    });

    process();
  }

  app.post("/api/admin/orders/:id/status", requireOwner, (req, res) => {
    const id = parseId(req.params.id);
    const status = String((req.body || {}).status || "");
    const allowed = {
      awaiting_payment: ["approved", "rejected"],
      receipt_submitted: ["approved", "rejected"],
      approved: ["delivered"],
    };

    if (!ADMIN_STATUS_TARGETS.includes(status)) {
      return res.status(400).json({ error: "وضعیت نامعتبر است." });
    }

    const order = id
      ? db.prepare("SELECT id, code, status FROM orders WHERE id = ?").get(id)
      : null;

    if (!order) return res.status(404).json({ error: "سفارش پیدا نشد." });

    if (!allowed[order.status] || !allowed[order.status].includes(status)) {
      return res.status(409).json({ error: "تغییر وضعیت سفارش مجاز نیست یا سفارش قبلاً تغییر کرده است." });
    }

    const result = db.prepare(
      "UPDATE orders SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = ?"
    ).run(status, order.id, order.status);

    if (result.changes !== 1) {
      return res.status(409).json({ error: "وضعیت سفارش هم‌زمان تغییر کرده است. صفحه را تازه‌سازی کنید." });
    }

    if (status === "approved") {
      const buyer = db.prepare("SELECT user_id FROM orders WHERE id = ?").get(order.id);
      if (buyer) processReferralRewards(buyer.user_id);
    }

    notify(
      "order_status",
      "وضعیت سفارش تغییر کرد",
      `وضعیت سفارش ${order.code} به «${STATUS_LABELS_FA[status]}» تغییر کرد.`,
      order.id
    );

    res.json({ ok: true });
  });

  // Live notifications for the owner. Starts from the current newest id,
  // so old notifications are not replayed on every connection.
  app.get("/api/events", requireOwner, (req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    let last = db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM notifications").get().id;
    res.write(": connected\n\n");
    const pushNew = () => {
      const rows = db.prepare("SELECT * FROM notifications WHERE id > ? ORDER BY id").all(last);
      for (const n of rows) {
        last = n.id;
        res.write(`data: ${JSON.stringify(n)}\n\n`);
      }
    };
    const pollTimer = setInterval(pushNew, 2000);
    const heartbeat = setInterval(() => res.write(": ping\n\n"), 25000);
    req.on("close", () => {
      clearInterval(pollTimer);
      clearInterval(heartbeat);
    });
  });

  // ---- website ----
  app.use(
    express.static(config.publicDir, {
      index: "index.html",
      setHeaders(res, filePath) {
        if (/(sw\.js|index\.html|manifest\.webmanifest)$/.test(filePath)) {
          res.setHeader("Cache-Control", "no-cache");
        }
      },
    })
  );

  // Unknown API paths get a JSON 404 instead of the website.
  app.use("/api", (req, res) => res.status(404).json({ error: "مسیر پیدا نشد." }));

  // Single-page app fallback for page URLs (no file extension).
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    if (path.extname(req.path)) return next();
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(config.publicDir, "index.html"));
  });

  // ---- errors ----
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    let status = err.status || err.statusCode || 500;
    let message = err.expose || status < 500 ? err.message : "خطای داخلی سرور رخ داد.";
    if (err.type === "entity.parse.failed") {
      status = 400;
      message = "درخواست نامعتبر است.";
    } else if (err.type === "entity.too.large") {
      status = 413;
      message = "حجم درخواست بیش از حد مجاز است.";
    }
    if (status >= 500) console.error(err);
    res.status(status).json({ error: message });
  });

  return {
    app,
    config,
    db,
    close() {
      store.close();
      db.close();
    },
  };
}

module.exports = { createApp, normalizeEmail, parseId };
