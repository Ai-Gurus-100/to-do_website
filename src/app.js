const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { loadUser } = require('./auth');
const authRoutes = require('./routes/auth');
const listRoutes = require('./routes/lists');

/** Blocks state-changing API calls that come from another website. */
function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin) {
    let host = null;
    try {
      host = new URL(origin).host;
    } catch {
      /* malformed origin */
    }
    if (host !== req.get('host')) return res.status(403).json({ error: 'Cross-origin request blocked.' });
  }
  next();
}

function createApp(pool) {
  const app = express();
  const isProd = process.env.NODE_ENV === 'production';

  app.disable('x-powered-by');
  if (isProd) app.set('trust proxy', 1); // behind the host's HTTPS load balancer

  app.get('/healthz', (req, res) => res.json({ ok: true }));

  // Force HTTPS in production.
  if (isProd) {
    app.use((req, res, next) => {
      if (req.secure) return next();
      res.redirect(301, `https://${req.get('host')}${req.originalUrl}`);
    });
  }

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { upgradeInsecureRequests: isProd ? [] : null },
      },
    })
  );
  app.use(express.json({ limit: '20kb' }));
  app.use(cookieParser());

  app.use('/api', sameOrigin, loadUser(pool));
  app.use('/api/auth', authRoutes(pool));
  app.use('/api', listRoutes(pool));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

  app.use(express.static(path.join(__dirname, '..', 'public')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
  });

  return app;
}

module.exports = { createApp };
