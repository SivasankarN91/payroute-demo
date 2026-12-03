/* Back Office: operators approve/reject withdrawals, inspect and refund transactions, reconcile. */
(function () {
  const { CFG, esc, $, $$, adminApi, errorHtml, toast, badge, money, time, uuid, modal, session, renderLogin } = window.UI;
  const view = () => $('#view');

  if (!session.get()) {
    renderLogin('PayRoute', 'Back Office', () => location.reload());
    return;
  }
  const operator = session.get().operator;
  $('#who').textContent = `Signed in as ${operator}`;
  $('#link-console').href = CFG.links.console;
  $('#link-client').href = CFG.links.client;
  $('#logout').addEventListener('click', (e) => {
    e.preventDefault();
    session.clear();
    location.reload();
  });

  let pageTimer = null;
  const STATUSES = ['AWAITING_APPROVAL', 'CREATED', 'PENDING', 'SUCCESS', 'FAILED', 'REJECTED', 'REFUNDED'];

  /* ------------------------------------------------------------ router */
  const routes = [
    [/^#\/approvals$/, approvals],
    [/^#\/transactions(\?.*)?$/, transactions],
    [/^#\/transactions\/([\w-]+)$/, (m) => detail(m[1])],
    [/^#\/reconciliation$/, reconciliation],
  ];
  async function render() {
    clearInterval(pageTimer);
    const hash = location.hash || '#/approvals';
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
    location.hash = '#/approvals';
  }
  window.addEventListener('hashchange', render);
  render();
  updateCount();
  setInterval(updateCount, 4000);

  async function updateCount() {
    try {
      const r = await adminApi('/manage/payments?status=AWAITING_APPROVAL&limit=500');
      const el = $('#approval-count');
      el.textContent = r.count;
      el.classList.toggle('hidden', r.count === 0);
    } catch (_) { /* ignore */ }
  }

  /* ------------------------------------------------------------ shared actions */
  async function approve(id, after) {
    try {
      const p = await adminApi(`/manage/payments/${encodeURIComponent(id)}/approve`, { method: 'POST' });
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
      html: `<p class="small">The customer is not paid and the brand gets a REJECTED callback.</p>
        <label class="field">Reason<textarea id="reject-reason" data-testid="reject-reason" maxlength="200" placeholder="e.g. KYC documents expired"></textarea></label>`,
      okText: 'Reject withdrawal',
      okClass: 'danger',
      onOk: async (m) => {
        await adminApi(`/manage/payments/${encodeURIComponent(id)}/reject`, { method: 'POST', body: { reason: $('#reject-reason', m).value } });
        toast('Withdrawal rejected');
        updateCount();
        after?.();
      },
    });
  }

  /* ------------------------------------------------------------ approvals */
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
      const r = await adminApi('/manage/payments?status=AWAITING_APPROVAL&limit=200');
      const box = $('#queue');
      if (!box) return;
      const sig = r.data.map((p) => p.id).join(',');
      if (sig === last) return; // only re-render when the queue changed (keeps buttons stable)
      last = sig;
      box.innerHTML = `<table data-testid="approvals-table"><thead><tr><th>Requested</th><th>Payment</th><th>Brand</th><th>Customer</th><th class="num">Amount</th><th>PSP</th><th></th></tr></thead><tbody>
        ${r.data.map((p) => `<tr data-testid="approval-row" data-payment-id="${esc(p.id)}">
          <td class="small nowrap">${time(p.createdAt)}</td>
          <td><a href="#/transactions/${esc(p.id)}" class="mono small">${esc(p.id)}</a></td>
          <td>${esc(p.brandName)}</td><td class="mono small">${esc(p.customerId || '-')}</td>
          <td class="num nowrap"><b>${money(p.amount, p.currency)}</b></td>
          <td class="small">${p.requestedPspAccountId ? esc(p.requestedPspAccountId) : 'Auto'}</td>
          <td class="nowrap right"><button class="ok small" data-approve="${esc(p.id)}" data-testid="approve">Approve</button>
            <button class="danger small" data-reject="${esc(p.id)}" data-testid="reject">Reject</button></td></tr>`).join('') ||
          '<tr><td colspan="7" class="empty" data-testid="approvals-empty">No withdrawals waiting. Request one in the Client Portal.</td></tr>'}
        </tbody></table>`;
      $$('[data-approve]', box).forEach((b) => b.addEventListener('click', () => { b.disabled = true; approve(b.dataset.approve, load); }));
      $$('[data-reject]', box).forEach((b) => b.addEventListener('click', () => reject(b.dataset.reject, load)));
    }
  }

  /* ------------------------------------------------------------ transactions */
  async function transactions() {
    const params = new URLSearchParams((location.hash.split('?')[1]) || '');
    const brands = await adminApi('/manage/brands');
    const opt = (vals, sel) => `<option value="">All</option>` + vals.map(([v, l]) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(l)}</option>`).join('');
    view().innerHTML = `
      <div class="topbar"><div><h1>Transactions</h1><p class="lead">Search across all brands. Click a row for routing details, history, refunds and callbacks.</p></div></div>
      <form class="card inline" id="filters" data-testid="filters" style="align-items:end">
        <label class="field" style="min-width:170px">Brand<select name="brandId" id="f-brand">${opt(brands.map((b) => [b.id, b.name]), params.get('brandId'))}</select></label>
        <label class="field" style="min-width:170px">Status<select name="status" id="f-status">${opt(STATUSES.map((s) => [s, s]), params.get('status'))}</select></label>
        <label class="field" style="min-width:140px">Type<select name="type" id="f-type">${opt([['DEPOSIT', 'Deposit'], ['WITHDRAWAL', 'Withdrawal']], params.get('type'))}</select></label>
        <label class="field" style="flex:1;min-width:220px">Search<input name="q" id="f-q" placeholder="payment id, customer id or PSP reference" value="${esc(params.get('q') || '')}"></label>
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
      const r = await adminApi(`/manage/payments?${q}`);
      const box = $('#tx');
      if (!box) return;
      const sig = r.data.map((p) => `${p.id}:${p.status}:${p.refundedAmount}`).join(',');
      if (sig === last) return;
      last = sig;
      box.innerHTML = `<table data-testid="tx-table"><thead><tr><th>Created</th><th>Payment</th><th>Brand</th><th>Type</th><th>Customer</th><th class="num">Amount</th><th>PSP account</th><th>Status</th></tr></thead><tbody>
        ${r.data.map((p) => `<tr class="clickable" data-href="#/transactions/${esc(p.id)}" data-testid="tx-row" data-payment-id="${esc(p.id)}">
          <td class="small nowrap">${time(p.createdAt)}</td><td class="mono small">${esc(p.id)}</td><td>${esc(p.brandName)}</td>
          <td>${p.type === 'DEPOSIT' ? 'Deposit' : 'Withdrawal'}</td><td class="mono small">${esc(p.customerId || '-')}</td>
          <td class="num nowrap">${money(p.amount, p.currency)}${p.refundedAmount ? `<div class="muted small">refunded ${money(p.refundedAmount, p.currency)}</div>` : ''}</td>
          <td class="small">${esc(p.pspAccountName || '-')}</td><td>${badge(p.status)}</td></tr>`).join('') || '<tr><td colspan="8" class="empty" data-testid="tx-empty">No transactions match</td></tr>'}
        </tbody></table>`;
      $$('tr[data-href]', box).forEach((tr) => tr.addEventListener('click', () => (location.hash = tr.dataset.href)));
    };
    await load();
    pageTimer = setInterval(load, 5000);
  }

  /* ------------------------------------------------------------ detail */
  async function detail(id) {
    let lastSig = null;
    const load = async () => {
      const p = await adminApi(`/manage/payments/${encodeURIComponent(id)}`);
      const sig = JSON.stringify(p);
      if (sig === lastSig) return p; // nothing changed: keep the DOM (and any half-typed input) as is
      lastSig = sig;
      const remaining = Math.round((p.amount - p.refundedAmount) * 100) / 100;
      const canRefund = p.type === 'DEPOSIT' && p.status === 'SUCCESS' && remaining > 0;
      const awaiting = p.status === 'AWAITING_APPROVAL';
      const rows = (list, cols, empty) => list.length ? list.map(cols).join('') : `<tr><td colspan="8" class="empty">${empty}</td></tr>`;
      view().innerHTML = `
        <div class="topbar"><div><a href="#/transactions" class="small">← Transactions</a>
          <h1><span class="mono" data-testid="detail-id">${esc(p.id)}</span> ${badge(p.status, 'detail-status')}</h1>
          <p class="lead">${esc(p.brandName)} · ${p.type === 'DEPOSIT' ? 'Deposit' : 'Withdrawal'} · ${money(p.amount, p.currency)} · customer <span class="mono">${esc(p.customerId || '-')}</span></p></div>
          <div class="actions">
            ${awaiting ? `<button class="ok" id="d-approve" data-testid="detail-approve">Approve</button><button class="danger" id="d-reject" data-testid="detail-reject">Reject</button>` : ''}
          </div></div>
        ${canRefund ? `<form class="card inline" id="refund-form" data-testid="refund-form" style="align-items:end">
            <div style="flex:1"><h2 style="margin:0 0 4px">Refund</h2><span class="muted small">Refundable: <b data-testid="refundable">${money(remaining, p.currency)}</b>. Partial refunds keep the payment SUCCESS; a full refund makes it REFUNDED.</span></div>
            <label class="field">Amount (${esc(p.currency)})<input id="refund-amount" data-testid="refund-amount" type="number" step="0.01" min="0.01" max="${remaining}" value="${remaining}" style="width:160px"></label>
            <button type="submit" id="refund-submit" data-testid="refund-submit">Refund</button></form>` : ''}
        <div class="grid cols-2">
          <div class="card"><h2>Summary</h2><dl class="kv">
            <dt>Brand</dt><dd>${esc(p.brandName)} <span class="muted mono small">${esc(p.brandId)}</span></dd>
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
          <div class="card flush"><h2>PSP webhooks received</h2><table><thead><tr><th>Received</th><th>Signature</th><th>Result</th></tr></thead><tbody>
            ${rows(p.webhooks, (w) => `<tr><td class="small nowrap">${time(w.receivedAt)}</td><td>${w.signatureValid ? badge('VALID') : badge('INVALID')}</td><td class="small">${esc(w.result || w.rejectionReason || '')}</td></tr>`, 'None yet')}
          </tbody></table></div>
        </div>
        <div class="card flush"><h2>Callbacks sent to the brand</h2><table data-testid="notifications-table"><thead><tr><th>At</th><th>Event</th><th>Status</th><th>URL</th><th>Attempt</th><th>Result</th></tr></thead><tbody>
          ${rows(p.notifications, (n) => `<tr><td class="small nowrap">${time(n.at)}</td><td class="small">${esc(n.event)}</td><td>${badge(n.status)}</td><td class="small mono">${esc(n.url)}</td><td>${n.attempt}</td><td class="small">${n.httpStatus ? `HTTP ${n.httpStatus}` : esc(n.error || '')}</td></tr>`, 'No callbacks (brand has no callback URL, or nothing changed yet)')}
        </tbody></table></div>`;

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
            html: `<p>Refund <b>${money(amount, p.currency)}</b> of ${esc(p.id)} to the customer through <b>${esc(p.pspAccountName)}</b>?</p>`,
            okText: 'Refund',
            onOk: async () => {
              const r = await adminApi(`/manage/payments/${encodeURIComponent(p.id)}/refund`, { method: 'POST', body: { amount }, idempotencyKey: key });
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

  /* ------------------------------------------------------------ reconciliation */
  async function reconciliation() {
    const today = new Date().toISOString().slice(0, 10);
    view().innerHTML = `
      <div class="topbar"><div><h1>Reconciliation</h1><p class="lead">Compare our records with each PSP account's daily report (UTC).</p></div></div>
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
})();
