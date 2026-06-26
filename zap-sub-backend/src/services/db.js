// src/services/db.js
//
// Minimal persistence so this is a real product, not just a stateless demo.
// Tracks invoices issued and subscriptions granted.
//
// This is a flat JSON file — deliberately the simplest thing that works.
// Zero native dependencies, zero setup, good enough for early traction.
// When you outgrow it (concurrent writers, real scale), swap this module
// for Postgres — DealLock already uses Postgres, so converge there when
// ready. Every function below keeps the same signature either way, so
// nothing calling into this file needs to change.

const fs = require('fs');
const path = require('path');

const DB_PATH = path.join(__dirname, '../../zap-db.json');

function load() {
  if (!fs.existsSync(DB_PATH)) {
    return { invoices: {}, subscriptions: [] };
  }
  return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
}

function save(data) {
  fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
}

function insertInvoice({ rHash, paymentRequest, amountSats, memo }) {
  const data = load();
  data.invoices[rHash] = {
    rHash,
    paymentRequest,
    amountSats,
    memo,
    status: 'pending',
    createdAt: Date.now(),
    settledAt: null,
    preimage: null,
  };
  save(data);
}

function markInvoiceSettled(rHash, preimage) {
  const data = load();
  if (!data.invoices[rHash]) return;
  data.invoices[rHash].status = 'settled';
  data.invoices[rHash].settledAt = Date.now();
  data.invoices[rHash].preimage = preimage;
  save(data);
}

function getInvoice(rHash) {
  const data = load();
  return data.invoices[rHash] || null;
}

function createSubscription(rHash, durationMs = 30 * 24 * 60 * 60 * 1000) {
  const data = load();
  const now = Date.now();
  const sub = {
    id: data.subscriptions.length + 1,
    rHash,
    startedAt: now,
    expiresAt: now + durationMs,
    status: 'active',
  };
  data.subscriptions.push(sub);
  save(data);
  return sub.id;
}

function getActiveSubscriptionByHash(rHash) {
  const data = load();
  const now = Date.now();
  return (
    data.subscriptions.find(
      (s) => s.rHash === rHash && s.status === 'active' && s.expiresAt > now
    ) || null
  );
}

module.exports = {
  insertInvoice,
  markInvoiceSettled,
  getInvoice,
  createSubscription,
  getActiveSubscriptionByHash,
};
