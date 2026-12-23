import { Router } from 'express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import config, { absoluteUrl } from '../config.js';
import { asyncRoute } from '../middleware/errors.js';
import { isAdmin } from '../middleware/auth.js';
import { getChapter, listChapters } from '../services/content.js';
import { chapterImage } from '../services/images.js';

/**
 * Everything the site says to something that is not running its JavaScript.
 *
 * The app routes on the part of the address after the #, and that part is never
 * sent to a server. So a link to a chapter looked, to a chat app drawing a
 * preview or a search engine reading the page, exactly like a link to the front
 * page. /read/<language>/<chapter> is the same chapter at an address that can
 * be answered: it carries the chapter's own title and picture, and the app
 * takes over from there.
 */

// Two routers because of what sits between them: the pictures and feeds answer
// before the built files, and the page shell only for what those did not have.
export const machineRoutes = Router();
export const shellRoutes = Router();

const SITE = 'The Jewels';
const TAGLINE = 'An original webcomic by Tomo. Free, multilingual, and updated chapter by chapter.';
const LOCALES = { en: 'en_GB', ja: 'ja_JP', pl: 'pl_PL', es: 'es_ES', fr: 'fr_FR', ar: 'ar' };

/**
 * Routes the app also answers to as a plain path; src/main.js holds the other
 * half of this list. Anything else is a real 404 -- it used to be the front
 * page with a 200, which told search engines that every mistyped address and
 * every probe for wp-login.php was a page of this site.
 */
const APP_PATHS = new Set([
  '/',
  '/home',
  '/chapters',
  '/contact',
  '/fanart',
  '/privacy',
  '/terms',
  '/signin',
  '/signup',
]);

const escape = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );

const readPath = (lang, number) => `/read/${lang}/${number}`;
const shareImage = (lang, number) => absoluteUrl(`/share/${lang}/${number}.jpg`);
const isKnown = (lang, number) => config.languages.includes(lang) && /^[1-9]\d{0,3}$/.test(number);

/** What a reader could open right now, oldest first. */
const released = async (lang) =>
  (await listChapters(lang)).filter((chapter) => chapter.released && !chapter.archived);

/** When a chapter came out: a scheduled one arrived on its date, not when it was uploaded. */
const dateOf = (chapter) => {
  const at = new Date(chapter.releaseAt || chapter.publishedAt || NaN);
  return Number.isNaN(at.getTime()) ? null : at;
};

// --- the page shell -------------------------------------------------------

const SHARE_BLOCK = /<!-- share:start -->[\s\S]*?<!-- share:end -->/;

// Read once: the build does not change underneath a running server.
let shell = null;
const readShell = () => (shell ??= readFileSync(join(config.distDir, 'index.html'), 'utf8'));

function renderShell({ lang, title, description, path, image, index = true, noscript = '' }) {
  const heading = title ? `${title} · ${SITE}` : SITE;
  const url = absoluteUrl(path);
  const locale = LOCALES[lang] || LOCALES.en;

  const tags = [
    `<title>${escape(heading)}</title>`,
    `<meta name="description" content="${escape(description)}" />`,
    index
      ? `<link rel="canonical" href="${escape(url)}" />`
      : '<meta name="robots" content="noindex" />',
    `<meta property="og:type" content="${title ? 'article' : 'website'}" />`,
    `<meta property="og:site_name" content="${SITE}" />`,
    `<meta property="og:url" content="${escape(url)}" />`,
    `<meta property="og:title" content="${escape(title || SITE)}" />`,
    `<meta property="og:description" content="${escape(description)}" />`,
    `<meta property="og:image" content="${escape(image)}" />`,
    `<meta property="og:locale" content="${locale}" />`,
    // Twitter falls back to the og: tags for everything except this one.
    '<meta name="twitter:card" content="summary_large_image" />',
    `<link rel="alternate" type="application/rss+xml" title="${SITE}" href="/feed/${lang}.xml" />`,
  ];

  // Functions, not strings: a title containing "$&" is text, not a pattern.
  return readShell()
    .replace(SHARE_BLOCK, () => tags.join('\n    '))
    .replace('<html lang="en"', () => `<html lang="${lang}"`)
    .replace('</main>', () => `${noscript}</main>`);
}

