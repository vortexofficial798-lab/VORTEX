"use strict";

const path = require("path");

const ROOT = path.resolve(__dirname, "..");

/**
 * Reads all configuration from environment variables.
 * Secrets never live in the repository. `overrides` is used by tests.
 */
function loadConfig(env = process.env, overrides = {}) {
  const isProd = overrides.isProd !== undefined ? Boolean(overrides.isProd) : env.NODE_ENV === "production";
  const sessionSecret = String(overrides.sessionSecret || env.SESSION_SECRET || env.SECRET || "").trim();

  if (isProd && sessionSecret.length < 32) {
    throw new Error(
      "در محیط production باید SESSION_SECRET با حداقل ۳۲ کاراکتر تنظیم شود (در .env.example راهنمایی هست)."
    );
  }

  const dataDir = path.resolve(overrides.dataDir || env.DATA_DIR || path.join(ROOT, "data"));

  const base = {
    isProd,
    port: Number(env.PORT) || 3000,
    dataDir,
    dbFile: path.join(dataDir, "vortex.db"),
    uploadDir: path.join(dataDir, "uploads"),
    // Receipts uploaded by the original version were stored next to the code.
    // They are still readable from there, so old orders keep their receipts.
    legacyUploadDir: path.join(ROOT, "uploads"),
    publicDir: path.join(ROOT, "public"),
    sessionSecret: sessionSecret || "dev-only-insecure-secret-change-me",
    trustProxy: env.TRUST_PROXY !== undefined ? env.TRUST_PROXY : isProd ? "1" : "false",
    ownerEmail: String(env.OWNER_EMAIL || "").trim().toLowerCase(),
    ownerPassword: String(env.OWNER_PASSWORD || ""),
    payment: {
      bank: env.PAYMENT_BANK || "",
      cardholder: env.PAYMENT_CARDHOLDER || "",
      cardNumber: env.PAYMENT_CARD_NUMBER || "",
    },
    // Brute-force protection for login/register: attempts per window per IP.
    authRateLimit: { windowMs: 15 * 60 * 1000, max: 20 },
    maxReceiptBytes: 5 * 1024 * 1024,
    bcryptRounds: isProd ? 12 : 10,
  };

  // Overrides win over environment values; derived paths follow an overridden dataDir.
  return { ...base, ...overrides, dataDir };
}

module.exports = { loadConfig, ROOT };
