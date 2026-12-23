/**
 * Turns the built site into one that needs no server.
 *
 *   npm run build && npm run export
 *
 * The server is started for a moment, asked for each page a reader could ask
 * it for, and the answers are written into dist/ as files. So the free copy has
 * the same covers, link previews, sitemap and feeds as the real one, made by the
 * same code, and there is nothing here to keep in step with it.
 *
 * It asks as a stranger would, which decides what goes in: a chapter that is
 * scheduled or archived is refused to a stranger, so it is never exported.
 */
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// Nothing about an export should touch a real database or need a real secret.
// The settings are read on import, so they come first.
const scratch = mkdtempSync(join(tmpdir(), 'jewels-export-'));
process.env.DATABASE_PATH = join(scratch, 'export.db');
process.env.SESSION_SECRET = randomBytes(32).toString('hex');
process.env.PUBLIC_ORIGIN ||= 'https://www.tomojw.com';

const { default: config } = await import('../server/config.js');
const { default: app } = await import('../server/app.js');

const { distDir, contentDir, languages } = config;
if (!existsSync(join(distDir, 'index.html'))) {
  console.error('There is no build to export. Run: npm run build');
  process.exit(1);
}

const server = await new Promise((ready) => {
  const listening = app.listen(0, '127.0.0.1', () => ready(listening));
});
const base = `http://127.0.0.1:${server.address().port}`;

async function ask(path, expected = 200) {
  const res = await fetch(base + path);
  if (res.status !== expected) throw new Error(`${path} answered ${res.status}, not ${expected}`);
  return Buffer.from(await res.arrayBuffer());
}

const written = [];
function save(file, body) {
  const target = join(distDir, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, body);
  written.push(file);
}

// Tells the app not to go looking for a server: see src/lib/api.js.
const page = async (path, expected) =>
  (await ask(path, expected))
    .toString('utf8')
    .replace('<!-- hosting -->', '<meta name="hosting" content="static" />');

try {
  // A free host serves /privacy from privacy.html, and 404.html for the rest.
  const pages = {};
  for (const name of ['chapters', 'contact', 'fanart', 'privacy', 'terms', 'signin', 'signup']) {
    pages[`${name}.html`] = await page(`/${name}`);
  }
  pages['404.html'] = await page('/there-is-no-such-page', 404);
  pages['index.html'] = await page('/');

  for (const file of ['robots.txt', 'sitemap.xml', 'feed.xml']) save(file, await ask(`/${file}`));

  rmSync(join(distDir, 'content'), { recursive: true, force: true });
  for (const shared of ['config.json', 'updates', 'newsletter']) {
    const from = join(contentDir, shared);
    if (existsSync(from)) cpSync(from, join(distDir, 'content', shared), { recursive: true });
  }

  let chapters = 0;
  for (const lang of languages) {
    save(`feed/${lang}.xml`, await ask(`/feed/${lang}.xml`));

    const list = JSON.parse(await ask(`/api/content/chapters?lang=${lang}`)).chapters;
    for (const { number, released } of list) {
      if (!released) continue;
      const chapter = JSON.parse(await ask(`/api/content/chapters/${lang}/${number}`));

      const files = [];
      for (const src of chapter.pages) {
        const [path] = src.split('?');
        save(path.slice(1), await ask(src));
        files.push(path.split('/').pop());
      }
      save(
        `content/chapters/${lang}/chapter${number}/meta.json`,
        `${JSON.stringify({
          title: chapter.title,
          description: chapter.description,
          publishedAt: chapter.releaseAt || chapter.publishedAt,
          pages: files.length,
          // By name, because the extension is not always the same.
          files,
        })}\n`
      );
      save(`covers/${lang}/${number}.webp`, await ask(`/covers/${lang}/${number}.webp`));
      save(`share/${lang}/${number}.jpg`, await ask(`/share/${lang}/${number}.jpg`));
      pages[`read/${lang}/${number}.html`] = await page(`/read/${lang}/${number}`);
      chapters += 1;
    }
  }

  // Last: the server above was reading dist/index.html to make all of these.
  for (const [file, body] of Object.entries(pages)) save(file, body);
  console.log(
    `Exported ${chapters} chapter(s), ${written.length} files, for ${config.publicOrigin}`
  );
} finally {
  server.close();
  rmSync(scratch, { recursive: true, force: true });
}
process.exit(0);
