/*
 * Brand CRM (back office). Every brand on the platform gets its own CRM at <crm base>/<brand-slug>/.
 * Its staff sign in with their own logins; everything they see is limited to their brand:
 * customers (onboarding, KYC, blocking), withdrawal approvals, transactions and refunds, CRM users.
 */
(function () {
  const { CFG, esc, $, $$, api, errorHtml, toast, badge, money, time, uuid, modal, slugFromPath, brandUrl, tokenStore, bearerApi } = window.UI;
  const root = $('#root');
  const slug = slugFromPath();
  const demoBrand = (CFG.demo?.brands || []).find((b) => b.slug === slug);

  if (!slug) return chooser();
  const store = tokenStore('crm', slug);
  const crm = bearerApi(store);
  let me = null;
  let brand = null;
  let pageTimer = null;

  boot();

  /* ------------------------------------------------------------ entry */
  function chooser() {
    root.innerHTML = `<div class="login"><div class="card" style="width:480px">
      <div class="logo" style="color:var(--ink);padding:0 0 12px"><div class="mark">C</div><div><b>Brand CRM</b><span class="muted">one back office per brand</span></div></div>
      <p class="small">Each brand on PayRoute has its own CRM at <code>${esc(CFG.links.crm)}&lt;brand&gt;/</code>, with its own staff logins.
        Brands are created in the <a href="${esc(CFG.links.console)}" target="_blank" rel="noopener">Orchestration Console</a>.</p>
      ${(CFG.demo?.brands || []).map((b) => `<a class="btn secondary" style="display:block;margin:8px 0;text-align:center" href="${esc(brandUrl('crm', b.slug))}" data-testid="open-crm-${esc(b.slug)}">Open ${esc(b.name)} CRM</a>`).join('')}
      <form class="form" id="slug-form" style="margin-top:12px"><label class="field">Or enter a brand's CRM address<input id="slug-input" placeholder="e.g. orbit-sportsbook"></label><button type="submit">Open</button></form>
    </div></div>`;
    $('#slug-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const s = $('#slug-input').value.trim().toLowerCase();
      if (s) location.href = brandUrl('crm', s);
    });
  }

  async function boot() {
    try {
      brand = await api(`/crm/brands/${encodeURIComponent(slug)}`);
    } catch (e) {
      root.innerHTML = `<div class="login"><div class="card">${errorHtml(e)}<p><a href="${esc(CFG.links.crm)}">All CRMs</a></p></div></div>`;
      return;
    }
    document.title = `${brand.name} · CRM`;
    if (!store.get()) return login();
    try {
      ({ user: me } = await crm('/crm/me'));
    } catch (e) {
      store.clear();
      return login();
    }
    shell();
  }

  function login(err) {
    const hint = demoBrand
      ? `<div class="note small">Demo logins for ${esc(demoBrand.name)} (password <code>${esc(CFG.demo.password)}</code>):
          ${demoBrand.crmUsers.map((u) => `<div><a href="#" data-fill="${esc(u.email)}">${esc(u.email)}</a> · ${esc(u.role)}</div>`).join('')}</div>`
      : '';
    root.innerHTML = `<div class="login"><div class="card">
      <div class="logo" style="color:var(--ink);padding:0 0 14px"><div class="mark">${esc(brand.name[0])}</div><div><b data-testid="crm-brand-name">${esc(brand.name)}</b><span class="muted">CRM · back office</span></div></div>
      <form class="form" id="login-form" data-testid="crm-login-form">
        <label class="field">Email<input id="login-email" type="email" required autocomplete="username"></label>
        <label class="field">Password<input id="login-password" type="password" required autocomplete="current-password"></label>
        ${hint}
        <div id="login-error">${err ? errorHtml(err) : ''}</div>
        <button type="submit" id="login-submit">Sign in</button>
      </form></div></div>`;
    $$('[data-fill]').forEach((a) =>
      a.addEventListener('click', (e) => {
        e.preventDefault();
        $('#login-email').value = a.dataset.fill;
        $('#login-password').value = CFG.demo.password;
      }),
    );
    $('#login-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      $('#login-submit').disabled = true;
      try {
        const out = await api('/crm/login', { method: 'POST', body: { brand: slug, email: $('#login-email').value, password: $('#login-password').value } });
        store.set(out.token);
        me = out.user;
        shell();
      } catch (e) {
        $('#login-error').innerHTML = errorHtml(e);
        $('#login-submit').disabled = false;
      }
    });
  }

  /* ------------------------------------------------------------ shell + router */
  function shell() {
    const isAdmin = me.role === 'ADMIN';
    root.innerHTML = `<div class="app">
      <aside class="sidebar">
        <div class="logo"><div class="mark">${esc(brand.name[0])}</div><div><b data-testid="crm-brand-name">${esc(brand.name)}</b><span>CRM · back office</span></div></div>
        <nav class="nav">
          <a href="#/dashboard" data-nav="dashboard" data-testid="nav-dashboard">Dashboard</a>
          <a href="#/customers" data-nav="customers" data-testid="nav-customers">Customers</a>
          <a href="#/approvals" data-nav="approvals" data-testid="nav-approvals">Approvals <span class="count hidden" id="approval-count" data-testid="approval-count"></span></a>
          <a href="#/transactions" data-nav="transactions" data-testid="nav-transactions">Transactions</a>
          ${isAdmin ? '<a href="#/users" data-nav="users" data-testid="nav-users">CRM users</a>' : ''}
          <a href="#/integration" data-nav="integration" data-testid="nav-integration">Integration</a>
        </nav>
        <div class="spacer"></div>
        <div class="foot">
          <span class="who" data-testid="crm-user">${esc(me.email)} · ${esc(me.role)}</span>
          <a href="${esc(brandUrl('client', slug))}" target="_blank" rel="noopener">${esc(brand.name)} client portal ↗</a>
          <a href="#" id="logout" data-testid="logout">Sign out</a>
        </div>
      </aside>
      <main class="view" id="view"></main></div>`;
    $('#logout').addEventListener('click', async (e) => {
      e.preventDefault();
      try {
        await crm('/crm/logout', { method: 'POST' });
      } catch (_) { /* ignore */ }
      store.clear();
      location.hash = '';
      login();
    });
    window.onhashchange = render;
    render();
    updateCount();
    setInterval(updateCount, 5000);
  }

  const view = () => $('#view');
  const routes = [
    [/^#\/dashboard$/, dashboard],
    [/^#\/customers(\?.*)?$/, customers],
    [/^#\/customers\/([\w-]+)$/, (m) => customerDetail(m[1])],
    [/^#\/approvals$/, approvals],
    [/^#\/transactions(\?.*)?$/, transactions],
    [/^#\/transactions\/([\w-]+)$/, (m) => detail(m[1])],
    [/^#\/users$/, users],
    [/^#\/integration$/, integration],
  ];
  async function render() {
    clearInterval(pageTimer);
    const hash = location.hash || '#/dashboard';
    const section = hash.split(/[/?]/)[1];
    $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === section));
    for (const [re, fn] of routes) {
      const m = hash.match(re);
      if (m) {
        view().innerHTML = '<p class="muted">Loading…</p>';
        try {
          await fn(m);
        } catch (e) {
          if (e.status === 401) {
            store.clear();
            return login(e);
          }
          view().innerHTML = errorHtml(e);
        }
        return;
      }
    }
    location.hash = '#/dashboard';
  }

  async function updateCount() {
    try {
      const r = await crm('/crm/payments?status=AWAITING_APPROVAL&limit=500');
      const el = $('#approval-count');
      if (!el) return;
      el.textContent = r.count;
      el.classList.toggle('hidden', r.count === 0);
    } catch (_) { /* ignore */ }
  }

  const customerCell = (p) =>
    p.customerName
      ? `<a href="#/customers/${esc(p.customerId)}">${esc(p.customerName)}</a><div class="muted small">${esc(p.customerEmail)}</div>`
      : `<span class="mono small">${esc(p.customerId || '-')}</span>`;

  /* ------------------------------------------------------------ dashboard */
  async function dashboard() {
    const o = await crm('/crm/overview');
    const kpi = (label, n, id) => `<div class="kpi" data-testid="kpi-${id}"><b>${n}</b><span>${label}</span></div>`;
    view().innerHTML = `
      <div class="topbar"><div><h1>${esc(brand.name)} dashboard</h1><p class="lead">Your brand only. Customers, approvals and money movement.</p></div>
        <div class="actions"><a class="btn secondary" href="#/customers">Customers</a><a class="btn" href="#/approvals">Approvals</a></div></div>
      <div class="kpis">
        ${kpi('Customers', o.customers.total, 'customers')}
        ${kpi('KYC pending', o.customers.kycPending, 'kyc-pending')}
        ${kpi('Awaiting approval', o.counts.AWAITING_APPROVAL, 'awaiting')}
        ${kpi('Successful', o.counts.SUCCESS + o.counts.REFUNDED, 'success')}
        ${kpi('Failed / rejected', o.counts.FAILED + o.counts.REJECTED, 'failed')}
      </div>
      <div class="card flush"><h2>Settled volume</h2>
        <table><thead><tr><th>Type</th><th>Currency</th><th class="num">Count</th><th class="num">Total</th></tr></thead><tbody>
        ${o.settledVolume.map((v) => `<tr><td>${esc(v.type)}</td><td>${esc(v.currency)}</td><td class="num">${v.count}</td><td class="num">${money(v.total, v.currency)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Nothing settled yet</td></tr>'}
        </tbody></table></div>
      <div class="note small">Withdrawals need <b>KYC Verified</b>. Set it on a customer's page. Deposits are allowed for any active customer.</div>`;
  }

  /* ------------------------------------------------------------ customers */
  async function customers() {
    const params = new URLSearchParams(location.hash.split('?')[1] || '');
    const sel = (name, vals) => `<select name="${name}" id="f-${name}"><option value="">All</option>${vals.map((v) => `<option ${params.get(name) === v ? 'selected' : ''}>${v}</option>`).join('')}</select>`;
    view().innerHTML = `
      <div class="topbar"><div><h1>Customers</h1><p class="lead">End users of ${esc(brand.name)}: self sign-ups from the client portal and customers added here.</p></div>
        <div class="actions"><button id="add-customer" data-testid="add-customer">+ Add customer</button></div></div>
      <form class="card inline" id="cfilters" style="align-items:end">
        <label class="field" style="flex:1;min-width:220px">Search<input name="q" id="f-q" placeholder="name, email or id" value="${esc(params.get('q') || '')}"></label>
        <label class="field">KYC${sel('kycStatus', ['PENDING', 'VERIFIED', 'REJECTED'])}</label>
        <label class="field">Status${sel('status', ['ACTIVE', 'BLOCKED'])}</label>
        <button type="submit">Apply</button></form>
      <div class="card flush" id="clist"></div>`;
    $('#cfilters').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = new URLSearchParams();
      for (const [k, v] of new FormData(e.target)) if (v) q.set(k, String(v));
      location.hash = `#/customers${q.toString() ? '?' + q : ''}`;
    });
    $('#add-customer').addEventListener('click', addCustomer);
    const r = await crm(`/crm/customers?${params}`);
    $('#clist').innerHTML = `<table data-testid="customers-table"><thead><tr><th>Customer</th><th>Country</th><th>KYC</th><th>Status</th><th class="num">Payments</th><th>Joined</th><th>Source</th></tr></thead><tbody>
      ${r.data.map((c) => `<tr class="clickable" data-href="#/customers/${esc(c.id)}" data-testid="customer-row" data-customer-id="${esc(c.id)}">
        <td><b>${esc(c.name)}</b><div class="muted small">${esc(c.email)}</div></td><td>${esc(c.country || '-')}</td>
        <td>${badge(c.kycStatus, 'customer-kyc')}</td><td>${badge(c.status, 'customer-status')}</td><td class="num">${c.paymentCount}</td>
        <td class="small nowrap">${time(c.createdAt)}</td><td class="small">${esc(c.source)}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No customers match</td></tr>'}
      </tbody></table>`;
    $$('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => (location.hash = tr.dataset.href)));
  }

  function addCustomer() {
    modal({
      title: 'Add customer',
      html: `<div class="form">
        <label class="field">Full name<input id="nc-name" data-testid="nc-name"></label>
        <label class="field">Email<input id="nc-email" type="email" data-testid="nc-email"></label>
        <label class="field">Country (2 letters)<input id="nc-country" maxlength="2" placeholder="IN"></label>
        <p class="small muted" style="margin:0">A one-time password is generated for the customer's first sign-in on the client portal.</p></div>`,
      okText: 'Add customer',
      onOk: async (m) => {
        const out = await crm('/crm/customers', {
          method: 'POST',
          body: { name: $('#nc-name', m).value, email: $('#nc-email', m).value, country: $('#nc-country', m).value || undefined },
        });
        showSecret(`Customer ${out.customer.name} added`, out.customer.email, out.temporaryPassword, 'Share this one-time password with the customer. They sign in at the client portal:');
        location.hash = `#/customers/${out.customer.id}`;
      },
    });
  }

  function showSecret(title, email, password, text) {
    modal({
      title,
      html: `<p class="small">${esc(text)} <a href="${esc(brandUrl('client', slug))}" target="_blank" rel="noopener">${esc(brandUrl('client', slug))}</a></p>
        <div class="secret"><span style="flex:1" data-testid="temp-credentials">${esc(email)} · ${esc(password)}</span><button class="small" data-copy="${esc(password)}">Copy</button></div>
        <p class="small muted">It is shown only now.</p>`,
      okText: 'Done',
      onOk: async () => {},
    });
  }

  async function customerDetail(id) {
    const c = await crm(`/crm/customers/${encodeURIComponent(id)}`);
    view().innerHTML = `
      <div class="topbar"><div><a href="#/customers" class="small">← Customers</a><h1 data-testid="customer-name">${esc(c.name)}</h1>
        <p class="lead">${esc(c.email)} · <span class="mono">${esc(c.id)}</span> · joined ${time(c.createdAt)} (${esc(c.source)})</p></div>
        <div class="actions">
          <button class="${c.status === 'ACTIVE' ? 'danger' : 'ok'}" id="toggle-block" data-testid="toggle-block">${c.status === 'ACTIVE' ? 'Block customer' : 'Unblock customer'}</button>
          <button class="secondary" id="reset-pw" data-testid="reset-customer-password">Reset password</button></div></div>
      <div class="grid cols-2">
        <form class="card form" id="kyc-form"><h2>Compliance</h2>
          <div class="inline">Status ${badge(c.status, 'customer-status')} · KYC ${badge(c.kycStatus, 'customer-kyc')}</div>
          <label class="field">KYC status<select id="kyc-select" data-testid="kyc-select">${['PENDING', 'VERIFIED', 'REJECTED'].map((k) => `<option ${k === c.kycStatus ? 'selected' : ''}>${k}</option>`).join('')}</select>
            <span class="hint">Withdrawals are refused until KYC is VERIFIED.</span></label>
          <div><button type="submit" id="kyc-save" data-testid="kyc-save">Save KYC status</button></div></form>
        <div class="card"><h2>Profile</h2><dl class="kv"><dt>Name</dt><dd>${esc(c.name)}</dd><dt>Email</dt><dd>${esc(c.email)}</dd><dt>Country</dt><dd>${esc(c.country || '-')}</dd><dt>Customer id</dt><dd class="mono">${esc(c.id)}</dd></dl></div>
      </div>
      <div class="card flush"><h2>Transactions</h2><table data-testid="customer-payments"><thead><tr><th>Created</th><th>Type</th><th class="num">Amount</th><th>PSP</th><th>Status</th></tr></thead><tbody>
        ${c.payments.map((p) => `<tr class="clickable" data-href="#/transactions/${esc(p.id)}"><td class="small nowrap">${time(p.createdAt)}</td><td>${p.type === 'DEPOSIT' ? 'Deposit' : 'Withdrawal'}</td><td class="num nowrap">${money(p.amount, p.currency)}</td><td class="small">${esc(p.pspAccountName || '-')}</td><td>${badge(p.status)}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No transactions yet</td></tr>'}
      </tbody></table></div>`;
    $$('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => (location.hash = tr.dataset.href)));
    $('#kyc-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      await crm(`/crm/customers/${encodeURIComponent(id)}`, { method: 'PATCH', body: { kycStatus: $('#kyc-select').value } });
      toast(`KYC set to ${$('#kyc-select').value}`);
      customerDetail(id);
    });
    $('#toggle-block').addEventListener('click', () =>
      modal({
        title: c.status === 'ACTIVE' ? 'Block customer?' : 'Unblock customer?',
        html: c.status === 'ACTIVE' ? '<p>They are signed out at once and can no longer deposit or withdraw.</p>' : '<p>They can sign in and move money again.</p>',
        okText: c.status === 'ACTIVE' ? 'Block' : 'Unblock',
        okClass: c.status === 'ACTIVE' ? 'danger' : 'ok',
        onOk: async () => {
          await crm(`/crm/customers/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status: c.status === 'ACTIVE' ? 'BLOCKED' : 'ACTIVE' } });
          toast(c.status === 'ACTIVE' ? 'Customer blocked' : 'Customer unblocked');
          customerDetail(id);
        },
      }),
    );
    $('#reset-pw').addEventListener('click', async () => {
      const out = await crm(`/crm/customers/${encodeURIComponent(id)}/reset-password`, { method: 'POST' });
      showSecret('Password reset', out.customer.email, out.temporaryPassword, 'The customer was signed out. Share this one-time password; they sign in at:');
    });
  }

  /* ------------------------------------------------------------ approvals */
  async function approve(id, after) {
    try {
      const p = await crm(`/crm/payments/${encodeURIComponent(id)}/approve`, { method: 'POST' });
      toast(p.status === 'FAILED' ? `Approved, but routing failed: ${p.failureReason}` : `Approved: sent to ${p.pspAccountName || p.psp}`, p.status === 'FAILED' ? 'err' : 'ok');
    } catch (e) {
      toast(`${e.code}: ${e.message}`, 'err');
    }
    updateCount();
    after?.();
  }

  function reject(id, after) {
    modal({
      title: 'Reject withdrawal',
      html: `<p class="small">The customer is not paid and ${esc(brand.name)}'s backend gets a REJECTED callback.</p>
        <label class="field">Reason<textarea id="reject-reason" data-testid="reject-reason" maxlength="200" placeholder="e.g. Source of funds not confirmed"></textarea></label>`,
      okText: 'Reject withdrawal',
      okClass: 'danger',
      onOk: async (m) => {
        await crm(`/crm/payments/${encodeURIComponent(id)}/reject`, { method: 'POST', body: { reason: $('#reject-reason', m).value } });
        toast('Withdrawal rejected');
        updateCount();
        after?.();
      },
    });
  }

  async function approvals() {
    view().innerHTML = `
      <div class="topbar"><div><h1>Withdrawal approvals</h1><p class="lead">Every withdrawal waits here. Approving routes it to a PSP; rejecting closes it.</p></div>
        <div class="actions"><button class="secondary" id="refresh">Refresh</button></div></div>
      <div class="card flush" id="queue"></div>`;
    let last = null;
    $('#refresh').addEventListener('click', () => {
      last = null;
      load();
    });
    await load();
    pageTimer = setInterval(load, 4000);

    async function load() {
      const r = await crm('/crm/payments?status=AWAITING_APPROVAL&limit=200');
      const box = $('#queue');
      if (!box) return;
      const sig = r.data.map((p) => p.id).join(',');
      if (sig === last) return; // only re-render when the queue changed (keeps buttons stable)
      last = sig;
      box.innerHTML = `<table data-testid="approvals-table"><thead><tr><th>Requested</th><th>Payment</th><th>Customer</th><th class="num">Amount</th><th>PSP</th><th></th></tr></thead><tbody>
        ${r.data.map((p) => `<tr data-testid="approval-row" data-payment-id="${esc(p.id)}">
          <td class="small nowrap">${time(p.createdAt)}</td>
          <td><a href="#/transactions/${esc(p.id)}" class="mono small">${esc(p.id)}</a></td>
          <td>${customerCell(p)}</td>
          <td class="num nowrap"><b>${money(p.amount, p.currency)}</b></td>
          <td class="small">${p.requestedPspAccountId ? esc(p.requestedPspAccountId) : 'Auto'}</td>
          <td class="nowrap right"><button class="ok small" data-approve="${esc(p.id)}" data-testid="approve">Approve</button>
            <button class="danger small" data-reject="${esc(p.id)}" data-testid="reject">Reject</button></td></tr>`).join('') ||
          '<tr><td colspan="6" class="empty" data-testid="approvals-empty">No withdrawals waiting.</td></tr>'}
        </tbody></table>`;
      $$('[data-approve]', box).forEach((b) => b.addEventListener('click', () => { b.disabled = true; approve(b.dataset.approve, () => { last = null; load(); }); }));
      $$('[data-reject]', box).forEach((b) => b.addEventListener('click', () => reject(b.dataset.reject, () => { last = null; load(); })));
    }
  }

  /* ------------------------------------------------------------ transactions */
  const STATUSES = ['AWAITING_APPROVAL', 'CREATED', 'PENDING', 'SUCCESS', 'FAILED', 'REJECTED', 'REFUNDED'];
  async function transactions() {
    const params = new URLSearchParams((location.hash.split('?')[1]) || '');
    const opt = (vals, sel) => `<option value="">All</option>` + vals.map(([v, l]) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(l)}</option>`).join('');
    view().innerHTML = `
      <div class="topbar"><div><h1>Transactions</h1><p class="lead">All of ${esc(brand.name)}'s deposits and withdrawals. Click a row for details and refunds.</p></div></div>
      <form class="card inline" id="filters" data-testid="filters" style="align-items:end">
        <label class="field" style="min-width:170px">Status<select name="status" id="f-status">${opt(STATUSES.map((s) => [s, s]), params.get('status'))}</select></label>
        <label class="field" style="min-width:140px">Type<select name="type" id="f-type">${opt([['DEPOSIT', 'Deposit'], ['WITHDRAWAL', 'Withdrawal']], params.get('type'))}</select></label>
        <label class="field" style="flex:1;min-width:220px">Search<input name="q" id="f-q" placeholder="payment id, customer email or PSP reference" value="${esc(params.get('q') || '')}"></label>
        <button type="submit" id="f-apply">Apply</button>
      </form>
      <div class="card flush" id="tx"></div>`;
    $('#filters').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = new URLSearchParams();
      for (const [k, v] of new FormData(e.target)) if (v) q.set(k, String(v));
      location.hash = `#/transactions${q.toString() ? '?' + q : ''}`;
    });
    let last = null;
    const load = async () => {
      const q = new URLSearchParams(params);
      q.set('limit', '200');
      const r = await crm(`/crm/payments?${q}`);
      const box = $('#tx');
      if (!box) return;
      const sig = r.data.map((p) => `${p.id}:${p.status}:${p.refundedAmount}`).join(',');
      if (sig === last) return;
      last = sig;
      box.innerHTML = `<table data-testid="tx-table"><thead><tr><th>Created</th><th>Payment</th><th>Type</th><th>Customer</th><th class="num">Amount</th><th>PSP account</th><th>Status</th></tr></thead><tbody>
        ${r.data.map((p) => `<tr class="clickable" data-href="#/transactions/${esc(p.id)}" data-testid="tx-row" data-payment-id="${esc(p.id)}">
          <td class="small nowrap">${time(p.createdAt)}</td><td class="mono small">${esc(p.id)}</td>
          <td>${p.type === 'DEPOSIT' ? 'Deposit' : 'Withdrawal'}</td><td>${customerCell(p)}</td>
          <td class="num nowrap">${money(p.amount, p.currency)}${p.refundedAmount ? `<div class="muted small">refunded ${money(p.refundedAmount, p.currency)}</div>` : ''}</td>
          <td class="small">${esc(p.pspAccountName || '-')}</td><td>${badge(p.status)}</td></tr>`).join('') || '<tr><td colspan="7" class="empty" data-testid="tx-empty">No transactions match</td></tr>'}
        </tbody></table>`;
      $$('tr[data-href]', box).forEach((tr) => tr.addEventListener('click', (e) => {
        if (e.target.closest('a')) return;
        location.hash = tr.dataset.href;
      }));
    };
    await load();
    pageTimer = setInterval(load, 5000);
  }

  /* ------------------------------------------------------------ transaction detail */
  async function detail(id) {
    let lastSig = null;
    const load = async () => {
      const p = await crm(`/crm/payments/${encodeURIComponent(id)}`);
      const sig = JSON.stringify(p);
      if (sig === lastSig) return p; // nothing changed: keep the DOM (and any half-typed input) as is
      lastSig = sig;
      const remaining = Math.round((p.amount - p.refundedAmount) * 100) / 100;
      const canRefund = p.type === 'DEPOSIT' && p.status === 'SUCCESS' && remaining > 0;
      const awaiting = p.status === 'AWAITING_APPROVAL';
      const rows = (list, cols, empty) => (list.length ? list.map(cols).join('') : `<tr><td colspan="8" class="empty">${empty}</td></tr>`);
      view().innerHTML = `
        <div class="topbar"><div><a href="#/transactions" class="small">← Transactions</a>
          <h1><span class="mono" data-testid="detail-id">${esc(p.id)}</span> ${badge(p.status, 'detail-status')}</h1>
          <p class="lead">${p.type === 'DEPOSIT' ? 'Deposit' : 'Withdrawal'} · ${money(p.amount, p.currency)} · ${p.customerName ? `<a href="#/customers/${esc(p.customerId)}">${esc(p.customerName)}</a>` : `customer <span class="mono">${esc(p.customerId || '-')}</span>`}</p></div>
          <div class="actions">
            ${awaiting ? `<button class="ok" id="d-approve" data-testid="detail-approve">Approve</button><button class="danger" id="d-reject" data-testid="detail-reject">Reject</button>` : ''}
          </div></div>
        ${canRefund ? `<form class="card inline" id="refund-form" data-testid="refund-form" style="align-items:end">
            <div style="flex:1"><h2 style="margin:0 0 4px">Refund</h2><span class="muted small">Refundable: <b data-testid="refundable">${money(remaining, p.currency)}</b>. Partial refunds keep the payment SUCCESS; a full refund makes it REFUNDED.</span></div>
            <label class="field">Amount (${esc(p.currency)})<input id="refund-amount" data-testid="refund-amount" type="number" step="0.01" min="0.01" max="${remaining}" value="${remaining}" style="width:160px"></label>
            <button type="submit" id="refund-submit" data-testid="refund-submit">Refund</button></form>` : ''}
        <div class="grid cols-2">
          <div class="card"><h2>Summary</h2><dl class="kv">
            <dt>Customer</dt><dd>${p.customerName ? `${esc(p.customerName)} <span class="muted small">${esc(p.customerEmail)}</span>` : esc(p.customerId || '-')}</dd>
            <dt>Type</dt><dd>${esc(p.type)}</dd>
            <dt>Amount</dt><dd data-testid="detail-amount">${money(p.amount, p.currency)}</dd>
            <dt>Routing</dt><dd>${p.routingMode === 'AUTO' ? 'Auto (routing engine)' : `Customer selected <span class="mono">${esc(p.requestedPspAccountId)}</span>`}</dd>
            <dt>PSP account</dt><dd data-testid="detail-psp">${esc(p.pspAccountName || '-')}</dd>
            <dt>PSP reference</dt><dd class="mono">${esc(p.pspReference || '-')}</dd>
            <dt>Settlement</dt><dd>${p.settlement ? `${money(p.settlement.amount, p.settlement.currency)} @ ${p.settlement.fxRate}` : '-'}</dd>
            <dt>Refunded</dt><dd data-testid="detail-refunded">${money(p.refundedAmount, p.currency)}</dd>
            <dt>Failure reason</dt><dd>${esc(p.failureReason || '-')}</dd>
            ${p.approval ? `<dt>Approval</dt><dd data-testid="detail-approval">${p.approval.decidedBy ? `${esc(p.approval.decidedBy)} · ${time(p.approval.decidedAt)}${p.approval.reason ? ` · “${esc(p.approval.reason)}”` : ''}` : 'waiting'}</dd>` : ''}
          </dl></div>
          <div class="card flush"><h2>State history</h2><table data-testid="events-table"><thead><tr><th>At</th><th>From</th><th>To</th><th>By</th></tr></thead><tbody>
            ${rows(p.events, (e) => `<tr data-testid="event-row"><td class="small nowrap">${time(e.at)}</td><td>${e.from ? badge(e.from, 'event-from') : '-'}</td><td>${badge(e.to, 'event-to')}</td><td class="small mono">${esc(e.source)}</td></tr>`, 'No events')}
          </tbody></table></div>
        </div>
        <div class="card flush"><h2>Routing attempts</h2><table data-testid="attempts-table"><thead><tr><th>#</th><th>PSP account</th><th>Outcome</th><th>HTTP</th><th class="num">Latency</th><th>Message</th></tr></thead><tbody>
          ${rows(p.routingAttempts, (a, i) => `<tr data-testid="attempt-row"><td>${i + 1}</td><td class="mono small">${esc(a.pspAccountId)}</td><td data-testid="attempt-outcome">${esc(a.outcome)}</td><td>${esc(a.httpStatus ?? '-')}</td><td class="num">${a.latencyMs ?? '-'} ms</td><td class="small">${esc(a.message || '')}</td></tr>`, awaiting ? 'Not routed yet: waiting for approval' : 'No attempts')}
        </tbody></table></div>
        <div class="grid cols-2">
          <div class="card flush"><h2>Refunds</h2><table data-testid="refunds-table"><thead><tr><th>Refund</th><th class="num">Amount</th><th>Status</th><th>By</th></tr></thead><tbody>
            ${rows(p.refunds, (r) => `<tr data-testid="refund-row"><td class="mono small">${esc(r.id)}<div class="muted">${time(r.createdAt)}</div></td><td class="num">${money(r.amount, p.currency)}</td><td>${badge(r.status)}</td><td class="small mono">${esc(r.initiatedBy || '')}</td></tr>`, 'No refunds')}
          </tbody></table></div>
          <div class="card flush"><h2>Callbacks sent to your backend</h2><table data-testid="notifications-table"><thead><tr><th>At</th><th>Status</th><th>Attempt</th><th>Result</th></tr></thead><tbody>
            ${rows(p.notifications, (n) => `<tr><td class="small nowrap">${time(n.at)}</td><td>${badge(n.status)}</td><td>${n.attempt}</td><td class="small">${n.httpStatus ? `HTTP ${n.httpStatus}` : esc(n.error || '')}</td></tr>`, 'No callbacks')}
          </tbody></table></div>
        </div>`;

      if (awaiting) {
        $('#d-approve').addEventListener('click', (e) => { e.target.disabled = true; approve(p.id, load); });
        $('#d-reject').addEventListener('click', () => reject(p.id, load));
      }
      if (canRefund) {
        $('#refund-form').addEventListener('submit', (ev) => {
          ev.preventDefault();
          const amount = Number($('#refund-amount').value);
          const key = uuid(); // same key if the operator double-clicks "Confirm"
          modal({
            title: 'Confirm refund',
            html: `<p>Refund <b>${money(amount, p.currency)}</b> of ${esc(p.id)} to ${esc(p.customerName || 'the customer')} through <b>${esc(p.pspAccountName)}</b>?</p>`,
            okText: 'Refund',
            onOk: async () => {
              const r = await crm(`/crm/payments/${encodeURIComponent(p.id)}/refund`, { method: 'POST', body: { amount }, idempotencyKey: key });
              toast(`Refunded ${money(r.refund.amount, r.refund.currency)}`);
              await load();
            },
          });
        });
      }
      return p;
    };
    const p = await load();
    if (!['SUCCESS', 'FAILED', 'REJECTED', 'REFUNDED'].includes(p.status)) {
      pageTimer = setInterval(async () => {
        if (document.querySelector('.modal-back')) return; // don't re-render under an open dialog
        const now = await load();
        if (['SUCCESS', 'FAILED', 'REJECTED', 'REFUNDED'].includes(now.status)) clearInterval(pageTimer);
      }, 1500);
    }
  }

  /* ------------------------------------------------------------ CRM users (admins) */
  async function users() {
    const r = await crm('/crm/users');
    view().innerHTML = `
      <div class="topbar"><div><h1>CRM users</h1><p class="lead">Staff who can sign in to ${esc(brand.name)}'s CRM. Agents work customers, approvals and refunds; admins also manage users.</p></div>
        <div class="actions"><button id="add-user" data-testid="add-user">+ Add user</button></div></div>
      <div class="card flush"><table data-testid="users-table"><thead><tr><th>User</th><th>Role</th><th>Status</th><th>Last sign-in</th><th></th></tr></thead><tbody>
      ${r.data.map((u) => `<tr data-testid="user-row" data-user-id="${esc(u.id)}"><td><b>${esc(u.name)}</b><div class="muted small">${esc(u.email)}</div></td>
        <td>${badge(u.role)}</td><td>${badge(u.status)}</td><td class="small">${u.lastLoginAt ? time(u.lastLoginAt) : 'never'}</td>
        <td class="right nowrap">${u.id === me.id ? '<span class="muted small">you</span>' : `
          <button class="secondary small" data-role="${esc(u.id)}" data-to="${u.role === 'ADMIN' ? 'AGENT' : 'ADMIN'}">Make ${u.role === 'ADMIN' ? 'agent' : 'admin'}</button>
          <button class="secondary small" data-status="${esc(u.id)}" data-to="${u.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE'}">${u.status === 'ACTIVE' ? 'Disable' : 'Enable'}</button>
          <button class="secondary small" data-reset="${esc(u.id)}">Reset password</button>`}</td></tr>`).join('')}
      </tbody></table></div>`;
    const act = async (fn) => {
      try {
        await fn();
        users();
      } catch (e) {
        toast(`${e.code}: ${e.message}`, 'err');
      }
    };
    $$('[data-role]').forEach((b) => b.addEventListener('click', () => act(() => crm(`/crm/users/${b.dataset.role}`, { method: 'PATCH', body: { role: b.dataset.to } }))));
    $$('[data-status]').forEach((b) => b.addEventListener('click', () => act(() => crm(`/crm/users/${b.dataset.status}`, { method: 'PATCH', body: { status: b.dataset.to } }))));
    $$('[data-reset]').forEach((b) =>
      b.addEventListener('click', async () => {
        const out = await crm(`/crm/users/${b.dataset.reset}/reset-password`, { method: 'POST' });
        showSecret('Password reset', out.user.email, out.temporaryPassword, 'They were signed out. Share this one-time password; they sign in at:');
      }),
    );
    $('#add-user').addEventListener('click', () =>
      modal({
        title: 'Add CRM user',
        html: `<div class="form"><label class="field">Name<input id="nu-name"></label><label class="field">Email<input id="nu-email" type="email"></label>
          <label class="field">Role<select id="nu-role"><option value="AGENT">Agent</option><option value="ADMIN">Admin</option></select></label></div>`,
        okText: 'Add user',
        onOk: async (m) => {
          const out = await crm('/crm/users', { method: 'POST', body: { name: $('#nu-name', m).value, email: $('#nu-email', m).value, role: $('#nu-role', m).value } });
          users();
          setTimeout(() => showSecretCrm(out.user.email, out.temporaryPassword), 50);
        },
      }),
    );
  }

  function showSecretCrm(email, password) {
    modal({
      title: 'CRM user added',
      html: `<p class="small">Share these with them. They sign in at <a href="${esc(brandUrl('crm', slug))}">${esc(brandUrl('crm', slug))}</a>:</p>
        <div class="secret"><span style="flex:1">${esc(email)} · ${esc(password)}</span><button class="small" data-copy="${esc(password)}">Copy</button></div><p class="small muted">Shown only now.</p>`,
      okText: 'Done',
      onOk: async () => {},
    });
  }

  /* ------------------------------------------------------------ integration */
  async function integration() {
    const i = await crm('/crm/integration');
    view().innerHTML = `
      <div class="topbar"><div><h1>Integration</h1><p class="lead">How ${esc(brand.name)} is connected to PayRoute. Changes are made by the platform team in the Orchestration Console.</p></div></div>
      <div class="grid cols-2">
        <div class="card"><h2>Your pages</h2><dl class="kv">
          <dt>Client portal (cashier)</dt><dd><a href="${esc(brandUrl('client', i.slug))}" target="_blank" rel="noopener">${esc(brandUrl('client', i.slug))}</a></dd>
          <dt>This CRM</dt><dd class="mono small">${esc(brandUrl('crm', i.slug))}</dd></dl></div>
        <div class="card"><h2>Server-to-server API</h2><dl class="kv">
          <dt>API base URL</dt><dd class="mono">${esc(i.apiBaseUrl)}</dd>
          <dt>API key</dt><dd><code>${esc(i.apiKeyPrefix)}…</code></dd>
          <dt>Callback URL</dt><dd class="mono small">${esc(i.callbackUrl || '-')}</dd>
          <dt>Allowed origins</dt><dd>${i.allowedOrigins.map((o) => `<div class="mono small">${esc(o)}</div>`).join('') || '-'}</dd></dl></div>
      </div>
      <div class="card flush"><h2>Payment methods (PSP accounts)</h2><table><thead><tr><th>Account</th><th>Provider</th><th>Types</th><th>Currencies</th></tr></thead><tbody>
        ${i.pspAccounts.map((a) => `<tr><td>${esc(a.name)}</td><td>${esc(a.provider)}</td><td>${a.supportedTypes.map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</td><td>${a.currencies.map(esc).join(', ')}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">None enabled</td></tr>'}
      </tbody></table></div>`;
  }
})();
