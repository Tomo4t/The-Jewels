import express from 'express';
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import config, { validateConfig } from './config.js';
import { ensureContentSeeded } from './services/bootstrap.js';
import { attachUser } from './middleware/auth.js';
import { guardContent } from './middleware/content.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { generalLimiter, requireSameOrigin } from './middleware/security.js';
import authRoutes from './routes/auth.js';
import contentRoutes from './routes/content.js';
import commentRoutes from './routes/comments.js';
import adminRoutes from './routes/admin.js';
import notifyRoutes from './routes/notify.js';
import newsletterRoutes from './routes/newsletter.js';
import { machineRoutes, shellRoutes } from './routes/pages.js';

validateConfig();

// Must run before any route reads content: a freshly mounted volume is empty.
const seeding = ensureContentSeeded();
if (seeding.seeded) console.log(`[content] ${seeding.reason}`);

const app = express();

// Behind a reverse proxy (Caddy, nginx, Fly, Railway) so rate limiting and
// secure cookies see the real client address and scheme.
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        fontSrc: ["'self'", 'data:'],
        // i.ytimg.com is for the newsletter preview only: a video block sends
        // the real YouTube thumbnail, and the preview has to show what the
        // email will show.
        imgSrc: ["'self'", 'data:', 'blob:', 'https://i.ytimg.com'],
        mediaSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        upgradeInsecureRequests: config.publicOrigin.startsWith('https://') ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  })
);

app.use(compression());
app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: false, limit: '256kb' }));
app.use(cookieParser());
app.use(attachUser);

// --- API ------------------------------------------------------------------

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, uptime: Math.round(process.uptime()) });
});

app.use('/api', generalLimiter, requireSameOrigin);
app.use('/api/auth', authRoutes);
app.use('/api/content', contentRoutes);
app.use('/api/comments', commentRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/notify', notifyRoutes);
app.use('/api/admin/newsletters', newsletterRoutes);

// --- published content ----------------------------------------------------
// Chapter pages, updates and newsletter files. The guard decides who may have a
// chapter's files, and how long they may be kept.

app.use(
  '/content',
  guardContent,
  express.static(config.contentDir, {
    index: false,
    dotfiles: 'ignore',
    maxAge: '7d',
    setHeaders: (res, path) => {
      // config.json changes on every publish, so it must not be cached hard.
      if (path.endsWith('config.json')) res.setHeader('Cache-Control', 'public, max-age=30');
    },
  })
);

// Covers, link previews, the feed and what search engines ask for.
app.use(machineRoutes);

// --- frontend -------------------------------------------------------------

const hasBuild = existsSync(join(config.distDir, 'index.html'));

if (hasBuild) {
  app.use(
    express.static(config.distDir, {
      index: false,
      setHeaders: (res, path) => {
        // The build puts a hash of the contents in everything under /assets, so
        // a change is a new name and the old one can be kept for good.
        if (path.startsWith(join(config.distDir, 'assets'))) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          return;
        }
        // Everything else keeps its name when it changes, and whatever is
        // promised here is how long a browser goes on using the old one. The
        // pages, the service worker (which decides how push behaves), the
        // manifest and theme-init (which runs before paint) are checked every
        // time; pictures and sounds can be a day behind. They were given a year,
        // which is how long a redrawn icon would have taken to arrive.
        const always = /\.html$|\.webmanifest$|[\\/](sw|theme-init)\.js$/.test(path);
        res.setHeader('Cache-Control', always ? 'no-cache' : 'public, max-age=86400');
      },
    })
  );

  app.get('/admin', (_req, res) => res.sendFile(join(config.distDir, 'admin.html')));
  app.head('/admin', (_req, res) => res.sendFile(join(config.distDir, 'admin.html')));

  app.use(shellRoutes);
} else {
  app.get('/', (_req, res) => {
    res
      .status(503)
      .type('text/plain')
      .send('The frontend has not been built yet.\n\nRun:  npm run build\n');
  });
}

app.use(notFoundHandler);
app.use(errorHandler);

export const frontendIsBuilt = hasBuild;
export default app;
