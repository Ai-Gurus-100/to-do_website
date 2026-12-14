const crypto = require('crypto');

const COOKIE_NAME = 'sid';
const SESSION_DAYS = 30;

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

function cookieOptions(expires) {
  return {
    httpOnly: true, // not readable from JavaScript
    secure: process.env.NODE_ENV === 'production', // HTTPS only in production
    sameSite: 'lax', // not sent on cross-site POSTs (CSRF protection)
    path: '/',
    expires,
  };
}

async function createSession(pool, res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await pool.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [
    hashToken(token),
    userId,
    expires,
  ]);
  // Housekeeping: drop expired sessions.
  await pool.query('DELETE FROM sessions WHERE expires_at < now()');
  res.cookie(COOKIE_NAME, token, cookieOptions(expires));
}

async function destroySession(pool, req, res) {
  const token = req.cookies[COOKIE_NAME];
  if (token) await pool.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
  const { expires, ...opts } = cookieOptions();
  res.clearCookie(COOKIE_NAME, opts);
}

/** Attaches req.user if the request carries a valid, unexpired session cookie. */
function loadUser(pool) {
  return async (req, res, next) => {
    const token = req.cookies[COOKIE_NAME];
    if (typeof token === 'string' && token.length > 0 && token.length < 200) {
      const { rows } = await pool.query(
        `SELECT u.id, u.email
           FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = $1 AND s.expires_at > now()`,
        [hashToken(token)]
      );
      if (rows[0]) req.user = rows[0];
    }
    next();
  };
}

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please log in to continue.' });
  next();
}

module.exports = { createSession, destroySession, loadUser, requireAuth };
