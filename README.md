# PayRoute: a payment orchestration platform + its test automation

[![CI](https://github.com/<your-github-username>/payroute-demo/actions/workflows/ci.yml/badge.svg)](https://github.com/<your-github-username>/payroute-demo/actions/workflows/ci.yml)

**▶ Live demo: https://payroute-demo.onrender.com** · guided tour on the landing page · free tier, so the first load may take up to a minute ([how it's hosted](DEPLOY.md))

PayRoute is a small but realistic **payment orchestration platform**. Brands (merchants) send deposits
and withdrawals through one API. The platform routes each payment to one of several payment service
providers (PSPs), fails over when a PSP is down, verifies HMAC-signed webhooks, holds withdrawals for
back-office approval, handles refunds, and reconciles against the PSPs every day.

It comes as **three web portals** on top of the API, **three mock PSPs** you can break on purpose, and a
**Java test suite** (TestNG + REST Assured + Selenium Page Object Model + Extent Reports) that proves each
behaviour. A Postman collection and GitHub Actions CI are included.

| Portal | URL | Who uses it | What you can do |
|---|---|---|---|
| **Orchestration Console** | http://localhost:3000 | Platform team | Add PSP accounts (MIDs) on the integrated providers, generate sandbox credentials, create brands, set each brand's **allowed origins** (production site URLs), callback URL and PSPs, rotate API keys, see PSP health |
| **Client Portal** | http://localhost:3001 | A brand's customer (cashier) | See the brand's PSPs, **pick one or "Auto"**, deposit or request a withdrawal, watch the status update live, see the signed callbacks the brand received |
| **Back Office** | http://localhost:3002 | Payments operations | **Approve or reject withdrawals**, search transactions, see routing attempts / state history / webhooks / callbacks, **refund** a transaction (partial or full), run reconciliation |

Demo sign-in for the console and back office: any operator name + admin token `demo-admin-token`.

> Everything here is fictional demo code: the brands, PSPs, credentials, signing keys and FX rate are made up.
> It is not based on, and contains nothing from, any employer's or vendor's product.

---

## What it demonstrates

| Area | What's implemented |
|---|---|
| Multi-brand platform | Brands with their own API key (only the SHA-256 is stored, shown once, rotatable), allowed origins, callback URL and PSP accounts |
| Config as data | PSP accounts are created at runtime on built-in provider integrations, with their own OAuth credentials, webhook secret, currencies, limits, priority and on/off switch |
| Merchant API | `POST /payments/deposit`, `POST /payments/withdrawal`, `POST /payments/{id}/refund`, `GET /payments/{id}`, `GET /payment-methods` |
| Origin control | Browser calls must come from one of the brand's allowed origins (CORS preflight + per-brand check). Otherwise `403 ORIGIN_NOT_ALLOWED` |
| Idempotency | `Idempotency-Key`: replays the stored response, rejects key reuse with a different body, scoped per brand and endpoint |
| State machine | `CREATED → PENDING → SUCCESS/FAILED → REFUNDED` for deposits, and `AWAITING_APPROVAL → PENDING → …` or `→ REJECTED` for withdrawals, enforced with guarded SQL updates |
| Routing engine | **Auto**: the brand's eligible accounts by type, currency, limits and priority, with failover on 5xx, timeout or network error. **Selected**: the PSP the customer picked, no failover. A 422 decline is never retried elsewhere |
| PSP health | Circuit breaker per account: 3 consecutive failures mark it `DOWN` for 30 s |
| PSP auth | OAuth 2.0 client-credentials per account, token cache, refresh on 401 |
| Webhooks in | `X-PayRoute-Signature: t=…,v1=HMAC-SHA256(secret, t.rawBody)` per PSP account, constant-time compare, 5-minute replay window, amount check, duplicate-safe |
| Callbacks out | Every status change is POSTed to the brand's callback URL, signed with the brand's secret, retried, and logged for the back office |
| Approvals | Withdrawals wait for an operator. Approval is claimed atomically (two operators can't both send it), routed with the current config, and the decision is audited |
| Refunds | Partial and full, from the API or the back office. The amount is reserved before calling the PSP and released if the PSP fails |
| FX | CryptoPay settles KRW in USD at a fake fixed rate (1 USD = 1,350 KRW) |
| Reconciliation | Daily orchestrator vs per-account PSP reports: `STATUS_MISMATCH`, `AMOUNT_MISMATCH`, `MISSING_AT_PSP`, `MISSING_IN_ORCHESTRATOR` |
| Observability | JSON logs with request id, payment id and PSP account on every line; every webhook (even rejected ones) and every callback attempt is stored |
| Tests | 83 TestNG test methods (94 runs: 88 API + 6 Selenium UI), Extent HTML report, 27-request Postman collection, GitHub Actions CI |

---

## Architecture

```mermaid
flowchart LR
    subgraph Portals[Browser portals]
        CON[Orchestration Console :3000]
        CP[Client Portal :3001<br/>brand cashier]
        BO[Back Office :3002]
    end

    CP -->|X-Api-Key + Origin check<br/>Idempotency-Key| API
    CON -->|X-Admin-Token| MAN
    BO -->|X-Admin-Token| MAN

    subgraph O[Orchestrator - TypeScript / Express :8080]
        API[Merchant API] --> R[Routing engine<br/>brand's accounts · currency · limits · priority]
        MAN[Management API<br/>brands · PSP accounts · approvals · refunds]
        MAN --> R
        R --> H[Circuit breaker per account]
        R --> C[PSP client<br/>OAuth 2.0 token cache · timeout]
        WH[Webhook handler<br/>HMAC per account · state machine]
        N[Brand callbacks<br/>HMAC per brand · retries]
        REC[Daily reconciliation]
    end

    O <--> DB[(PostgreSQL<br/>brands · psp_accounts · payments · events<br/>refunds · idempotency · webhooks · callbacks)]

    C -->|Bearer| A[AlphaPay :8081]
    C -->|Bearer| B[BetaPay :8082]
    C -->|Bearer| K[CryptoPay :8083<br/>KRW → USD]
    A & B & K -. signed webhook .-> WH
    N -. signed callback .-> CP
    REC -->|GET /v1/transactions| A & B & K
```

## Deposit flow (client portal → PSP → webhook → brand callback)

```mermaid
sequenceDiagram
    autonumber
    participant U as Customer (Client Portal)
    participant O as Orchestrator
    participant DB as PostgreSQL
    participant A as AlphaPay
    participant B as BetaPay
    participant BR as Brand backend

    U->>O: GET /payment-methods (X-Api-Key, Origin)
    O-->>U: brand's PSP accounts + eligibility
    U->>O: POST /payments/deposit {100 USD, pspAccountId?} (Idempotency-Key)
    O->>O: check API key + allowed origin, claim idempotency key
    O->>DB: INSERT payment CREATED
    O->>A: POST /oauth/token, then POST /v1/payments (Bearer)
    alt Auto routing and AlphaPay 5xx / timeout
        A-->>O: 503 / no answer in 1.5 s
        O->>B: fail over: POST /v1/payments
        B-->>O: 202 {pspReference}
    else AlphaPay healthy (or customer picked it)
        A-->>O: 202 {pspReference}
    end
    O->>DB: CREATED → PENDING (+ routing attempts)
    O-->>U: 201 {status: PENDING, psp, routingAttempts}
    O-)BR: callback PENDING (signed with brand secret)
    A->>O: POST /webhooks/{pspAccountId} (X-PayRoute-Signature)
    O->>O: verify HMAC on raw body + timestamp, amount check
    O->>DB: PENDING → SUCCESS (guarded update)
    O-)BR: callback SUCCESS
    U->>O: GET /payments/{id} → SUCCESS
```

## Withdrawal flow (approval in the back office)

```mermaid
sequenceDiagram
    autonumber
    participant U as Customer (Client Portal)
    participant O as Orchestrator
    participant OP as Operator (Back Office)
    participant P as PSP

    U->>O: POST /payments/withdrawal {50 EUR}
    O-->>U: 201 AWAITING_APPROVAL (no PSP called)
    OP->>O: GET /manage/payments?status=AWAITING_APPROVAL
    alt approve
        OP->>O: POST /manage/payments/{id}/approve (X-Operator)
        O->>O: claim decision atomically, route with current config
        O->>P: POST /v1/payments
        P-->>O: 202, later signed webhook → SUCCESS / FAILED (e.g. INSUFFICIENT_FUNDS)
    else reject
        OP->>O: POST /manage/payments/{id}/reject {reason}
        O-->>OP: REJECTED (reason + operator recorded)
    end
```

## Payment state machine

```mermaid
stateDiagram-v2
    [*] --> CREATED: deposit
    [*] --> AWAITING_APPROVAL: withdrawal
    CREATED --> PENDING: PSP accepted (202)
    CREATED --> FAILED: all PSPs down / hard decline
    AWAITING_APPROVAL --> PENDING: approved + PSP accepted
    AWAITING_APPROVAL --> FAILED: approved, no PSP could take it
    AWAITING_APPROVAL --> REJECTED: operator rejected
    PENDING --> SUCCESS: signed webhook SUCCESS
    PENDING --> FAILED: signed webhook FAILED
    SUCCESS --> REFUNDED: fully refunded (partial keeps SUCCESS)
    FAILED --> [*]
    REJECTED --> [*]
    REFUNDED --> [*]
```

---

## Run it

### One command (Docker)

```bash
docker compose up --build
```

Open the **Console** (http://localhost:3000), **Client Portal** (http://localhost:3001) and
**Back Office** (http://localhost:3002). The API is at http://localhost:8080, the PSPs at 8081 to 8083,
and Postgres at `localhost:5433` (db/user `payroute`, password `payroute-demo`).

On first start the platform seeds:

| Seed | Details |
|---|---|
| PSP accounts | `psa_alphapay_main`, `psa_betapay_main`, `psa_cryptopay_main` (one per provider) |
| Brand **Acme Trading** | API key `pk_test_demo_acme_trading_0001`, all three PSP accounts |
| Brand **Nova Games** | API key `pk_test_demo_nova_games_0002`, AlphaPay + CryptoPay only |
| Allowed origin / callback | `http://localhost:3001` / the client portal's demo receiver |

### One URL (what the live demo runs)

```bash
cd services && npm ci && npm run build && npm run start:hosted   # http://localhost:10000
```

Everything is served by one process: landing page `/`, portals at `/console/`, `/portal/`, `/backoffice/`,
API at `/api`, mock PSPs at `/psp/<name>`. See [DEPLOY.md](DEPLOY.md) for free hosting on Render.

### Without Docker

The orchestrator falls back to **PGlite** (PostgreSQL compiled to WebAssembly, running in-process) when
`DATABASE_URL` is not set, so the whole platform also runs with just Node.js 20+:

```bash
cd services
npm ci
npm run start:local      # builds, then starts the API, 3 PSPs and 3 portals; Ctrl+C stops all
```

Data is in memory in this mode and is lost on restart.

### A 3-minute demo script

1. **Console → PSP accounts → Add PSP account**: choose BetaPay, click *Generate sandbox credentials*, set priority 5, save.
2. **Console → Brands → New brand**: name it, allowed origin `http://localhost:3001`, callback `http://localhost:3001/callbacks`, tick the new account. Copy the API key (shown once).
3. **Client Portal → Switch brand → paste the key**: only that brand's PSPs are offered. Pick the new account and deposit 100 USD. It goes PENDING, then SUCCESS, and the signed callbacks appear on the right.
4. Switch to **Withdraw** and request 40 USD. It shows *Awaiting approval*.
5. **Back Office → Approvals → Approve**: the withdrawal is routed and the customer sees SUCCESS.
6. **Back Office → Transactions → the deposit → Refund 30**: the refunded amount and the state history update.
7. Break a PSP (`POST http://localhost:8081/_sim/mode {"mode":"HTTP_500"}`) and deposit with *Auto*. The routing attempts show AlphaPay `HTTP_5XX` → BetaPay `ACCEPTED`.

### Tests

Needs Java 17+, Maven, and Chrome for the UI tests:

```bash
cd tests
mvn test                              # API + Selenium UI suite
mvn test -Dsuite=testng-api.xml       # API only, no browser needed
mvn test -Dheadless=false             # watch the browser
```

The Extent report is written to `tests/target/extent-report/index.html`.

### Postman

Import `postman/PayRoute.postman_collection.json` and `postman/PayRoute.local.postman_environment.json`,
then run the collection top to bottom. The folders are:

1. **Platform setup**: sandbox credentials → add a PSP account → create a brand → deposit as that brand.
2. **Merchant API**: idempotent replay, chosen PSP, KRW → CryptoPay, withdrawal request, foreign-origin 403.
3. **PSP webhooks**: unsigned (401) and correctly signed (HMAC computed in a pre-request script).
4. **Back Office**: approvals queue, approve, partial refund, over-refund 422, failover demo, reconciliation.

---

## API

**Merchant API** (header `X-Api-Key`; data is always scoped to the key's brand)

| Method | Path | Notes |
|---|---|---|
| `GET` | `/brand` | Which brand this key belongs to |
| `GET` | `/payment-methods?type=&currency=&amount=` | The brand's enabled PSP accounts, with `eligible` and `reason` |
| `POST` | `/payments/deposit` | `{amount, currency, customerId?, description?, pspAccountId?}` + `Idempotency-Key`. Omit `pspAccountId` for Auto routing |
| `POST` | `/payments/withdrawal` | Same body; created as `AWAITING_APPROVAL` |
| `POST` | `/payments/{id}/refund` | `{amount?}` (omit for full) + `Idempotency-Key` |
| `GET` | `/payments/{id}`, `/payments?customerId=` | Payment, history, list |

**Management API** (header `X-Admin-Token`, optional `X-Operator`; used by the console and back office)

| Method | Path | Notes |
|---|---|---|
| `GET/POST` | `/manage/psp-accounts`, `PATCH /manage/psp-accounts/{id}` | Secrets are write-only (masked in responses) |
| `POST` | `/manage/psp-accounts/sandbox-credentials` | Asks the provider's sandbox for a new merchant |
| `GET/POST` | `/manage/brands`, `PATCH /manage/brands/{id}` | Origins, callback URL, PSP accounts, status |
| `POST` | `/manage/brands/{id}/rotate-key` | Old key stops working at once |
| `GET` | `/manage/payments?brandId=&status=&type=&q=`, `/manage/payments/{id}` | Detail includes events, refunds, webhooks, callbacks |
| `POST` | `/manage/payments/{id}/approve`, `/reject {reason}`, `/refund {amount?}` | Back-office actions |
| `GET` | `/manage/reconciliation/daily?date=`, `/manage/webhooks/events`, `/manage/psps/health`, `/manage/overview`, `/manage/settings` | Operations |

**PSP callbacks**: `POST /webhooks/{pspAccountId}`, signed with that account's webhook secret.

### Mock PSP failure modes

Switch a PSP with `POST http://localhost:8081/_sim/mode {"mode": "HTTP_500"}` and undo with `POST /_sim/reset`.

| Mode | PSP behaviour | What the orchestrator should do |
|---|---|---|
| `NORMAL` | 202, then a signed SUCCESS webhook ~300 ms later | PENDING → SUCCESS |
| `HTTP_500` | 503 on payments and refunds | Auto: fail over; breaker opens after 3. Selected: FAILED |
| `TIMEOUT` | hangs for 5 s | give up after 1.5 s and fail over |
| `DECLINE` | 422 `DO_NOT_HONOR` | FAILED, **no** failover |
| `INSUFFICIENT_FUNDS` | accepts a withdrawal, then a FAILED webhook | PENDING → FAILED with the reason |
| `WRONG_SIGNING_KEY` | signs webhooks with the wrong secret | reject (401), payment stays PENDING |
| `WEBHOOK_LOST` | completes but never sends the webhook | reconciliation reports `STATUS_MISMATCH` |

Each simulator supports several merchant accounts: `POST /sandbox/merchants` issues new credentials
(this is what the console's *Generate sandbox credentials* button uses), and each merchant only sees its
own transactions.

---

## What each test proves

Tests live in `tests/src/test/java/com/payroute/tests`. They run one after another, because PSP modes are global switches.

| Test class | Proves |
|---|---|
| `PspOAuthTest` | Client-credentials grant issues a Bearer token; wrong secret → 401; unsupported grant → 400; PSP API rejects missing or forged tokens |
| `BrandAccessTest` | Missing or wrong API key → 401; key identifies the brand; allowed origin gets CORS headers; foreign origin → 403; preflight allowed/denied; brands can't read each other's payments; management API needs the admin token and an admin origin |
| `PlatformConfigTest` | **Add PSP account with sandbox credentials + new brand → a real deposit through the new account, settled by its own signed webhook**; secrets masked; API key shown once; key rotation; disabled brand → 403; origin with a path → 400; duplicate brand → 409; PSP account validation; disabled account leaves routing |
| `DepositTest` | Happy path `CREATED → PENDING → SUCCESS` via a signed webhook; 7 invalid inputs → 400; unknown id → 404; malformed JSON → 400 |
| `WithdrawalTest` | Withdrawal waits in `AWAITING_APPROVAL` with no PSP call; approve → routed + settled, operator audited; reject with reason; reason required; decisions are final (409); deposits can't be approved; insufficient funds after approval; failover at approval time |
| `IdempotencyTest` | Same key + body replays (PSP called once); same key + other body → 422; missing key → 400; validation errors replayed; keys scoped per endpoint and per brand |
| `RoutingFailoverTest` | 6 routing cases; no route → 422; failover on 5xx and timeout; hard decline not retried; all PSPs down; circuit breaker; KRW → USD; **customer-chosen PSP honoured, never failed over, must be eligible**; **brand only uses its own PSPs** |
| `WebhookSecurityTest` | Valid signature applied once; wrong secret, tampered body, missing signature, stale timestamp → 401; amount mismatch → 422; PSP with a rotated key never settles a payment and shows up in `/manage/webhooks/events`; terminal state can't be overwritten |
| `RefundTest` | Full and partial refunds; over-refund → 422; PENDING/FAILED → 409; withdrawals → 422; idempotent refund; PSP failure releases the reserved amount; back-office refund recorded with the operator; a brand can't refund another brand's payment |
| `BrandCallbackTest` | Brand receives PENDING and SUCCESS callbacks, visible in the back office; the callback signature verifies over the raw body with the brand's secret only |
| `ReconciliationTest` | Settled payment matches; lost webhook → `STATUS_MISMATCH`; PSP-only transaction → `MISSING_IN_ORCHESTRATOR`; bad date → 400 |
| `PortalsUiTest` (Selenium, POM) | Console creates a brand and shows its key once; client portal lists the brand's PSPs; deposit with a chosen PSP reaches SUCCESS; withdrawal requested in the portal, approved in the back office, SUCCESS for the customer; back office rejects with a reason; back office partial refund |

**Framework notes**

- **Page Object Model**: `AdminLoginPage`, `ConsoleBrandPage`, `ClientPortalPage` and `BackOfficePage` (with a nested `TransactionDetail`) hold all locators (`data-testid` only) and waits. Tests read as user journeys.
- **API for preconditions, browser for the journey**: UI tests create precondition data with REST Assured and use Selenium only for what a user does.
- **Async without sleeps**: `awaitStatus()` polls with Awaitility until the webhook lands.
- **Extent Reports**: every REST call (method, URL, status, bodies) is logged into the test's report node, and failed UI tests get a screenshot.
- **Configurable**: `-Dorchestrator.url=…`, `-Dclient.url=…`, `-Dheadless=false` and so on (see `TestConfig`).

---

## Debugging walkthroughs

**"Payments are stuck in PENDING at AlphaPay"**
1. Back Office → the payment → *PSP webhooks received*, or `GET /manage/webhooks/events`: `signatureValid: false, rejectionReason: SIGNATURE_MISMATCH`.
2. `GET http://localhost:8081/_sim/webhooks`: the PSP sees our `401` on every retry.
3. The PSP rotated its signing secret. Update it in Console → PSP accounts → the account, and the PSP's retries settle the payments.

**"Customer was charged but our record says PENDING"**: Back Office → Reconciliation shows a `STATUS_MISMATCH` (ours PENDING, PSP SUCCESS). The PSP log shows `dropped: true` (lost webhook).

**"Why did this payment go to BetaPay?"**: Back Office → the payment → *Routing attempts*: `alphapay HTTP_5XX 503` then `betapay ACCEPTED`. Console → Overview shows whether AlphaPay's circuit is open.

**"The brand says it never heard about a refund"**: Back Office → the payment → *Callbacks sent to the brand*: each attempt with URL, HTTP status and retry number.

Logs are one JSON object per line:

```bash
docker compose logs orchestrator --no-log-prefix | grep '"psp_failover"'
docker compose logs orchestrator --no-log-prefix | grep pay_3f2a...   # everything for one payment
```

---

## Project layout

```
payroute-demo/
├── docker-compose.yml           # postgres + orchestrator + 3 PSPs + 3 portals
├── services/                    # TypeScript (Node 22, Express), one image for all 7 services
│   ├── src/orchestrator/        # merchant + management API, routing, breaker, PSP client, webhooks,
│   │                            #   approvals, refunds, brand callbacks, reconciliation, seed data
│   ├── src/psp/server.ts        # mock PSP (one codebase, three instances via PSP_NAME)
│   ├── src/portals/server.ts    # serves a portal (PORTAL=console|client|backoffice)
│   ├── portals/                 # the three browser apps (plain HTML + JS, no build step)
│   ├── src/shared/              # HMAC signing/verification, provider catalog, logger
│   └── scripts/start-local.mjs  # run everything without Docker
├── tests/                       # Java 17 · Maven · TestNG · REST Assured · Selenium · Extent
├── postman/                     # collection + environment
└── .github/workflows/ci.yml     # compose up → mvn test → upload Extent report
```

## Design decisions

- **Provider vs PSP account.** Integrations (AlphaPay, BetaPay, CryptoPay) are code. Accounts on them (credentials, limits, priority) are data you add in the console, and brands get accounts, not providers. Each account has its own webhook URL and secret.
- **API keys are stored hashed** and shown once. Rotation invalidates the old key immediately.
- **Origin checks are per brand.** The CORS preflight (which carries no key) allows any active brand's origin, and the real request is then checked against its own brand.
- **Idempotency is stored before the response is sent**, scoped per brand and endpoint. 4xx results are stored; 5xx results release the key.
- **State changes are guarded SQL updates** (`… WHERE status = 'PENDING'`). Approvals are claimed with `decided_by IS NULL`, so two operators can't both route a withdrawal.
- **Withdrawals are routed with the configuration at approval time**, not at request time. If no PSP can take it any more, it fails cleanly (`NO_ROUTE_AT_APPROVAL`).
- **A customer's explicit PSP choice is never silently changed.** If that PSP is down the payment fails instead of being moved elsewhere.
- **Refund amounts are reserved first**, then released if the PSP call fails.
- **HMAC is computed over raw bytes**, in both directions.
- **Declines are never retried on another PSP.** Only technical failures trigger failover.

Not included, on purpose: user accounts and roles for the portals (one demo admin token), a vault for secrets, persistent PSP state, refund webhooks, scheduled reconciliation and alerting.

---

## Why I built this

I'm a Senior QA / SDET who has spent the last ~3 years testing payment integrations in fintech: deposits,
withdrawals, refunds, HMAC-verified webhooks, OAuth 2.0 and crypto flows, plus debugging failed payments
from logs. That work happens on private systems I can't show. So I built a small, original version of the
problems I test every day: configuring PSPs and clients, routing and failover, idempotent retries, signed
webhooks, withdrawal approvals, refunds and reconciliation. I then wrote the kind of automation suite I would
want guarding it, at the API level and through the three portals a real platform has.

## License

MIT. See [LICENSE](LICENSE).
