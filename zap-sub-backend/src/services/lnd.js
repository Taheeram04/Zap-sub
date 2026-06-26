// src/services/lnd.js
//
// Thin wrapper around LND's REST API. Two calls matter for a subscription
// product: AddInvoice (create the BOLT11 invoice a customer pays) and
// SubscribeInvoices/LookupInvoice (find out when it's actually settled).
//
// Docs: https://lightning.engineering/api-docs/api/lnd/lightning/add-invoice
//       https://lightning.engineering/api-docs/api/lnd/lightning/subscribe-invoices

const fetch = require('node-fetch');
const https = require('https');
const fs = require('fs');
const path = require('path');

const LND_HOST = process.env.LND_REST_HOST;
const LND_PORT = process.env.LND_REST_PORT || '8080';
const MACAROON = process.env.LND_MACAROON_HEX;
const TLS_CERT_PATH = process.env.LND_TLS_CERT_PATH;

if (!LND_HOST || !MACAROON) {
  console.warn(
    '[lnd] LND_REST_HOST or LND_MACAROON_HEX is not set — invoice calls will fail until configured in .env'
  );
}

const BASE_URL = `https://${LND_HOST}:${LND_PORT}`;

// Voltage nodes use a publicly-trusted TLS cert, so usually no custom CA is
// needed. If you're running your own LND (Umbrel, regtest, Polar) you'll
// likely need to trust its self-signed tls.cert — this builds an https.Agent
// for that case and falls back to the default agent otherwise.
function buildAgent() {
  if (TLS_CERT_PATH && fs.existsSync(path.resolve(TLS_CERT_PATH))) {
    const ca = fs.readFileSync(path.resolve(TLS_CERT_PATH));
    return new https.Agent({ ca });
  }
  return undefined; // use Node's default trusted CA store (fine for Voltage)
}

const agent = buildAgent();

function authHeaders() {
  return {
    'Grpc-Metadata-macaroon': MACAROON,
    'Content-Type': 'application/json',
  };
}

/**
 * Create a Lightning invoice (BOLT11).
 * @param {number} amountSats
 * @param {string} memo
 * @param {number} expirySeconds
 * @returns {Promise<{paymentRequest: string, rHash: string, addIndex: string}>}
 */
async function createInvoice(amountSats, memo, expirySeconds = 600) {
  const res = await fetch(`${BASE_URL}/v1/invoices`, {
    method: 'POST',
    agent,
    headers: authHeaders(),
    body: JSON.stringify({
      value: String(amountSats),
      memo,
      expiry: String(expirySeconds),
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`LND AddInvoice failed (${res.status}): ${body}`);
  }

  const data = await res.json();
  // LND returns r_hash as base64 — convert to hex since that's what we'll
  // match against later when looking the invoice up.
  const rHashHex = Buffer.from(data.r_hash, 'base64').toString('hex');

  return {
    paymentRequest: data.payment_request,
    rHash: rHashHex,
    addIndex: data.add_index,
  };
}

/**
 * Look up a single invoice by its payment hash (hex) to check settlement.
 * Good for a one-off poll; for real-time updates use subscribeToInvoice below.
 */
async function lookupInvoice(rHashHex) {
  // LND's REST lookup wants the hash as URL-safe base64.
  const rHashB64Url = Buffer.from(rHashHex, 'hex')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const res = await fetch(`${BASE_URL}/v1/invoice/${rHashB64Url}`, {
    method: 'GET',
    agent,
    headers: authHeaders(),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`LND LookupInvoice failed (${res.status}): ${body}`);
  }

  const data = await res.json();
  return {
    settled: data.settled === true || data.state === 'SETTLED',
    amtPaidSat: data.amt_paid_sat,
    settleDate: data.settle_date,
    rPreimage: data.r_preimage
      ? Buffer.from(data.r_preimage, 'base64').toString('hex')
      : null,
  };
}

/**
 * Stream invoice settlement events from LND in real time. This hits LND's
 * server-streaming SubscribeInvoices endpoint, which stays open and pushes
 * a new chunk every time ANY invoice on the node updates. We filter for the
 * one we care about by matching r_hash.
 *
 * Returns a function you call to stop listening (cleanup).
 */
function watchForSettlement(rHashHex, onSettled, onError) {
  const controller = new AbortController();

  fetch(`${BASE_URL}/v1/invoices/subscribe`, {
    method: 'GET',
    agent,
    headers: authHeaders(),
    signal: controller.signal,
  })
    .then(async (res) => {
      if (!res.ok || !res.body) {
        throw new Error(`LND SubscribeInvoices failed (${res.status})`);
      }

      // LND streams newline-delimited JSON chunks like {"result": {...}}
      let buffer = '';
      res.body.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let boundary;
        while ((boundary = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, boundary).trim();
          buffer = buffer.slice(boundary + 1);
          if (!line) continue;

          try {
            const parsed = JSON.parse(line);
            const inv = parsed.result;
            if (!inv) continue;

            const updatedHashHex = Buffer.from(inv.r_hash, 'base64').toString(
              'hex'
            );

            if (
              updatedHashHex === rHashHex &&
              (inv.settled === true || inv.state === 'SETTLED')
            ) {
              onSettled({
                amtPaidSat: inv.amt_paid_sat,
                rPreimage: Buffer.from(inv.r_preimage, 'base64').toString(
                  'hex'
                ),
                settleDate: inv.settle_date,
              });
              controller.abort();
            }
          } catch (e) {
            // ignore partial/non-JSON keepalive lines
          }
        }
      });

      res.body.on('error', (err) => {
        if (err.name !== 'AbortError') onError(err);
      });
    })
    .catch((err) => {
      if (err.name !== 'AbortError') onError(err);
    });

  return () => controller.abort();
}

async function getNodeInfo() {
  const res = await fetch(`${BASE_URL}/v1/getinfo`, {
    method: 'GET',
    agent,
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error(`LND GetInfo failed (${res.status})`);
  return res.json();
}

module.exports = {
  createInvoice,
  lookupInvoice,
  watchForSettlement,
  getNodeInfo,
};
