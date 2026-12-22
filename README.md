# VORTEX

VORTEX is a digital services store: a Persian (RTL) customer website, a live owner dashboard, and the API behind both. It runs as one Node.js process with a SQLite database.

- **Customers:** browse VPN plans, add to cart, check out, pay by card-to-card transfer, upload the receipt, and track orders with a 4-digit code.
- **Owner:** see orders and summary counts, view receipts, approve, reject or mark delivered, and get live notifications.

## What works today

| Feature | Status |
|---|---|
| Persian RTL website, black and neon green design, mobile/tablet/desktop layouts | Complete, browser-tested |
| Product list, categories, product pages | Complete, browser-tested |
| Cart and checkout (one order per plan, each with its own 4-digit code) | Complete, browser-tested |
| Card-to-card payment details and receipt upload (JPG, PNG, WEBP, PDF, max 5 MB) | Complete, browser-tested. Files are checked by their real content, not their name |
| Order tracking by 4-digit code (logged-in customers) | Complete, browser-tested |
| Registration and login (email + password), sessions survive restarts | Complete, tested |
| Owner dashboard: summary, orders, receipt viewer, approve/reject/deliver, live notifications | Complete, browser-tested, desktop and phone |
| Installable app (PWA): manifest, icons, service worker | Complete. "Install" button appears on Android Chrome |
| Gmail verification code (OTP) | **Not built yet.** Needs a Gmail app password and a mail step |
| Customer wallet, referrals, test VPN requests, support tickets, customer notifications, VORTEX AI, staff roles | **Not built yet.** Planned as separate phases |

The automated test suite has 48 backend tests. The browser test covers 18 customer and owner flows.

## Deploy on Render (no computer needed)

Everything below can be done in a phone browser.

1. **Put the code on GitHub.** Open your repository (`vortexofficial798-lab/VORTEX`) in the GitHub site, use *Add file → Upload files*, and upload the project files. Do **not** upload a `.env` file, `node_modules/` or `data/`.
2. **Check the tests.** Open the *Actions* tab. The *tests* workflow should show a green check. A red X means the code did not pass; open the run to read the error.
3. **Create the service on Render.** Sign in at render.com, choose *New → Blueprint*, select the repository and apply. `render.yaml` creates the web service, a persistent disk for the database, and the HTTPS certificate.
4. **Enter the secrets.** In the service's *Environment* tab, fill in:
   - `OWNER_EMAIL` and `OWNER_PASSWORD` (your admin login; use a strong password)
   - `PAYMENT_BANK`, `PAYMENT_CARDHOLDER`, `PAYMENT_CARD_NUMBER`
   - `SESSION_SECRET` is generated for you. Do not change it unless you want to log everyone out.
5. **Check it is running.** Open `https://<your-service>.onrender.com/api/health`. It should show `{"ok":true}`.
6. **Sign in as owner.** Go to `https://<your-service>.onrender.com/#/login`, log in with `OWNER_EMAIL`, then open the owner dashboard from the menu.
7. **Optional: your own domain.** Add it in Render under *Settings → Custom domains*. HTTPS is automatic.

**Important:** the persistent disk needs a paid Render plan (the blueprint uses `starter`). Without the disk, orders and receipts are lost on every restart.

### Moving an existing database

If you already have data from the previous version (`data/vortex.db` and `data/uploads/`), copy those into the disk folder `/var/data` before the first start. The database schema is compatible; this version only adds a sessions table. Receipts from the previous version are still readable.

Logins from the previous version do not carry over. Customers and the owner sign in once again.

## Environment variables

| Name | Required | Purpose |
|---|---|---|
| `SESSION_SECRET` | Yes in production (32+ characters) | Signs the login cookie. Render generates it. |
| `OWNER_EMAIL`, `OWNER_PASSWORD` | Yes | Owner account. Created or updated on every start. |
| `PAYMENT_BANK`, `PAYMENT_CARDHOLDER`, `PAYMENT_CARD_NUMBER` | Yes | Shown to customers at checkout. Never committed to GitHub. |
| `DATA_DIR` | Recommended | Folder for the database, sessions and receipts. Use `/var/data` on Render. |
| `NODE_ENV` | `production` on Render | Turns on secure cookies and HSTS. |
| `TRUST_PROXY` | Default `1` on Render | Lets the app read the real client address behind Render's proxy. |
| `PORT` | No | Set by Render automatically. Default `3000`. |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD` | Later | Reserved for the Gmail verification-code phase. |

The variable `SECRET` (older name) still works in place of `SESSION_SECRET`.

## Tests

- **On GitHub:** every push runs `npm test` automatically (see the *Actions* tab).
- **Locally, if you have a computer:** install Node.js 22, then run `npm install` and `npm test`.
- **Browser tests (optional, local only):** `node e2e/run.mjs` drives Chromium through the customer and owner flows. It needs Playwright installed.

## Project layout

```
server.js            Starts the server (reads environment variables)
src/app.js           All API routes (auth, products, orders, receipts, owner admin, live events)
src/config.js        Configuration from environment variables
src/db.js            SQLite schema (existing tables unchanged) and product seed
src/session-store.js Session storage in the same SQLite database
src/security.js      Security headers, Content-Security-Policy, login rate limit
src/upload.js        Receipt upload: checks file type by content, 5 MB limit
public/              The website (HTML, CSS, JavaScript, PWA files, font, icons)
test/                Backend test suite (node:test)
e2e/run.mjs          Browser test (Playwright + Chromium)
render.yaml          Render blueprint (web service, disk, environment)
.github/workflows/   Runs the tests on GitHub
```

## Known limits

- **4-digit order codes:** each code is unique, so the store can hold at most 9,000 orders in total with the current schema. When the codes run out, new orders return a clear error. Moving to longer codes needs a database migration.
- **Prices** are stored as whole numbers and shown in تومان. Confirm this is the intended currency.
- **Multi-plan checkout:** a cart with several plans creates one order per plan. The same receipt is attached to each order, and the owner sees the receipt on each one.
- **Single process:** rate limiting and live notifications are in memory. Run one instance, which is what the blueprint does.
- **Express 5 and Node 22:** the project was tested on Node 22 with Express 5.
