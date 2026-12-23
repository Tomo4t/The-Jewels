import { posix } from 'node:path';
import config from '../config.js';
import { isAdmin } from './auth.js';
import { isReleased, readChapterMeta } from '../services/content.js';

/**
 * Stands in front of the published files.
 *
 * The API refuses to list the pages of a chapter that is not out yet, but the
 * pages themselves are plain files with predictable names, and a static handler
 * serves whatever it is asked for. So anybody who could count could read next
 * month's chapter by editing a 2 into a 3. The same question the API asks --
 * is this out, and if not, are you the author -- is asked here, for the files.
 */

const CHAPTER_FILE = /^chapters\/([a-z]{2})\/chapter(\d{1,4})\/(?:page\d+\.\w+|meta\.json)$/;

/**
 * The path as the static handler is going to understand it.
 *
 * It decodes percent-escapes and collapses `..` and doubled slashes before
 * opening anything, so checking the raw URL would leave `chapter2/../chapter3`
 * and `chapter%33` as ways round.
 */
function resolvedPath(raw) {
  try {
    return posix.normalize(decodeURIComponent(raw)).replace(/^\/+/, '');
  } catch {
    return null;
  }
}

export async function guardContent(req, res, next) {
  const path = resolvedPath(req.path);
  if (path === null || path.includes('\0')) {
    res.status(400).end();
    return;
  }
  // Newsletter images, updates and config.json are public by nature.
  if (path !== 'chapters' && !path.startsWith('chapters/')) {
    next();
    return;
  }

  // Anything in there that is not a page or its metadata -- a half-written
  // upload, say -- is nobody's business.
  const match = CHAPTER_FILE.exec(path);
  const meta =
    match && config.languages.includes(match[1])
      ? await readChapterMeta(match[1], Number(match[2]))
      : null;
  if (!meta) {
    res.status(404).end();
    return;
  }

  if (meta.archived || !isReleased(meta)) {
    if (!isAdmin(req.user)) {
      res.status(404).end();
      return;
    }
    // The author's own preview must not be left in a shared cache on the way.
    res.set('Cache-Control', 'private, no-store');
    next();
    return;
  }

  // The API hands pages out with a version on the end that changes whenever the
  // chapter does, so a versioned copy can be kept for good and an edited page
  // is a new address. Without one, the browser has to check back.
  res.set(
    'Cache-Control',
    req.query.v ? 'public, max-age=31536000, immutable' : 'public, max-age=300'
  );
  next();
}
