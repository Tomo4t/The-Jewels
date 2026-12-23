import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

/**
 * What the site hands to anything that is not running its JavaScript -- a chat
 * app drawing a preview, a search engine, a feed reader -- and what it refuses
 * to hand to somebody guessing at addresses.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const sandbox = mkdtempSync(join(tmpdir(), 'jewels-pages-'));
const contentDir = join(sandbox, 'content');
const distDir = join(sandbox, 'dist');
const chapterDir = (lang, n) => join(contentDir, 'chapters', lang, `chapter${n}`);

const FUTURE = new Date(Date.now() + 86_400_000).toISOString();
const PAST = '2026-03-04T12:00:00.000Z';

const CHAPTERS = [
  ['en', 1, { title: 'One & "Only" <b>', description: 'It begins.', publishedAt: PAST }],
  ['en', 2, { title: 'Held back', releaseAt: FUTURE, publishedAt: PAST }],
  ['en', 3, { title: 'Put away', archived: true, publishedAt: PAST }],
  ['ja', 1, { title: '最初の宝石', publishedAt: PAST }],
];

mkdirSync(join(distDir, 'assets'), { recursive: true });
// The page as it is written, so a marker lost from it fails here.
copyFileSync(join(root, 'index.html'), join(distDir, 'index.html'));
writeFileSync(join(distDir, 'assets', 'main-abc123.js'), '/* built */');
writeFileSync(join(distDir, 'sw.js'), '/* worker */');

process.env.NODE_ENV = 'test';
process.env.DATABASE_PATH = join(sandbox, 'test.db');
process.env.CONTENT_DIR = contentDir;
process.env.DIST_DIR = distDir;
process.env.PUBLIC_ORIGIN = 'https://comic.test';
process.env.SESSION_SECRET = 'test-secret-that-is-definitely-long-enough-for-tests';
process.env.AUTH_RATE_LIMIT = '500';

let server;
let port;
let author = '';

const get = async (path, headers = {}) => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers, redirect: 'manual' });
  const body = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, body, text: body.toString('utf8') };
};

/** Sends the path exactly as written; fetch would tidy the dots away first. */
const getRaw = (path) =>
  new Promise((done, fail) => {
    http
      .get({ host: '127.0.0.1', port, path }, (res) => {
        res.resume();
        res.on('end', () => done(res.statusCode));
      })
      .on('error', fail);
  });

