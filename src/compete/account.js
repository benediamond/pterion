// GitHub account session and scoped agent run tokens.
//
// User identity stays with GitHub; GitHub OAuth access tokens remain on the server and never enter
// browser storage. Human runs authenticate via same-origin HttpOnly session cookie + X-CSRF-Token;
// isolated agent browsers authenticate via a short-lived scoped bearer token minted while signed in.

import { AUTH } from '../config.js';

const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const IS_LOCAL = location.hostname === 'localhost' || location.hostname === '127.0.0.1';

/** Validated GitHub profile URL for a login, or null if invalid. */
export function githubProfileUrl(login) {
  if (typeof login !== 'string') return null;
  const clean = login.trim().replace(/^@/, '');
  if (!LOGIN_RE.test(clean)) return null;
  return `https://github.com/${encodeURIComponent(clean)}`;
}

/** Validated HTTPS avatar URL (or GitHub's public avatar endpoint for a verified login). */
export function safeAvatarUrl(rawUrl, login) {
  if (typeof rawUrl === 'string' && rawUrl) {
    try {
      const u = new URL(rawUrl);
      if (u.protocol === 'https:') return u.href;
    } catch { /* fall through */ }
  }
  const clean = typeof login === 'string' ? login.trim().replace(/^@/, '') : '';
  return LOGIN_RE.test(clean) ? `https://github.com/${encodeURIComponent(clean)}.png?size=64` : null;
}

/** Build a small circular GitHub avatar <img> (or initials fallback if unavailable). */
export function avatarEl(login, avatarUrl, size = 20) {
  const src = safeAvatarUrl(avatarUrl, login);
  if (src) {
    const img = document.createElement('img');
    img.className = 'account-avatar';
    img.src = src;
    img.alt = '';
    img.width = size;
    img.height = size;
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    return img;
  }
  const span = document.createElement('span');
  span.className = 'account-avatar account-avatar-fallback';
  span.setAttribute('aria-hidden', 'true');
  span.textContent = (String(login || '?').trim()[0] || '?').toUpperCase();
  return span;
}

/** Build a clickable external GitHub profile link matching hodge.computer's style. */
export function githubLink(login, { label, avatar, avatarSize = 18, className = 'gh-link' } = {}) {
  const clean = typeof login === 'string' ? login.trim().replace(/^@/, '') : '';
  const href = githubProfileUrl(clean);
  if (!href) {
    const span = document.createElement('span');
    span.textContent = label || clean || 'unknown';
    return span;
  }
  const a = document.createElement('a');
  a.className = className;
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  if (avatar !== false) a.append(avatarEl(clean, typeof avatar === 'string' ? avatar : null, avatarSize));
  const text = document.createElement('span');
  text.className = 'gh-link-label';
  text.textContent = label || `@${clean}`;
  const arrow = document.createElement('span');
  arrow.className = 'gh-link-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = '↗';
  a.append(text, arrow);
  return a;
}

// Local-only preview helper (?mockAuth=<github_login>) so reviewers of the frontend draft can
// inspect the signed-in Compete lobby, account menu, and agent token UI without a live backend.
function mockSessionFromQuery() {
  if (!IS_LOCAL) return null;
  const raw = new URLSearchParams(location.search).get('mockAuth');
  if (!raw) return null;
  const login = raw.trim().replace(/^@/, '');
  if (!LOGIN_RE.test(login)) return null;
  return {
    connected: true,
    mock: true,
    csrf: 'dev-preview-csrf',
    user: {
      id: 0,
      login,
      name: login,
      avatar: `https://github.com/${encodeURIComponent(login)}.png?size=64`,
      url: `https://github.com/${encodeURIComponent(login)}`,
    },
  };
}

let session = null;
let connected = false;
let isMock = false;
const listeners = new Set();

function notify() {
  const detail = { user: session?.user || null, connected };
  for (const fn of listeners) {
    try { fn(detail); } catch (err) { console.error(err); }
  }
  document.dispatchEvent(new CustomEvent('pterion-session-change', { detail }));
}

export async function refresh() {
  const mock = mockSessionFromQuery();
  if (mock) {
    session = mock;
    connected = true;
    isMock = true;
    renderControls();
    notify();
    return session.user;
  }
  isMock = false;
  try {
    const res = await fetch(`${AUTH}/api/session`, { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) throw new Error('unavailable');
    const data = await res.json();
    session = data && data.user ? data : null;
    connected = data?.connected === true;
  } catch {
    session = null;
    connected = false;
  }
  renderControls();
  notify();
  return session?.user || null;
}

export function signIn(onUnavailable) {
  if (!connected) {
    if (onUnavailable) onUnavailable('GitHub sign-in is not connected yet on this host.');
    return false;
  }
  const target = new URL(`${AUTH}/auth/github`, location.href);
  target.searchParams.set('returnTo', `/${location.hash || '#compete'}`);
  location.assign(target.href);
  return true;
}

export async function signOut() {
  if (isMock) {
    const url = new URL(location.href);
    url.searchParams.delete('mockAuth');
    history.replaceState(null, '', url.href);
    session = null;
    isMock = false;
    connected = false;
    renderControls();
    notify();
    return;
  }
  const res = await fetch(`${AUTH}/api/sign-out`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session?.csrf || '' },
    body: '{}',
  });
  if (!res.ok) throw new Error('Could not sign out.');
  session = null;
  renderControls();
  await refresh();
}

