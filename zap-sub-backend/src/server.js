// src/server.js
require('dotenv').config();
const express = require('express');
const cors = require('cors');

const subscriptionRoutes = require('./routes/subscriptions');
const lnd = require('./services/lnd');

const app = express();
app.use(express.json());
app.use(
  cors({
    origin: process.env.FRONTEND_ORIGIN || '*',
  })
);

app.use('/api', subscriptionRoutes);

// Quick sanity check that your LND credentials actually work
app.get('/api/health', async (req, res) => {
  try {
    const info = await lnd.getNodeInfo();
    res.json({
      ok: true,
      alias: info.alias,
      pubkey: info.identity_pubkey,
      synced: info.synced_to_chain,
      blockHeight: info.block_height,
    });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`⚡ zap.sub backend listening on http://localhost:${PORT}`);
  console.log(`   Check node connection: GET http://localhost:${PORT}/api/health`);
});
