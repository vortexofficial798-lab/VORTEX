"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer, Client, registerCustomer, OWNER, PNG_1X1 } = require("./support");

let server;
let base;
const png = () => Buffer.from(PNG_1X1);

before(async () => {
  server = await startServer();
  base = server.base;
});

after(async () => {
  await server.cleanup();
});

describe("website and security", () => {
  it("serves the Persian RTL website", async () => {
    const c = new Client(base);
    const res = await c.get("/");
    assert.equal(res.status, 200);
    assert.match(res.data, /<html[^>]*lang="fa"/);
    assert.match(res.data, /dir="rtl"/);
    assert.match(res.data, /manifest\.webmanifest/);
  });

  it("serves an installable PWA manifest and a service worker", async () => {
    const c = new Client(base);
    const raw = await c.get("/manifest.webmanifest");
    assert.equal(raw.status, 200);
    assert.match(raw.headers.get("content-type"), /manifest\+json|json/);
    const manifest = JSON.parse(raw.data);
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.start_url, "/");
    assert.equal(manifest.lang, "fa");
    const sizes = manifest.icons.map((i) => i.sizes);
    assert.ok(sizes.includes("192x192") && sizes.includes("512x512"));
    for (const icon of manifest.icons) {
      const res = await c.get(icon.src);
      assert.equal(res.status, 200, icon.src);
      assert.match(res.headers.get("content-type"), /image\/png/);
    }
    const sw = await c.get("/sw.js");
    assert.equal(sw.status, 200);
    assert.match(sw.headers.get("content-type"), /javascript/);
    assert.match(sw.data, /\/api\//, "service worker must skip API calls");
  });

  it("sends security headers and hides the framework header", async () => {
    const c = new Client(base);
    const res = await c.get("/api/health");
    assert.equal(res.headers.get("x-powered-by"), null);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.match(res.headers.get("content-security-policy"), /script-src 'self'/);
    assert.doesNotMatch(res.headers.get("content-security-policy"), /unsafe-inline/);
  });

  it("serves the website for deep links", async () => {
    const c = new Client(base);
    const res = await c.get("/admin");
    assert.equal(res.status, 200);
    assert.match(res.data, /<html/);
  });

  it("returns JSON 404 for unknown API paths", async () => {
    const c = new Client(base);
    const res = await c.get("/api/does-not-exist");
    assert.equal(res.status, 404);
    assert.equal(typeof res.data.error, "string");
  });
});

describe("products", () => {
  it("lists the 13 seeded active products with numeric prices", async () => {
    const c = new Client(base);
    const res = await c.get("/api/products");
    assert.equal(res.status, 200);
    assert.equal(res.data.length, 13);
    assert.equal(res.data.filter((p) => p.category === "حجمی").length, 8);
    assert.equal(res.data.filter((p) => p.category === "نامحدود").length, 5);
    for (const p of res.data) assert.ok(Number.isInteger(p.price) && p.price > 0);
  });

  it("returns one product and validates the id", async () => {
    const c = new Client(base);
    const ok = await c.get("/api/products/1");
    assert.equal(ok.status, 200);
    assert.equal(ok.data.id, 1);
    assert.equal((await c.get("/api/products/abc")).status, 400);
    assert.equal((await c.get("/api/products/99999")).status, 404);
  });
});

