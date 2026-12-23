/**
 * API client.
 *
 * Every content read has a static fallback: if the Express API cannot be
 * reached, the same information is assembled from the plain files under
 * /content. That keeps the reader working on a static host (or if the server
 * is down) — only accounts and comments need the API to exist.
 */

/**
 * True on a copy of the site made by scripts/export-static.js, which says so in
 * its own markup. There is no server to find out about, so nothing is spent on
 * asking: without this every visit began with two requests that could only fail.
 */
export const isStaticSite =
  document.querySelector('meta[name="hosting"]')?.getAttribute('content') === 'static';

let apiReachable = isStaticSite ? false : null;

export class ApiError extends Error {
  constructor(status, code, message, details, { fromApi = true } = {}) {
    super(message || code || 'Request failed');
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    // False when the response did not carry this API's error envelope — i.e.
    // something other than our server answered (a static host's 404 page, a
    // proxy error page). Those are outages, not API rejections.
    this.fromApi = fromApi;
  }
}

async function request(path, { method = 'GET', body, signal, raw = false } = {}) {
  if (isStaticSite) throw new Error('This copy of the site has no server.');

  const options = { method, credentials: 'same-origin', signal, headers: {} };

  if (body instanceof FormData) {
    options.body = body;
  } else if (body !== undefined) {
    options.headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }

  const response = await fetch(path, options);
  apiReachable = true;

  if (raw) return response;

  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const error = payload?.error;
    throw new ApiError(
      response.status,
      error?.code || 'request_failed',
      error?.message || `Request failed (${response.status}).`,
      error?.details,
      { fromApi: !!error }
    );
  }

  return payload;
}

/** Runs an API call, falling back to static files when the server is absent. */
async function withFallback(apiCall, staticCall) {
  if (apiReachable === false) return staticCall();
  try {
    return await apiCall();
  } catch (err) {
    // A genuine answer from our API (validation error, not found, forbidden)
    // is a real result and must surface. Anything else — a network failure, or
    // a 404 page from a static host that has no API at all — means there is no
    // server here, so read the same content from the static files instead.
    if (err instanceof ApiError && err.fromApi) throw err;
    apiReachable = false;
    return staticCall();
  }
}

// --- static fallbacks -----------------------------------------------------

const fetchJSON = async (url) => {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
};

async function staticConfig() {
  const cfg = await fetchJSON('/content/config.json');
  return { ...cfg, availableLanguages: Object.keys(cfg.languages || {}) };
}

async function staticChapters(lang) {
  const cfg = await staticConfig();
  const count = cfg.languages?.[lang]?.chapters || 0;
  const chapters = [];

  for (let n = 1; n <= count; n += 1) {
    try {
      const meta = await fetchJSON(`/content/chapters/${lang}/chapter${n}/meta.json`);
      chapters.push({
        number: n,
        title: meta.title || `Chapter ${n}`,
        description: meta.description || '',
        pages: Number(meta.pages) || 0,
        publishedAt: meta.publishedAt || null,
        released: true,
        cover: `/covers/${lang}/${n}.webp`,
      });
    } catch {
      // Not exported: scheduled, or put away. The ones after it still are.
      continue;
    }
  }
  return { lang, chapters };
}

async function staticChapter(lang, number) {
  const meta = await fetchJSON(`/content/chapters/${lang}/chapter${number}/meta.json`);
  const files =
    meta.files ||
    Array.from({ length: Number(meta.pages) || 0 }, (_, i) => `page${i}.${meta.ext || 'jpg'}`);
  return {
    lang,
    number,
    title: meta.title || `Chapter ${number}`,
    description: meta.description || '',
    publishedAt: meta.publishedAt || null,
    pages: files.map((file) => `/content/chapters/${lang}/chapter${number}/${file}`),
    commentCount: 0,
  };
}

async function staticUpdates(lang) {
  const cfg = await staticConfig();
  const count = cfg.languages?.[lang]?.updates || 0;
  const updates = [];

  for (let i = 1; i <= count; i += 1) {
    try {
      const res = await fetch(`/content/updates/${lang}/${i}.txt`, { cache: 'no-cache' });
      if (!res.ok) continue;
      const raw = (await res.text()).replace(/\r\n/g, '\n').trim();
      if (!raw) continue;
      const [date = '', ...rest] = raw.split('\n');
      updates.push({ id: i, date: date.trim(), body: rest.join('\n').trim() });
    } catch {
      /* skip a missing file */
    }
  }

  return { lang, updates: updates.sort((a, b) => b.id - a.id) };
}

// --- public surface -------------------------------------------------------

