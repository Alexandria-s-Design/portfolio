(() => {
  'use strict';
  const API = 'https://srv1158960.hstgr.cloud/ad-review-api';
  let token = '';
  let objects = [];
  let expiryTimer;
  const loginBody = document.body.innerHTML;
  const initialTitle = document.title;
  const initialClass = document.body.className;

  async function call(path, options = {}) {
    const response = await fetch(API + path, {
      ...options, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: { ...(options.headers || {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) }
    });
    if (!response.ok) {
      const error = new Error(response.status === 429 ? 'Please wait a few minutes before trying again.' : response.status === 401 ? 'The password was not accepted, or your review session has ended.' : 'The review could not load. Please try again.');
      error.status = response.status;
      throw error;
    }
    return response;
  }

  function release() {
    document.querySelectorAll('video,audio').forEach(media => media.pause());
    objects.forEach(url => URL.revokeObjectURL(url));
    objects = [];
    window.reviewAssetMap = {};
    clearTimeout(expiryTimer);
  }

  async function lockReview(message = 'Review page locked.') {
    if (token) call('/logout', { method: 'POST' }).catch(() => {});
    release(); token = '';
    document.body.innerHTML = loginBody;
    document.body.className = initialClass;
    document.title = initialTitle;
    bindLogin();
    const status = document.getElementById('login-status');
    if (status) status.textContent = message;
    document.getElementById('review-password')?.focus();
  }

  async function unlock(password) {
    const auth = await (await call('/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password })
    })).json();
    token = auth.token;
    const [htmlResponse, manifestResponse] = await Promise.all([call('/content'), call('/manifest')]);
    const html = await htmlResponse.text();
    const manifest = await manifestResponse.json();
    if (!manifest['app.js']) throw new Error('The review could not load. Please try again.');
    const map = {};
    // Review assets are small selected extracts. Authenticate every request;
    // never publish persistent file URLs or place the password in a URL.
    const loads = await Promise.allSettled(Object.keys(manifest).map(async name => {
      const response = await call('/files/' + name.split('/').map(encodeURIComponent).join('/'));
      const url = URL.createObjectURL(await response.blob());
      objects.push(url); map[name] = url;
    }));
    const failed = loads.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    window.reviewAssetMap = map;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script').forEach(script => script.remove());
    for (const element of doc.querySelectorAll('[src],[poster],a[data-file]')) {
      for (const attr of ['src', 'poster']) {
        const value = element.getAttribute(attr);
        if (value && map[value]) element.setAttribute(attr, map[value]);
      }
      if (element.matches('a[data-file]')) {
        const name = element.dataset.file;
        if (map[name]) {
          element.href = map[name];
          element.download = name.split('/').pop();
        } else {
          element.removeAttribute('href');
          element.setAttribute('aria-disabled', 'true');
        }
      }
    }
    document.body.innerHTML = doc.body.innerHTML;
    document.body.className = doc.body.className;
    document.title = 'Government partner review | Alexandria’s Design';
    document.getElementById('review-lock')?.addEventListener('click', () => lockReview());
    const script = document.createElement('script');
    script.src = map['app.js'];
    await new Promise((resolve, reject) => {
      script.onload = resolve;
      script.onerror = () => reject(new Error('The review could not load. Please try again.'));
      document.body.append(script);
    });
    expiryTimer = setTimeout(() => lockReview('Your review session has ended. Enter the password to continue.'), (auth.expires_in - 10) * 1000);
    const target = document.getElementById((location.hash || '#marie').slice(1)) || document.querySelector('main');
    if (target) { target.setAttribute('tabindex', '-1'); target.focus({ preventScroll: true }); target.scrollIntoView(); }
  }

  function bindLogin() {
    const form = document.getElementById('review-login');
    if (!form) return;
    const toggle = document.getElementById('password-toggle');
    const password = document.getElementById('review-password');
    toggle?.addEventListener('click', () => {
      const showing = password.type === 'password';
      password.type = showing ? 'text' : 'password';
      toggle.textContent = showing ? 'Hide' : 'Show';
      toggle.setAttribute('aria-pressed', String(showing));
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const input = document.getElementById('review-password');
      const button = form.querySelector('button[type="submit"]');
      const status = document.getElementById('login-status');
      button.disabled = true; button.textContent = 'Opening review…';
      form.setAttribute('aria-busy', 'true');
      status.textContent = 'Loading the review and selected work samples…';
      try { await unlock(input.value); input.value = ''; }
      catch (error) {
        await lockReview(error.message || 'The review could not load. Please try again.');
      }
    });
  }
  window.addEventListener('pagehide', release);
  window.addEventListener('pageshow', event => {
    if (event.persisted) lockReview('Enter the password to reopen the review.');
  });
  bindLogin();
})();
