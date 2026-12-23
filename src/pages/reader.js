import { escapeHTML, announce, prefersReducedMotion } from '../lib/dom.js';
import { t, currentLanguage, formatDateTime, LANGUAGES, LANGUAGE_NAMES } from '../lib/i18n.js';
import { read, write, writeJSON, KEYS } from '../lib/store.js';
import { play } from '../lib/sound.js';
import { syncHash, buildHash, navigate } from '../router.js';
import api, { ApiError, isApiAvailable } from '../lib/api.js';
import session from '../lib/session.js';
import { mountComments } from '../components/comments.js';
import { toastError, toastSuccess } from '../components/toast.js';

/**
 * The chapter reader.
 *
 * Three presentations over the same page list:
 *   flip   — a book with turning sheets (sheet k carries pages 2k and 2k+1)
 *   scroll — a continuous webcomic column
 *   card   — one page at a time, sliding sideways
 *
 * Images are lazy: only pages near the current position are given a `src`, so
 * opening a 40-page chapter no longer pulls 40 images down at once.
 */

const MODES = ['flip', 'scroll', 'card'];
const PRELOAD_RADIUS = 2;

/**
 * Focus mode sizes a page to the whole window, which is the right default and
 * not always what somebody wants -- a full-height page on a 27" monitor is a
 * lot of comic to hold in one eyeful. The slider scales it back down; 100 is
 * the window, and there is nothing above it because past that the page would
 * be bigger than the screen it has to fit in.
 */
const ZOOM_MIN = 50;
const ZOOM_MAX = 100;

function storedZoom() {
  const value = Number(read(KEYS.readerZoom, ZOOM_MAX));
  if (!Number.isFinite(value)) return ZOOM_MAX;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value)));
}

function applyZoom(percent) {
  // On the wrapper rather than on .book, so the pane, the sheets and the
  // scrolling column all read the same number.
  document.querySelector('.reader-wrapper')?.style.setProperty('--reader-zoom', percent / 100);
}

/**
 * How a chapter opens for somebody who has never picked a mode.
 *
 * An open book is two pages wide, so on a phone each of them gets half the
 * screen -- about the size of a playing card, with lettering to match. A column
 * gives a page the full width, which is how a comic is read on a phone anyway.
 */
const defaultMode = () => (window.matchMedia('(max-width: 640px)').matches ? 'scroll' : 'flip');

let state = null;
// Counts the chapters asked for, so an answer that arrives after the reader has
// already asked for another one can tell that it is late.
let asked = 0;

export function title(params) {
  return state?.chapter?.title || `${t('chapters.chapter', { n: params.chapter || 1 })}`;
}

/**
 * Which languages this chapter number does exist in.
 *
 * Only ever called on the way to an error page, so four extra requests are
 * four requests nobody is waiting on in the normal case -- and they turn "this
 * page is missing" into "it is in English and Polish", which is the difference
 * between a dead end and a door.
 */
async function languagesWithChapter(number, except) {
  const others = LANGUAGES.filter((code) => code !== except);
  const found = await Promise.all(
    others.map(async (code) => {
      try {
        const { chapters } = await api.chapters(code);
        return chapters.some((chapter) => Number(chapter.number) === number) ? code : null;
      } catch {
        return null;
      }
    })
  );
  return found.filter(Boolean);
}

