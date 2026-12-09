(() => {
  'use strict';
  const API = 'https://srv1158960.hstgr.cloud/ad-usace-api';
  let token = '';
  let objects = [];
  let expiryTimer;
  let generation = 0;
  let allowedAssets = new Set();
  let assetMap = {};
  const pendingAssets = new Map();
  const assetControllers = new Set();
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
    generation += 1;
    assetControllers.forEach(controller => controller.abort());
    assetControllers.clear();
    pendingAssets.clear();
    allowedAssets.clear();
    document.querySelectorAll('video,audio').forEach(media => media.pause());
    objects.forEach(url => URL.revokeObjectURL(url));
    objects = [];
    assetMap = {};
    window.reviewAssetMap = assetMap;
    window.loadReviewAsset = undefined;
    clearTimeout(expiryTimer);
  }

  async function loadAsset(name, options = {}) {
    if (!token || !allowedAssets.has(name)) throw new Error('Please unlock the review page to view this sample.');
    if (pendingAssets.has(name)) return pendingAssets.get(name);
    if (options.refresh && assetMap[name]) {
      const previous = assetMap[name];
      URL.revokeObjectURL(previous);
      objects = objects.filter(url => url !== previous);
      delete assetMap[name];
    }
    if (assetMap[name]) return assetMap[name];
    const currentGeneration = generation;
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 120000);
    assetControllers.add(controller);
    const pending = (async () => {
      try {
        const response = await call('/files/' + name.split('/').map(encodeURIComponent).join('/'), { signal: controller.signal });
        const blob = await response.blob();
        if (currentGeneration !== generation || !token) throw new Error('Your review session has ended.');
        const url = URL.createObjectURL(blob);
        objects.push(url);
        assetMap[name] = url;
        return url;
      } catch (error) {
        if (error.status === 401 && currentGeneration === generation) await lockReview('Your review session has ended. Enter the password to continue.');
        if (timedOut) throw new Error('The sample took too long to load. Please try again.');
        throw error;
      } finally {
        clearTimeout(timeout);
        assetControllers.delete(controller);
        if (pendingAssets.get(name) === pending) pendingAssets.delete(name);
      }
    })();
    pendingAssets.set(name, pending);
    return pending;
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

  async function loadRevisionStyles(doc) {
    const requested = doc.querySelector('link[data-review-stylesheet]');
    if (!requested) return; // Compatible with earlier protected revisions.
    const url = new URL(requested.getAttribute('href'), location.origin);
    if (url.origin !== location.origin || url.pathname !== '/assets/government-review.css') {
      throw new Error('The review could not load. Please try again.');
    }
    const existing = Array.from(document.querySelectorAll('link[rel="stylesheet"]')).find(link => link.href === url.href && link.sheet);
    if (!existing) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.dataset.reviewActiveStyle = '';
      await new Promise((resolve, reject) => {
        const fail = () => {
          clearTimeout(timeout);
          link.remove();
          reject(new Error('The review style could not load. Please try again.'));
        };
        const timeout = setTimeout(fail, 20000);
        link.onload = () => {
          clearTimeout(timeout);
          document.querySelectorAll('link[data-review-active-style]').forEach(previous => {
            if (previous !== link) previous.remove();
          });
          resolve();
        };
        link.onerror = fail;
        link.href = url.href;
        document.head.append(link);
      });
    }
    requested.remove();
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
    const doc = new DOMParser().parseFromString(html, 'text/html');
    await loadRevisionStyles(doc);
    const deferred = new Set(Array.from(doc.querySelectorAll('[data-review-video]'), element => element.dataset.reviewVideo));
    allowedAssets = new Set(Object.keys(manifest));
    const map = assetMap;
    // Small excerpts and the application script load before replacing the login.
    // All films, including compatibility aliases absent from this revision, load
    // only when selected through the same authenticated allowlist.
    const loads = await Promise.allSettled(Object.keys(manifest).filter(name => !deferred.has(name) && !/\.mp4$/i.test(name)).map(name => loadAsset(name)));
    const failed = loads.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    window.reviewAssetMap = map;
    window.loadReviewAsset = loadAsset;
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
    document.title = 'Facilitation and training partner review | Alexandria’s Design';
    document.getElementById('review-lock')?.addEventListener('click', () => lockReview());
    const script = document.createElement('script');
    script.src = map['app.js'];
    await new Promise((resolve, reject) => {
      script.onload = resolve;
      script.onerror = () => reject(new Error('The review could not load. Please try again.'));
      document.body.append(script);
    });
    expiryTimer = setTimeout(() => lockReview('Your review session has ended. Enter the password to continue.'), (auth.expires_in - 10) * 1000);
    const target = document.getElementById((location.hash || '#review-main').slice(1)) || document.querySelector('main');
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
