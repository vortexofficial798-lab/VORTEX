"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadConfig } = require("../src/config");
const { sniffFileType } = require("../src/upload");
const { startServer, Client, registerCustomer, OWNER, PNG_1X1 } = require("./support");

describe("configuration", () => {
  it("refuses to start in production without a strong session secret", () => {
    assert.throws(() => loadConfig({ NODE_ENV: "production" }), /SESSION_SECRET/);
    assert.throws(() => loadConfig({ NODE_ENV: "production", SESSION_SECRET: "short" }), /SESSION_SECRET/);
    const ok = loadConfig({ NODE_ENV: "production", SESSION_SECRET: "x".repeat(40) });
    assert.equal(ok.isProd, true);
    assert.equal(ok.trustProxy, "1");
  });

  it("accepts the legacy SECRET variable name used in .env.example", () => {
    const cfg = loadConfig({ SECRET: "y".repeat(40) }, { isProd: true });
    assert.equal(cfg.sessionSecret, "y".repeat(40));
  });

  it("keeps all data files under DATA_DIR", () => {
    const cfg = loadConfig({ DATA_DIR: "/var/data/vortex" });
    assert.equal(cfg.dbFile, path.join("/var/data/vortex", "vortex.db"));
    assert.equal(cfg.uploadDir, path.join("/var/data/vortex", "uploads"));
  });
});

describe("receipts uploaded by the previous version", () => {
  it("are still viewable by the owner from the legacy folder", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vortex-legacy-"));
    const legacy = path.join(root, "legacy-uploads");
    fs.mkdirSync(legacy);
    const dataDir = path.join(root, "data");
    const server = await startServer({ dataDir, legacyUploadDir: legacy });
    try {
      const customer = new Client(server.base);
      await registerCustomer(customer);
      const order = (await customer.post("/api/orders", { productId: 1 })).data.order;
      // Simulate an old receipt: a row that points to a file in the legacy folder.
      const name = "legacy-receipt.png";
      fs.writeFileSync(path.join(legacy, name), PNG_1X1);
      server.instance.db
        .prepare("UPDATE orders SET receipt_path = ?, status = 'receipt_submitted' WHERE id = ?")
        .run(name, order.id);

      const owner = new Client(server.base);
      await owner.login(OWNER.email, OWNER.password);
      const res = await owner.get(`/api/admin/receipt/${order.id}`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type"), /image\/png/);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(res.headers.get("content-security-policy"), "sandbox");
    } finally {
      await server.stop();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("file type detection", () => {
  it("recognises the four allowed receipt types by their real signature", () => {
    assert.equal(sniffFileType(Buffer.from(PNG_1X1)).mime, "image/png");
    assert.equal(sniffFileType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])).mime, "image/jpeg");
    assert.equal(sniffFileType(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")).mime, "image/webp");
    assert.equal(sniffFileType(Buffer.from("%PDF-1.7\n")).mime, "application/pdf");
  });

  it("rejects everything else, including scripts and HTML", () => {
    assert.equal(sniffFileType(Buffer.from("<script>alert(1)</script>")), null);
    assert.equal(sniffFileType(Buffer.from("GIF89a")), null);
    assert.equal(sniffFileType(Buffer.alloc(0)), null);
  });
});

describe("sessions and limits", () => {
  it("keeps a customer logged in across a server restart", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "vortex-restart-"));
    try {
      let server = await startServer({ dataDir });
      const client = new Client(server.base);
      const user = await registerCustomer(client);
      await server.stop();

      server = await startServer({ dataDir });
      const after = new Client(server.base);
      after.cookie = client.cookie;
      const me = await after.get("/api/me");
      assert.equal(me.data.user.email, user.email, "session should survive the restart");
      await server.cleanup();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("creates a missing nested data directory on first start", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vortex-nested-"));
    const dataDir = path.join(root, "a", "b", "data");
    const server = await startServer({ dataDir });
    try {
      assert.ok(fs.existsSync(path.join(dataDir, "vortex.db")));
      assert.ok(fs.existsSync(path.join(dataDir, "uploads")));
    } finally {
      await server.stop();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("rate-limits repeated login attempts", async () => {
    const server = await startServer({ authRateLimit: { windowMs: 60000, max: 3 } });
    try {
      const client = new Client(server.base);
      const statuses = [];
      for (let i = 0; i < 4; i++) {
        statuses.push((await client.login(OWNER.email, "wrong-password-1")).status);
      }
      assert.deepEqual(statuses, [401, 401, 401, 429]);
    } finally {
      await server.cleanup();
    }
  });

  it("locks an account after five failed passwords and unlocks after 15 minutes", async () => {
    const server = await startServer();
    const client = new Client(server.base);
    const realNow = Date.now;
    let fakeNow = realNow();
    try {
      Date.now = () => fakeNow;

      for (let i = 0; i < 5; i++) {
        const result = await client.login(OWNER.email, "definitely-wrong-password");
        assert.equal(result.status, 401, "wrong password should be rejected");
      }

      const blocked = await client.login(OWNER.email, OWNER.password);
      assert.equal(blocked.status, 401, "correct password must be rejected during the lock");

      fakeNow += 15 * 60 * 1000 + 1;

      const unlocked = await client.login(OWNER.email, OWNER.password);
      assert.equal(unlocked.status, 200, "account should unlock after 15 minutes");
    } finally {
      Date.now = realNow;
      await server.cleanup();
    }
  });

  it("bootstraps the owner only once and updates the password when the env changes", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "vortex-owner-"));
    try {
      let server = await startServer({ dataDir });
      await server.stop();
      server = await startServer({
        dataDir,
        env: { OWNER_EMAIL: OWNER.email, OWNER_PASSWORD: "a-new-owner-password" },
      });
      const old = await new Client(server.base).login(OWNER.email, OWNER.password);
      const fresh = await new Client(server.base).login(OWNER.email, "a-new-owner-password");
      assert.equal(old.status, 401);
      assert.equal(fresh.status, 200);
      assert.equal(fresh.data.user.role, "owner");
      await server.cleanup();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