export async function render(params) {
  const lang = params.lang && params.lang.length === 2 ? params.lang : currentLanguage();
  const number = Number(params.chapter) || 1;
  asked += 1;
  const ticket = asked;

  let chapter;
  try {
    chapter = await api.chapter(lang, number);
  } catch (err) {
    // A chapter with a date still to come answers 403 rather than 404, because
    // it does exist -- saying "not found" to someone who followed a countdown
    // would read as the page being broken.
    setFocus(false);
    const notOut = err instanceof ApiError && err.code === 'not_released_yet';
    const when = notOut && err.details?.releaseAt ? formatDateTime(err.details.releaseAt) : null;

    // Missing here is not the same as missing everywhere. Switching the site
    // to a language a chapter has not been translated into used to land on a
    // flat "not found", which reads as the site being broken rather than the
    // chapter simply not existing yet in that language.
    const elsewhere = notOut ? [] : await languagesWithChapter(number, lang);

    const heading = elsewhere.length
      ? t('reader.notTranslated', { language: LANGUAGE_NAMES[lang] || lang })
      : t(notOut ? 'reader.notOutYet' : 'reader.notFound');

    return `
      <div class="reader-missing">
        <h2>${escapeHTML(heading)}</h2>
        ${when ? `<p>${escapeHTML(t('reader.outOn', { date: when }))}</p>` : ''}
        ${elsewhere
          .map(
            (code) =>
              `<a class="button button--primary" href="${buildHash('reader', {
                lang: code,
                chapter: number,
                page: 0,
              })}">${escapeHTML(
                t('reader.readIn', { language: LANGUAGE_NAMES[code] || code })
              )}</a>`
          )
          .join('')}
        <a class="button" href="${buildHash('chapters')}">${escapeHTML(t('reader.backToChapters'))}</a>
      </div>
    `;
  }

  // Two quick presses of "next" and the first answer can come in second. The
  // router is already not going to show it, and it must not become the state
  // that the chapter now on screen is reading from.
  if (ticket !== asked) return '';

  const total = chapter.pages.length;
  const startPage = Math.max(0, Math.min(Number(params.page) || 0, Math.max(0, total - 1)));
  const savedMode = read(KEYS.readerMode, null);
  const mode = MODES.includes(savedMode) ? savedMode : defaultMode();

  state = { lang, number, chapter, total, page: startPage, mode, cleanups: [] };

  const modeButton = (id, value, label, icon) => `
    <button type="button" id="mode-${id}" class="mode-btn ${mode === value ? 'active' : ''}"
            data-mode="${value}" data-sound="ui"
            title="${escapeHTML(label)}" aria-label="${escapeHTML(label)}"
            aria-pressed="${mode === value}">
      <img src="/images/${icon}" alt="" aria-hidden="true">
    </button>`;

  return `
    <div class="reader-wrapper" data-mode="${mode}">
      <div class="reader-toolbar">
        <h1 class="reader-title">${escapeHTML(chapter.title)}</h1>

        <div class="reader-controls">
          <div class="reader-toggle" role="group" aria-label="${escapeHTML(t('reader.comicMode'))}">
            ${modeButton('comic', 'flip', t('reader.comicMode'), 'open-page.svg')}
            ${modeButton('scroll', 'scroll', t('reader.scrollMode'), 'scroll.svg')}
            ${modeButton('card', 'card', t('reader.cardMode'), 'card.svg')}
          </div>

          <button type="button" id="focus-btn" class="mode-btn focus-btn" data-sound="ui"
                  title="${escapeHTML(t('reader.focusMode'))}"
                  aria-label="${escapeHTML(t('reader.focusMode'))}" aria-pressed="false">
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path class="focus-out" d="M4 9V5h5M20 9V5h-5M4 15v4h5M20 15v4h-5" />
              <path class="focus-in" d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
            </svg>
          </button>
        </div>
      </div>

      <div class="book" id="book" data-mode="${mode}"></div>

      <p class="page-indicator" id="page-indicator" aria-live="polite">
        ${escapeHTML(t('reader.pageOf', { current: startPage + 1, total }))}
      </p>

      <div class="reader-zoom">
        <input type="range" id="zoom-range" class="reader-zoom-range"
               min="${ZOOM_MIN}" max="${ZOOM_MAX}" step="1" value="${storedZoom()}"
               title="${escapeHTML(t('reader.zoom'))}"
               aria-label="${escapeHTML(t('reader.zoom'))}">
      </div>
    </div>

    <nav class="chapter-nav" id="chapter-nav" aria-label="${escapeHTML(t('chapters.title'))}"></nav>

    <section class="comments-section" id="comments-section" aria-labelledby="comments-heading">
      <h2 id="comments-heading">${escapeHTML(t('comments.title'))}</h2>
      <div id="comments-root"><div class="skeleton skeleton--block"></div></div>
    </section>
  `;
}

