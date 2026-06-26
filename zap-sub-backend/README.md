# zap.sub backend

A real Express + LND backend behind the zap.sub demo. No Stripe, no card
rails — invoices are created via LND's `AddInvoice` RPC and settlement is
detected through LND's live `SubscribeInvoices` stream, pushed to the
browser over Server-Sent Events.

## 1. Get a Lightning node (Voltage, free testnet)

1. Sign up at [account.voltage.cloud](https://account.voltage.cloud)
2. Create a new node → **Lightning Node** → Network: **Testnet**
3. Wait ~1 minute for it to provision and sync
4. On the node's dashboard, grab two things:
   - **Node Details** tile → your host, e.g. `your-node-name.testnet.voltage.cloud`
   - **Manage Access → Macaroon Bakery** → bake a new macaroon with only
     `invoices` (read + write) permissions checked — **not** admin. This is
     the credential a public-facing server should hold.
5. Voltage gives new testnet nodes a starter inbound channel automatically,
   so you can receive payments right away. If you need outbound liquidity
   later (for DealLock's "send" side), you'll open channels separately.

## 2. Configure the backend

```bash
cd zap-sub-backend
cp .env.example .env
```

Edit `.env`:
```
LND_REST_HOST=your-node-name.testnet.voltage.cloud
LND_REST_PORT=8080
LND_MACAROON_HEX=<paste the hex macaroon from the dashboard>
```

The macaroon bakery gives you a hex string directly — no conversion needed.

## 3. Run it

```bash
npm install
npm start
```

Check the connection:
```bash
curl http://localhost:4000/api/health
```
You should see your node's alias and pubkey back. If you get a timeout or
TLS error, double check the host/port and that you copied the macaroon
without extra whitespace.

## 4. Point the frontend at it

In `lightning-sub-demo.html`, the frontend calls `http://localhost:4000/api`
by default. To point it elsewhere (e.g. once deployed), set before the
script runs:
```html
<script>window.ZAP_API_BASE = 'https://your-deployed-backend.com/api';</script>
```

## 5. Test the full flow

1. Open the HTML demo, click **Subscribe with Lightning**
2. A real BOLT11 invoice renders as a QR code — scan it with any testnet
   Lightning wallet (e.g. Zeus, pointed at a testnet/MutinyNet faucet for
   funds), or pay it with `lncli payinvoice` from another testnet node
3. The moment LND settles it, your browser gets pushed a `settled` SSE
   event — no polling — and the UI advances through the status track
4. The receipt shows the real payment preimage and a JWT signed against
   the payment hash (`window.zapAccessToken` in the browser console)

## What's real vs. what's still a stub

**Real:** invoice creation via LND REST (`/v1/invoices`), live settlement
detection via LND's streaming endpoint (`/v1/invoices/subscribe`), JSON-file
persistence of invoices/subscriptions, JWT issuance tied to payment hash.

**Stub, by design, for you to extend:**
- `getActiveSubscriptionByHash` exists but nothing currently checks it on a
  protected route — add a small auth middleware once you have something to
  gate access to.
- Renewals: nothing currently re-prompts a user when a subscription is
  about to expire. BOLT 12 offers (a reusable, static payment code) are the
  right tool for auto-renewal — that's a good "phase 2" addition once this
  works end-to-end.
- The JSON-file store (`zap-db.json`) is fine for early traction but will
  need to move to Postgres if you converge this with DealLock's stack or
  expect concurrent writers.

## Architecture note for the pitch

This is the part that's actually different from "crypto via Stripe": the
access grant downstream of payment is a JWT signed against the **payment
hash** itself — there is no card, no bank mandate, no third-party processor
in the loop at any point. The cryptographic proof of payment *is* the
credential.
