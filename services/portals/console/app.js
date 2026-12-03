/* Orchestration Console: configure PSP accounts and brands (clients) of the platform. */
(function () {
  const { CFG, esc, $, $$, adminApi, errorHtml, toast, badge, money, time, modal, session, renderLogin } = window.UI;
  const view = () => $('#view');

  if (!session.get()) {
    renderLogin('PayRoute', 'Orchestration Console', () => location.reload());
    return;
  }
  $('#who').textContent = `Signed in as ${session.get().operator}`;
  $('#link-client').href = CFG.links.client;
  $('#link-backoffice').href = CFG.links.backoffice;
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
    [/^#\/settings$/, settings],
  ];
  async function render() {
    const hash = location.hash || '#/overview';
    const section = hash.split('/')[1];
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
      <div class="card"><h2>How the three portals fit together</h2>
        <ol class="small" style="margin:0;padding-left:18px">
          <li><b>Console (here)</b>: add PSP accounts, create brands, give each brand its PSPs, allowed origins and callback URL.</li>
          <li><b><a href="${esc(CFG.links.client)}" target="_blank" rel="noopener">Client Portal</a></b>: the brand's cashier. A customer picks a PSP (or Auto) and deposits or withdraws.</li>
          <li><b><a href="${esc(CFG.links.backoffice)}" target="_blank" rel="noopener">Back Office</a></b>: operators approve or reject withdrawals, refund deposits and reconcile with PSPs.</li>
        </ol></div>`;
  }

  /* ------------------------------------------------------------ brands */
  async function brandsList() {
    const [brands, accounts] = await Promise.all([adminApi('/manage/brands'), adminApi('/manage/psp-accounts')]);
    const accName = Object.fromEntries(accounts.map((a) => [a.id, a.name]));
    view().innerHTML = `
      <div class="topbar"><div><h1>Brands</h1><p class="lead">Clients using the platform: API keys, allowed origins, callback URLs and the PSP accounts each one may use.</p></div>
        <div class="actions"><a class="btn" href="#/brands/new" data-testid="new-brand">+ New brand</a></div></div>
      <div class="card flush"><table data-testid="brands-table"><thead><tr><th>Brand</th><th>Status</th><th>API key</th><th>Allowed origins</th><th>Callback URL</th><th>PSP accounts</th></tr></thead><tbody>
      ${brands.map((b) => `<tr class="clickable" data-href="#/brands/${esc(b.id)}" data-testid="brand-row" data-brand-id="${esc(b.id)}">
          <td><b data-testid="brand-name">${esc(b.name)}</b><div class="muted small mono">${esc(b.id)}</div></td>
          <td>${badge(b.status)}</td>
          <td><code>${esc(b.apiKeyPrefix)}…</code></td>
          <td>${b.allowedOrigins.map((o) => `<div class="mono small">${esc(o)}</div>`).join('') || '<span class="muted">none (server-to-server only)</span>'}</td>
          <td class="mono small">${esc(b.callbackUrl || '-')}</td>
          <td>${b.pspAccountIds.map((id) => `<span class="chip">${esc(accName[id] || id)}</span>`).join('') || '<span class="muted">none</span>'}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No brands yet</td></tr>'}
      </tbody></table></div>`;
    $$('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => (location.hash = tr.dataset.href)));
  }

  async function brandForm(id) {
    const [accounts, settingsData, brand] = await Promise.all([
      adminApi('/manage/psp-accounts'),
      adminApi('/manage/settings'),
      id ? adminApi(`/manage/brands/${encodeURIComponent(id)}`) : Promise.resolve(null),
    ]);
    const b = brand ?? { name: '', status: 'ACTIVE', allowedOrigins: [], callbackUrl: '', pspAccountIds: [] };
    view().innerHTML = `
      <div class="topbar"><div><a href="#/brands" class="small">← Brands</a><h1>${id ? esc(b.name) : 'New brand'}</h1>
        <p class="lead">${id ? `<span class="mono">${esc(b.id)}</span> · created ${time(b.createdAt)}` : 'A brand is a client (merchant) that sends payments through the platform.'}</p></div></div>
      <div id="key-panel"></div>
      <div class="grid cols-2">
        <form class="card form" id="brand-form" data-testid="brand-form" autocomplete="off">
          <h2>Brand details</h2>
          <label class="field">Brand name<input name="name" id="brand-name" required maxlength="60" value="${esc(b.name)}" placeholder="e.g. Orbit Sportsbook"></label>
          ${id ? `<label class="field">Status<select name="status" id="brand-status"><option ${b.status === 'ACTIVE' ? 'selected' : ''}>ACTIVE</option><option ${b.status === 'DISABLED' ? 'selected' : ''}>DISABLED</option></select>
            <span class="hint">A disabled brand's API key is refused (403 BRAND_DISABLED).</span></label>` : ''}
          <label class="field">Allowed origins (production site URLs)
            <textarea name="allowedOrigins" id="brand-origins" placeholder="https://www.orbit-sportsbook.com&#10;https://m.orbit-sportsbook.com">${esc(b.allowedOrigins.join('\n'))}</textarea>
            <span class="hint">One origin per line (scheme + host + optional port, no path). Browser calls from any other origin are refused with 403 ORIGIN_NOT_ALLOWED. The demo Client Portal runs on <code>${esc(CFG.links.client)}</code>.</span></label>
          <label class="field">Callback URL
            <input name="callbackUrl" id="brand-callback" value="${esc(b.callbackUrl || '')}" placeholder="https://api.orbit-sportsbook.com/payroute/callbacks">
            <span class="hint">We POST a signed status update here on every payment status change.</span></label>
          <div class="field"><b>PSP accounts this brand may use</b>
            <div class="checks" data-testid="brand-psp-accounts">
            ${accounts.map((a) => `<label class="check"><input type="checkbox" name="psp" value="${esc(a.id)}" data-testid="brand-psp-${esc(a.id)}" ${b.pspAccountIds.includes(a.id) ? 'checked' : ''}>
              <span><b>${esc(a.name)}</b> ${a.enabled ? '' : badge('DISABLED')}<br><span class="muted small">${esc(a.providerName)} · ${esc(a.supportedTypes.join(' + '))} · ${a.currencies.map(esc).join(', ')} · priority ${a.priority}</span></span></label>`).join('') || '<div class="muted">No PSP accounts yet. <a href="#/psp-accounts/new">Add one first.</a></div>'}
            </div></div>
          <div id="brand-error"></div>
          <div class="inline"><button type="submit" id="brand-save" data-testid="brand-save">${id ? 'Save changes' : 'Create brand'}</button><a class="btn secondary" href="#/brands">Cancel</a></div>
        </form>
        ${id ? `<div>
          <div class="card"><h2>API integration</h2>
            <dl class="kv">
              <dt>API base URL</dt><dd class="mono">${esc(settingsData.publicApiUrl)}</dd>
              <dt>API key</dt><dd><code data-testid="brand-key-prefix">${esc(b.apiKeyPrefix)}…</code> <span class="muted small">(only shown in full when created or rotated)</span></dd>
              <dt>Callback secret</dt><dd><code id="cb-secret">••••••••</code> <button class="secondary small" id="reveal-secret" type="button">Reveal</button></dd>
              <dt>Signature header</dt><dd class="small mono">${esc(settingsData.signatureHeader)}</dd>
            </dl>
            <div class="inline" style="margin-top:14px"><button class="danger small" id="rotate-key" type="button" data-testid="rotate-key">Rotate API key</button></div>
          </div>
          <div class="card"><h2>Example request</h2>
            <pre class="secret" style="display:block;white-space:pre-wrap">curl -X POST ${esc(settingsData.publicApiUrl)}/payments/deposit \\
  -H "X-Api-Key: ${esc(b.apiKeyPrefix)}…" \\
  -H "Idempotency-Key: $(uuidgen)" \\
  -H "Content-Type: application/json" \\
  -d '{"amount": 100, "currency": "USD", "customerId": "c-1001"}'</pre></div>
        </div>` : `<div class="card"><h2>What happens next</h2><p class="small">After you create the brand you get its <b>API key once</b>. Copy it into the brand's backend, or into the Client Portal ("Use another API key") to try it out. Only a hash of the key is stored.</p></div>`}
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
            showKey(r.apiKey, r.name, 'API key rotated');
            toast('API key rotated');
          },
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
      $('#brand-save').disabled = true;
      $('#brand-error').innerHTML = '';
      try {
        if (id) {
          await adminApi(`/manage/brands/${encodeURIComponent(id)}`, { method: 'PATCH', body });
          toast('Brand saved');
          $('#brand-save').disabled = false;
        } else {
          const created = await adminApi('/manage/brands', { method: 'POST', body });
          toast(`Brand ${created.name} created`);
          history.replaceState(null, '', `#/brands/${created.id}`);
          await brandForm(created.id);
          showKey(created.apiKey, created.name, 'Brand created');
        }
      } catch (e) {
        $('#brand-error').innerHTML = errorHtml(e);
        $('#brand-save').disabled = false;
      }
    });
  }

  function showKey(apiKey, name, title) {
    $('#key-panel').innerHTML = `<div class="card" data-testid="api-key-panel" style="border-color:var(--accent)">
      <h2>${esc(title)}: API key for ${esc(name)}</h2>
      <p class="small">Copy it now. It is <b>not shown again</b>; only its SHA-256 hash is stored.</p>
      <div class="secret"><span style="flex:1" data-testid="api-key-value">${esc(apiKey)}</span><button class="small" data-copy="${esc(apiKey)}">Copy</button></div>
      <p class="small muted" style="margin-bottom:0">Try it: open the <a href="${esc(CFG.links.client)}" target="_blank" rel="noopener">Client Portal</a> → "Use another API key" and paste it.</p></div>`;
    window.scrollTo({ top: 0, behavior: 'smooth' });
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