export async function mount(params, outlet) {
  if (!state || !document.getElementById('book')) return () => {};

  renderMode(state.mode);
  bindToolbar();
  const unbindInput = bindInput();
  if (inFocus()) {
    // Carried over from the chapter before: see advance().
    keepFocus = false;
    markFocusButton(true);
    watchIdle();
  }

  // Neither of these is waited for. The comic is ready now, and until this
  // returns there is nothing the router can call to take the listeners above
  // off again -- so waiting on the comments left a window in which leaving the
  // page left the arrow keys behind.
  drawChapterNav();
  let left = false;
  let unmountComments = null;
  mountComments(document.getElementById('comments-root'), {
    lang: state.lang,
    chapter: state.number,
  })
    .then((unmount) => {
      if (left) unmount?.();
      else unmountComments = unmount;
    })
    .catch((err) => console.error('[reader] the comments could not be shown', err));

  void params;
  void outlet;

  return () => {
    left = true;
    unbindInput();
    unmountComments?.();
    runCleanups();
    state = null;
  };
}

// --- the chapters either side ---------------------------------------------

/**
 * Previous, share, next.
 *
 * A chapter used to simply stop. The way on was back up to the bar, onto the
 * shelf, and working out which one you had just read.
 */
async function drawChapterNav() {
  const here = state;
  let chapters = [];
  try {
    ({ chapters } = await api.chapters(here.lang));
  } catch {
    chapters = [];
  }
  if (state !== here) return;

  const shelf = chapters.filter((chapter) => !chapter.archived);
  const readable = shelf.filter((chapter) => chapter.released !== false);
  here.previous = readable.filter((chapter) => chapter.number < here.number).at(-1) || null;
  here.next = readable.find((chapter) => chapter.number > here.number) || null;
  const coming = shelf.find(
    (chapter) => chapter.released === false && chapter.number > here.number
  );

  const nav = document.getElementById('chapter-nav');
  if (!nav) return;

  const step = (chapter, label, side) => `
    <a class="chapter-step chapter-step--${side}" data-sound="ui"
       href="${buildHash('reader', { lang: here.lang, chapter: chapter.number, page: 0 })}">
      <img src="${escapeHTML(chapter.cover)}" alt="" width="480" height="711"
           loading="lazy" decoding="async">
      <span class="chapter-step-text">
        <span class="chapter-step-label">${escapeHTML(label)}</span>
        <span class="chapter-step-title">${escapeHTML(chapter.title)}</span>
      </span>
    </a>`;

  const note = (label, text) => `
    <p class="chapter-step chapter-step--next chapter-step--note">
      <span class="chapter-step-text">
        ${label ? `<span class="chapter-step-label">${escapeHTML(label)}</span>` : ''}
        <span>${escapeHTML(text)}</span>
      </span>
    </p>`;

  let onward = '';
  if (here.next) onward = step(here.next, t('reader.nextChapter'), 'next');
  else if (coming) {
    const when = coming.releaseAt ? formatDateTime(coming.releaseAt) : '';
    onward = note(t('chapters.comingSoon'), [coming.title, when].filter(Boolean).join(' · '));
  } else if (readable.length) onward = note('', t('reader.caughtUp'));

  nav.innerHTML = `
    ${here.previous ? step(here.previous, t('reader.previousChapter'), 'previous') : ''}
    <button type="button" class="button chapter-share" id="share-btn" data-sound="ui">
      ${escapeHTML(t('reader.share'))}
    </button>
    ${onward}`;
  nav.querySelector('#share-btn').addEventListener('click', shareChapter);
  drawColumnEnd();
}

/** The way on, at the bottom of the column, for a reader who scrolled to it. */
function drawColumnEnd() {
  const column = document.getElementById('Wepcomic-inner');
  if (!column || !state?.next || column.querySelector('.column-end')) return;
  column.insertAdjacentHTML(
    'beforeend',
    `<a class="column-end" data-sound="ui" href="${buildHash('reader', {
      lang: state.lang,
      chapter: state.next.number,
      page: 0,
    })}">
      <span class="chapter-step-label">${escapeHTML(t('reader.nextChapter'))}</span>
      <span class="chapter-step-title">${escapeHTML(state.next.title)}</span>
    </a>`
  );
  column.querySelector('.column-end').addEventListener('click', () => {
    keepFocus = inFocus();
  });
}

/** Turning past the last page opens the next chapter, if it is out. */
function advance() {
  if (!state?.next) return;
  keepFocus = inFocus();
  play('flip');
  navigate('reader', { lang: state.lang, chapter: state.next.number, page: 0 });
}

/**
 * The phone's own share sheet where there is one, the clipboard otherwise.
 *
 * The address is /read/..., not the one in the bar: everything after a # stays
 * in the browser, so that link previews as the front page wherever it is pasted.
 */