describe("registration and login", () => {
  it("rejects invalid registration input", async () => {
    const c = new Client(base);
    assert.equal((await c.post("/api/register", { email: "bad", password: "12345678" })).status, 400);
    assert.equal((await c.post("/api/register", { email: "ok@mail.test", password: "short" })).status, 400);
  });

  it("registers a customer, starts a session and reports it via /api/me", async () => {
    const c = new Client(base);
    const email = "new.customer@mail.test";
    const res = await c.post("/api/register", { email, password: "customer-password-1" });
    assert.equal(res.status, 200);
    assert.equal(res.data.user.email, email);
    assert.equal(res.data.user.role, "customer");
    assert.ok(c.cookie, "session cookie should be set");
    const me = await c.get("/api/me");
    assert.equal(me.data.user.email, email);
  });

  it("rejects a duplicate email", async () => {
    const c = new Client(base);
    const res = await c.post("/api/register", { email: "new.customer@mail.test", password: "customer-password-1" });
    assert.equal(res.status, 409);
  });

  it("logs in with the right password and rejects the wrong one with the same message", async () => {
    const c = new Client(base);
    const user = await registerCustomer(c);
    const fresh = new Client(base);
    const bad = await fresh.login(user.email, "wrong-password-xyz");
    assert.equal(bad.status, 401);
    const good = await fresh.login(user.email, user.password);
    assert.equal(good.status, 200);
    assert.equal(good.data.user.email, user.email);
    const unknown = await fresh.login("nobody@mail.test", "whatever-password");
    assert.equal(unknown.status, 401);
    assert.equal(unknown.data.error, bad.data.error);
  });

  it("uses an HttpOnly, SameSite=Lax session cookie", async () => {
    const c = new Client(base);
    const res = await c.post("/api/register", { email: "cookie.check@mail.test", password: "customer-password-1" });
    const setCookie = res.headers.getSetCookie().find((h) => h.startsWith("vortex.sid="));
    assert.ok(setCookie);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
  });

  it("logout ends the session", async () => {
    const c = new Client(base);
    await registerCustomer(c);
    assert.equal((await c.get("/api/me")).data.user !== null, true);
    await c.post("/api/logout");
    assert.equal((await c.get("/api/me")).data.user, null);
  });
});

describe("owner account and permissions", () => {
  it("bootstraps the owner from environment variables and logs in", async () => {
    const c = new Client(base);
    const res = await c.login(OWNER.email, OWNER.password);
    assert.equal(res.status, 200);
    assert.equal(res.data.user.role, "owner");
  });

  it("blocks anonymous and customer access to admin endpoints", async () => {
    const anon = new Client(base);
    assert.equal((await anon.get("/api/admin/summary")).status, 401);

    const customer = new Client(base);
    await registerCustomer(customer);
    assert.equal((await customer.get("/api/admin/summary")).status, 403);
    assert.equal((await customer.get("/api/admin/orders")).status, 403);
    assert.equal((await customer.get("/api/events")).status, 403);
  });

  it("returns the summary for the owner", async () => {
    const owner = new Client(base);
    await owner.login(OWNER.email, OWNER.password);
    const res = await owner.get("/api/admin/summary");
    assert.equal(res.status, 200);
    for (const key of ["awaiting", "receipts", "approved", "rejected", "delivered", "total"]) {
      assert.equal(typeof res.data.counts[key], "number", key);
    }
  });
});

describe("checkout, orders and tracking", () => {
  let alice;
  let bob;
  let order;

  before(async () => {
    alice = new Client(base);
    await registerCustomer(alice);
    bob = new Client(base);
    await registerCustomer(bob);
  });

  it("requires login to create an order", async () => {
    const anon = new Client(base);
    assert.equal((await anon.post("/api/orders", { productId: 1 })).status, 401);
  });

  it("validates the product id", async () => {
    assert.equal((await alice.post("/api/orders", { productId: "abc" })).status, 400);
    assert.equal((await alice.post("/api/orders", { productId: 99999 })).status, 404);
  });

  it("creates an order with a 4-digit code and the configured card-to-card details", async () => {
    const res = await alice.post("/api/orders", { productId: 9 });
    assert.equal(res.status, 200);
    assert.match(res.data.order.code, /^\d{4}$/);
    assert.equal(res.data.order.amount, 300000);
    assert.equal(res.data.payment.cardNumber, "6037-9900-1234-5678");
    assert.equal(res.data.payment.configured, true);
    order = res.data.order;
  });

  it("exposes payment details to logged-in customers only", async () => {
    assert.equal((await new Client(base).get("/api/payment-info")).status, 401);
    const res = await alice.get("/api/payment-info");
    assert.equal(res.data.bank, "بانک تست");
  });

  it("lists only the customer's own orders", async () => {
    const mine = await alice.get("/api/my-orders");
    assert.equal(mine.status, 200);
    assert.equal(mine.data.length, 1);
    assert.equal(mine.data[0].code, order.code);
    assert.equal(mine.data[0].has_receipt, false);
    assert.equal(mine.data[0].receipt_path, undefined, "receipt path must not leak");
    assert.equal((await bob.get("/api/my-orders")).data.length, 0);
  });

  it("shows one order to its owner only", async () => {
    assert.equal((await alice.get(`/api/orders/${order.id}`)).status, 200);
    assert.equal((await bob.get(`/api/orders/${order.id}`)).status, 404);
  });

  it("tracks an order by its 4-digit code for its owner", async () => {
    const res = await alice.get(`/api/track/${order.code}`);
    assert.equal(res.status, 200);
    assert.equal(res.data.status, "awaiting_payment");
    assert.match(res.data.product_name, /^VPN/);
    assert.equal((await alice.get("/api/track/0001")).status, 404);
    assert.equal((await bob.get(`/api/track/${order.code}`)).status, 404);
    assert.equal((await alice.get("/api/track/12345")).status, 400);
    assert.equal((await alice.get("/api/track/abcd")).status, 400);
  });
});

