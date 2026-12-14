const express = require('express');
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const { createSession, destroySession } = require('../auth');

const BCRYPT_ROUNDS = Number(process.env.BCRYPT_ROUNDS) || 12;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Compared against when an email is unknown, so "no such user" and
// "wrong password" take the same time and can't be told apart.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);

function readCredentials(body) {
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  return { email, password };
}

module.exports = function authRoutes(pool) {
  const router = express.Router();

  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => process.env.NODE_ENV === 'test',
    message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
  });

  router.post('/signup', limiter, async (req, res) => {
    const { email, password } = readCredentials(req.body);
    if (!email && !password) return res.status(400).json({ error: 'Please enter an email and a password.' });
    if (!email) return res.status(400).json({ error: 'Please enter your email address.' });
    if (!password) return res.status(400).json({ error: 'Please choose a password.' });
    if (email.length > 254 || !EMAIL_RE.test(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address, like name@example.com.' });
    }
    if (password.length < 8) return res.status(400).json({ error: 'Your password must be at least 8 characters.' });
    if (Buffer.byteLength(password) > 72) {
      return res.status(400).json({ error: 'Your password must be 72 characters or fewer.' });
    }

    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    let user;
    try {
      const { rows } = await pool.query(
        'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email',
        [email, hash]
      );
      user = rows[0];
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'An account with this email already exists. Try logging in instead.' });
      }
      throw err;
    }
    await createSession(pool, res, user.id);
    res.status(201).json({ user });
  });

  router.post('/login', limiter, async (req, res) => {
    const { email, password } = readCredentials(req.body);
    if (!email && !password) return res.status(400).json({ error: 'Please enter your email and password.' });
    if (!email) return res.status(400).json({ error: 'Please enter your email address.' });
    if (!password) return res.status(400).json({ error: 'Please enter your password.' });

    const { rows } = await pool.query('SELECT id, email, password_hash FROM users WHERE email = $1', [email]);
    const row = rows[0];
    const ok = await bcrypt.compare(password, row ? row.password_hash : DUMMY_HASH);
    if (!row || !ok) return res.status(401).json({ error: 'Incorrect email or password.' });

    await createSession(pool, res, row.id);
    res.json({ user: { id: row.id, email: row.email } });
  });

  router.post('/logout', async (req, res) => {
    await destroySession(pool, req, res);
    res.status(204).end();
  });

  router.get('/me', (req, res) => {
    res.json({ user: req.user || null });
  });

  return router;
};