async function shareChapter() {
  const { lang, number, chapter } = state;
  const url = isApiAvailable()
    ? `${window.location.origin}/read/${lang}/${number}`
    : `${window.location.origin}/${buildHash('reader', { lang, chapter: number, page: 0 })}`;

  if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share({ title: chapter.title, url });
      return;
    } catch (err) {
      // Closing the sheet is an answer, not a failure.
      if (err.name === 'AbortError') return;
    }
  }

  try {
    await navigator.clipboard.writeText(url);
    toastSuccess(t('reader.linkCopied'));
  } catch {
    toastError(t('reader.linkNotCopied'));
  }
}

// --- shared helpers -------------------------------------------------------

function runCleanups() {
  for (const fn of state?.cleanups || []) {
    try {
      fn();
    } catch {
      /* a listener that is already gone is fine */
    }
  }
  if (state) state.cleanups = [];
}

function setPage(page, { announcePage = false } = {}) {
  if (!state) return;
  state.page = Math.max(0, Math.min(page, state.total - 1));

  const indicator = document.getElementById('page-indicator');
  const label = t('reader.pageOf', { current: state.page + 1, total: state.total });
  if (indicator) indicator.textContent = label;
  if (announcePage) announce(label);

  rememberProgress(state.lang, state.number, state.page);
  syncHash('reader', { lang: state.lang, chapter: state.number, page: state.page });
  updateLazyImages();
}

/**
 * Where the reader is, in the browser and — when signed in — on the account.
 *
 * The browser copy is the only one a signed-out reader has. The account copy
 * survives a browser that clears its storage and follows the reader from a
 * phone to a desktop, which is what makes "continue reading" dependable
 * rather than a thing that quietly stops appearing.
 *
 * Turning a page fires this constantly, so the network half is held back
 * until the reader settles.
 */
let progressTimer = null;

function rememberProgress(lang, chapter, page) {
  writeJSON(KEYS.progress(lang), { chapter, page });
  if (!session.isSignedIn) return;

  window.clearTimeout(progressTimer);
  progressTimer = window.setTimeout(() => {
    // Losing a bookmark is not worth interrupting anybody over.
    api.saveProgress(lang, chapter, page).catch(() => {});
  }, 1500);
}

/** Gives a `src` only to images near the current page, and drops far ones. */
function updateLazyImages() {
  const book = document.getElementById('book');
  if (!book || state.mode === 'scroll') return;

  book.querySelectorAll('img[data-src]').forEach((img) => {
    const index = Number(img.closest('[data-index]')?.dataset.index ?? -1);
    if (Math.abs(index - state.page) <= PRELOAD_RADIUS) {
      if (!img.src) img.src = img.dataset.src;
    }
  });
}

function pageElement(index, className, extraStyle = '') {
  const src = state.chapter.pages[index];
  return `
    <div class="${className}" data-index="${index}" style="${extraStyle}">
      <img data-src="${escapeHTML(src)}" alt="${escapeHTML(
        t('reader.pageOf', { current: index + 1, total: state.total })
      )}" class="page-iner" decoding="async" draggable="false">
    </div>`;
}

// --- mode rendering -------------------------------------------------------