describe("receipt upload", () => {
  let owner;
  let customer;
  let other;
  let order;

  before(async () => {
    owner = new Client(base);
    await owner.login(OWNER.email, OWNER.password);
    customer = new Client(base);
    await registerCustomer(customer);
    other = new Client(base);
    await registerCustomer(other);
    order = (await customer.post("/api/orders", { productId: 1 })).data.order;
  });

  it("does not let another customer upload to the order", async () => {
    const res = await other.upload(`/api/orders/${order.id}/receipt`, {
      filename: "r.png",
      type: "image/png",
      content: png(),
    });
    assert.equal(res.status, 404);
  });

  it("rejects text disguised as an image", async () => {
    const res = await customer.upload(`/api/orders/${order.id}/receipt`, {
      filename: "receipt.png",
      type: "image/png",
      content: Buffer.from("this is not an image at all"),
    });
    assert.equal(res.status, 400);
    assert.match(res.data.error, /JPG|PNG|WEBP|PDF/);
  });

  it("rejects an upload with no receipt field", async () => {
    const form = new FormData();
    form.append("other", "x");
    const res = await customer.request("POST", `/api/orders/${order.id}/receipt`, { body: form });
    assert.equal(res.status, 400);
  });

  it("rejects files larger than 5 MB", async () => {
    const big = Buffer.alloc(5 * 1024 * 1024 + 10, 0);
    big.set(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 0);
    const res = await customer.upload(`/api/orders/${order.id}/receipt`, {
      filename: "big.png",
      type: "image/png",
      content: big,
    });
    assert.equal(res.status, 413);
  });

  it("accepts a real PNG receipt and moves the order to receipt_submitted", async () => {
    const res = await customer.upload(`/api/orders/${order.id}/receipt`, {
      filename: "receipt.png",
      type: "image/png",
      content: png(),
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const mine = await customer.get(`/api/orders/${order.id}`);
    assert.equal(mine.data.status, "receipt_submitted");
    assert.equal(mine.data.has_receipt, true);
  });

  it("notifies the owner about the receipt", async () => {
    const res = await owner.get("/api/admin/notifications");
    assert.ok(res.data.some((n) => n.type === "receipt" && n.order_id === order.id));
  });

  it("lets the owner view the receipt, but not the customer through the admin route", async () => {
    const viewed = await owner.get(`/api/admin/receipt/${order.id}`);
    assert.equal(viewed.status, 200);
    assert.match(viewed.headers.get("content-type"), /image\/png/);
assert.equal(viewed.headers.get("cache-control"), "private, no-store");
      assert.equal(viewed.headers.get("x-content-type-options"), "nosniff");
      assert.equal(viewed.headers.get("content-security-policy"), "sandbox");
    assert.equal((await customer.get(`/api/admin/receipt/${order.id}`)).status, 403);
  });

  it("does not serve uploaded files as public static files", async () => {
    const anon = new Client(base);
    const res = await anon.get("/uploads/anything.png");
    assert.equal(res.status, 404);
  });

  it("allows re-sending a receipt while the order is open", async () => {
    const res = await customer.upload(`/api/orders/${order.id}/receipt`, {
      filename: "receipt2.jpg",
      type: "image/jpeg",
      content: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]),
    });
    assert.equal(res.status, 200);
  });
});

