package com.payroute.tests.api;

import static com.payroute.tests.support.PayRouteApi.awaitStatus;
import static com.payroute.tests.support.PayRouteApi.createDeposit;
import static com.payroute.tests.support.PayRouteApi.get;
import static com.payroute.tests.support.PayRouteApi.orchestrator;
import static org.hamcrest.Matchers.equalTo;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.payroute.tests.config.TestConfig;
import com.payroute.tests.support.PspSimulator;
import com.payroute.tests.support.WebhookSigner;
import io.restassured.path.json.JsonPath;
import io.restassured.response.Response;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.awaitility.Awaitility;
import java.time.Duration;
import org.testng.Assert;
import org.testng.annotations.Test;

/**
 * Webhook security: only correctly signed, fresh, matching webhooks may change a payment.
 * Each test first creates a payment that stays PENDING (AlphaPay in WEBHOOK_LOST mode),
 * then plays the PSP and sends webhooks itself.
 */
public class WebhookSecurityTest extends BaseApiTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String SECRET = TestConfig.WEBHOOK_SECRETS.get("alphapay");

    private JsonPath pendingAlphaPayDeposit(double amount) throws InterruptedException {
        PspSimulator.setMode(PspSimulator.ALPHAPAY, "WEBHOOK_LOST");
        String id = createDeposit(amount, "USD");
        Thread.sleep(700); // let the PSP finish processing (its webhook is dropped on purpose)
        JsonPath p = get(id).jsonPath();
        Assert.assertEquals(p.getString("status"), "PENDING");
        return p;
    }

    private String webhookBody(JsonPath payment, String status, double amount) throws Exception {
        Map<String, Object> evt = new LinkedHashMap<>();
        evt.put("event", "payment.updated");
        evt.put("pspReference", payment.getString("pspReference"));
        evt.put("merchantReference", payment.getString("id"));
        evt.put("status", status);
        evt.put("amount", amount);
        evt.put("currency", "USD");
        evt.put("settledAmount", amount);
        evt.put("settledCurrency", "USD");
        evt.put("fxRate", 1);
        evt.put("reason", null);
        return JSON.writeValueAsString(evt);
    }

    private Response send(String rawBody, String signatureHeader) {
        var req = orchestrator();
        if (signatureHeader != null) req.header("X-PayRoute-Signature", signatureHeader);
        return req.body(rawBody).post("/webhooks/" + TestConfig.ALPHAPAY_ACCOUNT);
    }

    @Test(description = "Correctly signed webhook is applied once; a duplicate delivery is acknowledged but ignored")
    public void validSignatureIsAppliedAndDuplicateIgnored() throws Exception {
        JsonPath p = pendingAlphaPayDeposit(42);
        String body = webhookBody(p, "SUCCESS", 42);

        send(body, WebhookSigner.sign(SECRET, body)).then().statusCode(200).body("result", equalTo("APPLIED"));
        Assert.assertEquals(get(p.getString("id")).path("status"), "SUCCESS");

        send(body, WebhookSigner.sign(SECRET, body)).then().statusCode(200)
                .body("result", equalTo("DUPLICATE_IGNORED"))
                .body("paymentStatus", equalTo("SUCCESS"));
        List<String> history = get(p.getString("id")).jsonPath().getList("events.to");
        Assert.assertEquals(history, List.of("CREATED", "PENDING", "SUCCESS"), "duplicate must not add a transition");
    }

    @Test(description = "Webhook signed with the wrong secret is rejected (401) and the payment stays PENDING")
    public void wrongSecretIsRejected() throws Exception {
        JsonPath p = pendingAlphaPayDeposit(43);
        String body = webhookBody(p, "SUCCESS", 43);
        send(body, WebhookSigner.sign("whsec_attacker_guess", body))
                .then().statusCode(401)
                .body("error.code", equalTo("INVALID_SIGNATURE"))
                .body("error.message", equalTo("SIGNATURE_MISMATCH"));
        Assert.assertEquals(get(p.getString("id")).path("status"), "PENDING");
    }

    @Test(description = "Body tampered after signing (FAILED -> SUCCESS) is rejected")
    public void tamperedBodyIsRejected() throws Exception {
        JsonPath p = pendingAlphaPayDeposit(44);
        String signedBody = webhookBody(p, "FAILED", 44);
        String tampered = signedBody.replace("\"FAILED\"", "\"SUCCESS\"");
        send(tampered, WebhookSigner.sign(SECRET, signedBody)).then().statusCode(401);
        Assert.assertEquals(get(p.getString("id")).path("status"), "PENDING");
    }

    @Test(description = "Missing signature header is rejected with MISSING_SIGNATURE")
    public void missingSignatureIsRejected() throws Exception {
        JsonPath p = pendingAlphaPayDeposit(45);
        send(webhookBody(p, "SUCCESS", 45), null)
                .then().statusCode(401).body("error.message", equalTo("MISSING_SIGNATURE"));
    }

    @Test(description = "Replay protection: a correctly signed but 10-minute-old webhook is rejected")
    public void staleTimestampIsRejected() throws Exception {
        JsonPath p = pendingAlphaPayDeposit(46);
        String body = webhookBody(p, "SUCCESS", 46);
        long tenMinutesAgo = Instant.now().getEpochSecond() - 600;
        send(body, WebhookSigner.sign(SECRET, body, tenMinutesAgo))
                .then().statusCode(401).body("error.message", equalTo("TIMESTAMP_OUTSIDE_TOLERANCE"));
    }

    @Test(description = "Validly signed webhook whose amount differs from the payment is refused (422) and flagged")
    public void amountMismatchIsRefused() throws Exception {
        JsonPath p = pendingAlphaPayDeposit(47);
        String body = webhookBody(p, "SUCCESS", 4700);
        send(body, WebhookSigner.sign(SECRET, body)).then().statusCode(422).body("error.code", equalTo("AMOUNT_MISMATCH"));
        Assert.assertEquals(get(p.getString("id")).path("status"), "PENDING");
    }

    @Test(description = "Debugging scenario: PSP signs with a rotated/wrong key -> every delivery is rejected and visible in /webhooks/events")
    public void pspSigningWithWrongKeyLeavesPaymentPending() throws Exception {
        PspSimulator.setMode(PspSimulator.ALPHAPAY, "WRONG_SIGNING_KEY");
        String id = createDeposit(48, "USD");

        // The orchestrator stores every delivery, including rejected ones, for debugging.
        Awaitility.await("rejected webhook recorded").atMost(Duration.ofSeconds(TestConfig.WEBHOOK_WAIT_SECONDS))
                .until(() -> !com.payroute.tests.support.PayRouteApi.manage().get("/manage/webhooks/events").jsonPath()
                        .getList("data.findAll { it.pspAccountId == 'psa_alphapay_main' && !it.signatureValid && it.rejectionReason == 'SIGNATURE_MISMATCH' }")
                        .isEmpty());
        Assert.assertEquals(get(id).path("status"), "PENDING", "unsigned/wrongly signed webhook must never settle a payment");

        // The PSP's own delivery log shows our 401, which is what you'd check first in a real incident.
        JsonPath deliveries = io.restassured.RestAssured.given().baseUri(TestConfig.PSP_URLS.get("alphapay"))
                .get("/_sim/webhooks").jsonPath();
        Assert.assertTrue(deliveries.getList("deliveries.findAll { it.status == 401 && it.wrongKey == true }").size() > 0);
    }

    @Test(description = "After a webhook is applied the payment can't be moved back: a later FAILED webhook is ignored")
    public void terminalStateCannotBeOverwritten() throws Exception {
        JsonPath p = pendingAlphaPayDeposit(49);
        String ok = webhookBody(p, "SUCCESS", 49);
        send(ok, WebhookSigner.sign(SECRET, ok)).then().statusCode(200);
        String fail = webhookBody(p, "FAILED", 49);
        send(fail, WebhookSigner.sign(SECRET, fail)).then().statusCode(200).body("result", equalTo("DUPLICATE_IGNORED"));
        awaitStatus(p.getString("id"), "SUCCESS");
    }
}