/** The newest chapter stands for the site; the background art, until there is one. */
async function siteImage() {
  const latest = (await released(config.defaultLanguage)).at(-1);
  return latest
    ? shareImage(config.defaultLanguage, latest.number)
    : absoluteUrl('/images/HomeBackground.png');
}

async function sendShell(res, page, status = 200) {
  res
    .status(status)
    .set('Cache-Control', 'no-cache')
    .type('html')
    .send(
      renderShell({
        lang: config.defaultLanguage,
        description: TAGLINE,
        path: '/',
        image: page.image || (await siteImage()),
        ...page,
      })
    );
}

// --- pictures -------------------------------------------------------------

const picture = (kind, type) =>
  asyncRoute(async (req, res, next) => {
    const { lang, number } = req.params;
    if (!isKnown(lang, number)) return next();

    // The author sees everything. A reader sees the cover of a chapter that is
    // counting down, because the shelf shows it, and nothing of an archived one.
    const author = isAdmin(req.user);
    const chapter = (await listChapters(lang, { includeHidden: author })).find(
      (entry) => entry.number === Number(number)
    );
    if (!chapter || (kind === 'share' && !chapter.released)) return next();

    const image = await chapterImage(kind, lang, Number(number));
    if (!image) return next();

    const hidden = chapter.archived || !chapter.released;
    if (author && hidden) res.set('Cache-Control', 'private, no-store');
    else if (req.query.v) res.set('Cache-Control', 'public, max-age=31536000, immutable');
    else res.set('Cache-Control', 'public, max-age=3600');
    res.type(type).send(image);
  });

machineRoutes.get('/covers/:lang/:number.webp', picture('cover', 'webp'));
machineRoutes.get('/share/:lang/:number.jpg', picture('share', 'jpeg'));

// --- for machines ---------------------------------------------------------

machineRoutes.get('/robots.txt', (_req, res) => {
  // The API stays open: a search engine that runs the page needs it to see a
  // chapter at all.
  res
    .type('text/plain')
    .send(
      [
        'User-agent: *',
        'Disallow: /admin',
        'Disallow: /api/admin',
        '',
        `Sitemap: ${absoluteUrl('/sitemap.xml')}`,
        '',
      ].join('\n')
    );
});

