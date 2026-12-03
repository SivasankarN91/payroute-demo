/* PayRoute portals: tiny shared helpers (no framework, no build step). Exposed as window.UI. */
(function () {
  const CFG = window.PAYROUTE_CONFIG || {};

  const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

  class ApiError extends Error {
    constructor(status, data) {
      super(data?.error?.message || `HTTP ${status}`);
      this.status = status;
      this.code = data?.error?.code;
      this.details = data?.error?.details;
      this.data = data;
    }
  }

  /** fetch wrapper for the orchestrator API. `auth` adds the caller's headers (API key or admin token). */
  async function api(path, { method = 'GET', body, headers = {}, idempotencyKey } = {}) {
    const h = { ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (idempotencyKey) h['Idempotency-Key'] = idempotencyKey;
    let res;
    try {
      res = await fetch(CFG.apiUrl + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      throw new ApiError(0, { error: { code: 'NETWORK', message: `Cannot reach the API at ${CFG.apiUrl} (is the orchestrator running? is this origin allowed?)` } });
    }
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      /* empty body */
    }
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  }

  function errorHtml(e) {
    const details = Array.isArray(e?.details) ? `<ul>${e.details.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>` : '';
    return `<div class="error-box" data-testid="error"><b>${esc(e?.code || 'Error')}</b>: ${esc(e?.message || e)}${details}</div>`;
  }

  function toast(msg, kind = 'ok') {
    let box = $('#toast');
    if (!box) {
      box = document.createElement('div');
      box.id = 'toast';
      document.body.appendChild(box);
    }
    const t = document.createElement('div');
    t.className = `toast ${kind === 'err' ? 'err' : ''}`;
    t.setAttribute('data-testid', 'toast');
    t.textContent = msg;
    box.appendChild(t);
    setTimeout(() => t.remove(), 4200);
  }

  const badge = (status, testid = 'status-badge') =>
    `<span class="badge s-${esc(status)}" data-testid="${esc(testid)}">${esc(String(status).replace(/_/g, ' '))}</span>`;

  const ZERO_DEC = new Set(['KRW', 'JPY']);
  const money = (n, ccy) => {
    if (n === null || n === undefined) return '-';
    const d = ZERO_DEC.has(ccy) ? 0 : 2;
    return `${Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })} ${esc(ccy || '')}`;
  };

  const time = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'medium' }) : '-');
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());

  function modal({ title, html, okText = 'Confirm', okClass = '', onOk }) {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" role="dialog" data-testid="modal"><h2>${esc(title)}</h2><div class="modal-body">${html}</div>
      <div class="modal-err"></div>
      <div class="actions"><button class="secondary" data-act="cancel">Cancel</button><button class="${okClass}" data-act="ok" data-testid="modal-ok">${esc(okText)}</button></div></div>`;
    document.body.appendChild(back);
    const close = () => back.remove();
    back.addEventListener('click', async (ev) => {
      const act = ev.target?.dataset?.act;
      if (ev.target === back || act === 'cancel') close();
      if (act === 'ok') {
        ev.target.disabled = true;
        try {
          await onOk?.(back);
          close();
        } catch (e) {
          $('.modal-err', back).innerHTML = errorHtml(e);
          ev.target.disabled = false;
        }
      }
    });
    const first = $('input, textarea, select', back);
    if (first) first.focus();
    return back;
  }

  // Copy buttons: <button data-copy="text">Copy</button>
  document.addEventListener('click', async (ev) => {
    const btn = ev.target.closest?.('[data-copy]');
    if (!btn) return;
    try {
      await navigator.clipboard.writeText(btn.getAttribute('data-copy'));
      toast('Copied to clipboard');
    } catch (_) {
      toast('Copy failed: select and copy manually', 'err');
    }
  });

  /* ---------- per-brand URLs: <basePath><brand-slug>/ ---------- */
  function slugFromPath() {
    const base = CFG.basePath || '/';
    let p = location.pathname;
    if (p.startsWith(base)) p = p.slice(base.length);
    const seg = p.split('/').filter(Boolean)[0];
    return seg && /^[a-z0-9][a-z0-9-]*$/.test(seg) ? seg : null;
  }
  /** Absolute link to a brand's page in another portal, e.g. brandUrl('crm', 'acme-trading'). */
  const brandUrl = (portal, slug) => `${CFG.links[portal]}${slug}/`;

  /** Bearer-token store for CRM users / customers, kept per brand. */
  function tokenStore(kind, slug) {
    const key = `payroute.${kind}.${slug}.token`;
    return {
      get: () => localStorage.getItem(key),
      set: (t) => localStorage.setItem(key, t),
      clear: () => localStorage.removeItem(key),
    };
  }
  const bearerApi = (store) => (path, opts = {}) =>
    api(path, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${store.get() || ''}` } });

  /* ---------- admin session (console) ---------- */
  const SESSION_KEY = `payroute.${CFG.portal}.session`;
  const session = {
    get() {
      try {
        return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
      } catch (_) {
        return null;
      }
    },
    set(s) {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
    },
    clear() {
      sessionStorage.removeItem(SESSION_KEY);
    },
  };
  const adminHeaders = () => {
    const s = session.get();
    return s ? { 'X-Admin-Token': s.token, 'X-Operator': s.operator } : {};
  };
  const adminApi = (path, opts = {}) => api(path, { ...opts, headers: { ...(opts.headers || {}), ...adminHeaders() } });

  /** Renders the sign-in screen for the admin portals; resolves once a token is verified. */
  function renderLogin(title, subtitle, onDone) {
    document.body.innerHTML = `<div class="login"><div class="card">
      <div class="logo" style="color:var(--ink);padding:0 0 14px"><div class="mark">P</div><div><b>${esc(title)}</b><span class="muted">${esc(subtitle)}</span></div></div>
      <form class="form" id="login-form" data-testid="login-form">
        <label class="field">Operator name<input name="operator" id="login-operator" required maxlength="40" placeholder="e.g. siva.ops" value="ops.demo"></label>
        <label class="field">Admin token<input name="token" id="login-token" type="password" required></label>
        ${CFG.demoAdminToken ? `<div class="note small">Demo environment: the admin token is <code>${esc(CFG.demoAdminToken)}</code></div>` : ''}
        <div id="login-error"></div>
        <button type="submit" id="login-submit">Sign in</button>
      </form></div></div><div id="toast"></div>`;
    $('#login-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = new FormData(ev.target);
      const s = { operator: String(f.get('operator')).trim(), token: String(f.get('token')) };
      session.set(s);
      try {
        await adminApi('/manage/settings');
        onDone();
      } catch (e) {
        session.clear();
        $('#login-error').innerHTML = errorHtml(e);
      }
    });
  }

  /* ---------- public-demo pill (hosted mode only) ---------- */
  if (CFG.publicDemo && CFG.links && CFG.links.home) {
    const addPill = () => {
      if (document.getElementById('demo-pill')) return;
      const pill = document.createElement('a');
      pill.id = 'demo-pill';
      pill.href = CFG.links.home + '#tour';
      pill.textContent = 'Public demo · data resets when idle · ← Tour';
      pill.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:60;background:#111827;color:#e5e7eb;font-size:12px;padding:6px 12px;border-radius:999px;text-decoration:none;box-shadow:0 4px 14px rgba(0,0,0,.25)';
      document.body.appendChild(pill);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addPill);
    else addPill();
  }

  window.UI = {
    CFG, esc, $, $$, api, adminApi, ApiError, errorHtml, toast, badge, money, time, uuid, modal, session, renderLogin,
    slugFromPath, brandUrl, tokenStore, bearerApi,
  };
})();