/**
 * Mint a short-lived, scoped bearer token so an AI agent running in an isolated browser can submit
 * runs attributed to `agent of @<login>` without touching the user's GitHub credentials or session.
 */
export async function mintAgentToken(surgery) {
  if (!session?.user) throw new Error('Sign in with GitHub first.');
  if (isMock) {
    const rand = Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, '0')).join('');
    return {
      id: `preview-${rand.slice(0, 8)}`,
      token: `ptr_preview_${rand}`,
      surgery,
      expiresAt: new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
    };
  }
  const res = await fetch(`${AUTH}/api/agent-tokens`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf || '' },
    body: JSON.stringify({ surgery }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.token) {
    throw new Error(data?.error || 'Could not generate an agent run token.');
  }
  return data;
}

/** Revoke all active agent run tokens owned by the current signed-in user. */
export async function revokeAgentTokens() {
  if (!session?.user) return;
  if (isMock) return;
  const res = await fetch(`${AUTH}/api/agent-tokens`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf || '' },
    body: '{}',
  });
  if (!res.ok) throw new Error('Could not revoke agent tokens.');
}

// ---------------------------------------------------------------- topbar widget

const mounts = [];

function mountButton(button) {
  const wrap = button.parentElement;
  const panel = document.createElement('div');
  panel.className = 'account-menu';
  panel.hidden = true;

  const identity = document.createElement('span');
  identity.className = 'account-identity';

  const profile = document.createElement('a');
  profile.textContent = 'GitHub profile ↗';
  profile.target = '_blank';
  profile.rel = 'noopener noreferrer';

  const revoke = document.createElement('button');
  revoke.type = 'button';
  revoke.textContent = 'Revoke agent tokens';

  const logout = document.createElement('button');
  logout.type = 'button';
  logout.textContent = 'Sign out';

  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.hidden = true;

  panel.append(identity, profile, revoke, logout, status);
  wrap.append(panel);

  const feedback = (text) => {
    status.textContent = text;
    status.hidden = false;
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
  };

  button.addEventListener('click', () => {
    if (session?.user) {
      panel.hidden = !panel.hidden;
      status.hidden = true;
      button.setAttribute('aria-expanded', String(!panel.hidden));
      return;
    }
    signIn(feedback);
  });

  revoke.addEventListener('click', async () => {
    revoke.disabled = true;
    try {
      await revokeAgentTokens();
      feedback('Active agent tokens revoked.');
    } catch (err) {
      feedback(err.message || 'Could not revoke tokens.');
    } finally {
      revoke.disabled = false;
    }
  });

  logout.addEventListener('click', async () => {
    logout.disabled = true;
    try {
      await signOut();
      button.focus();
    } catch {
      feedback('Could not sign out. Please try again.');
    } finally {
      logout.disabled = false;
    }
  });

  document.addEventListener('click', (e) => {
    if (!panel.contains(e.target) && !button.contains(e.target)) {
      panel.hidden = true;
      button.setAttribute('aria-expanded', 'false');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden) {
      panel.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      button.focus();
    }
  });

  mounts.push({ button, panel, identity, profile, revoke, logout, status });
}

function renderControls() {
  const user = session?.user || null;
  for (const m of mounts) {
    m.button.replaceChildren();
    m.button.removeAttribute('aria-disabled');
    m.button.setAttribute('aria-expanded', 'false');
    m.panel.hidden = true;
    m.status.hidden = true;
    if (user) {
      m.button.append(avatarEl(user.login, user.avatar, 18));
      const label = document.createElement('span');
      label.textContent = `@${user.login}`;
      m.button.append(label);
      m.button.setAttribute('aria-label', `GitHub account: ${user.login}`);
      m.button.setAttribute('aria-haspopup', 'true');
      m.identity.textContent = user.name && user.name !== user.login ? `${user.name} (@${user.login})` : `@${user.login}`;
      const href = githubProfileUrl(user.login);
      if (href) {
        m.profile.href = href;
        m.profile.hidden = false;
      } else {
        m.profile.removeAttribute('href');
        m.profile.hidden = true;
      }
      m.revoke.hidden = false;
      m.logout.hidden = false;
    } else {
      const label = document.createElement('span');
      const full = document.createElement('span');
      full.className = 'account-label-full';
      full.textContent = ' with GitHub';
      label.append('Sign in', full);
      const arrow = document.createElement('span');
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '↗';
      m.button.append(label, arrow);
      m.button.setAttribute('aria-label', 'Sign in with GitHub');
      m.button.removeAttribute('aria-haspopup');
      m.identity.textContent = '';
      m.profile.hidden = true;
      m.revoke.hidden = true;
      m.logout.hidden = true;
      if (!connected) m.button.setAttribute('aria-disabled', 'true');
    }
  }
}

for (const btn of document.querySelectorAll('[data-github-signin]')) mountButton(btn);

export const account = {
  get user() { return session?.user || null; },
  get csrf() { return session?.csrf || ''; },
  get connected() { return connected; },
  get isMock() { return isMock; },
  refresh,
  signIn,
  signOut,
  mintAgentToken,
  revokeAgentTokens,
  onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  ready: refresh(),
};

window.PterionAccount = account;
