package com.payroute.tests.support;

import static io.restassured.RestAssured.given;
import static org.awaitility.Awaitility.await;

import com.payroute.tests.config.TestConfig;
import com.payroute.tests.reporting.ExtentRestFilter;
import io.restassured.http.ContentType;
import io.restassured.path.json.JsonPath;
import io.restassured.response.Response;
import io.restassured.specification.RequestSpecification;
import java.time.Duration;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Thin client for the orchestrator. Tests read like the business flow, not like HTTP plumbing.
 *   merchant API  -> brand API key (default: seeded "Acme Trading")
 *   management API -> admin token + operator name (console / back office)
 */
public final class PayRouteApi {
    private PayRouteApi() {}

    static {
        RestDefaults.apply();
    }

    /* ------------------------------------------------------------ specs */

    public static RequestSpecification unauthenticated() {
        return given()
                .baseUri(TestConfig.ORCHESTRATOR_URL)
                .contentType(ContentType.JSON)
                .accept(ContentType.JSON)
                .filter(new ExtentRestFilter());
    }

    /** Merchant API as the seeded "Acme Trading" brand. */
    public static RequestSpecification orchestrator() {
        return asBrand(TestConfig.ACME_API_KEY);
    }

    public static RequestSpecification asBrand(String apiKey) {
        return unauthenticated().header("X-Api-Key", apiKey);
    }

    /** Management API (console + back office). */
    public static RequestSpecification manage() {
        return manage("qa.automation");
    }

    public static RequestSpecification manage(String operator) {
        return unauthenticated().header("X-Admin-Token", TestConfig.ADMIN_TOKEN).header("X-Operator", operator);
    }

    /* ------------------------------------------------------------ merchant API */

    public static String newKey() {
        return "test-" + UUID.randomUUID();
    }

