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

    /* ------------------------------------------------------------ back office */

    public static Response approve(String paymentId) {
        return manage().post("/manage/payments/{id}/approve", paymentId);
    }

    public static Response reject(String paymentId, String reason) {
        return manage().body(Map.of("reason", reason)).post("/manage/payments/{id}/reject", paymentId);
    }

    public static Response backOfficeRefund(String paymentId, Number amount, String idempotencyKey) {
        Map<String, Object> body = new LinkedHashMap<>();
        if (amount != null) body.put("amount", amount);
        return manage().header("Idempotency-Key", idempotencyKey).body(body).post("/manage/payments/{id}/refund", paymentId);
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
