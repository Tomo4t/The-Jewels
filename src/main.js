import './styles/index.css';

import { initTheme } from './lib/theme.js';
import { bindGlobalSounds } from './lib/sound.js';
import { initParticles } from './lib/particles.js';
import { currentLanguage, loadLanguage, preferredLanguage, translateDOM } from './lib/i18n.js';
import { initNavbar } from './components/navbar.js';
import { buildHash, initRouter, registerRoute, currentRouteName } from './router.js';
import { refreshRouteGradient } from './lib/gradient.js';
import session from './lib/session.js';

registerRoute('home', () => import('./pages/home.js'));
registerRoute('chapters', () => import('./pages/chapters.js'));
registerRoute('reader', () => import('./pages/reader.js'));
registerRoute('contact', () => import('./pages/contact.js'));
registerRoute('fanart', () => import('./pages/fanart.js'));
registerRoute('privacy', () => import('./pages/privacy.js'));
registerRoute('terms', () => import('./pages/terms.js'));
registerRoute('signin', () => import('./pages/auth.js').then((m) => m.signIn));
registerRoute('signup', () => import('./pages/auth.js').then((m) => m.signUp));
registerRoute('profile', () => import('./pages/profile.js'));
registerRoute('reset', () => import('./pages/reset.js'));
registerRoute('notFound', () => import('./pages/notFound.js'));

// Entry points that live outside the site — a privacy policy URL given to
// Google, a link pasted into a forum — arrive as a path rather than a hash.
// The server serves index.html for these, and the router takes it from here.
// APP_PATHS in server/routes/pages.js is the other half of this list.
const PATH_ROUTES = [
  'home',
  'chapters',
  'contact',
  'fanart',
  'privacy',
  'terms',
  'signin',
  'signup',
];

function adoptPathRoute() {
  if (window.location.hash) return;
  const path = window.location.pathname.replace(/\/+$/, '');
  if (!path) return;

  const adopt = (hash) => window.history.replaceState({}, '', `/${hash}`);

  // The shareable address of a chapter.
  const chapter = /^\/read\/([a-z]{2})\/(\d+)$/.exec(path);
  if (chapter) {
    adopt(buildHash('reader', { lang: chapter[1], chapter: chapter[2], page: 0 }));
    return;
  }

  const name = path.slice(1);
  adopt(buildHash(PATH_ROUTES.includes(name) ? name : 'notFound'));
}

// After a deploy, a tab that was already open asks for pieces of the old build
// that no longer exist. Loading the page again is the whole cure. Once, though:
// if it is still failing after that, something else is wrong.
window.addEventListener('vite:preloadError', (event) => {
  const KEY = 'jewels:reloaded';
  try {
    if (Date.now() - Number(window.sessionStorage.getItem(KEY) || 0) < 60000) return;
    window.sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return;
  }
  event.preventDefault();
  window.location.reload();
});

const pointFeedAtLanguage = () => {
  document.getElementById('feed-link')?.setAttribute('href', `/feed/${currentLanguage()}.xml`);
};

async function bootstrap() {
  adoptPathRoute();
  initTheme();
  await loadLanguage(preferredLanguage());
  translateDOM(document);
  pointFeedAtLanguage();

  bindGlobalSounds();
  initNavbar();
  // Plain dust behind the comic itself, so nothing competes with the pages.
  initParticles({ calm: () => currentRouteName() === 'reader' });

  // The session check is not on the critical path — the comic reads fine
  // without it, so the router starts immediately and the navbar catches up.
  session.refresh();

  initRouter(document.getElementById('page-content'));

  document.addEventListener('languagechange', () => {
    translateDOM(document);
    pointFeedAtLanguage();
  });
  document.body.classList.add('is-ready');
}

bootstrap().catch((err) => {
  console.error('[boot] failed to start', err);
  const outlet = document.getElementById('page-content');
  if (outlet) {
    outlet.innerHTML =
      '<div class="page-error"><p>Something went wrong loading the site.</p></div>';
  }
});

// The gradient tokens are redefined per theme, so the wash has to be rebuilt
// whenever the theme changes rather than staying on the old palette.
document.addEventListener('themechange', () => {
  refreshRouteGradient(currentRouteName());
});