    public static Map<String, Object> paymentBody(Number amount, String currency) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("amount", amount);
        body.put("currency", currency);
        body.put("customerId", "cust-" + UUID.randomUUID().toString().substring(0, 8));
        return body;
    }

    public static Map<String, Object> paymentBody(Number amount, String currency, String pspAccountId) {
        Map<String, Object> body = paymentBody(amount, currency);
        body.put("pspAccountId", pspAccountId);
        return body;
    }

    public static Response deposit(Map<String, Object> body) {
        return deposit(body, newKey());
    }

    public static Response deposit(Map<String, Object> body, String idempotencyKey) {
        return orchestrator().header("Idempotency-Key", idempotencyKey).body(body).post("/payments/deposit");
    }

    public static Response withdrawal(Map<String, Object> body) {
        return orchestrator().header("Idempotency-Key", newKey()).body(body).post("/payments/withdrawal");
    }

    public static Response refund(String paymentId, Map<String, Object> body, String idempotencyKey) {
        return orchestrator().header("Idempotency-Key", idempotencyKey).body(body).post("/payments/{id}/refund", paymentId);
    }

    public static Response refund(String paymentId, Number amount) {
        Map<String, Object> body = new LinkedHashMap<>();
        if (amount != null) body.put("amount", amount);
        return refund(paymentId, body, newKey());
    }

    public static Response get(String paymentId) {
        return orchestrator().get("/payments/{id}", paymentId);
    }

    /** Create a deposit and assert the API accepted it; returns the payment id. */
    public static String createDeposit(Number amount, String currency) {
        return deposit(paymentBody(amount, currency)).then().statusCode(201).extract().path("id");
    }

    /** Create a withdrawal (it waits in AWAITING_APPROVAL); returns the payment id. */
    public static String createWithdrawal(Number amount, String currency) {
        return withdrawal(paymentBody(amount, currency)).then().statusCode(201).extract().path("id");
    }

    /* ------------------------------------------------------------ brand CRM (back office) */

    private static final Map<String, String> CRM_TOKENS = new java.util.concurrent.ConcurrentHashMap<>();

    /** Signs a CRM user in to their brand's CRM and returns the bearer token. */
    public static String crmLogin(String brandSlug, String email, String password) {
        return unauthenticated()
                .body(Map.of("brand", brandSlug, "email", email, "password", password))
                .post("/crm/login")
                .then().statusCode(200)
                .extract().path("token");
    }

    /** CRM API as a seeded user (token cached per user; re-login if it was revoked). */
    public static RequestSpecification crmAs(String brandSlug, String email) {
        String token = CRM_TOKENS.computeIfAbsent(brandSlug + "|" + email, k -> crmLogin(brandSlug, email, TestConfig.DEMO_PASSWORD));
        if (given().baseUri(TestConfig.ORCHESTRATOR_URL).auth().oauth2(token).get("/crm/me").statusCode() == 401) {
            token = crmLogin(brandSlug, email, TestConfig.DEMO_PASSWORD);
            CRM_TOKENS.put(brandSlug + "|" + email, token);
        }
        return unauthenticated().auth().oauth2(token);
    }

    /** Acme Trading's CRM, signed in as its seeded admin. */
    public static RequestSpecification crm() {
        return crmAs(TestConfig.ACME_SLUG, TestConfig.ACME_CRM_ADMIN);
    }

    public static Response approve(String paymentId) {
        return crm().post("/crm/payments/{id}/approve", paymentId);
    }

    public static Response reject(String paymentId, String reason) {
        return crm().body(Map.of("reason", reason)).post("/crm/payments/{id}/reject", paymentId);
    }

    public static Response crmRefund(String paymentId, Number amount, String idempotencyKey) {
        Map<String, Object> body = new LinkedHashMap<>();
        if (amount != null) body.put("amount", amount);
        return crm().header("Idempotency-Key", idempotencyKey).body(body).post("/crm/payments/{id}/refund", paymentId);
    }

    /* ------------------------------------------------------------ customers (client portal API) */

    /** Signs a brand's customer up; returns the session token. */
    public static String customerSignup(String brandSlug, String email, String password, String name) {
        return unauthenticated()
                .body(Map.of("brand", brandSlug, "email", email, "password", password, "name", name, "country", "IN"))
                .post("/customer/signup")
                .then().statusCode(201)
                .extract().path("token");
    }

    public static Response customerLogin(String brandSlug, String email, String password) {
        return unauthenticated().body(Map.of("brand", brandSlug, "email", email, "password", password)).post("/customer/login");
    }

    public static RequestSpecification asCustomer(String token) {
        return unauthenticated().auth().oauth2(token);
    }

    public static Response customerPay(String token, String kind, Number amount, String currency) {
        return asCustomer(token).header("Idempotency-Key", newKey())
                .body(Map.of("amount", amount, "currency", currency))
                .post("/customer/" + kind);
    }

    public static String uniqueEmail(String prefix) {
        return prefix + "." + UUID.randomUUID().toString().substring(0, 8) + "@example.test";
    }

    /* ------------------------------------------------------------ waiting */

    /** Poll GET /payments/{id} until the status is one of the expected values (webhooks are async). */
    public static JsonPath awaitStatus(String paymentId, String... statuses) {
        List<String> expected = Arrays.asList(statuses);
        JsonPath[] last = new JsonPath[1];
        await("payment " + paymentId + " to reach " + expected)
                .atMost(Duration.ofSeconds(TestConfig.WEBHOOK_WAIT_SECONDS))
                .pollInterval(Duration.ofMillis(200))
                .until(() -> {
                    last[0] = given().baseUri(TestConfig.ORCHESTRATOR_URL)
                            .header("X-Admin-Token", TestConfig.ADMIN_TOKEN)
                            .get("/manage/payments/{id}", paymentId).jsonPath();
                    return expected.contains(last[0].getString("status"));
                });
        return last[0];
    }

    public static JsonPath createSuccessfulDeposit(Number amount, String currency) {
        return awaitStatus(createDeposit(amount, currency), "SUCCESS");
    }

    public static JsonPath reconciliation() {
        return manage().get("/manage/reconciliation/daily").then().statusCode(200).extract().jsonPath();
    }
}
