import { join } from 'node:path';
import sharp from 'sharp';
import config from '../config.js';
import { chapterPageFiles, chapterVersion } from './content.js';

/**
 * The two derived pictures of a chapter.
 *
 * `cover` is the first page at the size a shelf shows it. The page itself is up
 * to 1800px wide, and a shelf of them was a full-size download per book to fill
 * a slot 200px across.
 *
 * `share` is the card a chat app or a social site draws when somebody pastes a
 * link: landscape, 1200x630, JPEG. A comic page is a portrait WebP, which those
 * crop to a strip of somebody's forehead or refuse to draw at all.
 */

const COVER_WIDTH = 480;
const SHARE = { width: 1200, height: 630 };

const RENDER = {
  cover: (file) =>
    sharp(file)
      .rotate()
      .resize({ width: COVER_WIDTH, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer(),

  // The page whole in the middle, over a blurred and dimmed copy of itself, so
  // the card is filled whatever shape the page is.
  share: async (file) => {
    const page = await sharp(file)
      .rotate()
      .resize({ height: SHARE.height - 40, width: SHARE.width - 80, fit: 'inside' })
      .toBuffer();
    return sharp(file)
      .rotate()
      .resize({ ...SHARE, fit: 'cover' })
      .blur(28)
      .modulate({ brightness: 0.7 })
      .flatten({ background: '#2c1e00' })
      .composite([{ input: page, gravity: 'centre' }])
      .jpeg({ quality: 82 })
      .toBuffer();
  },
};

/**
 * Rendered once and kept, oldest dropped first. The promise is what is stored,
 * so twenty readers arriving at a new chapter together wait on one render
 * rather than starting twenty.
 */
const MAX_KEPT = 150;
const kept = new Map();

export async function chapterImage(kind, lang, number) {
  const [first] = await chapterPageFiles(lang, number);
  if (!first) return null;

  const key = `${kind}/${lang}/${number}/${await chapterVersion(lang, number)}`;
  const hit = kept.get(key);
  if (hit) return hit;

  const file = join(config.contentDir, 'chapters', lang, `chapter${number}`, first);
  const rendering = RENDER[kind](file);
  kept.set(key, rendering);
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value);

  try {
    return await rendering;
  } catch (err) {
    // A page caught halfway through being replaced should be tried again next
    // time, not remembered as broken.
    kept.delete(key);
    throw err;
  }
}
