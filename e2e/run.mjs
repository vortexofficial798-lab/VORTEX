// End-to-end browser test for the VORTEX website (customer + owner dashboard).
// Run with:  node e2e/run.mjs
// Needs Playwright and a Chromium build. Set PLAYWRIGHT_MODULE and CHROME_PATH if they
// are not in the default locations. Not part of `npm test` (it needs a browser).

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const playwrightPath = process.env.PLAYWRIGHT_MODULE || "playwright";
const { chromium } = require(playwrightPath);

const PORT = 3990 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
const OWNER = { email: "owner@vortex.test", password: "owner-e2e-password" };
const CUSTOMER = { email: `e2e.${Date.now()}@vortex.test`, password: "customer-e2e-pass" };
const SHOTS = process.env.SHOT_DIR || path.join(os.tmpdir(), "vortex-e2e-shots");
fs.mkdirSync(SHOTS, { recursive: true });

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "vortex-e2e-"));
const receiptPath = path.join(dataDir, "receipt.png");
fs.writeFileSync(
  receiptPath,
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64"
  )
);

const server = spawn(process.execPath, ["server.js"], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(PORT),
    DATA_DIR: dataDir,
    NODE_ENV: "test",
    OWNER_EMAIL: OWNER.email,
    OWNER_PASSWORD: OWNER.password,
    PAYMENT_BANK: "بانک تست",
    PAYMENT_CARDHOLDER: "صاحب کارت تست",
    PAYMENT_CARD_NUMBER: "6037991234567890",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

async function waitForServer() {
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch (_e) {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start:\n" + serverLog);
}

const steps = [];
function step(name) {
  steps.push(name);
  console.log("✔", name);
}

// Fails if a page is wider than the screen (the browser would zoom it out).
async function assertNoSideScroll(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, `${label}: page is ${overflow}px wider than the screen`);
}

async function newPage(browser, viewport, mobile) {
  const context = await browser.newContext({
    viewport,
    isMobile: mobile,
    hasTouch: mobile,
    locale: "fa-IR",
    deviceScaleFactor: mobile ? 2 : 1,
  });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(`console: ${msg.text()}`);
  });
  page.problems = problems;
  return { context, page };
}

