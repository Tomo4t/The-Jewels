import { escapeHTML, textToHTML } from '../lib/dom.js';
import { t, currentLanguage, formatDateTime } from '../lib/i18n.js';
import { readJSON, KEYS } from '../lib/store.js';
import { buildHash } from '../router.js';
import api from '../lib/api.js';
import session from '../lib/session.js';

export function title() {
  return t('nav.home');
}

export function render() {
  return `
    <div class="home-layout">
      <section class="updates-box" id="updates" aria-labelledby="updates-heading">
        <h2 id="updates-heading" data-i18n="home.updates">${escapeHTML(t('home.updates'))}</h2>
        <div id="updates-text" class="updates-text">
          <div class="skeleton skeleton--text"></div>
          <div class="skeleton skeleton--text skeleton--short"></div>
        </div>
        <div class="updates-controls">
          <button type="button" id="update-prev" class="arrow-btn" data-sound="ui"
                  title="${escapeHTML(t('home.previousUpdate'))}"
                  aria-label="${escapeHTML(t('home.previousUpdate'))}">
            <img src="/images/arrow.svg" alt="" aria-hidden="true" class="arrow-icon arrow-icon--back">
          </button>
          <span id="update-counter" class="update-counter">—</span>
          <button type="button" id="update-next" class="arrow-btn" data-sound="ui"
                  title="${escapeHTML(t('home.nextUpdate'))}"
                  aria-label="${escapeHTML(t('home.nextUpdate'))}">
            <img src="/images/arrow.svg" alt="" aria-hidden="true" class="arrow-icon">
          </button>
        </div>
      </section>

      <div class="home-sections">
        <div class="home-pair">
          <section class="home-block continue-reading" id="continue" hidden></section>
          <section class="home-block latest-chapter" id="latest"></section>
        </div>
      </div>
    </div>
  `;
}

export async function mount() {
  const lang = currentLanguage();
  const abort = new AbortController();

  await Promise.all([mountUpdates(lang, abort.signal), mountChapterCards(lang)]);

  return () => abort.abort();
}

// --- updates --------------------------------------------------------------

async function mountUpdates(lang, signal) {
  const box = document.getElementById('updates-text');
  const counter = document.getElementById('update-counter');
  const prev = document.getElementById('update-prev');
  const next = document.getElementById('update-next');
  if (!box) return;

  let updates = [];
  try {
    ({ updates } = await api.updates(lang));
  } catch {
    updates = [];
  }
  if (signal.aborted) return;

  if (!updates.length) {
    box.innerHTML = `<p class="empty-note">${escapeHTML(t('home.noUpdates'))}</p>`;
    counter.textContent = '';
    prev.hidden = true;
    next.hidden = true;
    return;
  }

  let index = 0;

  const show = (nextIndex) => {
    index = Math.max(0, Math.min(nextIndex, updates.length - 1));
    const update = updates[index];

    box.classList.add('is-fading');
    window.setTimeout(() => {
      box.innerHTML = `
        ${update.date ? `<p class="update-date">${escapeHTML(formatDateTime(update.date))}</p>` : ''}
        <div class="update-message">${textToHTML(update.body, { links: true })}</div>
      `;
      box.classList.remove('is-fading');
    }, 140);

    counter.textContent = `${index + 1} / ${updates.length}`;
    prev.disabled = index === 0;
    next.disabled = index === updates.length - 1;
  };

  prev.addEventListener('click', () => show(index - 1), { signal });
  next.addEventListener('click', () => show(index + 1), { signal });
  show(0);
}

// --- latest chapter and continue reading ----------------------------------

/**
 * The account's copy first, the browser's as the fallback.
 *
 * A signed-out reader only ever has the browser copy. A signed-in one has
 * both, and the account is the one that survives cleared storage and carries
 * between devices — so it wins, and the local copy catches the case where the
 * request fails.
 */
async function savedProgress(lang) {
  const local = readJSON(KEYS.progress(lang), null);
  if (!session.loaded) await session.refresh();
  if (!session.isSignedIn) return local;

  try {
    const { progress } = await api.progress(lang);
    if (progress && progress.chapter) return { chapter: progress.chapter, page: progress.page };
  } catch (err) {
    console.warn('[home] could not read progress from the account', err);
  }
  return local;
}

function coverCard({ href, image, label, title: caption, alt, eager = false }) {
  return `
    <a class="cover-card" href="${href}">
      <img src="${escapeHTML(image)}" alt="${escapeHTML(alt)}" class="cover-img"
           width="480" height="711" decoding="async"
           ${eager ? 'fetchpriority="high"' : 'loading="lazy"'}>
      <span class="cover-title">
        <span class="cover-label">${escapeHTML(label)}</span>
        <span class="cover-name">${escapeHTML(caption)}</span>
      </span>
    </a>
  `;
}

async function mountChapterCards(lang) {
  const latestHost = document.getElementById('latest');
  const continueHost = document.getElementById('continue');

  let chapters = [];
  try {
    ({ chapters } = await api.chapters(lang));
  } catch {
    chapters = [];
  }

  // Latest chapter that can be opened. The list also carries the ones still
  // counting down, and offering one of those here sent people to a page that
  // told them to come back later.
  const out = chapters.filter((chapter) => chapter.released !== false && !chapter.archived);
  const latest = out[out.length - 1];
  if (latest && latestHost) {
    latestHost.innerHTML = coverCard({
      href: buildHash('reader', { lang, chapter: latest.number, page: 0 }),
      image: latest.cover,
      label: t('home.latestChapter'),
      title: latest.title,
      alt: latest.title,
      eager: true,
    });
  } else if (latestHost) {
    latestHost.innerHTML = `<p class="empty-note">${escapeHTML(t('chapters.empty'))}</p>`;
  }

  // Continue reading, only if there is saved progress that still exists
  const progress = await savedProgress(lang);
  if (!progress || !continueHost) return;

  const chapter = out.find((c) => c.number === Number(progress.chapter));
  if (!chapter || !chapter.pages) return;

  const page = Math.max(0, Math.min(Number(progress.page) || 0, chapter.pages - 1));

  // Finished that one: carrying on means the chapter after it, not the last
  // page of something already read.
  const following = out.find((c) => c.number > chapter.number);
  if (page === chapter.pages - 1 && following) {
    // Already on the page, as the latest: the same book twice helps nobody.
    if (following === latest) return;
    continueHost.hidden = false;
    continueHost.innerHTML = coverCard({
      href: buildHash('reader', { lang, chapter: following.number, page: 0 }),
      image: following.cover,
      label: t('reader.nextChapter'),
      title: following.title,
      alt: following.title,
    });
    return;
  }

  if (page === 0) return; // nothing meaningful to resume

  let detail;
  try {
    detail = await api.chapter(lang, chapter.number);
  } catch (err) {
    // Swallowing this silently made "continue reading quietly never appears"
    // indistinguishable from "there is nothing to continue".
    console.warn('[home] could not load the chapter to continue from', err);
    return;
  }

  continueHost.hidden = false;
  continueHost.innerHTML = coverCard({
    href: buildHash('reader', { lang, chapter: chapter.number, page }),
    image: detail.pages[page] || chapter.cover,
    label: t('home.continueReading'),
    title: `${chapter.title} — ${t('home.page')} ${page + 1}`,
    alt: `${chapter.title}, ${t('home.page')} ${page + 1}`,
  });
}

export default { render, mount, title };