function renderMode(mode) {
  const book = document.getElementById('book');
  const wrapper = document.querySelector('.reader-wrapper');
  if (!book) return;

  runCleanups();
  state.mode = mode;
  book.dataset.mode = mode;
  wrapper?.setAttribute('data-mode', mode);

  document.querySelectorAll('.mode-btn').forEach((btn) => {
    const active = btn.dataset.mode === mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  book.replaceChildren();
  document.querySelector('.navbtns')?.remove();

  if (mode === 'flip') renderFlip(book);
  else if (mode === 'scroll') renderScroll(book);
  else renderCard(book);

  drawColumnEnd();
  updateLazyImages();
}

/**
 * Registers the paging actions and, unless `visible` is false, draws the two
 * arrows. Scroll mode registers them without the arrows -- you scroll there,
 * so a pair of page buttons under the column is just clutter -- but the
 * keyboard and swipe handlers still read them off `state.actions`.
 */
function navButtons(onPrev, onNext, { visible = true, jump = null } = {}) {
  const wrapper = document.querySelector('.reader-wrapper');
  if (!wrapper) return;

  state.actions = { prev: onPrev, next: onNext, jump };
  if (!visible) return;

  const nav = document.createElement('div');
  nav.className = 'navbtns';
  // The pages are laid out left to right in every interface language, so the
  // buttons under them are too -- in an Arabic page the flex row would
  // otherwise put "previous" on the right, under the page it does not go to.
  nav.dir = 'ltr';
  nav.innerHTML = `
    <button type="button" id="prev-btn" class="navbtnL"
            title="${escapeHTML(t('reader.previousPage'))}"
            aria-label="${escapeHTML(t('reader.previousPage'))}">
      <img src="/images/button-book.svg" alt="" aria-hidden="true">
    </button>
    <button type="button" id="next-btn" class="navbtnR"
            title="${escapeHTML(t('reader.nextPage'))}"
            aria-label="${escapeHTML(t('reader.nextPage'))}">
      <img src="/images/button-book.svg" alt="" aria-hidden="true">
    </button>`;

  nav.querySelector('#prev-btn').addEventListener('click', onPrev);
  nav.querySelector('#next-btn').addEventListener('click', onNext);
  wrapper.append(nav);

  state.cleanups.push(() => nav.remove());
}

/** Book mode. Sheet k carries page 2k on the front and 2k+1 on the back. */
function renderFlip(book) {
  const { total } = state;
  const sheets = Math.ceil(total / 2);

  const inner = document.createElement('div');
  inner.className = 'book-inner';
  inner.id = 'book-inner';

  let frontZ = total;
  let backZ = 1;
  let html = '';
  for (let i = 0; i < total; i += 1) {
    const isFront = i % 2 === 0;
    const z = isFront ? frontZ-- : backZ++;
    html += pageElement(i, isFront ? 'front' : 'back', `z-index:${z};`);
  }
  inner.innerHTML = html;
  book.append(inner);

  // `flipped` counts sheets turned so far; page p sits at ceil(p / 2).
  let flipped = Math.ceil(state.page / 2);

  const apply = ({ silent = false, keepPage = false } = {}) => {
    flipped = Math.max(0, Math.min(flipped, sheets));

    inner.querySelectorAll('.front, .back').forEach((node) => {
      node.classList.toggle('fliped', Number(node.dataset.index) < flipped * 2);
    });

    inner.classList.toggle('shifted', flipped > 0 && flipped < sheets);
    inner.classList.toggle('center', flipped >= sheets && flipped > 0);

    // A spread shows two pages: `right` and the one before it. Turning a sheet
    // should land on the right-hand page, but arriving from another mode should
    // not -- reporting `right` unconditionally is what made switching modes on
    // an odd page silently skip forward by one.
    const right = Math.min(flipped * 2, total - 1);
    const onThisSpread = state.page === right || state.page === right - 1;
    const target = keepPage && onThisSpread ? state.page : right;

    setPage(target, { announcePage: !silent });
  };

  const next = () => {
    if (flipped >= sheets) {
      advance();
      return;
    }
    flipped += 1;
    play('flip');
    apply();
  };

  const prev = () => {
    if (flipped <= 0) return;
    flipped -= 1;
    play('flip');
    apply();
  };

  // The sheet is shaped by the artwork, not by an assumption about it, so a
  // page fills its sheet with no strip of background left under it.
  inner.querySelectorAll('img.page-iner').forEach((img) => {
    const publish = () => {
      if (img.naturalWidth && img.naturalHeight) {
        inner.style.setProperty('--page-ratio', `${img.naturalWidth} / ${img.naturalHeight}`);
      }
    };
    // Book pages are lazy: they carry data-src and get a src later, so at this
    // point `complete` is true only because there is nothing to load yet. The
    // listener goes on either way.
    img.addEventListener('load', publish, { once: true });
    publish();
  });

  navButtons(prev, next);

  // Click the right half of the spread to turn forward, the left half to go
  // back -- the same gesture card mode has, so the two modes behave alike.
  // Measured against the spread rather than the click target, so it still
  // reads correctly on the half-width sheet at either end of the book.
  const onClick = (event) => {
    if (!event.target.closest('.front, .back')) return;
    const box = inner.getBoundingClientRect();
    if (event.clientX >= box.left + box.width / 2) next();
    else prev();
  };

  inner.addEventListener('click', onClick);
  state.cleanups.push(() => inner.removeEventListener('click', onClick));

  apply({ silent: true, keepPage: true });
}

/** Continuous scroll. Native lazy loading handles the image budget here. */
function renderScroll(book) {
  const inner = document.createElement('div');
  inner.className = 'Wepcomic-inner';
  inner.id = 'Wepcomic-inner';
  // It scrolls, so it has to be reachable by somebody scrolling with a keyboard.
  inner.tabIndex = 0;
  inner.setAttribute('role', 'region');
  inner.setAttribute('aria-label', state.chapter.title);

  inner.innerHTML = state.chapter.pages
    .map(
      (src, index) => `
        <div class="page-scroll" data-index="${index}">
          <img src="${escapeHTML(src)}" alt="${escapeHTML(
            t('reader.pageOf', { current: index + 1, total: state.total })
          )}" class="page-iner" loading="lazy" decoding="async" draggable="false">
        </div>`
    )
    .join('');

  book.append(inner);

  /**
   * Moves the column only.
   *
   * `scrollIntoView` walks every scrollable ancestor, the document included, so
   * entering scroll mode yanked the whole window down to put the pane in view.
   * Setting the pane's own scrollTop leaves the page where the reader left it.
   */
  const scrollToPage = (index, { smooth = false } = {}) => {
    const target = inner.querySelector(`[data-index="${index}"]`);
    if (!target) return;

    // Measured against the pane, not read off offsetTop. offsetTop is relative
    // to the nearest POSITIONED ancestor, which is not this pane, so it carried
    // the height of the bar and the toolbar with it and every jump overshot by
    // that much -- the page arrived with its first hundred pixels already cut
    // off above the top edge.
    const top =
      target.getBoundingClientRect().top - inner.getBoundingClientRect().top + inner.scrollTop;

    // Centred in the pane rather than flush to its top, so a page that is
    // shorter than the pane sits in the middle of it.
    const slack = Math.max(0, (inner.clientHeight - target.offsetHeight) / 2);

    inner.scrollTo({
      top: Math.max(0, top - slack),
      // 'instant' and not 'auto': auto defers to the stylesheet, which says
      // smooth. Opening a chapter at page 5 then began a slow scroll from page
      // 1, the observer below reported each page it passed, and the first of
      // those reports replaced page 5 as the place to go -- so "continue
      // reading" landed on page 1 and saved that as where the reader was.
      behavior: smooth && !prefersReducedMotion() ? 'smooth' : 'instant',
    });
  };

  // True while the column is gliding to a page it was sent to. The pages it
  // passes on the way are not where the reader is, and reporting them meant a
  // second press of the arrow counted from wherever the glide had got to.
  let gliding = false;
  // True until the chapter has finished arriving: see pin() below.
  let settling = true;
  let glideTimer = null;
  const landed = () => {
    gliding = false;
    window.clearTimeout(glideTimer);
  };
  state.cleanups.push(() => window.clearTimeout(glideTimer));

  const goTo = (index) => {
    if (index >= state.total) {
      advance();
      return;
    }
    if (index < 0) return;
    // No flip sound here. Nothing is being turned in scroll mode -- the column
    // just moves -- so the sound described something that was not happening.
    settling = false;
    gliding = true;
    window.clearTimeout(glideTimer);
    // For a browser without scrollend, and for a glide of no distance at all.
    glideTimer = window.setTimeout(landed, 1000);
    scrollToPage(index, { smooth: true });
    setPage(index, { announcePage: true });
  };

  navButtons(
    () => goTo(state.page - 1),
    () => goTo(state.page + 1),
    { visible: false, jump: goTo }
  );

  // Track which page is in view without hammering the main thread on scroll.
  const observer = new IntersectionObserver(
    (entries) => {
      if (gliding) return;
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
      if (visible) setPage(Number(visible.target.dataset.index));
    },
    { root: inner, threshold: [0.25, 0.5, 0.75] }
  );

  inner.querySelectorAll('.page-scroll').forEach((node) => observer.observe(node));
  state.cleanups.push(() => observer.disconnect());

  // Every page reserves its shape before its image arrives (the CSS carries a
  // default ratio), so the column has its true height immediately and landing
  // on a page is accurate. Once an image is in, it publishes its own exact
  // ratio, and the pane re-pins in case that moved anything above the target.
  const pin = () => settling && scrollToPage(state.page);

  inner.querySelectorAll('img.page-iner').forEach((img) => {
    const measure = () => {
      if (img.naturalWidth && img.naturalHeight) {
        img.style.setProperty('--page-ratio', `${img.naturalWidth} / ${img.naturalHeight}`);
      }
      pin();
    };
    if (img.complete) measure();
    else img.addEventListener('load', measure, { once: true });
  });

  pin();

  // Anything the reader does themselves ends the settling window at once, so a
  // late-loading image can never drag them back to where they started.
  const release = () => {
    settling = false;
    landed();
  };
  inner.addEventListener('scrollend', landed, { passive: true });
  inner.addEventListener('pointerdown', release, { passive: true });
  inner.addEventListener('wheel', release, { passive: true });
  inner.addEventListener('touchstart', release, { passive: true });
  const releaseTimer = window.setTimeout(() => {
    settling = false;
  }, 1500);
  state.cleanups.push(() => window.clearTimeout(releaseTimer));
}

/** One page at a time. */
function renderCard(book) {
  const inner = document.createElement('div');
  inner.className = 'card-inner';
  inner.id = 'card-inner';
  inner.innerHTML = state.chapter.pages.map((_, index) => pageElement(index, 'card-page')).join('');
  book.append(inner);

  const apply = ({ silent = false } = {}) => {
    inner.querySelectorAll('.card-page').forEach((node, index) => {
      node.classList.remove('show', 'hide-left', 'hide-right');
      if (index === state.page) node.classList.add('show');
      else node.classList.add(index < state.page ? 'hide-left' : 'hide-right');
    });
    setPage(state.page, { announcePage: !silent });
  };

  navButtons(
    () => {
      if (state.page <= 0) return;
      state.page -= 1;
      play('flip');
      apply();
    },
    () => {
      if (state.page >= state.total - 1) {
        advance();
        return;
      }
      state.page += 1;
      play('flip');
      apply();
    }
  );

  // Click the right half of the page to go forward, the left half to go back --
  // the swipe gesture, with a mouse. Swiping is untouched.
  const onClick = (event) => {
    const card = event.target.closest('.card-page.show');
    if (!card || !state?.actions) return;
    const box = card.getBoundingClientRect();
    if (event.clientX >= box.left + box.width / 2) state.actions.next();
    else state.actions.prev();
  };

  inner.addEventListener('click', onClick);
  state.cleanups.push(() => inner.removeEventListener('click', onClick));

  apply({ silent: true });
}

// --- input ----------------------------------------------------------------

// --- focus mode -----------------------------------------------------------

/**
 * Reading with nothing else on the screen.
 *
 * Two layers, because they fail independently. The `reading-focus` class does
 * the actual work -- it lays the reader over the viewport and takes the bar,
 * the footer and the comments out of the way -- and fullscreen is requested on
 * top of that, to get the browser's own chrome out too. Safari on iOS grants
 * fullscreen to nothing but a <video>, so on a phone the class carries the
 * whole feature on its own and the reader still fills the screen.
 */

const IDLE_AFTER = 2500;
let idleTimer = null;
let unwatchIdle = null;

// Set just before moving on to the next chapter from inside focus mode, so that
// leaving this one does not drop out of fullscreen on the way.
let keepFocus = false;

const inFocus = () => document.documentElement.classList.contains('reading-focus');

/**
 * Hides the controls once the reader has been still for a moment, and brings
 * them back on the first sign of life. Pointer devices only: a phone has no
 * pointer to move, and a tap on the page already turns it, so there would be
 * no gesture left to summon a hidden control back.
 */
function watchIdle() {
  stopWatchingIdle();
  if (!window.matchMedia('(hover: hover)').matches) return;

  const wrapper = document.querySelector('.reader-wrapper');
  if (!wrapper) return;

  const sleep = () => wrapper.classList.add('is-idle');
  const wake = () => {
    wrapper.classList.remove('is-idle');
    window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(sleep, IDLE_AFTER);
  };

  // focusin is in the list so a keyboard reader tabbing to a control brings
  // the set back rather than tabbing into something invisible.
  const events = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'focusin'];
  for (const name of events) document.addEventListener(name, wake, { passive: true });

  unwatchIdle = () => {
    for (const name of events) document.removeEventListener(name, wake);
    window.clearTimeout(idleTimer);
    wrapper.classList.remove('is-idle');
  };

  wake();
}

function stopWatchingIdle() {
  unwatchIdle?.();
  unwatchIdle = null;
}

function markFocusButton(on) {
  const btn = document.getElementById('focus-btn');
  if (!btn) return;
  const label = t(on ? 'reader.exitFocus' : 'reader.focusMode');
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-label', label);
  btn.title = label;
}

function setFocus(on) {
  keepFocus = false;
  if (inFocus() === on) return;

  document.documentElement.classList.toggle('reading-focus', on);
  markFocusButton(on);

  if (on) {
    // Rejected on iOS, and whenever the click that got here was not counted as
    // a user gesture. Neither is a failure: the class has already done the
    // part that matters.
    document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
    watchIdle();
  } else {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    stopWatchingIdle();
  }

  announce(t(on ? 'reader.focusEntered' : 'reader.focusLeft'));
}

function bindToolbar() {
  document.querySelectorAll('.mode-btn[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.mode === state.mode) return;
      // Remembered here, where it is a choice, and nowhere else -- saving the
      // default on arrival would make it look like one from then on.
      write(KEYS.readerMode, btn.dataset.mode);
      renderMode(btn.dataset.mode);
    });
  });

  document.getElementById('focus-btn')?.addEventListener('click', () => setFocus(!inFocus()));

  const zoom = document.getElementById('zoom-range');
  if (zoom) {
    applyZoom(Number(zoom.value));
    // Resize on input so the comic tracks the thumb, but save on change --
    // which fires once when the drag ends, rather than on every pixel of it.
    zoom.addEventListener('input', () => applyZoom(Number(zoom.value)));
    zoom.addEventListener('change', () => write(KEYS.readerZoom, Number(zoom.value)));
  }
}