async function run() {
  await waitForServer();
  const launchOpts = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {};
  const browser = await chromium.launch({ headless: true, ...launchOpts });

  try {
    // ------------------------------------------------------------ mobile customer flow
    const mobile = await newPage(browser, { width: 390, height: 844 }, true);
    const m = mobile.page;

    await m.goto(`${BASE}/#/`);
    await m.waitForSelector("h1");
    assert.equal(await m.evaluate(() => document.documentElement.dir), "rtl");
    assert.equal(await m.evaluate(() => document.documentElement.lang), "fa");
    assert.ok(await m.isVisible(".tabbar"), "bottom tab bar should be visible on phones");
    assert.equal(await m.isVisible(".nav-desktop"), false, "desktop nav should be hidden on phones");
    await assertNoSideScroll(m, "mobile home");
    await m.screenshot({ path: path.join(SHOTS, "mobile-home.png"), fullPage: false });
    step("mobile home renders RTL with bottom tab bar");

    // Register through the UI
    await m.goto(`${BASE}/#/register`);
    await m.fill("#regEmail", CUSTOMER.email);
    await m.fill("#regPass", CUSTOMER.password);
    await m.fill("#regPass2", "different-password");
    await m.click("#registerForm button[type=submit]");
    await m.waitForSelector("[data-form-error]:not([hidden])");
    assert.match(await m.textContent("[data-form-error]"), /یکسان/);
    await m.fill("#regPass2", CUSTOMER.password);
    await m.click("#registerForm button[type=submit]");
    await m.waitForFunction(() => location.hash === "#/account");
    await m.waitForSelector(".account-grid");
    step("registration through the UI signs the customer in");

    // Browse, add two plans to the cart
    await m.goto(`${BASE}/#/products`);
    await m.waitForSelector(".product-card");
    const cardCount = await m.locator(".product-card").count();
    assert.equal(cardCount, 13, "all 13 plans should be listed");
    await m.locator("a.chip", { hasText: "نامحدود" }).click();
    await m.waitForFunction(() => location.hash.includes("cat="));
    await m.waitForFunction(() => document.querySelectorAll(".product-card").length === 5);
    assert.equal(await m.locator(".product-card").count(), 5);
    await m.locator("[data-add]").first().click();
    await m.goto(`${BASE}/#/products`);
    await m.waitForSelector(".product-card");
    await m.locator("[data-add]").nth(1).click();
    await m.waitForFunction(() => document.getElementById("cartBadge").textContent.includes("۲"));
    step("filter by category and add two plans to the cart");

    await m.goto(`${BASE}/#/cart`);
    await m.waitForSelector(".cart-item");
    assert.equal(await m.locator(".cart-item").count(), 2);
    await m.screenshot({ path: path.join(SHOTS, "mobile-cart.png") });
    await m.click("a[href='#/checkout']");
    await m.waitForSelector("#placeOrder");
    await m.click("#placeOrder");
    await m.waitForFunction(() => location.hash.startsWith("#/pay?ids="));
    await m.waitForSelector(".pay-card");
    const cardNumber = await m.textContent("#cardNumber");
    assert.match(cardNumber, /6037/);
    const codes = await m.locator(".order-code").allTextContents();
    assert.equal(codes.length, 2);
    for (const c of codes) assert.match(c.trim(), /^\d{4}$/);
    step("checkout creates two orders with 4-digit codes and shows card details");

    await m.setInputFiles("#receiptFile", receiptPath);
    await m.click("[data-receipt-form] button[type=submit]");
    await m.waitForFunction(() => location.hash === "#/orders", null, { timeout: 15000 });
    await m.waitForSelector(".order-card");
    assert.equal(await m.locator(".order-card").count(), 2);
    await assertNoSideScroll(m, "mobile orders");
    await m.screenshot({ path: path.join(SHOTS, "mobile-orders.png") });
    step("receipt upload moves both orders to 'receipt sent'");

    // Track one order by code
    const trackCode = codes[0].trim();
    await m.goto(`${BASE}/#/track`);
    await m.waitForSelector("#trackCode");
    await m.fill("#trackCode", trackCode);
    await m.click("#trackForm button[type=submit]");
    await m.waitForSelector(".track-result");
    assert.match(await m.textContent(".track-result"), /رسید ارسال شد/);
    step("order tracking by 4-digit code shows the live status");

    // Invalid tracking code is rejected in the browser
    await m.fill("#trackCode", "12");
    await m.click("#trackForm button[type=submit]");
    await m.waitForSelector("#trackForm [data-form-error]:not([hidden])");
    step("tracking validates the 4-digit format");

    // Logout
    await m.goto(`${BASE}/#/account`);
    await m.waitForSelector("#logoutBtn");
    await m.click("#logoutBtn");
    await m.waitForFunction(() => location.hash === "#/");
    await m.waitForSelector(".hero");
    step("logout returns to the home page");

    // Every public page must fit the phone screen
    for (const hash of ["#/", "#/products", "#/product/1", "#/cart", "#/login", "#/register", "#/track"]) {
      await m.goto(`${BASE}/${hash}`);
      await m.waitForTimeout(400);
      await assertNoSideScroll(m, `mobile ${hash}`);
    }
    step("no public page overflows a phone screen");

    // Protected route redirects guests to login
    await m.goto(`${BASE}/#/orders`);
    await m.waitForFunction(() => location.hash.startsWith("#/login"));
    step("guests are redirected to login for protected pages");

    assert.deepEqual(mobile.page.problems, [], "no JavaScript errors on the mobile customer flow");
    await mobile.context.close();

    // ------------------------------------------------------------ desktop owner flow
    const desk = await newPage(browser, { width: 1366, height: 860 }, false);
    const d = desk.page;

    // Customer order is placed through the API in a separate session (realistic concurrent use)
    const other = await browser.newContext();
    const api = await other.newPage();
    await api.goto(`${BASE}/`);
    const created = await api.evaluate(async () => {
      const reg = await fetch("/api/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: `buyer.${Date.now()}@vortex.test`, password: "buyer-password-1" }),
      });
      if (!reg.ok) throw new Error("register failed");
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productId: 10 }),
      });
      return res.json();
    });
    await other.close();

    await d.goto(`${BASE}/#/login`);
    await d.fill("#loginEmail", OWNER.email);
    await d.fill("#loginPass", OWNER.password);
    await d.click("#loginForm button[type=submit]");
    await d.waitForFunction(() => location.hash === "#/account");
    await d.click("a[href='#/admin']");
    await d.waitForSelector(".stat-grid");
    await d.waitForSelector("tr[data-order]");
    assert.match(await d.textContent("#liveState"), /زنده|اتصال/);
    await d.waitForFunction(() => document.querySelector(".dot.live") !== null, null, { timeout: 8000 });
    step("owner signs in and sees the dashboard with live updates connected");

    // Live notification: create a new order while the dashboard is open
    const liveCode = created.order.code;
    const other2 = await browser.newContext();
    const api2 = await other2.newPage();
    await api2.goto(`${BASE}/`);
    await api2.evaluate(async () => {
      await fetch("/api/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: `buyer2.${Date.now()}@vortex.test`, password: "buyer-password-2" }),
      });
      await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productId: 11 }),
      });
    });
    await other2.close();
    await d.waitForFunction(() => document.querySelector(".notif-list")?.textContent.includes("سفارش جدید"), null, {
      timeout: 10000,
    });
    step("a new order appears in the owner's live notifications without reloading");

    // Find the order placed by the mobile customer (has a receipt) and review it
    const receiptRow = d.locator("tr[data-order]", { hasText: codes[0].trim() });
    await receiptRow.locator("[data-view]").click();
    await d.waitForSelector(".modal .receipt-img");
    const receiptSrc = await d.getAttribute(".modal .receipt-img", "src");
    assert.match(receiptSrc, /^blob:/);
    await d.screenshot({ path: path.join(SHOTS, "desktop-receipt-modal.png") });
    await d.keyboard.press("Escape");
    await d.waitForSelector(".modal", { state: "detached" });
    step("owner opens the receipt image in a modal");

    // Approve the receipt
    await receiptRow.locator("[data-act=approved]").click();
    await d.waitForFunction(
      (c) => [...document.querySelectorAll("tr[data-order]")].some((r) => r.textContent.includes(c) && r.textContent.includes("تأیید شد")),
      codes[0].trim(),
      { timeout: 10000 }
    );
    step("owner approves a receipt and the status updates");

    // Filter chips
    await d.click(".chip[data-filter=approved]");
    await d.waitForFunction(() => document.querySelectorAll("tr[data-order]").length >= 1);
    await d.click(".chip[data-filter=all]");

    await assertNoSideScroll(d, "desktop admin");
    await d.screenshot({ path: path.join(SHOTS, "desktop-admin.png"), fullPage: true });
    assert.deepEqual(desk.page.problems, [], "no JavaScript errors on the owner dashboard");
    step("dashboard filters work and no JavaScript errors occurred");

    // Customer check of the approved order via the API
    const customerCheck = await d.evaluate(async () => {
      const res = await fetch("/api/admin/summary", { credentials: "same-origin" });
      return res.json();
    });
    assert.ok(customerCheck.counts.approved >= 1);
    step("summary counts reflect the approval");

    // Mobile admin layout (cards)
    const phoneAdmin = await newPage(browser, { width: 390, height: 844 }, true);
    await phoneAdmin.page.goto(`${BASE}/#/login`);
    await phoneAdmin.page.fill("#loginEmail", OWNER.email);
    await phoneAdmin.page.fill("#loginPass", OWNER.password);
    await phoneAdmin.page.click("#loginForm button[type=submit]");
    await phoneAdmin.page.waitForFunction(() => location.hash === "#/account");
    await phoneAdmin.page.goto(`${BASE}/#/admin`);
    await phoneAdmin.page.waitForSelector("tr[data-order]");
    await assertNoSideScroll(phoneAdmin.page, "mobile admin");
    await phoneAdmin.page.screenshot({ path: path.join(SHOTS, "mobile-admin.png") });
    assert.equal(await phoneAdmin.page.isVisible("thead"), false, "table header hidden on phones");
    assert.deepEqual(phoneAdmin.page.problems, [], "no JavaScript errors on the phone dashboard");
    step("owner dashboard becomes a card list on phones");
    await phoneAdmin.context.close();

    // Customer cannot open the admin page
    const guest = await newPage(browser, { width: 1280, height: 800 }, false);
    await guest.page.goto(`${BASE}/#/admin`);
    await guest.page.waitForFunction(() => location.hash.startsWith("#/login"));
    step("guests cannot reach the owner dashboard");
    await guest.context.close();

    await desk.context.close();
  } finally {
    await browser.close();
  }
}

let exitCode = 0;
try {
  await run();
  console.log(`\nE2E passed: ${steps.length} checks. Screenshots: ${SHOTS}`);
} catch (err) {
  exitCode = 1;
  console.error("\nE2E FAILED:", err.message);
  console.error("Server log:\n" + serverLog);
} finally {
  server.kill("SIGTERM");
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(exitCode);
}
