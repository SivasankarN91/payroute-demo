package com.payroute.tests.config;

import java.util.Map;

/**
 * All environment-specific values in one place. Override any of them with -D, e.g.
 * mvn test -Dorchestrator.url=http://staging-host:8080 -Dheadless=false
 * Keys, tokens and secrets are the FAKE demo values the stack seeds on first start.
 */
public final class TestConfig {
    private TestConfig() {}

    public static final String ORCHESTRATOR_URL = prop("orchestrator.url", "http://localhost:8080");
    public static final String CONSOLE_URL = prop("console.url", "http://localhost:3000");
    public static final String CLIENT_PORTAL_URL = prop("client.url", "http://localhost:3001");
    /** Base of the per-brand CRMs: a brand's CRM is CRM_URL + "<brand-slug>/". */
    public static final String CRM_URL = prop("crm.url", "http://localhost:3002");

    /** Seeded demo identities (see services/src/shared/demo.ts); FAKE, public demo password. */
    public static final String DEMO_PASSWORD = prop("demo.password", "demo1234");
    public static final String ACME_SLUG = "acme-trading";
    public static final String NOVA_SLUG = "nova-games";
    public static final String ACME_CRM_ADMIN = "admin@acme-trading.test";
    public static final String ACME_CRM_AGENT = "agent@acme-trading.test";
    public static final String NOVA_CRM_ADMIN = "admin@nova-games.test";
    public static final String ACME_CUSTOMER_VERIFIED = "alex@example.test"; // cus_acme_alex, KYC VERIFIED
    public static final String ACME_CUSTOMER_VERIFIED_ID = "cus_acme_alex";

    /** Seeded demo brands. Acme Trading uses all 3 PSP accounts; Nova Games only AlphaPay + CryptoPay. */
    public static final String ACME_API_KEY = prop("acme.apiKey", "pk_test_demo_acme_trading_0001");
    public static final String ACME_BRAND_ID = "brd_acme";
    public static final String ACME_CALLBACK_SECRET = prop("acme.callbackSecret", "whsec_brand_demo_brd_acme");
    public static final String NOVA_API_KEY = prop("nova.apiKey", "pk_test_demo_nova_games_0002");

    public static final String ADMIN_TOKEN = prop("admin.token", "demo-admin-token");
    /** Browser origin of the demo client portal (an allowed origin of the seeded brands). */
    public static final String CLIENT_ORIGIN = prop("client.origin", "http://localhost:3001");

    /** Seeded PSP account ids. */
    public static final String ALPHAPAY_ACCOUNT = "psa_alphapay_main";
    public static final String BETAPAY_ACCOUNT = "psa_betapay_main";
    public static final String CRYPTOPAY_ACCOUNT = "psa_cryptopay_main";

    public static final Map<String, String> PSP_URLS = Map.of(
            "alphapay", prop("alphapay.url", "http://localhost:8081"),
            "betapay", prop("betapay.url", "http://localhost:8082"),
            "cryptopay", prop("cryptopay.url", "http://localhost:8083"));

    public static final Map<String, String> WEBHOOK_SECRETS = Map.of(
            "alphapay", prop("alphapay.webhookSecret", "whsec_demo_alphapay_not_a_real_key"),
            "betapay", prop("betapay.webhookSecret", "whsec_demo_betapay_not_a_real_key"),
            "cryptopay", prop("cryptopay.webhookSecret", "whsec_demo_cryptopay_not_a_real_key"));

    public static final Map<String, String[]> PSP_CLIENTS = Map.of(
            "alphapay", new String[] {"payroute-alphapay-client", "demo-alphapay-client-secret"},
            "betapay", new String[] {"payroute-betapay-client", "demo-betapay-client-secret"},
            "cryptopay", new String[] {"payroute-cryptopay-client", "demo-cryptopay-client-secret"});

    public static final boolean HEADLESS = Boolean.parseBoolean(prop("headless", "true"));

    /** How long to wait for an async webhook to move a payment out of PENDING. */
    public static final long WEBHOOK_WAIT_SECONDS = Long.parseLong(prop("webhook.wait.seconds", "10"));

    private static String prop(String key, String def) {
        String v = System.getProperty(key);
        if (v == null || v.isBlank()) v = System.getenv(key.toUpperCase().replace('.', '_'));
        return v == null || v.isBlank() ? def : v;
    }
}
