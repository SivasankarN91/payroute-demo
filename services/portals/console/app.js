/*
 * Orchestration Console (platform team): onboard brands (each gets its own CRM + client portal),
 * manage PSP accounts, and monitor all brands' transactions and reconciliation (read-only:
 * approvals and refunds belong to each brand's own CRM).
 */
(function () {
  const { CFG, esc, $, $$, adminApi, errorHtml, toast, badge, money, time, modal, session, renderLogin, brandUrl } = window.UI;
  const view = () => $('#view');
  let pageTimer = null;

  if (!session.get()) {
    renderLogin('PayRoute', 'Orchestration Console', () => location.reload());
    return;
  }
  $('#who').textContent = `Signed in as ${session.get().operator}`;
  $('#link-client').href = CFG.links.client;
  $('#link-crm').href = CFG.links.crm;
  /** Origin of the client portal pages (pre-filled as a new brand's allowed origin). */
  const clientOrigin = new URL(CFG.links.client, location.href).origin;
  const STATUSES = ['AWAITING_APPROVAL', 'CREATED', 'PENDING', 'SUCCESS', 'FAILED', 'REJECTED', 'REFUNDED'];
  $('#logout').addEventListener('click', (e) => {
    e.preventDefault();
    session.clear();
    location.reload();
  });

  let providers = null;
  const loadProviders = async () => (providers ??= await adminApi('/manage/providers'));

  /* ------------------------------------------------------------ router */
  const routes = [
    [/^#\/overview$/, overview],
    [/^#\/brands$/, brandsList],
    [/^#\/brands\/new$/, () => brandForm(null)],
    [/^#\/brands\/([\w-]+)$/, (m) => brandForm(m[1])],
    [/^#\/psp-accounts$/, accountsList],
    [/^#\/psp-accounts\/new$/, () => accountForm(null)],
    [/^#\/psp-accounts\/([\w-]+)$/, (m) => accountForm(m[1])],
    [/^#\/transactions(\?.*)?$/, transactions],
    [/^#\/transactions\/([\w-]+)$/, (m) => txDetail(m[1])],
    [/^#\/reconciliation$/, reconciliation],
    [/^#\/settings$/, settings],
  ];
  async function render() {
    clearInterval(pageTimer);
    const hash = location.hash || '#/overview';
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
            session.clear();
            location.reload();
            return;
          }
          view().innerHTML = errorHtml(e);
        }
        return;
      }
    }
    location.hash = '#/overview';
  }
  window.addEventListener('hashchange', render);
  render();

  /* ------------------------------------------------------------ overview */
  async function overview() {
    const o = await adminApi('/manage/overview');
    const kpi = (label, n, id) => `<div class="kpi" data-testid="kpi-${id}"><b>${n}</b><span>${label}</span></div>`;
    view().innerHTML = `
      <div class="topbar"><div><h1>Overview</h1><p class="lead">Platform health and configuration at a glance.</p></div>
        <div class="actions"><a class="btn secondary" href="#/brands/new">+ New brand</a><a class="btn" href="#/psp-accounts/new">+ Add PSP account</a></div></div>
      <div class="kpis">
        ${kpi('Brands', o.brands, 'brands')}
        ${kpi('PSP accounts', o.pspAccounts.length, 'psp-accounts')}
        ${kpi('Awaiting approval', o.counts.AWAITING_APPROVAL, 'awaiting')}
        ${kpi('Pending', o.counts.PENDING, 'pending')}
        ${kpi('Success', o.counts.SUCCESS, 'success')}
        ${kpi('Failed', o.counts.FAILED + o.counts.REJECTED, 'failed')}
      </div>
      <div class="grid cols-2">
        <div class="card flush"><h2>PSP account health</h2>
          <table data-testid="health-table"><thead><tr><th>Account</th><th>Provider</th><th>Enabled</th><th>Circuit</th><th class="num">Failures</th></tr></thead><tbody>
          ${o.pspAccounts.map((a) => `<tr><td><a href="#/psp-accounts/${esc(a.id)}">${esc(a.name)}</a></td><td>${esc(a.provider)}</td>
            <td>${badge(a.enabled ? 'ENABLED' : 'DISABLED')}</td><td>${badge(a.health.status)}</td><td class="num">${a.health.consecutiveFailures}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No PSP accounts yet</td></tr>'}
          </tbody></table></div>
        <div class="card flush"><h2>Settled volume</h2>
          <table><thead><tr><th>Type</th><th>Currency</th><th class="num">Count</th><th class="num">Total</th></tr></thead><tbody>
          ${o.settledVolume.map((v) => `<tr><td>${esc(v.type)}</td><td>${esc(v.currency)}</td><td class="num">${v.count}</td><td class="num">${money(v.total, v.currency)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No settled payments yet. Make one in the Client Portal.</td></tr>'}
          </tbody></table></div>
      </div>
      <div class="card"><h2>How the portals fit together</h2>
        <ol class="small" style="margin:0;padding-left:18px">
          <li><b>Console (here, platform team)</b>: add PSP accounts and onboard brands. Each brand gets its own CRM, client portal and API key.</li>
          <li><b>Brand CRM</b> (one per brand, e.g. <a href="${esc(brandUrl('crm', 'acme-trading'))}" target="_blank" rel="noopener">Acme Trading</a>): the brand's staff manage customers and KYC, approve withdrawals and refund.</li>
          <li><b>Client portal</b> (one per brand, e.g. <a href="${esc(brandUrl('client', 'acme-trading'))}" target="_blank" rel="noopener">Acme Trading</a>): the brand's customers sign up, then deposit or withdraw.</li>
        </ol></div>`;
  }

  /* ------------------------------------------------------------ brands */
  async function brandsList() {
    const [brands, accounts] = await Promise.all([adminApi('/manage/brands'), adminApi('/manage/psp-accounts')]);
    const accName = Object.fromEntries(accounts.map((a) => [a.id, a.name]));
    view().innerHTML = `
      <div class="topbar"><div><h1>Brands</h1><p class="lead">Clients on the platform. Each brand has its own CRM (back office), its own client portal for its customers, an API key and its PSP accounts.</p></div>
        <div class="actions"><a class="btn" href="#/brands/new" data-testid="new-brand">+ Onboard brand</a></div></div>
      <div class="card flush"><table data-testid="brands-table"><thead><tr><th>Brand</th><th>Status</th><th>CRM &amp; portal</th><th>API key</th><th>Allowed origins</th><th>PSP accounts</th></tr></thead><tbody>
      ${brands.map((b) => `<tr class="clickable" data-href="#/brands/${esc(b.id)}" data-testid="brand-row" data-brand-id="${esc(b.id)}">
          <td><b data-testid="brand-name">${esc(b.name)}</b><div class="muted small mono">${esc(b.slug)}</div></td>
          <td>${badge(b.status)}</td>
          <td class="small nowrap"><a href="${esc(brandUrl('crm', b.slug))}" target="_blank" rel="noopener">CRM ↗</a> · <a href="${esc(brandUrl('client', b.slug))}" target="_blank" rel="noopener">Portal ↗</a></td>
          <td><code>${esc(b.apiKeyPrefix)}…</code></td>
          <td>${b.allowedOrigins.map((o) => `<div class="mono small">${esc(o)}</div>`).join('') || '<span class="muted">none (server-to-server only)</span>'}</td>
          <td>${b.pspAccountIds.map((id) => `<span class="chip">${esc(accName[id] || id)}</span>`).join('') || '<span class="muted">none</span>'}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No brands yet</td></tr>'}
      </tbody></table></div>`;
    $$('tr[data-href]').forEach((tr) => tr.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      location.hash = tr.dataset.href;
    }));
  }

  async function brandForm(id) {
    const [accounts, settingsData, brand, crmUsers] = await Promise.all([
      adminApi('/manage/psp-accounts'),
      adminApi('/manage/settings'),
      id ? adminApi(`/manage/brands/${encodeURIComponent(id)}`) : Promise.resolve(null),
      id ? adminApi(`/manage/brands/${encodeURIComponent(id)}/crm-users`) : Promise.resolve({ data: [] }),
    ]);
    const b = brand ?? { name: '', status: 'ACTIVE', allowedOrigins: [clientOrigin], callbackUrl: '', pspAccountIds: [] };
    view().innerHTML = `
      <div class="topbar"><div><a href="#/brands" class="small">← Brands</a><h1>${id ? esc(b.name) : 'Onboard a brand'}</h1>
        <p class="lead">${id ? `<span class="mono">${esc(b.id)}</span> · <span class="mono">${esc(b.slug)}</span> · created ${time(b.createdAt)}` : 'A brand is a client company. Onboarding it creates its own CRM (with a first admin login), its customer portal and its API key.'}</p></div></div>
      <div id="key-panel"></div>
      <div class="grid cols-2">
        <form class="card form" id="brand-form" data-testid="brand-form" autocomplete="off">
          <h2>Brand details</h2>
          <label class="field">Brand name<input name="name" id="brand-name" required maxlength="60" value="${esc(b.name)}" placeholder="e.g. Orbit Sportsbook"></label>
          ${id ? `<label class="field">Status<select name="status" id="brand-status"><option ${b.status === 'ACTIVE' ? 'selected' : ''}>ACTIVE</option><option ${b.status === 'DISABLED' ? 'selected' : ''}>DISABLED</option></select>
            <span class="hint">A disabled brand's API key, CRM and client portal are all refused.</span></label>` : `
          <h2 style="margin-top:4px">First CRM admin</h2>
          <div class="row">
            <label class="field">Admin name<input name="adminName" id="crm-admin-name" required maxlength="60" placeholder="e.g. Olga Ops"></label>
            <label class="field">Admin email<input name="adminEmail" id="crm-admin-email" type="email" required placeholder="olga@orbit.example"></label>
          </div>
          <span class="hint muted small">They sign in to the brand's CRM with a one-time password shown after you create the brand, and can add their own team there.</span>`}
          <label class="field">Allowed origins (production site URLs)
            <textarea name="allowedOrigins" id="brand-origins" placeholder="https://www.orbit-sportsbook.com&#10;https://m.orbit-sportsbook.com">${esc(b.allowedOrigins.join('\n'))}</textarea>
            <span class="hint">One origin per line (scheme + host + optional port, no path). Browser calls from other origins are refused (403 ORIGIN_NOT_ALLOWED). Keep <code>${esc(clientOrigin)}</code> so the brand's PayRoute-hosted client portal works.</span></label>
          <label class="field">Callback URL
            <input name="callbackUrl" id="brand-callback" value="${esc(b.callbackUrl || '')}" placeholder="https://api.orbit-sportsbook.com/payroute/callbacks">
            <span class="hint">We POST a signed status update here on every payment status change.</span></label>
          <div class="field"><b>PSP accounts this brand may use</b>
            <div class="checks" data-testid="brand-psp-accounts">
            ${accounts.map((a) => `<label class="check"><input type="checkbox" name="psp" value="${esc(a.id)}" data-testid="brand-psp-${esc(a.id)}" ${b.pspAccountIds.includes(a.id) ? 'checked' : ''}>
              <span><b>${esc(a.name)}</b> ${a.enabled ? '' : badge('DISABLED')}<br><span class="muted small">${esc(a.providerName)} · ${esc(a.supportedTypes.join(' + '))} · ${a.currencies.map(esc).join(', ')} · priority ${a.priority}</span></span></label>`).join('') || '<div class="muted">No PSP accounts yet. <a href="#/psp-accounts/new">Add one first.</a></div>'}
            </div></div>
          <div id="brand-error"></div>
          <div class="inline"><button type="submit" id="brand-save" data-testid="brand-save">${id ? 'Save changes' : 'Onboard brand'}</button><a class="btn secondary" href="#/brands">Cancel</a></div>
        </form>
        ${id ? `<div>
          <div class="card"><h2>Brand pages</h2><dl class="kv">
            <dt>CRM (back office)</dt><dd><a href="${esc(brandUrl('crm', b.slug))}" target="_blank" rel="noopener" data-testid="brand-crm-link">${esc(brandUrl('crm', b.slug))}</a></dd>
            <dt>Client portal</dt><dd><a href="${esc(brandUrl('client', b.slug))}" target="_blank" rel="noopener" data-testid="brand-portal-link">${esc(brandUrl('client', b.slug))}</a></dd></dl></div>
          <div class="card flush"><h2>CRM logins</h2><table data-testid="crm-users-table"><thead><tr><th>User</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>
            ${crmUsers.data.map((u) => `<tr><td><b>${esc(u.name)}</b><div class="muted small">${esc(u.email)}</div></td><td>${badge(u.role)}</td><td>${badge(u.status)}</td>
              <td class="right"><button type="button" class="secondary small" data-reset-user="${esc(u.id)}">Reset password</button></td></tr>`).join('')}
          </tbody></table><p class="small muted" style="padding:0 20px">The brand's admins manage their own team inside their CRM. Use reset only when an admin is locked out.</p></div>
          <div class="card"><h2>API integration</h2>
            <dl class="kv">
              <dt>API base URL</dt><dd class="mono">${esc(settingsData.publicApiUrl)}</dd>
              <dt>API key</dt><dd><code data-testid="brand-key-prefix">${esc(b.apiKeyPrefix)}…</code> <span class="muted small">(only shown in full when created or rotated)</span></dd>
              <dt>Callback secret</dt><dd><code id="cb-secret">••••••••</code> <button class="secondary small" id="reveal-secret" type="button">Reveal</button></dd>
              <dt>Signature header</dt><dd class="small mono">${esc(settingsData.signatureHeader)}</dd>
            </dl>
            <div class="inline" style="margin-top:14px"><button class="danger small" id="rotate-key" type="button" data-testid="rotate-key">Rotate API key</button></div>
          </div>
        </div>` : `<div class="card"><h2>What onboarding creates</h2><ul class="small" style="margin:0;padding-left:18px">
            <li>The brand's own <b>CRM</b> at <code>${esc(CFG.links.crm)}&lt;brand&gt;/</code>, with the admin above</li>
            <li>Its <b>client portal</b> at <code>${esc(CFG.links.client)}&lt;brand&gt;/</code>, where its customers sign up and pay</li>
            <li>An <b>API key</b> for its own systems (shown once; only a hash is stored)</li></ul></div>`}
      </div>`;

    if (id) {
      $('#reveal-secret').addEventListener('click', () => {
        $('#cb-secret').textContent = b.callbackSecret;
      });
      $('#rotate-key').addEventListener('click', () =>
        modal({
          title: 'Rotate API key?',
          html: `<p>The current key for <b>${esc(b.name)}</b> stops working immediately. The new key is shown once.</p>`,
          okText: 'Rotate key',
          okClass: 'danger',
          onOk: async () => {
            const r = await adminApi(`/manage/brands/${encodeURIComponent(id)}/rotate-key`, { method: 'POST' });
            showOnboarding({ title: `New API key for ${r.name}`, apiKey: r.apiKey });
            toast('API key rotated');
          },
        }),
      );
      $$('[data-reset-user]').forEach((btn) =>
        btn.addEventListener('click', async () => {
          const out = await adminApi(`/manage/brands/${encodeURIComponent(id)}/crm-users/${btn.dataset.resetUser}/reset-password`, { method: 'POST' });
          showOnboarding({ title: `Password reset for ${out.user.email}`, crm: { email: out.user.email, password: out.temporaryPassword, url: brandUrl('crm', b.slug) } });
        }),
      );
    }

    $('#brand-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = new FormData(ev.target);
      const body = {
        name: String(f.get('name')),
        allowedOrigins: String(f.get('allowedOrigins') || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
        callbackUrl: String(f.get('callbackUrl') || '').trim() || null,
        pspAccountIds: f.getAll('psp').map(String),
      };
      if (id) body.status = String(f.get('status'));
      else body.crmAdmin = { name: String(f.get('adminName')), email: String(f.get('adminEmail')) };
      $('#brand-save').disabled = true;
      $('#brand-error').innerHTML = '';
      try {
        if (id) {
          await adminApi(`/manage/brands/${encodeURIComponent(id)}`, { method: 'PATCH', body });
          toast('Brand saved');
          $('#brand-save').disabled = false;
        } else {
          const created = await adminApi('/manage/brands', { method: 'POST', body });
          toast(`${created.name} onboarded`);
          history.replaceState(null, '', `#/brands/${created.id}`);
          await brandForm(created.id);
          showOnboarding({
            title: `${created.name} is onboarded`,
            apiKey: created.apiKey,
            crm: { email: created.crmAdmin.email, password: created.crmAdmin.temporaryPassword, url: brandUrl('crm', created.slug) },
            portal: brandUrl('client', created.slug),
          });
        }
      } catch (e) {
        $('#brand-error').innerHTML = errorHtml(e);
        $('#brand-save').disabled = false;
      }
    });
  }

  /** One-time secrets after onboarding / rotation / reset. Nothing here is shown again. */
  function showOnboarding({ title, apiKey, crm, portal }) {
    const secret = (label, value, testid) =>
      `<div class="small muted" style="margin:10px 0 4px">${label}</div><div class="secret"><span style="flex:1" data-testid="${testid}">${esc(value)}</span><button class="small" data-copy="${esc(value)}">Copy</button></div>`;
    $('#key-panel').innerHTML = `<div class="card" data-testid="onboarding-panel" style="border-color:var(--accent)">
      <h2>${esc(title)}</h2>
      <p class="small" style="margin:0">Copy these now. They are <b>not shown again</b>; only hashes are stored.</p>
      ${crm ? `<div class="small muted" style="margin:10px 0 4px">CRM sign-in at <a href="${esc(crm.url)}" target="_blank" rel="noopener" data-testid="onboarding-crm-url">${esc(crm.url)}</a></div>
        <div class="secret"><span style="flex:1"><span data-testid="crm-admin-email">${esc(crm.email)}</span> · <span data-testid="crm-admin-password">${esc(crm.password)}</span></span><button class="small" data-copy="${esc(crm.password)}">Copy password</button></div>` : ''}
      ${apiKey ? secret('API key (for the brand\'s own servers)', apiKey, 'api-key-value') : ''}
      ${portal ? `<p class="small" style="margin:12px 0 0">Customers sign up at <a href="${esc(portal)}" target="_blank" rel="noopener" data-testid="onboarding-portal-url">${esc(portal)}</a></p>` : ''}
    </div>`;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ------------------------------------------------------------ transactions (all brands, read-only) */
  async function transactions() {
    const params = new URLSearchParams((location.hash.split('?')[1]) || '');
    const brands = await adminApi('/manage/brands');
    const opt = (vals, sel) => `<option value="">All</option>` + vals.map(([v, l]) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(l)}</option>`).join('');
    view().innerHTML = `
      <div class="topbar"><div><h1>Transactions</h1><p class="lead">All brands, read-only. Approvals and refunds are done by each brand in its own CRM.</p></div></div>
      <form class="card inline" id="filters" style="align-items:end">
        <label class="field" style="min-width:170px">Brand<select name="brandId">${opt(brands.map((b) => [b.id, b.name]), params.get('brandId'))}</select></label>
        <label class="field" style="min-width:170px">Status<select name="status">${opt(STATUSES.map((s) => [s, s]), params.get('status'))}</select></label>
        <label class="field" style="min-width:140px">Type<select name="type">${opt([['DEPOSIT', 'Deposit'], ['WITHDRAWAL', 'Withdrawal']], params.get('type'))}</select></label>
        <label class="field" style="flex:1;min-width:220px">Search<input name="q" placeholder="payment id, customer or PSP reference" value="${esc(params.get('q') || '')}"></label>
        <button type="submit">Apply</button></form>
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
      const r = await adminApi(`/manage/payments?${q}`);
      const box = $('#tx');
      if (!box) return;
      const sig = r.data.map((p) => `${p.id}:${p.status}:${p.refundedAmount}`).join(',');
      if (sig === last) return;
      last = sig;
      box.innerHTML = `<table data-testid="tx-table"><thead><tr><th>Created</th><th>Payment</th><th>Brand</th><th>Type</th><th>Customer</th><th class="num">Amount</th><th>PSP account</th><th>Status</th></tr></thead><tbody>
        ${r.data.map((p) => `<tr class="clickable" data-href="#/transactions/${esc(p.id)}" data-testid="tx-row" data-payment-id="${esc(p.id)}">
          <td class="small nowrap">${time(p.createdAt)}</td><td class="mono small">${esc(p.id)}</td><td>${esc(p.brandName)}</td>
          <td>${p.type === 'DEPOSIT' ? 'Deposit' : 'Withdrawal'}</td><td class="small">${esc(p.customerEmail || p.customerId || '-')}</td>
          <td class="num nowrap">${money(p.amount, p.currency)}</td><td class="small">${esc(p.pspAccountName || '-')}</td><td>${badge(p.status)}</td></tr>`).join('') || '<tr><td colspan="8" class="empty">No transactions match</td></tr>'}
        </tbody></table>`;
      $$('tr[data-href]', box).forEach((tr) => tr.addEventListener('click', () => (location.hash = tr.dataset.href)));
    };
    await load();
    pageTimer = setInterval(load, 5000);
  }

  async function txDetail(id) {
    const p = await adminApi(`/manage/payments/${encodeURIComponent(id)}`);
    const brandsList = await adminApi('/manage/brands');
    const b = brandsList.find((x) => x.id === p.brandId);
    const rows = (list, cols, empty) => (list.length ? list.map(cols).join('') : `<tr><td colspan="8" class="empty">${empty}</td></tr>`);
    view().innerHTML = `
      <div class="topbar"><div><a href="#/transactions" class="small">← Transactions</a>
        <h1><span class="mono">${esc(p.id)}</span> ${badge(p.status)}</h1>
        <p class="lead">${esc(p.brandName)} · ${p.type === 'DEPOSIT' ? 'Deposit' : 'Withdrawal'} · ${money(p.amount, p.currency)} · ${esc(p.customerEmail || p.customerId || '-')}</p></div>
        ${b ? `<div class="actions"><a class="btn secondary" href="${esc(brandUrl('crm', b.slug))}#/transactions/${esc(p.id)}" target="_blank" rel="noopener">Open in ${esc(b.name)} CRM ↗</a></div>` : ''}</div>
      <div class="grid cols-2">
        <div class="card"><h2>Summary</h2><dl class="kv">
          <dt>PSP account</dt><dd>${esc(p.pspAccountName || '-')}</dd><dt>PSP reference</dt><dd class="mono">${esc(p.pspReference || '-')}</dd>
          <dt>Routing</dt><dd>${p.routingMode === 'AUTO' ? 'Auto' : `Selected ${esc(p.requestedPspAccountId)}`}</dd>
          <dt>Settlement</dt><dd>${p.settlement ? `${money(p.settlement.amount, p.settlement.currency)} @ ${p.settlement.fxRate}` : '-'}</dd>
          <dt>Refunded</dt><dd>${money(p.refundedAmount, p.currency)}</dd><dt>Failure reason</dt><dd>${esc(p.failureReason || '-')}</dd>
          ${p.approval ? `<dt>Approval</dt><dd>${p.approval.decidedBy ? `${esc(p.approval.decidedBy)} · ${time(p.approval.decidedAt)}` : 'waiting (brand CRM)'}</dd>` : ''}</dl></div>
        <div class="card flush"><h2>State history</h2><table><thead><tr><th>At</th><th>To</th><th>By</th></tr></thead><tbody>
          ${rows(p.events, (e) => `<tr><td class="small nowrap">${time(e.at)}</td><td>${badge(e.to)}</td><td class="small mono">${esc(e.source)}</td></tr>`, 'No events')}</tbody></table></div>
      </div>
      <div class="card flush"><h2>Routing attempts</h2><table><thead><tr><th>#</th><th>PSP account</th><th>Outcome</th><th>HTTP</th><th class="num">Latency</th></tr></thead><tbody>
        ${rows(p.routingAttempts, (a, i) => `<tr><td>${i + 1}</td><td class="mono small">${esc(a.pspAccountId)}</td><td>${esc(a.outcome)}</td><td>${esc(a.httpStatus ?? '-')}</td><td class="num">${a.latencyMs ?? '-'} ms</td></tr>`, 'No attempts')}</tbody></table></div>
      <div class="card flush"><h2>PSP webhooks received</h2><table><thead><tr><th>Received</th><th>Signature</th><th>Result</th></tr></thead><tbody>
        ${rows(p.webhooks, (w) => `<tr><td class="small nowrap">${time(w.receivedAt)}</td><td>${w.signatureValid ? badge('VALID') : badge('INVALID')}</td><td class="small">${esc(w.result || w.rejectionReason || '')}</td></tr>`, 'None yet')}</tbody></table></div>`;
  }

  /* ------------------------------------------------------------ reconciliation */
  async function reconciliation() {
    const today = new Date().toISOString().slice(0, 10);
    view().innerHTML = `
      <div class="topbar"><div><h1>Reconciliation</h1><p class="lead">Compare platform records with each PSP account's daily report (UTC), across all brands.</p></div></div>
      <form class="card inline" id="rec-form" style="align-items:end"><label class="field">Date<input type="date" id="rec-date" value="${today}"></label><button type="submit" id="rec-run" data-testid="rec-run">Run reconciliation</button></form>
      <div id="rec"></div>`;
    const run = async (e) => {
      e?.preventDefault();
      $('#rec').innerHTML = '<p class="muted">Running…</p>';
      try {
        const r = await adminApi(`/manage/reconciliation/daily?date=${$('#rec-date').value}`);
        $('#rec').innerHTML = `
          <div class="kpis"><div class="kpi" data-testid="rec-matched"><b>${r.summary.matched}</b><span>Matched</span></div>
            <div class="kpi"><b>${r.summary.inFlight}</b><span>In flight</span></div>
            <div class="kpi" data-testid="rec-mismatched"><b>${r.summary.mismatched}</b><span>Breaks</span></div></div>
          <div class="card flush"><h2>By PSP account</h2><table><thead><tr><th>Account</th><th>Reachable</th><th class="num">Ours</th><th class="num">PSP</th><th class="num">Matched</th><th class="num">Breaks</th></tr></thead><tbody>
            ${r.psps.map((x) => `<tr><td>${esc(x.name)}</td><td>${x.reachable ? badge('UP') : badge('DOWN')}</td><td class="num">${x.orchestratorCount ?? '-'}</td><td class="num">${x.pspCount ?? '-'}</td><td class="num">${x.matched ?? '-'}</td><td class="num">${x.mismatched ?? '-'}</td></tr>`).join('')}
          </tbody></table></div>
          <div class="card flush"><h2>Breaks</h2><table data-testid="rec-breaks"><thead><tr><th>Type</th><th>Payment</th><th>PSP ref</th><th>Ours</th><th>PSP</th></tr></thead><tbody>
            ${r.mismatches.map((m) => `<tr><td>${badge(m.type)}</td><td>${m.orchestrator ? `<a class="mono small" href="#/transactions/${esc(m.paymentId)}">${esc(m.paymentId)}</a>` : `<span class="mono small">${esc(m.paymentId || '-')}</span>`}</td>
              <td class="mono small">${esc(m.pspReference)}</td><td class="small">${m.orchestrator ? `${esc(m.orchestrator.status)} · ${money(m.orchestrator.amount, m.orchestrator.currency)}` : '-'}</td>
              <td class="small">${m.pspRecord ? `${esc(m.pspRecord.status)} · ${money(m.pspRecord.amount, m.pspRecord.currency)}` : '-'}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No breaks. Everything reconciles.</td></tr>'}
          </tbody></table></div>`;
      } catch (err) {
        $('#rec').innerHTML = errorHtml(err);
      }
    };
    $('#rec-form').addEventListener('submit', run);
    run();
  }

  /* ------------------------------------------------------------ PSP accounts */
  async function accountsList() {
    const accounts = await adminApi('/manage/psp-accounts');
    view().innerHTML = `
      <div class="topbar"><div><h1>PSP accounts</h1><p class="lead">Merchant accounts (MIDs) on the integrated providers. Routing uses each account's currencies, limits and priority.</p></div>
        <div class="actions"><a class="btn" href="#/psp-accounts/new" data-testid="new-psp-account">+ Add PSP account</a></div></div>
      <div class="card flush"><table data-testid="accounts-table"><thead><tr><th>Account</th><th>Provider</th><th class="num">Priority</th><th>Types</th><th>Currencies &amp; limits</th><th>Status</th><th>Health</th></tr></thead><tbody>
      ${accounts.map((a) => `<tr class="clickable" data-href="#/psp-accounts/${esc(a.id)}" data-testid="account-row" data-account-id="${esc(a.id)}">
          <td><b>${esc(a.name)}</b><div class="muted small mono">${esc(a.id)}</div></td>
          <td>${esc(a.providerName)}${a.settlementCurrency ? `<div class="muted small">settles in ${esc(a.settlementCurrency)}</div>` : ''}</td>
          <td class="num">${a.priority}</td>
          <td>${a.supportedTypes.map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</td>
          <td class="small">${Object.entries(a.limits).map(([c, l]) => `<div><b>${esc(c)}</b> ${l.min.toLocaleString()} – ${l.max.toLocaleString()}</div>`).join('')}</td>
          <td>${badge(a.enabled ? 'ENABLED' : 'DISABLED')}</td>
          <td>${badge(a.health.status)}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No PSP accounts yet</td></tr>'}
      </tbody></table></div>`;
    $$('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => (location.hash = tr.dataset.href)));
  }

  function limitRow(ccy = '', min = '', max = '') {
    return `<div class="inline limit-row" data-testid="limit-row">
      <input class="ccy" placeholder="USD" maxlength="3" value="${esc(ccy)}" style="width:90px">
      <input class="min" type="number" step="any" min="0" placeholder="min" value="${esc(min)}" style="width:140px">
      <input class="max" type="number" step="any" min="0" placeholder="max" value="${esc(max)}" style="width:160px">
      <button type="button" class="secondary small remove-limit">Remove</button></div>`;
  }

  async function accountForm(id) {
    const provs = await loadProviders();
    const a = id ? await adminApi(`/manage/psp-accounts/${encodeURIComponent(id)}`) : null;
    const first = provs[0];
    const v = a ?? { provider: first.key, name: '', baseUrl: first.defaultBaseUrl, clientId: '', supportedTypes: first.supportedTypes, limits: first.defaultLimits, priority: 50, enabled: true };
    view().innerHTML = `
      <div class="topbar"><div><a href="#/psp-accounts" class="small">← PSP accounts</a><h1>${a ? esc(a.name) : 'Add PSP account'}</h1>
        <p class="lead">${a ? `<span class="mono">${esc(a.id)}</span> · ${esc(a.providerName)}` : 'Connect a merchant account on one of the integrated providers.'}</p></div></div>
      <div class="grid cols-2">
        <form class="card form" id="account-form" data-testid="account-form" autocomplete="off">
          <h2>Connection</h2>
          <div class="row">
            <label class="field">Provider
              <select name="provider" id="acc-provider" ${a ? 'disabled' : ''}>${provs.map((p) => `<option value="${esc(p.key)}" ${p.key === v.provider ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
            <label class="field">Account name<input name="name" id="acc-name" required maxlength="60" value="${esc(v.name)}" placeholder="e.g. BetaPay · EU MID"></label>
          </div>
          <label class="field">API base URL<input name="baseUrl" id="acc-base-url" required value="${esc(v.baseUrl)}"><span class="hint">Where the orchestrator calls this PSP (OAuth token + payments).</span></label>
          <div class="row">
            <label class="field">OAuth client ID<input name="clientId" id="acc-client-id" required value="${esc(v.clientId)}"></label>
            <label class="field">OAuth client secret<input name="clientSecret" id="acc-client-secret" type="password" ${a ? 'placeholder="leave blank to keep current"' : 'required'}></label>
          </div>
          <label class="field">Webhook signing secret<input name="webhookSecret" id="acc-webhook-secret" type="password" ${a ? 'placeholder="leave blank to keep current"' : 'required'}>
            <span class="hint">Used to verify the PSP's HMAC-SHA256 webhook signatures.</span></label>
          <div class="note small inline" style="justify-content:space-between">Sandbox: let the provider issue a new test merchant (client ID, secret and webhook secret).
            <button type="button" class="secondary small" id="gen-sandbox" data-testid="generate-sandbox">Generate sandbox credentials</button></div>
          <h2 style="margin-top:6px">Routing</h2>
          <div class="inline">${['DEPOSIT', 'WITHDRAWAL'].map((t) => `<label class="inline"><input type="checkbox" name="types" value="${t}" ${v.supportedTypes.includes(t) ? 'checked' : ''}> ${t}</label>`).join('')}</div>
          <div class="field"><b>Currencies and amount limits</b><div id="limits">${Object.entries(v.limits).map(([c, l]) => limitRow(c, l.min, l.max)).join('')}</div>
            <div><button type="button" class="secondary small" id="add-limit">+ Add currency</button></div></div>
          <div class="row">
            <label class="field">Priority<input name="priority" id="acc-priority" type="number" min="1" max="1000" value="${esc(v.priority)}"><span class="hint">Lower is tried first in Auto routing.</span></label>
            <label class="field">Status<select name="enabled" id="acc-enabled"><option value="true" ${v.enabled ? 'selected' : ''}>Enabled</option><option value="false" ${!v.enabled ? 'selected' : ''}>Disabled</option></select></label>
          </div>
          <div id="acc-error"></div>
          <div class="inline"><button type="submit" id="acc-save" data-testid="account-save">${a ? 'Save changes' : 'Add PSP account'}</button><a class="btn secondary" href="#/psp-accounts">Cancel</a></div>
        </form>
        <div>
          ${a ? `<div class="card"><h2>Give this to the PSP</h2><dl class="kv">
            <dt>Webhook URL</dt><dd><code data-testid="account-webhook-url">${esc(a.webhookUrl)}</code> <button type="button" class="secondary small" data-copy="${esc(a.webhookUrl)}">Copy</button></dd>
            <dt>Client secret</dt><dd><code>${esc(a.clientSecret)}</code></dd>
            <dt>Webhook secret</dt><dd><code>${esc(a.webhookSecret)}</code></dd>
            <dt>Health</dt><dd>${badge(a.health.status)} <span class="muted small">${a.health.consecutiveFailures} consecutive failures</span></dd></dl></div>` : ''}
          <div class="card"><h2>How routing uses this</h2><p class="small" style="margin:0">A brand can only use PSP accounts assigned to it (Brands → PSP accounts). In <b>Auto</b> mode, eligible accounts (type, currency, limits) are tried in priority order, with failover on 5xx/timeout. After 3 failures in a row an account is skipped for 30s. A customer can also pick this account explicitly in the Client Portal (no failover).</p></div>
        </div>
      </div>`;

    const prov = () => provs.find((p) => p.key === $('#acc-provider').value);
    if (!a) {
      $('#acc-provider').addEventListener('change', () => {
        const p = prov();
        $('#acc-base-url').value = p.defaultBaseUrl;
        $('#limits').innerHTML = Object.entries(p.defaultLimits).map(([c, l]) => limitRow(c, l.min, l.max)).join('');
        $$('input[name="types"]').forEach((cb) => (cb.checked = p.supportedTypes.includes(cb.value)));
      });
    }
    $('#add-limit').addEventListener('click', () => $('#limits').insertAdjacentHTML('beforeend', limitRow()));
    $('#limits').addEventListener('click', (e) => {
      if (e.target.classList.contains('remove-limit')) e.target.closest('.limit-row').remove();
    });
    $('#gen-sandbox').addEventListener('click', async (e) => {
      e.target.disabled = true;
      try {
        const c = await adminApi('/manage/psp-accounts/sandbox-credentials', {
          method: 'POST',
          body: { provider: a ? a.provider : $('#acc-provider').value, baseUrl: $('#acc-base-url').value },
        });
        $('#acc-client-id').value = c.clientId;
        $('#acc-client-secret').value = c.clientSecret;
        $('#acc-webhook-secret').value = c.webhookSecret;
        if (!$('#acc-name').value) $('#acc-name').value = `${prov()?.name ?? a.providerName} · Sandbox ${c.clientId.slice(-4)}`;
        toast(`Sandbox merchant ${c.clientId} issued by the provider`);
      } catch (err) {
        toast(`${err.code || 'Error'}: ${err.message}`, 'err');
      } finally {
        e.target.disabled = false;
      }
    });

    $('#account-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = new FormData(ev.target);
      const limits = {};
      $$('.limit-row').forEach((r) => {
        const c = $('.ccy', r).value.trim().toUpperCase();
        if (c) limits[c] = { min: Number($('.min', r).value), max: Number($('.max', r).value) };
      });
      const body = {
        name: String(f.get('name')),
        baseUrl: String(f.get('baseUrl')),
        clientId: String(f.get('clientId')),
        supportedTypes: f.getAll('types').map(String),
        limits,
        priority: Number(f.get('priority')),
        enabled: f.get('enabled') === 'true',
      };
      if (!a) body.provider = $('#acc-provider').value;
      if (f.get('clientSecret')) body.clientSecret = String(f.get('clientSecret'));
      if (f.get('webhookSecret')) body.webhookSecret = String(f.get('webhookSecret'));
      $('#acc-save').disabled = true;
      $('#acc-error').innerHTML = '';
      try {
        const saved = a
          ? await adminApi(`/manage/psp-accounts/${encodeURIComponent(a.id)}`, { method: 'PATCH', body })
          : await adminApi('/manage/psp-accounts', { method: 'POST', body });
        toast(a ? 'PSP account saved' : `PSP account ${saved.name} added. Assign it to a brand next.`);
        location.hash = `#/psp-accounts/${saved.id}`;
        if (a) await accountForm(saved.id);
      } catch (e) {
        $('#acc-error').innerHTML = errorHtml(e);
        $('#acc-save').disabled = false;
      }
    });
  }

  /* ------------------------------------------------------------ settings */
  async function settings() {
    const s = await adminApi('/manage/settings');
    view().innerHTML = `
      <div class="topbar"><div><h1>Platform settings</h1><p class="lead">Read-only. Set through environment variables on the orchestrator (see README).</p></div></div>
      <div class="card"><dl class="kv" data-testid="settings">
        <dt>Public API URL</dt><dd class="mono">${esc(s.publicApiUrl)}</dd>
        <dt>PSP webhook URL pattern</dt><dd class="mono">${esc(s.webhookBaseUrl)}</dd>
        <dt>PSP call timeout</dt><dd>${s.pspTimeoutMs} ms</dd>
        <dt>Circuit breaker</dt><dd>opens after ${s.breakerFailureThreshold} consecutive failures, for ${s.breakerCooldownMs / 1000}s</dd>
        <dt>Webhook replay window</dt><dd>${s.webhookToleranceSeconds}s</dd>
        <dt>Signature scheme</dt><dd class="mono small">${esc(s.signatureHeader)}</dd>
        <dt>Admin portal origins</dt><dd>${s.adminOrigins.map((o) => `<div class="mono small">${esc(o)}</div>`).join('')}</dd>
        <dt>Demo mode</dt><dd>${s.demoMode ? 'on (test helpers enabled)' : 'off'}</dd>
      </dl></div>`;
  }
})();