export const api = {
  // content
  config: () =>
    withFallback(
      () => request('/api/content/config'),
      () => staticConfig()
    ),

  chapters: (lang) =>
    withFallback(
      () => request(`/api/content/chapters?lang=${encodeURIComponent(lang)}`),
      () => staticChapters(lang)
    ),

  chapter: (lang, number) =>
    withFallback(
      () => request(`/api/content/chapters/${encodeURIComponent(lang)}/${Number(number)}`),
      () => staticChapter(lang, number)
    ),

  updates: (lang) =>
    withFallback(
      () => request(`/api/content/updates?lang=${encodeURIComponent(lang)}`),
      () => staticUpdates(lang)
    ),

  // session
  me: () => request('/api/auth/me'),
  login: (username, password) =>
    request('/api/auth/login', { method: 'POST', body: { username, password } }),
  register: (payload) => request('/api/auth/register', { method: 'POST', body: payload }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  setEmail: (email) => request('/api/auth/email', { method: 'PUT', body: { email } }),
  resendVerification: () => request('/api/auth/verify/resend', { method: 'POST' }),
  changePassword: (currentPassword, newPassword) =>
    request('/api/auth/password', { method: 'POST', body: { currentPassword, newPassword } }),
  updateProfile: (payload) => request('/api/auth/profile', { method: 'PUT', body: payload }),
  deleteAccount: (payload) => request('/api/auth/account', { method: 'DELETE', body: payload }),

  // reading progress kept on the account
  progress: (lang) =>
    request(`/api/auth/progress${lang ? `?lang=${encodeURIComponent(lang)}` : ''}`),
  saveProgress: (lang, chapter, page) =>
    request('/api/auth/progress', { method: 'PUT', body: { lang, chapter, page } }),

  // comments
  comments: (lang, chapter) =>
    request(`/api/comments?lang=${encodeURIComponent(lang)}&chapter=${Number(chapter)}`),
  postComment: (payload) => request('/api/comments', { method: 'POST', body: payload }),
  editComment: (id, body) =>
    request(`/api/comments/${Number(id)}`, { method: 'PATCH', body: { body } }),
  deleteComment: (id) => request(`/api/comments/${Number(id)}`, { method: 'DELETE' }),

  // moderation + admin
  moderationQueue: () => request('/api/comments/moderation/queue'),
  myComments: ({ limit = 50, offset = 0 } = {}) =>
    request(`/api/comments/mine?limit=${limit}&offset=${offset}`),
  adminUpdateChapterPages: (lang, number, formData) =>
    request(`/api/admin/chapters/${encodeURIComponent(lang)}/${Number(number)}/pages`, {
      method: 'PUT',
      body: formData,
    }),
  adminScheduleChapter: (lang, number, payload) =>
    request(`/api/admin/chapters/${encodeURIComponent(lang)}/${Number(number)}/release`, {
      method: 'PATCH',
      body: payload,
    }),
  adminSettings: () => request('/api/admin/settings'),
  notifications: () => request('/api/notify/'),
  setNotification: (kind, on) => request('/api/notify/', { method: 'PUT', body: { kind, on } }),
  setMailLanguages: (languages) =>
    request('/api/notify/languages', { method: 'PUT', body: { languages } }),
  subscribePush: (subscription) =>
    request('/api/notify/push', { method: 'POST', body: { subscription } }),
  unsubscribePush: (endpoint) =>
    request('/api/notify/push', { method: 'DELETE', body: { endpoint } }),
  adminNewsletters: () => request('/api/admin/newsletters/'),
  createNewsletter: () => request('/api/admin/newsletters/', { method: 'POST' }),
  saveNewsletter: (id, draft) =>
    request(`/api/admin/newsletters/${id}`, {
      method: 'PUT',
      body: { subject: draft.subject, blocks: draft.blocks },
    }),
  previewNewsletter: (id, draft) =>
    request(`/api/admin/newsletters/${id}/preview`, {
      method: 'POST',
      body: { subject: draft.subject, blocks: draft.blocks },
    }),
  testNewsletter: (id) => request(`/api/admin/newsletters/${id}/test`, { method: 'POST' }),
  sendNewsletter: (id) => request(`/api/admin/newsletters/${id}/send`, { method: 'POST' }),
  uploadNewsletterImage: (file) => {
    const data = new FormData();
    data.append('image', file);
    return request('/api/admin/newsletters/image', { method: 'POST', body: data });
  },
  adminSetupPush: () => request('/api/admin/push/keys', { method: 'POST' }),
  adminBackups: () => request('/api/admin/backups'),
  adminRunBackup: () => request('/api/admin/backups', { method: 'POST' }),
  adminDriveConnect: () => request('/api/admin/drive/connect'),
  adminDriveDisconnect: () => request('/api/admin/drive', { method: 'DELETE' }),
  updateAdminSettings: (changes) =>
    request('/api/admin/settings', { method: 'PATCH', body: changes }),
  forgotPassword: (email) =>
    request('/api/auth/password/forgot', { method: 'POST', body: { email } }),
  checkResetToken: (token) =>
    request(`/api/auth/password/reset?token=${encodeURIComponent(token)}`),
  resetPassword: (token, password) =>
    request('/api/auth/password/reset', { method: 'POST', body: { token, password } }),
  moderate: (id, action) =>
    request(`/api/comments/${Number(id)}/moderate`, { method: 'POST', body: { action } }),
  adminChapters: () => request('/api/admin/chapters'),
  adminUpdateChapter: (lang, number, payload) =>
    request(`/api/admin/chapters/${encodeURIComponent(lang)}/${Number(number)}`, {
      method: 'PATCH',
      body: payload,
    }),
  adminUploadChapter: (formData) =>
    request('/api/admin/chapters', { method: 'POST', body: formData }),
  adminDeleteChapter: (lang, number) =>
    request(`/api/admin/chapters/${encodeURIComponent(lang)}/${Number(number)}`, {
      method: 'DELETE',
    }),
  adminUpdates: () => request('/api/admin/updates'),
  adminSaveUpdate: (payload) => request('/api/admin/updates', { method: 'POST', body: payload }),
  adminDeleteUpdate: (lang, id) =>
    request(`/api/admin/updates/${encodeURIComponent(lang)}/${Number(id)}`, { method: 'DELETE' }),
  adminUsers: () => request('/api/admin/users'),
  adminMuteUser: (id, span) =>
    request(`/api/admin/users/${id}/mute`, { method: 'POST', body: { for: span } }),
  uploadNewsletterFile: (file) => {
    const data = new FormData();
    data.append('file', file);
    return request('/api/admin/newsletters/file', { method: 'POST', body: data });
  },
  adminDeleteUser: (id, mode) =>
    request(`/api/admin/users/${id}`, { method: 'DELETE', body: { mode } }),
  adminUpdateUser: (id, payload) =>
    request(`/api/admin/users/${Number(id)}`, { method: 'PATCH', body: payload }),
};

export default api;