before(async () => {
  const page = await sharp({
    create: { width: 900, height: 1333, channels: 3, background: '#3355aa' },
  })
    .webp()
    .toBuffer();

  for (const [lang, n, meta] of CHAPTERS) {
    mkdirSync(chapterDir(lang, n), { recursive: true });
    writeFileSync(join(chapterDir(lang, n), 'meta.json'), JSON.stringify({ pages: 2, ...meta }));
    for (const i of [0, 1]) writeFileSync(join(chapterDir(lang, n), `page${i}.webp`), page);
  }
  writeFileSync(
    join(contentDir, 'config.json'),
    JSON.stringify({ languages: { en: { chapters: 3 }, ja: { chapters: 1 } } })
  );

  const { default: app } = await import('../app.js');
  await new Promise((ready) => {
    server = app.listen(0, ready);
  });
  port = server.address().port;

  // The first account on a new site is the author's.
  const res = await fetch(`http://127.0.0.1:${port}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'author', password: 'a-long-enough-password' }),
  });
  author = res.headers.getSetCookie()[0].split(';')[0];
});

after(() => {
  server?.close();
  rmSync(sandbox, { recursive: true, force: true });
});

describe('the files of a chapter', () => {
  test('a chapter that is out can be read', async () => {
    assert.equal((await get('/content/chapters/en/chapter1/page0.webp')).status, 200);
  });

  test('one that is not out, or was put away, cannot be read by guessing', async () => {
    for (const n of [2, 3]) {
      for (const file of ['page0.webp', 'page1.webp', 'meta.json']) {
        const { status } = await get(`/content/chapters/en/chapter${n}/${file}`);
        assert.equal(status, 404, `chapter${n}/${file}`);
      }
    }
  });

  test('nor by writing the address in a way the guard might not recognise', async () => {
    for (const path of [
      '/content/chapters/en/chapter1/../chapter2/page1.webp',
      '/content/chapters/en/chapter%32/page1.webp',
      '/content//chapters/en/chapter2/page1.webp',
      '/content/./chapters/en/chapter2/page1.webp',
      '/content/x/../chapters/en/chapter2/page1.webp',
      '/content/chapters/en/chapter1/%2e%2e/chapter2/page1.webp',
      '/content/chapters%2fen%2fchapter2%2fpage1.webp',
      '/CONTENT/chapters/en/chapter2/page1.webp',
      '/content/chapters/en/chapter02/page1.webp',
      '/content/chapters/en/chapter2/page1.webp%00',
    ]) {
      assert.notEqual(await getRaw(path), 200, path);
    }
  });

  test('the author can still see it, and nothing in between may keep a copy', async () => {
    const seen = await get('/content/chapters/en/chapter2/page0.webp', { cookie: author });
    assert.equal(seen.status, 200);
    assert.match(seen.headers.get('cache-control'), /private, no-store/);
  });

  test('changing a chapter changes the address of its pages', async () => {
    const pages = async () => JSON.parse((await get('/api/content/chapters/en/1')).text).pages;
    const first = await pages();
    assert.match(first[0], /\/page0\.webp\?v=\w+$/);
    assert.match((await get(first[0])).headers.get('cache-control'), /immutable/);

    const later = new Date(Date.now() + 5000);
    utimesSync(join(chapterDir('en', 1), 'meta.json'), later, later);
    assert.notEqual((await pages())[0], first[0]);
  });
});

describe('covers', () => {
  test('the shelf points at a small picture that exists, whatever the page format', async () => {
    const { chapters } = JSON.parse((await get('/api/content/chapters?lang=en')).text);
    assert.deepEqual(
      chapters.map((chapter) => chapter.number),
      [1, 2]
    );
    for (const { cover } of chapters) {
      const { status, headers, body } = await get(cover);
      assert.equal(status, 200, cover);
      assert.equal(headers.get('content-type'), 'image/webp');
      assert.equal((await sharp(body).metadata()).width, 480);
    }
  });

  test('an archived chapter has no cover for a reader', async () => {
    assert.equal((await get('/covers/en/3.webp')).status, 404);
    assert.equal((await get('/covers/en/3.webp', { cookie: author })).status, 200);
  });

  test('the link preview is a landscape JPEG, and only for what is out', async () => {
    const { headers, body } = await get('/share/en/1.jpg');
    assert.equal(headers.get('content-type'), 'image/jpeg');
    const { width, height, format } = await sharp(body).metadata();
    assert.deepEqual([width, height, format], [1200, 630, 'jpeg']);
    assert.equal((await get('/share/en/2.jpg')).status, 404);
    assert.equal((await get('/share/en/99.jpg')).status, 404);
    assert.equal((await get('/share/zz/1.jpg')).status, 404);
  });
});

describe('a link to a chapter', () => {
  test('previews as that chapter', async () => {
    const { status, text } = await get('/read/en/1');
    assert.equal(status, 200);
    assert.match(text, /<title>One &amp; &quot;Only&quot; &lt;b&gt; · The Jewels<\/title>/);
    assert.match(text, /property="og:image" content="https:\/\/comic\.test\/share\/en\/1\.jpg"/);
    assert.match(text, /rel="canonical" href="https:\/\/comic\.test\/read\/en\/1"/);
    assert.match(text, /name="description" content="It begins\."/);
    // One of each: what the server wrote replaced what was there.
    for (const tag of [/<title>/g, /og:title/g, /og:image"/g, /rel="canonical"/g]) {
      assert.equal(text.match(tag).length, 1, String(tag));
    }
    assert.doesNotMatch(text, /<b>/);
  });

  test('is in the language of the chapter', async () => {
    const { text } = await get('/read/ja/1');
    assert.match(text, /<html lang="ja"/);
    assert.match(text, /content="ja_JP"/);
  });

  test('gives away nothing about one that is not out', async () => {
    for (const [path, expected] of [
      ['/read/en/2', 200],
      ['/read/en/3', 404],
      ['/read/en/99', 404],
      ['/read/zz/1', 404],
      ['/read/en/abc', 404],
    ]) {
      const { status, text } = await get(path);
      assert.equal(status, expected, path);
      assert.match(text, /noindex/, path);
      assert.doesNotMatch(text, /Held back|Put away|page0/, path);
    }
  });
});

describe('addresses', () => {
  test('the ones the app knows are pages, and the rest are not', async () => {
    for (const path of ['/', '/chapters', '/privacy', '/privacy/', '/?ref=somewhere']) {
      assert.equal((await get(path)).status, 200, path);
    }
    for (const path of ['/wp-login.php', '/nothing', '/assets/main-old.js', '/.env']) {
      assert.equal((await get(path)).status, 404, path);
    }
    // A missing script must not come back as a web page.
    const gone = await get('/assets/main-old.js');
    assert.match(gone.headers.get('content-type'), /text\/plain/);
  });

  test('only names that change with their contents are kept for good', async () => {
    const cache = async (path) => (await get(path)).headers.get('cache-control');
    assert.match(await cache('/assets/main-abc123.js'), /immutable/);
    assert.equal(await cache('/sw.js'), 'no-cache');
    assert.equal(await cache('/'), 'no-cache');
  });

  test('robots.txt is one, and points at the sitemap', async () => {
    const { headers, text } = await get('/robots.txt');
    assert.match(headers.get('content-type'), /text\/plain/);
    assert.match(text, /Sitemap: https:\/\/comic\.test\/sitemap\.xml/);
  });

  test('the sitemap lists what is out, with its translations', async () => {
    const { text } = await get('/sitemap.xml');
    assert.match(text, /<loc>https:\/\/comic\.test\/read\/en\/1<\/loc>/);
    assert.match(text, /hreflang="ja" href="https:\/\/comic\.test\/read\/ja\/1"/);
    assert.doesNotMatch(text, /read\/en\/[23]/);
  });

  test('the feed carries what is out and survives awkward titles', async () => {
    const { headers, text } = await get('/feed.xml');
    assert.match(headers.get('content-type'), /application\/rss\+xml/);
    assert.equal(text.match(/<item>/g).length, 1);
    assert.match(text, /<title>One &amp; &quot;Only&quot; &lt;b&gt;<\/title>/);
    assert.match(text, /<pubDate>Wed, 04 Mar 2026 12:00:00 GMT<\/pubDate>/);
    assert.match((await get('/feed/ja.xml')).text, /最初の宝石/);
    assert.equal((await get('/feed/zz.xml')).status, 404);
  });
});