function bindInput() {
  const book = document.getElementById('book');

  const onKeydown = (event) => {
    if (event.repeat) return;

    // Escape is answered even while a control has focus. The zoom slider keeps
    // focus after it is dragged, and Escape is the way out of focus mode --
    // being stuck in it because the last thing you touched was a slider would
    // be a poor trade.
    if (event.key === 'Escape' && inFocus()) {
      event.preventDefault();
      setFocus(false);
      return;
    }

    // With a modifier held these belong to the browser: Ctrl+F is find, and
    // Alt+Left is back. Answering them here took both away.
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    if (!state?.actions) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    if (event.key === 'ArrowRight' || event.key === 'PageDown') {
      event.preventDefault();
      state.actions.next();
    } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
      event.preventDefault();
      state.actions.prev();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const index = event.key === 'Home' ? 0 : state.total - 1;
      if (state.actions.jump) state.actions.jump(index);
      else {
        setPage(index, { announcePage: true });
        renderMode(state.mode);
      }
    } else if (event.key === 'f' || event.key === 'F') {
      event.preventDefault();
      setFocus(!inFocus());
    }
  };

  // Leaving fullscreen by Escape, F11 or the browser's own control should leave
  // focus mode with it -- otherwise the reader stays laid over the page with no
  // visible way out.
  const onFullscreenChange = () => {
    if (!document.fullscreenElement && inFocus()) setFocus(false);
  };

  // --- swipe ---
  let startX = 0;
  let startY = 0;
  let tracking = false;

  const onTouchStart = (event) => {
    if (event.touches.length !== 1) return;
    tracking = true;
    startX = event.touches[0].clientX;
    startY = event.touches[0].clientY;
  };

  const onTouchEnd = (event) => {
    if (!tracking || !state?.actions) return;
    tracking = false;

    const touch = event.changedTouches[0];
    const dx = touch.clientX - startX;
    const dy = touch.clientY - startY;

    // Ignore mostly-vertical drags so scroll mode still scrolls.
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (dx < 0) state.actions.next();
    else state.actions.prev();
  };

  document.addEventListener('keydown', onKeydown);
  document.addEventListener('fullscreenchange', onFullscreenChange);
  book?.addEventListener('touchstart', onTouchStart, { passive: true });
  book?.addEventListener('touchend', onTouchEnd, { passive: true });

  return () => {
    document.removeEventListener('keydown', onKeydown);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    book?.removeEventListener('touchstart', onTouchStart);
    book?.removeEventListener('touchend', onTouchEnd);
    // Navigating away while focused would otherwise leave the class on <html>
    // and every other page laid out for a reader that is no longer there. The
    // next chapter is the exception: the reader is still there.
    if (keepFocus) stopWatchingIdle();
    else setFocus(false);
  };
}

export default { render, mount, title };
