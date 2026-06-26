// src/services/auth.js
//
// Access tokens are signed against the invoice's payment hash. This is the
// "no card on file" part of the pitch: the only credential that ever existed
// is cryptographic proof of payment, not a stored card or bank mandate.

const jwt = require('jsonwebtoken');

const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';

function signAccessToken(rHash, expiresIn = '30d') {
  return jwt.sign({ sub: rHash, scope: 'pro_access' }, SECRET, { expiresIn });
}

function verifyAccessToken(token) {
  try {
    return jwt.verify(token, SECRET);
  } catch {
    return null;
  }
}

module.exports = { signAccessToken, verifyAccessToken };
