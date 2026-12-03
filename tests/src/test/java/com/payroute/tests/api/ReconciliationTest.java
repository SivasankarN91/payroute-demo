package com.payroute.tests.api;

import static com.payroute.tests.support.PayRouteApi.createDeposit;
import static com.payroute.tests.support.PayRouteApi.createSuccessfulDeposit;
import static com.payroute.tests.support.PayRouteApi.manage;
import static com.payroute.tests.support.PayRouteApi.reconciliation;
import static io.restassured.RestAssured.given;
import static org.hamcrest.Matchers.equalTo;

import com.payroute.tests.config.TestConfig;
import com.payroute.tests.support.PspSimulator;
import io.restassured.http.ContentType;
import io.restassured.path.json.JsonPath;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.awaitility.Awaitility;
import org.testng.Assert;
import org.testng.annotations.Test;

/** Daily reconciliation: our records vs each PSP's transaction report. */
public class ReconciliationTest extends BaseApiTest {

    private static Map<String, Object> mismatchFor(JsonPath report, String field, String value) {
        List<Map<String, Object>> all = report.getList("mismatches");
        return all.stream().filter(m -> value.equals(m.get(field))).findFirst().orElse(null);
    }

    @Test(description = "A settled payment matches the PSP record and is not reported as a break")
    public void settledPaymentMatches() {
        String id = createSuccessfulDeposit(33, "USD").getString("id");
        JsonPath report = reconciliation();
        Assert.assertNull(mismatchFor(report, "paymentId", id), "settled payment should reconcile cleanly");
        Assert.assertTrue(report.getInt("summary.matched") >= 1);
        Assert.assertTrue(report.getBoolean("psps.find { it.pspAccountId == 'psa_alphapay_main' }.reachable"));
    }

    @Test(description = "Lost webhook: PSP says SUCCESS, we still say PENDING -> STATUS_MISMATCH")
    public void lostWebhookIsCaughtAsStatusMismatch() {
        PspSimulator.setMode(PspSimulator.ALPHAPAY, "WEBHOOK_LOST");
        String id = createDeposit(34, "USD");

        Awaitility.await("PSP finishes processing").atMost(Duration.ofSeconds(TestConfig.WEBHOOK_WAIT_SECONDS))
                .until(() -> mismatchFor(reconciliation(), "paymentId", id) != null);
        Map<String, Object> m = mismatchFor(reconciliation(), "paymentId", id);
        Assert.assertEquals(m.get("type"), "STATUS_MISMATCH");
        Assert.assertEquals(((Map<?, ?>) m.get("orchestrator")).get("status"), "PENDING");
        Assert.assertEquals(((Map<?, ?>) m.get("pspRecord")).get("status"), "SUCCESS");
    }

    @Test(description = "Transaction that exists only at the PSP -> MISSING_IN_ORCHESTRATOR")
    public void pspOnlyTransactionIsReported() {
        String token = PspSimulator.token(PspSimulator.BETAPAY);
        String pspReference = given().baseUri(TestConfig.PSP_URLS.get("betapay"))
                .auth().oauth2(token)
                .contentType(ContentType.JSON)
                .body(Map.of(
                        "merchantReference", "ext_" + UUID.randomUUID(),
                        "type", "DEPOSIT",
                        "amount", 12.5,
                        "currency", "GBP",
                        "callbackUrl", TestConfig.ORCHESTRATOR_URL + "/webhooks/" + TestConfig.BETAPAY_ACCOUNT))
                .post("/v1/payments")
                .then().statusCode(202)
                .extract().path("pspReference");

        Map<String, Object> m = mismatchFor(reconciliation(), "pspReference", pspReference);
        Assert.assertNotNull(m, "PSP-only transaction must be reported");
        Assert.assertEquals(m.get("type"), "MISSING_IN_ORCHESTRATOR");
        Assert.assertEquals(m.get("psp"), "betapay");
    }

    @Test(description = "Invalid date parameter is rejected")
    public void invalidDateIsRejected() {
        manage().queryParam("date", "26-11-2026").get("/manage/reconciliation/daily")
                .then().statusCode(400).body("error.code", equalTo("VALIDATION_ERROR"));
    }
}
