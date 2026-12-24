"use strict";

const fs = require("fs");
const crypto = require("crypto");
const path = require("path");
const Database = require("better-sqlite3");

// Existing schema is kept exactly as it was (no destructive changes).
// The sessions table is added so that logins survive restarts.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL,
 password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'customer',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS products (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, category TEXT NOT NULL,
 description TEXT DEFAULT '', price INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS orders (
 id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL,
 user_id INTEGER NOT NULL, product_id INTEGER NOT NULL, amount INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'awaiting_payment',
 receipt_path TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(user_id) REFERENCES users(id), FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE TABLE IF NOT EXISTS notifications (
 id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, title TEXT NOT NULL,
 body TEXT NOT NULL, order_id INTEGER, is_read INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS wallets (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL UNIQUE,
 code TEXT NOT NULL UNIQUE,
 balance INTEGER NOT NULL DEFAULT 0 CHECK(balance >= 0),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS wallet_transactions (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 wallet_id INTEGER NOT NULL,
 type TEXT NOT NULL,
 amount INTEGER NOT NULL,
 balance_after INTEGER NOT NULL,
 note TEXT NOT NULL DEFAULT '',
 actor_user_id INTEGER,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(wallet_id) REFERENCES wallets(id),
 FOREIGN KEY(actor_user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS user_notifications (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL,
 title TEXT NOT NULL,
 body TEXT NOT NULL,
 is_read INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS wallet_withdrawals (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 wallet_id INTEGER NOT NULL,
 user_id INTEGER NOT NULL,
 amount INTEGER NOT NULL CHECK(amount > 0),
 card_number TEXT NOT NULL,
 cardholder TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending',
 admin_note TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(wallet_id) REFERENCES wallets(id),
 FOREIGN KEY(user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_wallet_withdrawals_status
 ON wallet_withdrawals(status);
CREATE TABLE IF NOT EXISTS sessions (
 sid TEXT PRIMARY KEY, sess TEXT NOT NULL, expire INTEGER NOT NULL
);
`;

const SEED_PRODUCTS = [
  ["VPN حجمی 10 گیگابایت", "حجمی", "اعتبار حجمی 10GB", 60000],
  ["VPN حجمی 20 گیگابایت", "حجمی", "اعتبار حجمی 20GB", 115000],
  ["VPN حجمی 30 گیگابایت", "حجمی", "اعتبار حجمی 30GB", 140000],
  ["VPN حجمی 40 گیگابایت", "حجمی", "اعتبار حجمی 40GB", 180000],
  ["VPN حجمی 50 گیگابایت", "حجمی", "اعتبار حجمی 50GB", 200000],
  ["VPN حجمی 60 گیگابایت", "حجمی", "اعتبار حجمی 60GB", 205000],
  ["VPN حجمی 70 گیگابایت", "حجمی", "اعتبار حجمی 70GB", 215000],
  ["VPN حجمی 80 گیگابایت", "حجمی", "اعتبار حجمی 80GB", 230000],
  ["VPN نامحدود 1 ماهه - 1 دستگاه", "نامحدود", "اشتراک یک ماهه، یک دستگاه", 300000],
  ["VPN نامحدود 1 ماهه - 2 دستگاه", "نامحدود", "اشتراک یک ماهه، دو دستگاه", 500000],
  ["VPN نامحدود 1 ماهه - 3 دستگاه", "نامحدود", "اشتراک یک ماهه، سه دستگاه", 670000],
  ["VPN نامحدود 3 ماهه - 1 دستگاه", "نامحدود", "اشتراک سه ماهه، یک دستگاه", 800000],
  ["VPN نامحدود 3 ماهه - 2 دستگاه", "نامحدود", "اشتراک سه ماهه، دو دستگاه", 1050000],
];

/**
 * Opens (and creates if needed) the SQLite database.
 * Creates the data folder first, which the original code did not do.
 */
function openDatabase(dbFile) {
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new Database(dbFile);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  migrateReferrals(db);
  seedProducts(db);
  return db;
}


function migrateReferrals(db) {
  const columns = db.prepare("PRAGMA table_info(users)").all().map(c => c.name);

  if (!columns.includes("referral_code")) {
    db.exec("ALTER TABLE users ADD COLUMN referral_code TEXT");
  }
  if (!columns.includes("referred_by_user_id")) {
    db.exec("ALTER TABLE users ADD COLUMN referred_by_user_id INTEGER");
  }

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_referral_code
      ON users(referral_code) WHERE referral_code IS NOT NULL;

    CREATE TABLE IF NOT EXISTS referrals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      inviter_user_id INTEGER NOT NULL,
      invitee_user_id INTEGER NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(inviter_user_id) REFERENCES users(id),
      FOREIGN KEY(invitee_user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS referral_rewards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      reward_key TEXT NOT NULL UNIQUE,
      reward_type TEXT NOT NULL,
      amount INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id)
    );
  `);

  const users = db.prepare(
    "SELECT id FROM users WHERE referral_code IS NULL OR referral_code = ''"
  ).all();

  const exists = db.prepare(
    "SELECT 1 FROM users WHERE referral_code = ?"
  );
  const update = db.prepare(
    "UPDATE users SET referral_code = ? WHERE id = ?"
  );

  const assign = db.transaction(() => {
    for (const user of users) {
      let code;
      do {
        code = String(crypto.randomInt(10000000, 100000000));
      } while (exists.get(code));
      update.run(code, user.id);
    }
  });
  assign();
}

function seedProducts(db) {
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM products").get();
  if (n > 0) return;
  const insert = db.prepare(
    "INSERT INTO products(name, category, description, price) VALUES(?, ?, ?, ?)"
  );
  db.transaction(() => SEED_PRODUCTS.forEach((p) => insert.run(...p)))();
}

module.exports = { openDatabase, SEED_PRODUCTS };
