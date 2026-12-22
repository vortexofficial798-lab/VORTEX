"use strict";

// Shared helpers for the test suite. Uses only Node's built-in test runner and fetch.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { once } = require("events");
const { createApp } = require("../src/app");

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64"
);

const OWNER = { email: "owner@vortex.test", password: "owner-password-123" };

async function startServer(options = {}) {
  const dataDir = options.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), "vortex-test-"));
  const env = {
    NODE_ENV: "test",
    OWNER_EMAIL: OWNER.email,
    OWNER_PASSWORD: OWNER.password,
    PAYMENT_BANK: "بانک تست",
    PAYMENT_CARDHOLDER: "نام صاحب کارت تست",
    PAYMENT_CARD_NUMBER: "6037-9900-1234-5678",
    ...(options.env || {}),
  };
  const instance = createApp({
    dataDir,
    bcryptRounds: 4,
    authRateLimit: { windowMs: 60 * 1000, max: 1000 },
    ...options,
    env,
  });
  const server = instance.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;

  return {
    base,
    dataDir,
    instance,
    async stop() {
      await new Promise((resolve) => server.close(resolve));
      instance.close();
    },
    async cleanup() {
      await this.stop();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** Minimal HTTP client with a cookie jar, so tests can act as different users. */
class Client {
  constructor(base) {
    this.base = base;
    this.cookie = null;
  }

  storeCookie(res) {
    const cookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of cookies) {
      const m = /^vortex\.sid=([^;]*)/.exec(c);
      if (m) this.cookie = m[1] === "" ? null : `vortex.sid=${m[1]}`;
    }
  }

  async request(method, url, { json, body, headers = {} } = {}) {
    const init = { method, headers: { ...headers }, redirect: "manual" };
    if (this.cookie) init.headers.Cookie = this.cookie;
    if (json !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(json);
    } else if (body !== undefined) {
      init.body = body;
    }
    const res = await fetch(this.base + url, init);
    this.storeCookie(res);
    const type = res.headers.get("content-type") || "";
    let data;
    if (type.includes("application/json")) data = await res.json();
    else data = await res.text();
    return { status: res.status, headers: res.headers, data, res };
  }

  get(url) {
    return this.request("GET", url);
  }

  post(url, json) {
    return this.request("POST", url, { json: json || {} });
  }

  async upload(url, { filename, type, content }) {
    const form = new FormData();
    form.append("receipt", new Blob([content], { type }), filename);
    return this.request("POST", url, { body: form });
  }

  async login(email, password) {
    return this.post("/api/login", { email, password });
  }
}

async function registerCustomer(client, email = `user${Date.now()}${Math.random().toString(36).slice(2, 7)}@mail.test`) {
  const password = "customer-password-1";
  const res = await client.post("/api/register", { email, password });
  if (res.status !== 200) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.data)}`);
  return { email, password, user: res.data.user };
}

module.exports = { startServer, Client, registerCustomer, OWNER, PNG_1X1 };
