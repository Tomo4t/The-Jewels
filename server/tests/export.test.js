import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

test('the free copy has everything a reader can see, and nothing they cannot', async (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'jewels-export-test-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const contentDir = join(sandbox, 'content');
  const distDir = join(sandbox, 'dist');
  mkdirSync(distDir, { recursive: true });
  copyFileSync(join(root, 'index.html'), join(distDir, 'index.html'));

  const page = await sharp({ create: { width: 90, height: 130, channels: 3, background: '#35a' } })
    .webp()
    .toBuffer();
  const chapters = [
    { title: 'Out' },
    { title: 'Scheduled', releaseAt: new Date(Date.now() + 86_400_000).toISOString() },
    { title: 'Archived', archived: true },
    { title: 'Also out' },
  ];
  chapters.forEach((meta, i) => {
    const dir = join(contentDir, 'chapters', 'en', `chapter${i + 1}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'meta.json'), JSON.stringify({ pages: 1, ...meta }));
    writeFileSync(join(dir, 'page0.webp'), page);
  });
  writeFileSync(
    join(contentDir, 'config.json'),
    JSON.stringify({ languages: { en: { chapters: chapters.length } } })
  );

  execFileSync(process.execPath, [join(root, 'scripts/export-static.js')], {
    cwd: sandbox,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      CONTENT_DIR: contentDir,
      DIST_DIR: distDir,
      PUBLIC_ORIGIN: 'https://comic.test',
    },
  });

  const read = (file) => readFileSync(join(distDir, file), 'utf8');
  for (const n of [1, 4]) {
    assert.match(read(`read/en/${n}.html`), new RegExp(`share/en/${n}\\.jpg`));
    const meta = JSON.parse(read(`content/chapters/en/chapter${n}/meta.json`));
    assert.deepEqual(meta.files, ['page0.webp']);
    for (const file of [
      `content/chapters/en/chapter${n}/page0.webp`,
      `covers/en/${n}.webp`,
      `share/en/${n}.jpg`,
    ]) {
      assert.ok(existsSync(join(distDir, file)), file);
    }
  }
  for (const n of [2, 3]) {
    for (const path of [
      `content/chapters/en/chapter${n}`,
      `covers/en/${n}.webp`,
      `share/en/${n}.jpg`,
      `read/en/${n}.html`,
    ]) {
      assert.ok(!existsSync(join(distDir, path)), `${path} should not have been exported`);
    }
  }

  // Every page has to say there is no server, or it will go looking for one.
  for (const file of ['index.html', '404.html', 'privacy.html', 'read/en/1.html']) {
    assert.match(read(file), /<meta name="hosting" content="static"/, file);
  }
  assert.match(read('404.html'), /noindex/);
  assert.match(read('sitemap.xml'), /https:\/\/comic\.test\/read\/en\/4</);
  assert.doesNotMatch(read('sitemap.xml') + read('feed.xml'), /Scheduled|Archived|\/en\/[23]/);
});