machineRoutes.get(
  '/sitemap.xml',
  asyncRoute(async (_req, res) => {
    // number -> the languages it exists in, so each translation can point at
    // the others and a search engine offers people the one they read.
    const byNumber = new Map();
    for (const lang of config.languages) {
      for (const chapter of await released(lang)) {
        if (!byNumber.has(chapter.number)) byNumber.set(chapter.number, new Map());
        byNumber.get(chapter.number).set(lang, chapter);
      }
    }

    const urls = ['/', '/chapters', '/contact', '/privacy', '/terms'].map(
      (path) => `  <url><loc>${escape(absoluteUrl(path))}</loc></url>`
    );
    for (const [number, translations] of byNumber) {
      const alternates = [...translations.keys()].map(
        (lang) =>
          `    <xhtml:link rel="alternate" hreflang="${lang}" href="${escape(absoluteUrl(readPath(lang, number)))}" />`
      );
      for (const [lang, chapter] of translations) {
        const date = dateOf(chapter);
        urls.push(
          [
            '  <url>',
            `    <loc>${escape(absoluteUrl(readPath(lang, number)))}</loc>`,
            ...(date ? [`    <lastmod>${date.toISOString()}</lastmod>`] : []),
            ...(alternates.length > 1 ? alternates : []),
            '  </url>',
          ].join('\n')
        );
      }
    }

    res.set('Cache-Control', 'public, max-age=300').type('application/xml')
      .send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls.join('\n')}
</urlset>
`);
  })
);

/**
 * New chapters as a feed. It is how a good share of webcomic readers follow
 * anything, and it asks nobody for an account or an address.
 */
const feed = asyncRoute(async (req, res, next) => {
  const lang = req.params.lang || config.defaultLanguage;
  if (!config.languages.includes(lang)) return next();

  const items = (await released(lang))
    .slice(-30)
    .reverse()
    .map((chapter) => {
      const url = absoluteUrl(readPath(lang, chapter.number));
      const date = dateOf(chapter);
      const body =
        `<p><a href="${escape(url)}"><img src="${escape(absoluteUrl(chapter.cover))}" alt="${escape(chapter.title)}"></a></p>` +
        (chapter.description ? `<p>${escape(chapter.description)}</p>` : '');
      return [
        '    <item>',
        `      <title>${escape(chapter.title)}</title>`,
        `      <link>${escape(url)}</link>`,
        `      <guid isPermaLink="true">${escape(url)}</guid>`,
        ...(date ? [`      <pubDate>${date.toUTCString()}</pubDate>`] : []),
        `      <description>${escape(body)}</description>`,
        '    </item>',
      ].join('\n');
    });

  res.set('Cache-Control', 'public, max-age=300').type('application/rss+xml')
    .send(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${SITE}</title>
    <link>${escape(absoluteUrl('/'))}</link>
    <atom:link href="${escape(absoluteUrl(`/feed/${lang}.xml`))}" rel="self" type="application/rss+xml" />
    <description>${escape(TAGLINE)}</description>
    <language>${lang}</language>
${items.join('\n')}
  </channel>
</rss>
`);
});

machineRoutes.get('/feed.xml', feed);
machineRoutes.get('/feed/:lang.xml', feed);

// --- pages ----------------------------------------------------------------

/**
 * One chapter, at an address that can be shared.
 *
 * With scripts off, the pages are simply there, one after another: a comic is
 * a list of pictures, and that much never needed an app.
 */
shellRoutes.get(
  '/read/:lang/:number',
  asyncRoute(async (req, res) => {
    const { lang, number } = req.params;
    if (!isKnown(lang, number)) return sendShell(res, { index: false }, 404);

    let chapter;
    try {
      chapter = await getChapter(lang, Number(number));
    } catch (err) {
      // The app explains either case properly once it starts. All this has to
      // get right is the status, and not previewing what is not out.
      return sendShell(res, { lang, index: false }, err.status === 403 ? 200 : 404);
    }

    const pages = chapter.pages
      .map(
        (src, i) =>
          `<img src="${escape(src)}" alt="${i + 1} / ${chapter.pages.length}" loading="lazy">`
      )
      .join('');

    return sendShell(res, {
      lang,
      title: chapter.title,
      description: chapter.description || TAGLINE,
      path: readPath(lang, number),
      image: shareImage(lang, number),
      noscript: `<noscript><h1>${escape(chapter.title)}</h1>${pages}</noscript>`,
    });
  })
);

/** Everything the static files did not answer. */
shellRoutes.use(
  asyncRoute(async (req, res, next) => {
    const readOnly = req.method === 'GET' || req.method === 'HEAD';
    if (!readOnly || /^\/(api|content)\//.test(req.path)) return next();

    const path = req.path.replace(/\/+$/, '') || '/';
    if (APP_PATHS.has(path)) {
      return sendShell(res, { path: path === '/home' ? '/' : path });
    }

    // A file that is not there is a missing file. Handing back a web page
    // instead is what turned "you have last week's version open" into a script
    // error with no explanation.
    if (/\.\w+$/.test(path)) return res.status(404).type('text/plain').send('Not found.\n');

    return sendShell(res, { index: false }, 404);
  })
);