describe("owner order management", () => {
  let owner;
  let customer;
  let customerEmail;
  let order;

  before(async () => {
    owner = new Client(base);
    await owner.login(OWNER.email, OWNER.password);
    customer = new Client(base);
    customerEmail = (await registerCustomer(customer)).email;
    order = (await customer.post("/api/orders", { productId: 2 })).data.order;
    await customer.upload(`/api/orders/${order.id}/receipt`, { filename: "r.png", type: "image/png", content: png() });
  });

  it("rejects an unknown status and an unknown order", async () => {
    assert.equal((await owner.post(`/api/admin/orders/${order.id}/status`, { status: "hacked" })).status, 400);
    assert.equal((await owner.post("/api/admin/orders/999999/status", { status: "approved" })).status, 404);
  });

  it("approves the order and the customer sees the new status", async () => {
    const res = await owner.post(`/api/admin/orders/${order.id}/status`, { status: "approved" });
    assert.equal(res.status, 200);
    assert.equal((await customer.get(`/api/orders/${order.id}`)).data.status, "approved");
  });

  it("does not allow a receipt after approval", async () => {
    const res = await customer.upload(`/api/orders/${order.id}/receipt`, {
      filename: "again.png",
      type: "image/png",
      content: png(),
    });
    assert.equal(res.status, 409);
  });

  it("lets a rejected order receive a new receipt", async () => {
    const o2 = (await customer.post("/api/orders", { productId: 3 })).data.order;
    await customer.upload(`/api/orders/${o2.id}/receipt`, { filename: "a.png", type: "image/png", content: png() });
    await owner.post(`/api/admin/orders/${o2.id}/status`, { status: "rejected" });
    assert.equal((await customer.get(`/api/orders/${o2.id}`)).data.status, "rejected");
    const res = await customer.upload(`/api/orders/${o2.id}/receipt`, {
      filename: "b.png",
      type: "image/png",
      content: png(),
    });
    assert.equal(res.status, 200);
    assert.equal((await customer.get(`/api/orders/${o2.id}`)).data.status, "receipt_submitted");
  });

  it("lists orders for the owner and marks notifications as read", async () => {
    const orders = await owner.get("/api/admin/orders");
    assert.ok(orders.data.some((o) => o.id === order.id && o.email === customerEmail));
    const read = await owner.post("/api/admin/notifications/read", {});
    assert.equal(read.status, 200);
    const summary = await owner.get("/api/admin/summary");
    assert.equal(summary.data.unread, 0);
  });
});

describe("live owner notifications", () => {
  it("streams new notifications to the owner without replaying old ones", async () => {
    const owner = new Client(base);
    await owner.login(OWNER.email, OWNER.password);
    const customer = new Client(base);
    await registerCustomer(customer);

    // Highest notification id that exists before the stream connects.
    const existing = await owner.get("/api/admin/notifications");
    const lastBeforeConnect = existing.data.length ? existing.data[0].id : 0;

    const controller = new AbortController();
    const res = await fetch(`${base}/api/events`, {
      headers: { Cookie: owner.cookie },
      signal: controller.signal,
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/event-stream/);

    const received = [];
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const readUntil = async (predicate, timeoutMs = 6000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop();
        for (const block of blocks) {
          const line = block.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          const payload = JSON.parse(line.slice(6));
          received.push(payload);
          if (predicate(payload)) return payload;
        }
      }
      return null;
    };

    const created = await customer.post("/api/orders", { productId: 4 });
    const code = created.data.order.code;
    const event = await readUntil((n) => n.type === "new_order" && n.body.includes(code));
    controller.abort();

    assert.ok(event, "owner should receive the new_order notification for the new order");
    assert.ok(
      received.every((n) => n.id > lastBeforeConnect),
      "no notification created before connecting should be replayed"
    );
  });
});
