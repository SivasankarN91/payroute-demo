# PayRoute: a multi-brand payment orchestration platform + its test automation

[![CI](https://github.com/SivasankarN91/payroute-demo/actions/workflows/ci.yml/badge.svg)](https://github.com/SivasankarN91/payroute-demo/actions/workflows/ci.yml)

**▶ Live demo: https://payroute-demo.onrender.com** · guided tour on the landing page · free tier, so the first load may take up to a minute ([how it's hosted](DEPLOY.md))

**🧪 Latest test report: https://sivasankarn91.github.io/payroute-demo/** · published by CI on every push to `main`: all tests with their API calls, and step-by-step screenshots of the Selenium journeys

PayRoute is a small but realistic **payment orchestration platform**, run the way payment companies run
them: a **platform team** onboards **brands** (client companies), and every brand gets **its own CRM**
(back office) for its staff and **its own client portal** where its customers deposit and withdraw. One
orchestrator routes every payment to one of several payment service providers (PSPs), fails over when a
PSP is down, verifies HMAC-signed webhooks, holds withdrawals for the brand's approval, handles refunds
and reconciles against the PSPs every day.

It ships with **three mock PSPs** you can break on purpose and a **Java test suite** (TestNG + REST Assured
+ Selenium Page Object Model + Extent Reports) that proves each behaviour, plus a Postman collection and
GitHub Actions CI.

| App | Local URL | Who | What they do |
|---|---|---|---|
| **Orchestration Console** | http://localhost:3000 | Platform team | **Onboard a brand** (creates its CRM with a first admin login, its client portal and its API key), add PSP accounts (sandbox credentials), assign PSPs to brands, set allowed origins and callback URLs, monitor **all** brands' transactions, PSP health and reconciliation |
| **Brand CRM** (one per brand) | http://localhost:3002/acme-trading/ | The brand's staff | Customers (add, block, **KYC**), **approve / reject withdrawals**, transactions and **refunds**, CRM users with Admin / Agent roles. Sees only its own brand |
| **Client Portal** (one per brand) | http://localhost:3001/acme-trading/ | The brand's customers | Sign up / sign in, pick a payment method or **Auto**, deposit, and withdraw once KYC is verified |

Demo sign-ins (all FAKE, password `demo1234`):

| Where | Login |
|---|---|
| Console | any name + admin token `demo-admin-token` |
| Acme Trading CRM | `admin@acme-trading.test` (Admin) · `agent@acme-trading.test` (Agent) |
| Nova Games CRM | `admin@nova-games.test` |
| Acme Trading cashier | `alex@example.test` (KYC verified) · `priya@example.test` (KYC pending) · or create an account |

> Everything here is fictional demo code: the brands, PSPs, people, credentials, signing keys and FX rate are
> made up. It is not based on, and contains nothing from, any employer's or vendor's product.

---

## What it demonstrates

| Area | What's implemented |
|---|---|
| Multi-brand platform | Onboarding a brand creates its URL slug, CRM, first CRM admin (one-time password), client portal and API key. Brands never see each other's data |
| Identity | Brand CRM users (Admin / Agent) and customers, per brand; scrypt-hashed passwords; bearer sessions with only a token hash stored; generic login errors; sessions killed on block / disable / reset |
| KYC & risk | Customers start `PENDING`. Deposits are allowed; withdrawals need `VERIFIED`. Blocked customers can't sign in or pay. Approval re-checks the customer |
| Config as data | PSP accounts on built-in provider integrations: own OAuth credentials, webhook secret, currencies, limits, priority, on/off |
| APIs | Merchant API (brand servers, `X-Api-Key`), Customer API (`/customer/*`), CRM API (`/crm/*`), Management API (`/manage/*`, admin token) |
| Origin control | Browser calls must come from the brand's allowed origins (CORS preflight + per-brand check); CRM and console only from platform origins |
| Idempotency | `Idempotency-Key` on every money movement, scoped per brand, customer / CRM user and endpoint |
| State machine | `CREATED → PENDING → SUCCESS/FAILED → REFUNDED` (deposits), `AWAITING_APPROVAL → PENDING → …` or `→ REJECTED` (withdrawals), guarded SQL updates |
| Routing engine | **Auto**: the brand's eligible accounts by type, currency, limits, priority, with failover on 5xx/timeout/network and a circuit breaker. **Selected**: the customer's choice, never silently changed. Declines are never retried elsewhere |
| PSP integration | OAuth 2.0 client credentials with token cache; HMAC-SHA256 webhooks per PSP account with replay window; amount checks; duplicate-safe |
| Callbacks out | Every status change POSTed to the brand's callback URL, signed with the brand's secret, retried, logged |
| Refunds | Partial and full, by the brand's CRM (or its API); amount reserved before the PSP call and released on failure |
| Reconciliation | Daily platform vs per-account PSP reports: `STATUS_MISMATCH`, `AMOUNT_MISMATCH`, `MISSING_AT_PSP`, `MISSING_IN_ORCHESTRATOR` |
| Tests | 105 TestNG test methods (116 runs: 110 API + 6 Selenium UI journeys), Extent report, 33-request Postman collection, GitHub Actions CI |

---

## Architecture

```mermaid
flowchart LR
    subgraph Apps[Browser apps]
        CON[Orchestration Console<br/>platform team]
        CRM[Brand CRM<br/>/crm/&lt;brand&gt;/ · brand staff]
        CP[Client Portal<br/>/portal/&lt;brand&gt;/ · customers]
    end
    BS[Brand's own servers]

    CON -->|X-Admin-Token| MAN
    CRM -->|CRM session| CRMAPI
    CP -->|customer session + origin check| CUST
    BS -->|X-Api-Key| MER

    subgraph O[Orchestrator - TypeScript / Express]
        MAN[Management API]
        CRMAPI[CRM API<br/>scoped to one brand]
        CUST[Customer API<br/>KYC / blocked rules]
        MER[Merchant API]
        R[Routing engine + circuit breaker]
        C[PSP client · OAuth 2.0]
        WH[Webhook handler · HMAC per account]
        N[Brand callbacks · HMAC per brand]
        REC[Reconciliation]
        MAN & CRMAPI & CUST & MER --> R --> C
    end

    O <--> DB[(PostgreSQL<br/>brands · brand_users · customers · sessions<br/>psp_accounts · payments · events · refunds<br/>idempotency · webhooks · callbacks)]
    C -->|Bearer| A[AlphaPay] & B[BetaPay] & K[CryptoPay<br/>KRW → USD]
    A & B & K -. signed webhook .-> WH
    N -. signed callback .-> BS
    REC --> A & B & K
```

## Customer journey: sign-up → deposit → KYC → withdrawal approval

```mermaid
sequenceDiagram
    autonumber
    participant U as Customer (Acme cashier)
    participant O as Orchestrator
    participant S as Acme staff (Acme CRM)
    participant P as PSP

    U->>O: POST /customer/signup {brand: acme-trading} (origin checked)
    O-->>U: session · KYC PENDING
    U->>O: POST /customer/deposit 100 USD (Idempotency-Key)
    O->>P: route (Auto or chosen PSP) → 202
    P->>O: signed webhook → SUCCESS
    U->>O: POST /customer/withdrawal
    O-->>U: 403 KYC_REQUIRED
    S->>O: PATCH /crm/customers/{id} {kycStatus: VERIFIED}
    U->>O: POST /customer/withdrawal 40 USD
    O-->>U: AWAITING_APPROVAL (no PSP called yet)
    S->>O: POST /crm/payments/{id}/approve
    O->>O: claim decision atomically, re-check customer, route with current config
    O->>P: POST /v1/payments → 202, later signed webhook → SUCCESS
    O-)S: signed callbacks to Acme's backend at every step
```

## Payment state machine

```mermaid
stateDiagram-v2
    [*] --> CREATED: deposit
    [*] --> AWAITING_APPROVAL: withdrawal (customer KYC verified)
    CREATED --> PENDING: PSP accepted (202)
    CREATED --> FAILED: all PSPs down / hard decline
    AWAITING_APPROVAL --> PENDING: brand approved + PSP accepted
    AWAITING_APPROVAL --> FAILED: approved, no PSP could take it
    AWAITING_APPROVAL --> REJECTED: brand rejected (reason)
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

Console http://localhost:3000 · Acme CRM http://localhost:3002/acme-trading/ · Acme cashier
http://localhost:3001/acme-trading/ · API http://localhost:8080 · PSPs 8081–8083 · Postgres `localhost:5433`.

### One URL (what the live demo runs)

```bash
cd services && npm ci && npm run build && npm run start:hosted   # http://localhost:10000
```

Landing page `/`, Console `/console/`, a brand's CRM `/crm/<brand>/`, a brand's cashier `/portal/<brand>/`,
API `/api`, mock PSPs `/psp/<name>`. See [DEPLOY.md](DEPLOY.md) for free hosting on Render.

### Without Docker

```bash
cd services
npm ci
npm run start:local      # API, 3 PSPs, console :3000, client portals :3001/<brand>/, CRMs :3002/<brand>/
```

Without `DATABASE_URL` the orchestrator uses **PGlite** (PostgreSQL in-process), so data is in memory.

### Seed data

| Brand | PSP accounts | CRM users | Customers |
|---|---|---|---|
| **Acme Trading** (`acme-trading`) | AlphaPay, BetaPay, CryptoPay | admin, agent | Alex (verified), Priya (pending), Sam (verified) |
| **Nova Games** (`nova-games`) | AlphaPay, CryptoPay | admin | Ji-woo (verified), Mateo (pending) |

### A 3-minute demo script

1. **Acme cashier** → *Create account*. Deposit 100 USD with **BetaPay**: PENDING, then SUCCESS via BetaPay's signed webhook.
2. Switch to **Withdraw**: locked, because KYC is *Pending*.
3. **Acme CRM** (agent) → *Customers* → you → KYC **Verified**. The cashier unlocks withdrawals by itself.
4. Withdraw 40 USD → CRM → *Approvals* → **Approve** → you see SUCCESS.
5. CRM → *Transactions* → your deposit → **Refund 30**.
6. Break AlphaPay (`POST /psp/alphapay/_sim/mode {"mode":"HTTP_500"}`, or the landing page's failure lab) and deposit with **Auto**: `alphapay HTTP_5XX → betapay ACCEPTED`.
7. **Console** → *Onboard brand*: sign in to the new brand's CRM with the one-time password. It's empty, and only sees its own brand.

### Tests

Needs Java 17+, Maven, and Chrome for the UI tests:

```bash
cd tests
mvn test                              # API + Selenium UI suite
mvn test -Dsuite=testng-api.xml       # API only, no browser needed
mvn test -Dheadless=false             # watch the browser
```

The Extent report is written to `tests/target/extent-report/index.html` (one self-contained file). UI journeys add a captioned screenshot at each key step (`step("...")` in `BaseUiTest`); failures get one automatically. CI publishes the report of every push to `main` at https://sivasankarn91.github.io/payroute-demo/ (job `publish-test-report`).

### Postman

Import `postman/PayRoute.postman_collection.json` + `postman/PayRoute.local.postman_environment.json` and run
top to bottom: platform setup (sandbox credentials → PSP account → **onboard brand** → sign in to its CRM),
merchant API, a **customer** on Acme's portal (sign-up, deposit, KYC 403), PSP webhooks (HMAC signed in a
pre-request script), and **Acme's CRM** (verify KYC, approve, refund, transaction detail).

---

## API

| API | Auth | Main endpoints |
|---|---|---|
| **Merchant** (brand servers) | `X-Api-Key` | `GET /brand`, `GET /payment-methods`, `POST /payments/deposit`, `POST /payments/withdrawal`, `POST /payments/{id}/refund`, `GET /payments/{id}` |
| **Customer** (client portal) | `Bearer` from `POST /customer/signup` or `/customer/login` | `GET /customer/me`, `GET /customer/payment-methods`, `POST /customer/deposit`, `POST /customer/withdrawal`, `GET /customer/payments[/{id}]` |
| **CRM** (brand back office) | `Bearer` from `POST /crm/login` | `GET/POST /crm/customers`, `PATCH /crm/customers/{id}` (KYC, block), `POST /crm/customers/{id}/reset-password`, `GET /crm/payments[/{id}]`, `POST /crm/payments/{id}/approve`, `/reject`, `/refund`, `GET/POST/PATCH /crm/users` (admins), `GET /crm/integration` |
| **Management** (console) | `X-Admin-Token` | `/manage/psp-accounts`, `/manage/brands` (create = onboarding), `/manage/brands/{id}/crm-users`, `/manage/payments` (read-only), `/manage/reconciliation/daily`, `/manage/webhooks/events`, `/manage/psps/health` |
| **PSP webhooks** | HMAC per PSP account | `POST /webhooks/{pspAccountId}` |

Error shape: `{"error": {"code": "KYC_REQUIRED", "message": "...", "details": {...}}}`.

### Mock PSP failure modes

`POST /_sim/mode {"mode": "..."}` on a PSP; `POST /_sim/reset` to undo.

| Mode | PSP behaviour | Expected platform behaviour |
|---|---|---|
| `HTTP_500` | 503 | Auto fails over; breaker opens after 3; a chosen PSP fails |
| `TIMEOUT` | hangs 5 s | give up after 1.5 s, fail over |
| `DECLINE` | 422 `DO_NOT_HONOR` | FAILED, no failover |
| `INSUFFICIENT_FUNDS` | payout fails by webhook | FAILED with reason |
| `WRONG_SIGNING_KEY` | bad webhook signature | rejected (401), payment stays PENDING |
| `WEBHOOK_LOST` | no webhook | reconciliation reports `STATUS_MISMATCH` |

---

## What each test proves

| Test class | Proves |
|---|---|
| `PspOAuthTest` | Client-credentials token; wrong secret / grant rejected; PSP API needs a valid token |
| `BrandAccessTest` | Merchant API key, allowed-origin and CORS preflight rules; brand data isolation; management API protection |
| `CustomerPortalTest` | Sign-up (PENDING KYC), email unique per brand, generic login errors, weak password, deposit linked to the session (body spoofing ignored), **withdrawal blocked until KYC verified**, blocking signs the customer out, customers can't see each other's payments, origin check on the portal |
| `CrmTest` | CRM sign-in per brand, **brand isolation** (Nova can't see/approve Acme), Agent vs Admin roles, adding/disabling CRM users, last-admin protection, staff-created customers sign in with a one-time password, **approval re-checks the customer** (blocked → 409) |
| `PlatformConfigTest` | New PSP account (sandbox credentials) + new brand → real deposit through the new account; **onboarding creates the brand's CRM and first admin** (one-time password works, CRM starts empty); brand needs a CRM admin; console can't approve; key shown once; rotation; disabled brand; validation |
| `DepositTest` · `WithdrawalTest` | Happy paths, validation, approval flow (`AWAITING_APPROVAL → APPROVED → PENDING → SUCCESS`, approver recorded), reject with reason, decisions are final, insufficient funds, failover at approval |
| `IdempotencyTest` | Replays, key reuse with a different body, missing key, scoping per endpoint and per brand |
| `RoutingFailoverTest` | Routing table, no route, failover on 5xx/timeout, declines not retried, all PSPs down, circuit breaker, KRW → USD, chosen PSP honoured / never failed over / must be eligible, brand only uses its own PSPs |
| `WebhookSecurityTest` | HMAC valid/invalid/tampered/missing/stale, amount mismatch, rotated PSP key, terminal state protection |
| `RefundTest` | Full / partial / over-refund / wrong state / withdrawal, idempotent refund, PSP failure releases the reservation, **CRM refund recorded with the CRM user**, cross-brand refund refused |
| `BrandCallbackTest` | Brand callbacks for each status change, signature verifies over the raw body with the brand's secret only |
| `ReconciliationTest` | Clean match, lost webhook, PSP-only transaction, bad date |
| `PortalsUiTest` (Selenium, POM) | **Console onboards a brand and its one-time CRM login works**; customer **signs up**, deposits with a chosen PSP, withdrawals locked by KYC; **CRM verifies KYC → customer withdraws → CRM approves → SUCCESS**; CRM reject with reason; CRM partial refund; one brand's CRM can't open another's transaction |

Page objects: `AdminLoginPage`, `ConsoleBrandPage`, `CrmPage`, `ClientPortalPage` (`data-testid` locators and
explicit waits only). UI tests create preconditions through the API and use the browser for the journey.
Every REST call lands in the Extent report; failed UI tests get a screenshot.

---

## Design decisions

- **Brand = tenant.** A CRM user and a customer belong to exactly one brand. Every CRM/customer query is filtered by the brand from the session, never from the request. Cross-brand ids answer `404`, not `403`, so nothing leaks.
- **The platform doesn't approve or refund.** Those are the brand's decisions, made in its own CRM. The console monitors.
- **KYC is enforced on the server**, at request time and again at approval time. The cashier just mirrors it.
- **Customer ids come from the session**, never from the request body.
- **One-time secrets.** API keys, first CRM admin passwords and reset passwords are shown once; only hashes are stored. Resetting or disabling ends the person's sessions.
- **Merchant API customers.** A `customerId` the brand never registered on PayRoute (a brand that keeps its own customer records) isn't KYC-checked here; its own system owns that.
- **Idempotency, guarded SQL transitions, refund reservation, raw-body HMAC, no failover on declines**: see the code comments in `services/src/orchestrator`.

Not included, on purpose: email delivery (one-time passwords are shown to the creator), MFA, password-change flow, rate limiting of logins, a secrets vault, persistent PSP state.

---

## Why I built this

I'm a Senior QA / SDET who has spent the last ~3 years testing payment integrations in fintech: deposits,
withdrawals, refunds, HMAC-verified webhooks, OAuth 2.0 and crypto flows, plus debugging failed payments
from logs. That work happens on private systems I can't show. So I built a small, original version of the
whole picture, from onboarding a brand with its own CRM to a customer's KYC-gated withdrawal. I then wrote
the kind of automation suite I would want guarding it, at the API level and through every portal.

## License

MIT. See [LICENSE](LICENSE).
