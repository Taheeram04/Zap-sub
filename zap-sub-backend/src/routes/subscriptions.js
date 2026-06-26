// src/routes/subscriptions.js
//
// Two endpoints the frontend needs:
//   POST /api/subscribe        -> creates a real LND invoice, returns BOLT11 + QR data
//   GET  /api/subscribe/:hash/events -> Server-Sent Events stream that pushes
//                                        "settled" the instant LND confirms payment
//
// SSE (not WebSockets) is the right tool here: it's one-directional (server -> browser),
// works over plain HTTP, and needs zero extra client libraries — the browser's
// built-in EventSource does all the work.

const express = require('express');
const router = express.Router();
const lnd = require('../services/lnd');
const db = require('../services/db');
const { signAccessToken } = require('../services/auth');

const PRICE_SATS = parseInt(process.env.SUBSCRIPTION_PRICE_SATS || '21000', 10);
const MEMO = process.env.SUBSCRIPTION_MEMO || 'zap.sub Pro Access — monthly';

// Create a new subscription invoice
router.post('/subscribe', async (req, res) => {
  try {
    const { paymentRequest, rHash } = await lnd.createInvoice(
      PRICE_SATS,
      MEMO,
      600 // 10 minute expiry, matches the frontend countdown
    );

    db.insertInvoice({
      rHash,
      paymentRequest,
      amountSats: PRICE_SATS,
      memo: MEMO,
    });

    res.json({
      paymentRequest,
      rHash,
      amountSats: PRICE_SATS,
      expiresInSeconds: 600,
    });
  } catch (err) {
    console.error('[subscribe] failed to create invoice:', err.message);
    res.status(502).json({ error: 'Could not reach Lightning node. Check LND credentials in .env.' });
  }
});

// Server-Sent Events: push "settled" the moment LND confirms the invoice
router.get('/subscribe/:rHash/events', (req, res) => {
  const { rHash } = req.params;
  const existing = db.getInvoice(rHash);

  if (!existing) {
    return res.status(404).json({ error: 'Unknown invoice hash' });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  // If it's already settled (e.g. client reconnected), tell it immediately.
  if (existing.status === 'settled') {
    const token = signAccessToken(rHash);
    res.write(
      `event: settled\ndata: ${JSON.stringify({
        preimage: existing.preimage,
        accessToken: token,
      })}\n\n`
    );
    return res.end();
  }

  const stopWatching = lnd.watchForSettlement(
    rHash,
    (settlement) => {
      db.markInvoiceSettled(rHash, settlement.rPreimage);
      db.createSubscription(rHash);
      const token = signAccessToken(rHash);

      res.write(
        `event: settled\ndata: ${JSON.stringify({
          preimage: settlement.rPreimage,
          amtPaidSat: settlement.amtPaidSat,
          accessToken: token,
        })}\n\n`
      );
      res.end();
    },
    (err) => {
      console.error('[sse] LND stream error:', err.message);
      res.write(`event: error\ndata: ${JSON.stringify({ message: 'Lost connection to node' })}\n\n`);
      res.end();
    }
  );

  // Keepalive ping every 15s so proxies/browsers don't time out the connection
  const keepAlive = setInterval(() => {
    res.write(': keepalive\n\n');
  }, 15000);

  req.on('close', () => {
    clearInterval(keepAlive);
    stopWatching();
  });
});

// Manual fallback: poll instead of streaming (useful for testing with curl)
router.get('/subscribe/:rHash/status', async (req, res) => {
  try {
    const result = await lnd.lookupInvoice(req.params.rHash);
    if (result.settled) {
      const existing = db.getInvoice(req.params.rHash);
      if (existing && existing.status !== 'settled') {
        db.markInvoiceSettled(req.params.rHash, result.rPreimage);
        db.createSubscription(req.params.rHash);
      }
    }
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

module.exports = router;
