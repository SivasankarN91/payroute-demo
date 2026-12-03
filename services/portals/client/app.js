/*
 * Client Portal = a brand's cashier page. It runs in the browser on the brand's origin and calls
 * the orchestrator's merchant API directly with the brand's API key, so the orchestrator checks
 * both the key and the Origin header (the brand's "allowed origins" from the console).
 * (In production a brand would keep its key on its own backend; here the cashier is the demo.)
 */
(function () {
  const { CFG, esc, $, $$, api, errorHtml, toast, badge, money, time, uuid } = window.UI;
  const root = $('#root');
  const store = {
    get key() { return localStorage.getItem('payroute.client.apiKey'); },
    set key(v) { v ? localStorage.setItem('payroute.client.apiKey', v) : localStorage.removeItem('payroute.client.apiKey'); },
    get customer() { return localStorage.getItem('payroute.client.customer') || 'cust-1001'; },
    set customer(v) { localStorage.setItem('payroute.client.customer', v); },
  };
  const merchant = (path, opts = {}) => api(path, { ...opts, headers: { ...(opts.headers || {}), 'X-Api-Key': store.key } });

  let brand = null;
  let type = 'DEPOSIT';
  let methods = null;
  let selected = 'AUTO';
  let current = null; // payment shown in the result panel
  let timers = [];

  start();

  async function start() {
    timers.forEach(clearInterval);
    timers = [];
    if (!store.key) return connectScreen();
    try {
      brand = await merchant('/brand');
    } catch (e) {
      return connectScreen(e);
    }
    cashier();
  }

  /* ------------------------------------------------------------ connect */
  function connectScreen(err) {
    root.innerHTML = `<div class="login"><div class="card" style="width:460px">
      <div class="logo" style="color:var(--ink);padding:0 0 12px"><div class="mark">P</div><div><b>Client Portal</b><span class="muted">Cashier demo for a brand on PayRoute</span></div></div>
      <p class="small">Choose which brand this cashier belongs to. Brands and their API keys are managed in the <a href="${esc(CFG.links.console)}" target="_blank" rel="noopener">Orchestration Console</a>.</p>
      ${err ? errorHtml(err) : ''}
      <div class="checks" style="margin:12px 0">
        ${(CFG.demoBrands || []).map((b) => `<button class="secondary" data-key="${esc(b.apiKey)}" data-testid="use-brand-${esc(b.name.toLowerCase().replace(/\W+/g, '-'))}">Use demo brand: ${esc(b.name)}</button>`).join('')}
      </div>
      <form class="form" id="key-form"><label class="field">Or paste a brand API key<input id="api-key-input" placeholder="pk_test_…" autocomplete="off"></label>
        <button type="submit" id="connect" data-testid="connect">Connect</button></form>
    </div></div>`;
    $$('[data-key]').forEach((b) => b.addEventListener('click', () => { store.key = b.dataset.key; start(); }));
    $('#key-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const k = $('#api-key-input').value.trim();
      if (k) { store.key = k; start(); }
    });
  }

  /* ------------------------------------------------------------ cashier */
  function cashier() {
    root.innerHTML = `
      <header class="client-top">
        <div class="logo"><div class="mark">${esc(brand.name[0])}</div><div><b data-testid="brand-name">${esc(brand.name)}</b><span>Cashier · powered by PayRoute</span></div></div>
        <div class="grow"></div>
        <label class="inline small">Customer <input id="customer" data-testid="customer-id" value="${esc(store.customer)}" maxlength="64"></label>
        <button class="link small" id="switch" data-testid="switch-brand">Switch brand</button>
      </header>
      <main class="client-main">
        <section>
          <div class="card">
            <div class="topbar" style="margin-bottom:14px"><h2 style="margin:0">Wallet</h2>
              <div class="segmented" data-testid="type-toggle"><button data-type="DEPOSIT" data-testid="tab-deposit">Deposit</button><button data-type="WITHDRAWAL" data-testid="tab-withdrawal">Withdraw</button></div></div>
            <form class="form" id="pay-form" autocomplete="off">
              <div class="amount-row">
                <label class="field">Amount<input id="amount" data-testid="amount" type="number" min="0" step="any" value="100" required></label>
                <label class="field">Currency<select id="currency" data-testid="currency"></select></label>
              </div>
              <div class="field"><b>Payment method</b><span class="hint muted small">Only PSPs enabled for ${esc(brand.name)} are listed. Auto lets the routing engine pick, with failover.</span>
                <div class="methods" id="methods" data-testid="methods"></div></div>
              <div id="pay-error"></div>
              <button type="submit" id="pay-submit" data-testid="submit-payment">Continue</button>
            </form>
          </div>
          <div class="card result" id="result" data-testid="result"><h2>Latest transaction</h2><p class="muted small">Your transaction status will appear here.</p></div>
        </section>
        <section>
          <div class="card flush"><h2>My transactions</h2><div id="history"></div></div>
          <div class="card"><h2>Brand callbacks <span class="muted small">(what ${esc(brand.name)}'s backend received)</span></h2><div id="callbacks" class="small"></div></div>
        </section>
      </main>`;

    $('#switch').addEventListener('click', () => { store.key = null; start(); });
    $('#customer').addEventListener('change', (e) => { store.customer = e.target.value.trim() || 'cust-1001'; refreshHistory(); });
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
    refreshCallbacks();
    timers.push(setInterval(refreshHistory, 2500), setInterval(refreshCallbacks, 3000), setInterval(refreshCurrent, 1200));
  }

  function syncType() {
    $$('[data-type]').forEach((b) => b.classList.toggle('active', b.dataset.type === type));
    $('#pay-submit').textContent = type === 'DEPOSIT' ? 'Deposit' : 'Request withdrawal';
  }

  async function loadMethods(first = false) {
    const ccySel = $('#currency');
    const amount = $('#amount').value;
    try {
      const q = new URLSearchParams({ type });
      if (ccySel.value) q.set('currency', ccySel.value);
      if (amount) q.set('amount', amount);
      methods = await merchant(`/payment-methods?${q}`);
      const currencies = methods.currencies;
      const keep = currencies.includes(ccySel.value) ? ccySel.value : currencies.includes('USD') ? 'USD' : currencies[0];
      ccySel.innerHTML = currencies.map((c) => `<option ${c === keep ? 'selected' : ''}>${esc(c)}</option>`).join('');
      if (first || keep !== methods.currency) {
        // currency list changed (or first load): ask again with the selected currency
        q.set('currency', keep || '');
        methods = await merchant(`/payment-methods?${q}`);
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
      '<div class="muted">No PSPs configured for this brand.</div>';
  }

  async function submit(ev) {
    ev.preventDefault();
    const body = {
      amount: Number($('#amount').value),
      currency: $('#currency').value,
      customerId: store.customer,
    };
    if (selected !== 'AUTO') body.pspAccountId = selected;
    $('#pay-submit').disabled = true;
    $('#pay-error').innerHTML = '';
    try {
      const p = await merchant(type === 'DEPOSIT' ? '/payments/deposit' : '/payments/withdrawal', { method: 'POST', body, idempotencyKey: uuid() });
      current = p;
      renderCurrent();
      refreshHistory();
      toast(type === 'DEPOSIT' ? 'Deposit submitted' : 'Withdrawal requested');
    } catch (e) {
      $('#pay-error').innerHTML = errorHtml(e);
    } finally {
      $('#pay-submit').disabled = false;
    }
  }

  const FINAL = new Set(['SUCCESS', 'FAILED', 'REJECTED', 'REFUNDED']);
  async function refreshCurrent() {
    if (!current || FINAL.has(current.status)) return;
    try {
      current = await merchant(`/payments/${encodeURIComponent(current.id)}`);
      renderCurrent();
    } catch (_) { /* ignore transient */ }
  }

  function renderCurrent() {
    const p = current;
    const steps = p.type === 'WITHDRAWAL' ? ['AWAITING_APPROVAL', 'PENDING', 'SUCCESS'] : ['CREATED', 'PENDING', 'SUCCESS'];
    const message = {
      AWAITING_APPROVAL: `Waiting for approval in the <a href="${esc(CFG.links.backoffice)}" target="_blank" rel="noopener">Back Office</a>. Nothing has been sent to a PSP yet.`,
      CREATED: 'Routing to a PSP…',
      PENDING: `Accepted by <b>${esc(p.pspAccountName || p.psp)}</b>. Waiting for the PSP's signed confirmation…`,
      SUCCESS: p.type === 'DEPOSIT' ? 'Funds received.' : 'Payout sent.',
      FAILED: `Failed: <b>${esc(p.failureReason || 'unknown')}</b>`,
      REJECTED: `Rejected by the operator: <b>${esc(p.approval?.reason || '')}</b>`,
      REFUNDED: 'Refunded.',
    }[p.status];
    $('#result').innerHTML = `<h2>Latest transaction</h2>
      <div class="inline" style="justify-content:space-between"><span class="mono small" data-testid="result-id">${esc(p.id)}</span>${badge(p.status, 'result-status')}</div>
      <div style="font-size:22px;font-weight:700;margin:6px 0">${money(p.amount, p.currency)} <span class="muted" style="font-size:13px;font-weight:500">${p.type === 'DEPOSIT' ? 'deposit' : 'withdrawal'} · ${p.routingMode === 'AUTO' ? 'Auto routing' : 'selected PSP'}</span></div>
      <div class="timeline">${steps.map((s, i) => `${i ? '<span class="arrow">→</span>' : ''}<span class="badge ${steps.indexOf(p.status) >= i || p.status === 'REFUNDED' ? `s-${s}` : 's-CREATED'}" style="${steps.indexOf(p.status) >= i ? '' : 'opacity:.45'}">${esc(s.replace(/_/g, ' '))}</span>`).join('')}</div>
      <p class="small" data-testid="result-message" style="margin:6px 0 0">${message || ''}</p>
      ${p.settlement && p.settlement.currency !== p.currency ? `<p class="small muted">Settled as ${money(p.settlement.amount, p.settlement.currency)} (rate ${p.settlement.fxRate})</p>` : ''}
      ${p.routingAttempts.length > 1 ? `<p class="small muted">Routing: ${p.routingAttempts.map((a) => `${esc(a.psp)} ${esc(a.outcome)}`).join(' → ')}</p>` : ''}`;
  }

  async function refreshHistory() {
    const box = $('#history');
    if (!box) return;
    try {
      const r = await merchant(`/payments?customerId=${encodeURIComponent(store.customer)}&limit=15`);
      box.innerHTML = `<table data-testid="history-table"><thead><tr><th>When</th><th>Type</th><th class="num">Amount</th><th>PSP</th><th>Status</th></tr></thead><tbody>
        ${r.data.map((p) => `<tr data-testid="history-row" data-payment-id="${esc(p.id)}"><td class="small nowrap">${time(p.createdAt)}</td><td>${p.type === 'DEPOSIT' ? 'Deposit' : 'Withdrawal'}</td>
          <td class="num nowrap">${money(p.amount, p.currency)}</td><td class="small">${esc(p.pspAccountName || (p.routingMode === 'AUTO' ? 'Auto' : '-'))}</td><td>${badge(p.status)}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No transactions yet for this customer</td></tr>'}
        </tbody></table>`;
    } catch (e) {
      box.innerHTML = errorHtml(e);
    }
  }

  async function refreshCallbacks() {
    const box = $('#callbacks');
    if (!box) return;
    try {
      const r = await fetch(`callbacks/log?brandId=${encodeURIComponent(brand.id)}`).then((x) => x.json());
      box.innerHTML = r.data.slice(0, 8).map((c) => `<div class="cb-item" data-testid="callback-item">
          <div class="inline" style="justify-content:space-between"><span><b>${esc(c.body.event)}</b> · <span class="mono">${esc(c.body.paymentId)}</span></span>${badge(c.body.status)}</div>
          <div class="muted">${time(c.receivedAt)} · signed: <span class="mono">${esc((c.signature || 'none').slice(0, 26))}…</span></div></div>`).join('') ||
        '<p class="muted" style="margin:0">No callbacks yet. Each status change is POSTed (HMAC-signed) to the brand\'s callback URL.</p>';
    } catch (_) {
      box.innerHTML = '<p class="muted">Callback log unavailable.</p>';
    }
  }
})();
