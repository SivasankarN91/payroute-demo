/*
 * Client Portal = a brand's cashier for its END USERS, at <portal base>/<brand-slug>/.
 * Customers sign up or sign in with email + password; the page then calls the orchestrator's
 * customer API with the customer's session. The orchestrator checks the brand's allowed
 * origins, the customer's status (blocked?) and KYC (withdrawals need VERIFIED).
 */
(function () {
  const { CFG, esc, $, $$, api, errorHtml, toast, badge, money, time, uuid, slugFromPath, brandUrl, tokenStore, bearerApi } = window.UI;
  const root = $('#root');
  const slug = slugFromPath();
  const demoBrand = (CFG.demo?.brands || []).find((b) => b.slug === slug);

  if (!slug) return chooser();
  const store = tokenStore('customer', slug);
  const cust = bearerApi(store);

  let brand = null;
  let me = null; // { customer, brand, canWithdraw }
  let type = 'DEPOSIT';
  let methods = null;
  let selected = 'AUTO';
  let current = null;
  let timers = [];

  boot();

  function chooser() {
    root.innerHTML = `<div class="login"><div class="card" style="width:480px">
      <div class="logo" style="color:var(--ink);padding:0 0 12px"><div class="mark">P</div><div><b>Client Portal</b><span class="muted">each brand's cashier for its customers</span></div></div>
      <p class="small">Every brand on PayRoute has its own cashier at <code>${esc(CFG.links.client)}&lt;brand&gt;/</code>.</p>
      ${(CFG.demo?.brands || []).map((b) => `<a class="btn secondary" style="display:block;margin:8px 0;text-align:center" href="${esc(brandUrl('client', b.slug))}" data-testid="open-portal-${esc(b.slug)}">Open ${esc(b.name)} cashier</a>`).join('')}
      <form class="form" id="slug-form" style="margin-top:12px"><label class="field">Or enter a brand's portal address<input id="slug-input" placeholder="e.g. orbit-sportsbook"></label><button type="submit">Open</button></form>
    </div></div>`;
    $('#slug-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const s = $('#slug-input').value.trim().toLowerCase();
      if (s) location.href = brandUrl('client', s);
    });
  }

  async function boot() {
    timers.forEach(clearInterval);
    timers = [];
    try {
      brand = await api(`/customer/brands/${encodeURIComponent(slug)}`);
    } catch (e) {
      root.innerHTML = `<div class="login"><div class="card">${errorHtml(e)}
        ${e.code === 'ORIGIN_NOT_ALLOWED' ? `<p class="small">This brand hasn't allowed <code>${esc(location.origin)}</code> as an origin. Add it to the brand's <b>Allowed origins</b> in the Console.</p>` : ''}
        <p><a href="${esc(CFG.links.client)}">All cashiers</a></p></div></div>`;
      return;
    }
    document.title = `${brand.name} · Cashier`;
    if (!store.get()) return auth('login');
    try {
      me = await cust('/customer/me');
    } catch (e) {
      store.clear();
      return auth('login', e.status === 403 ? e : null);
    }
    cashier();
  }

  /* ------------------------------------------------------------ sign in / sign up */
  function auth(mode, err) {
    const signup = mode === 'signup';
    const hint = demoBrand && !signup
      ? `<div class="note small">Demo customers (password <code>${esc(CFG.demo.password)}</code>):
          ${demoBrand.customers.map((c) => `<div><a href="#" data-fill="${esc(c.email)}">${esc(c.email)}</a> · KYC ${esc(c.kycStatus.toLowerCase())}</div>`).join('')}</div>`
      : '';
    root.innerHTML = `<div class="login"><div class="card" style="width:420px">
      <div class="logo" style="color:var(--ink);padding:0 0 12px"><div class="mark">${esc(brand.name[0])}</div><div><b data-testid="brand-name">${esc(brand.name)}</b><span class="muted">Cashier · powered by PayRoute</span></div></div>
      <div class="segmented" style="margin-bottom:14px"><button data-mode="login" class="${signup ? '' : 'active'}" data-testid="tab-login">Sign in</button><button data-mode="signup" class="${signup ? 'active' : ''}" data-testid="tab-signup">Create account</button></div>
      <form class="form" id="auth-form" data-testid="auth-form">
        ${signup ? `<label class="field">Full name<input id="a-name" required data-testid="signup-name"></label>
          <label class="field">Country (2 letters)<input id="a-country" maxlength="2" placeholder="IN" data-testid="signup-country"></label>` : ''}
        <label class="field">Email<input id="a-email" type="email" required autocomplete="username" data-testid="auth-email"></label>
        <label class="field">Password<input id="a-password" type="password" required minlength="8" autocomplete="${signup ? 'new-password' : 'current-password'}" data-testid="auth-password">
          ${signup ? '<span class="hint">At least 8 characters.</span>' : ''}</label>
        ${hint}
        <div id="auth-error">${err ? errorHtml(err) : ''}</div>
        <button type="submit" id="auth-submit" data-testid="auth-submit">${signup ? 'Create account' : 'Sign in'}</button>
        ${signup ? '<p class="small muted" style="margin:0">New accounts can deposit right away. Withdrawals open once the brand has verified your identity (KYC).</p>' : ''}
      </form></div></div>`;
    $$('[data-mode]').forEach((b) => b.addEventListener('click', () => auth(b.dataset.mode)));
    $$('[data-fill]').forEach((a) =>
      a.addEventListener('click', (e) => {
        e.preventDefault();
        $('#a-email').value = a.dataset.fill;
        $('#a-password').value = CFG.demo.password;
      }),
    );
    $('#auth-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      $('#auth-submit').disabled = true;
      try {
        const body = { brand: slug, email: $('#a-email').value, password: $('#a-password').value };
        if (signup) Object.assign(body, { name: $('#a-name').value, country: $('#a-country').value || undefined });
        const out = await api(signup ? '/customer/signup' : '/customer/login', { method: 'POST', body });
        store.set(out.token);
        if (signup) toast('Account created. Welcome!');
        boot();
      } catch (e) {
        $('#auth-error').innerHTML = errorHtml(e);
        $('#auth-submit').disabled = false;
      }
    });
  }

  /* ------------------------------------------------------------ cashier */
  function cashier() {
    const c = me.customer;
    root.innerHTML = `
      <header class="client-top">
        <div class="logo"><div class="mark">${esc(brand.name[0])}</div><div><b data-testid="brand-name">${esc(brand.name)}</b><span>Cashier · powered by PayRoute</span></div></div>
        <div class="grow"></div>
        <span class="small" data-testid="customer-name">${esc(c.name)} · ${esc(c.email)}</span>
        <span id="kyc-pill">${badge(c.kycStatus, 'kyc-status')}</span>
        <button class="link small" id="logout" data-testid="logout">Sign out</button>
      </header>
      <main class="client-main">
        <section>
          <div class="card">
            <div class="topbar" style="margin-bottom:14px"><h2 style="margin:0">Wallet</h2>
              <div class="segmented" data-testid="type-toggle"><button data-type="DEPOSIT" data-testid="tab-deposit">Deposit</button><button data-type="WITHDRAWAL" data-testid="tab-withdrawal">Withdraw</button></div></div>
            <div id="kyc-note"></div>
            <form class="form" id="pay-form" autocomplete="off">
              <div class="amount-row">
                <label class="field">Amount<input id="amount" data-testid="amount" type="number" min="0" step="any" value="100" required></label>
                <label class="field">Currency<select id="currency" data-testid="currency"></select></label>
              </div>
              <div class="field"><b>Payment method</b><span class="hint muted small">Only payment methods ${esc(brand.name)} offers are listed. Auto lets the routing engine pick, with failover.</span>
                <div class="methods" id="methods" data-testid="methods"></div></div>
              <div id="pay-error"></div>
              <button type="submit" id="pay-submit" data-testid="submit-payment">Continue</button>
            </form>
          </div>
          <div class="card result" id="result" data-testid="result"><h2>Latest transaction</h2><p class="muted small">Your transaction status will appear here.</p></div>
        </section>
        <section>
          <div class="card flush"><h2>My transactions</h2><div id="history"></div></div>
        </section>
      </main>`;

    $('#logout').addEventListener('click', async () => {
      try {
        await cust('/customer/logout', { method: 'POST' });
      } catch (_) { /* ignore */ }
      store.clear();
      boot();
    });
    $$('[data-type]').forEach((b) => b.addEventListener('click', () => { type = b.dataset.type; selected = 'AUTO'; syncType(); loadMethods(); }));
    let deb;
    $('#amount').addEventListener('input', () => { clearTimeout(deb); deb = setTimeout(loadMethods, 250); });
    $('#currency').addEventListener('change', loadMethods);
    $('#methods').addEventListener('click', (e) => {
      const card = e.target.closest('.method');
      if (!card || card.classList.contains('disabled')) return;
      selected = card.dataset.method;
      renderMethods();
    });
    $('#pay-form').addEventListener('submit', submit);

    syncType();
    loadMethods(true);
    refreshHistory();
    timers.push(setInterval(refreshHistory, 2500), setInterval(refreshCurrent, 1200), setInterval(refreshMe, 4000));
  }

  async function refreshMe() {
    try {
      const fresh = await cust('/customer/me');
      const changed = fresh.customer.kycStatus !== me.customer.kycStatus;
      me = fresh;
      if (changed) {
        $('#kyc-pill').innerHTML = badge(me.customer.kycStatus, 'kyc-status');
        toast(`Your KYC status is now ${me.customer.kycStatus}`);
        syncType();
      }
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        store.clear();
        timers.forEach(clearInterval);
        auth('login', e);
      }
    }
  }

  function syncType() {
    $$('[data-type]').forEach((b) => b.classList.toggle('active', b.dataset.type === type));
    const blocked = type === 'WITHDRAWAL' && !me.canWithdraw;
    $('#pay-submit').textContent = type === 'DEPOSIT' ? 'Deposit' : 'Request withdrawal';
    $('#pay-submit').disabled = blocked;
    $('#kyc-note').innerHTML = blocked
      ? `<div class="note small" data-testid="kyc-note" style="margin-bottom:12px">Withdrawals open after ${esc(brand.name)} verifies your identity. Your KYC status: <b>${esc(me.customer.kycStatus)}</b>.</div>`
      : '';
  }

  async function loadMethods(first = false) {
    const ccySel = $('#currency');
    const amount = $('#amount').value;
    try {
      const q = new URLSearchParams({ type });
      if (ccySel.value) q.set('currency', ccySel.value);
      if (amount) q.set('amount', amount);
      methods = await cust(`/customer/payment-methods?${q}`);
      const currencies = methods.currencies;
      const keep = currencies.includes(ccySel.value) ? ccySel.value : currencies.includes('USD') ? 'USD' : currencies[0];
      ccySel.innerHTML = currencies.map((c) => `<option ${c === keep ? 'selected' : ''}>${esc(c)}</option>`).join('');
      if (first || keep !== methods.currency) {
        q.set('currency', keep || '');
        methods = await cust(`/customer/payment-methods?${q}`);
      }
      if (selected !== 'AUTO' && !methods.data.find((m) => m.id === selected && m.eligible)) selected = 'AUTO';
      renderMethods();
    } catch (e) {
      $('#methods').innerHTML = errorHtml(e);
    }
  }

  function renderMethods() {
    const list = methods.data.filter((m) => m.supportedTypes.includes(type));
    const anyEligible = list.some((m) => m.eligible);
    const ccy = methods.currency;
    const card = (id, logo, cls, title, sub, eligible, testid) => `
      <label class="method ${selected === id ? 'selected' : ''} ${eligible ? '' : 'disabled'}" data-method="${esc(id)}" data-testid="${esc(testid)}">
        <input type="radio" name="method" ${selected === id ? 'checked' : ''} ${eligible ? '' : 'disabled'}>
        <span class="logo-dot ${cls}">${esc(logo)}</span><span class="meta"><b>${esc(title)}</b><span class="muted small">${sub}</span></span></label>`;
    $('#methods').innerHTML =
      card('AUTO', 'A', 'prov-auto', 'Auto (best available route)', 'Routing engine picks by currency, limits, priority and health; fails over if a PSP is down', anyEligible, 'method-auto') +
      list.map((m) => {
        const lim = m.limits[ccy];
        const sub = [
          esc(m.providerName),
          lim ? `${money(lim.min, ccy)} – ${money(lim.max, ccy)}` : `no ${esc(ccy)}`,
          m.settlementCurrency ? `settles in ${esc(m.settlementCurrency)}` : '',
          m.health === 'DOWN' ? '<b style="color:#b91c1c">currently degraded</b>' : '',
          m.eligible ? '' : `<b>${esc(String(m.reason).replace(/_/g, ' ').toLowerCase())}</b>`,
        ].filter(Boolean).join(' · ');
        return card(m.id, m.providerName[0], `prov-${m.provider}`, m.name, sub, m.eligible, `method-${m.id}`);
      }).join('') ||
      '<div class="muted">No payment methods configured for this brand.</div>';
  }

  async function submit(ev) {
    ev.preventDefault();
    const body = { amount: Number($('#amount').value), currency: $('#currency').value };
    if (selected !== 'AUTO') body.pspAccountId = selected;
    $('#pay-submit').disabled = true;
    $('#pay-error').innerHTML = '';
    try {
      current = await cust(type === 'DEPOSIT' ? '/customer/deposit' : '/customer/withdrawal', { method: 'POST', body, idempotencyKey: uuid() });
      renderCurrent();
      refreshHistory();
      toast(type === 'DEPOSIT' ? 'Deposit submitted' : 'Withdrawal requested');
    } catch (e) {
      $('#pay-error').innerHTML = errorHtml(e);
    } finally {
      syncType();
    }
  }

  const FINAL = new Set(['SUCCESS', 'FAILED', 'REJECTED', 'REFUNDED']);
  async function refreshCurrent() {
    if (!current || FINAL.has(current.status)) return;
    try {
      current = await cust(`/customer/payments/${encodeURIComponent(current.id)}`);
      renderCurrent();
    } catch (_) { /* ignore transient */ }
  }

  function renderCurrent() {
    const p = current;
    const steps = p.type === 'WITHDRAWAL' ? ['AWAITING_APPROVAL', 'PENDING', 'SUCCESS'] : ['CREATED', 'PENDING', 'SUCCESS'];
    const message = {
      AWAITING_APPROVAL: `Waiting for ${esc(brand.name)} to approve it. Nothing has been sent to a payment provider yet.`,
      CREATED: 'Routing to a payment provider…',
      PENDING: `Accepted by <b>${esc(p.pspAccountName || p.psp)}</b>. Waiting for the provider's signed confirmation…`,
      SUCCESS: p.type === 'DEPOSIT' ? 'Funds received.' : 'Payout sent.',
      FAILED: `Failed: <b>${esc(p.failureReason || 'unknown')}</b>`,
      REJECTED: `Not approved by ${esc(brand.name)}: <b>${esc(p.approval?.reason || '')}</b>`,
      REFUNDED: 'Refunded.',
    }[p.status];
    $('#result').innerHTML = `<h2>Latest transaction</h2>
      <div class="inline" style="justify-content:space-between"><span class="mono small" data-testid="result-id">${esc(p.id)}</span>${badge(p.status, 'result-status')}</div>
      <div style="font-size:22px;font-weight:700;margin:6px 0">${money(p.amount, p.currency)} <span class="muted" style="font-size:13px;font-weight:500">${p.type === 'DEPOSIT' ? 'deposit' : 'withdrawal'} · ${p.routingMode === 'AUTO' ? 'Auto routing' : 'selected method'}</span></div>
      <div class="timeline">${steps.map((s, i) => `${i ? '<span class="arrow">→</span>' : ''}<span class="badge ${steps.indexOf(p.status) >= i || p.status === 'REFUNDED' ? `s-${s}` : 's-CREATED'}" style="${steps.indexOf(p.status) >= i ? '' : 'opacity:.45'}">${esc(s.replace(/_/g, ' '))}</span>`).join('')}</div>
      <p class="small" data-testid="result-message" style="margin:6px 0 0">${message || ''}</p>
      ${p.settlement && p.settlement.currency !== p.currency ? `<p class="small muted">Settled as ${money(p.settlement.amount, p.settlement.currency)} (rate ${p.settlement.fxRate})</p>` : ''}
      ${p.routingAttempts.length > 1 ? `<p class="small muted">Routing: ${p.routingAttempts.map((a) => `${esc(a.psp)} ${esc(a.outcome)}`).join(' → ')}</p>` : ''}`;
  }

  async function refreshHistory() {
    const box = $('#history');
    if (!box) return;
    try {
      const r = await cust('/customer/payments?limit=20');
      box.innerHTML = `<table data-testid="history-table"><thead><tr><th>When</th><th>Type</th><th class="num">Amount</th><th>Method</th><th>Status</th></tr></thead><tbody>
        ${r.data.map((p) => `<tr data-testid="history-row" data-payment-id="${esc(p.id)}"><td class="small nowrap">${time(p.createdAt)}</td><td>${p.type === 'DEPOSIT' ? 'Deposit' : 'Withdrawal'}</td>
          <td class="num nowrap">${money(p.amount, p.currency)}</td><td class="small">${esc(p.pspAccountName || (p.routingMode === 'AUTO' ? 'Auto' : '-'))}</td><td>${badge(p.status)}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No transactions yet</td></tr>'}
        </tbody></table>`;
    } catch (e) {
      if (e.status === 401 || e.status === 403) return refreshMe();
      box.innerHTML = errorHtml(e);
    }
  }
})();
