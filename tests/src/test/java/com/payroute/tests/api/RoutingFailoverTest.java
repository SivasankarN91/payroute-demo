package com.payroute.tests.api;

import static com.payroute.tests.support.PayRouteApi.awaitStatus;
import static com.payroute.tests.support.PayRouteApi.deposit;
import static com.payroute.tests.support.PayRouteApi.orchestrator;
import static com.payroute.tests.support.PayRouteApi.paymentBody;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.greaterThanOrEqualTo;
import static org.hamcrest.Matchers.hasSize;

import com.payroute.tests.config.TestConfig;
import com.payroute.tests.support.PayRouteApi;
import com.payroute.tests.support.PspSimulator;
import io.restassured.path.json.JsonPath;
import org.testng.Assert;
import org.testng.annotations.DataProvider;
import org.testng.annotations.Test;

/**
 * Routing engine: currency + amount limits + priority pick the PSP; technical failures
 * (5xx / timeout) fail over to the next PSP; business declines do not; a circuit breaker
 * stops sending traffic to a PSP that keeps failing.
 *
 * Routing table (see services/src/shared/pspProfiles.ts):
 *   AlphaPay  (priority 1): USD/EUR 1-1,000, INR 100-100,000
 *   BetaPay   (priority 2): USD/EUR/GBP 1-50,000
 *   CryptoPay (priority 3): USD 10-100,000, KRW 10,000-100,000,000 (settles in USD)
 */
public class RoutingFailoverTest extends BaseApiTest {

    @DataProvider
    public Object[][] routes() {
        return new Object[][] {
            {100, "USD", "alphapay"}, // cheapest/highest priority PSP that supports it
            {500, "INR", "alphapay"},
            {5000, "USD", "betapay"}, // above AlphaPay's USD max
            {50, "GBP", "betapay"}, // only BetaPay supports GBP
            {75000, "USD", "cryptopay"}, // above BetaPay's max too
            {135000, "KRW", "cryptopay"}, // only CryptoPay supports KRW
        };
    }

    @Test(dataProvider = "routes", description = "Payment is routed by currency, amount limits and priority")
    public void routesByCurrencyAndAmount(int amount, String currency, String expectedPsp) {
        deposit(paymentBody(amount, currency))
                .then().statusCode(201)
                .body("psp", equalTo(expectedPsp))
                .body("routingAttempts", hasSize(1));
    }

    @Test(description = "No PSP supports the currency: 422 NO_ROUTE and no payment created")
    public void unsupportedCurrencyHasNoRoute() {
        deposit(paymentBody(100, "JPY"))
                .then().statusCode(422)
                .body("error.code", equalTo("NO_ROUTE"));
    }

    @Test(description = "AlphaPay returns 503: orchestrator fails over to BetaPay and the payment still succeeds")
    public void failsOverOn5xx() {
        PspSimulator.setMode(PspSimulator.ALPHAPAY, "HTTP_500");
        String id = deposit(paymentBody(100, "USD"))
                .then().statusCode(201)
                .body("psp", equalTo("betapay"))
                .body("routingAttempts", hasSize(2))
                .body("routingAttempts[0].psp", equalTo("alphapay"))
                .body("routingAttempts[0].outcome", equalTo("HTTP_5XX"))
                .body("routingAttempts[0].httpStatus", equalTo(503))
                .body("routingAttempts[1].psp", equalTo("betapay"))
                .body("routingAttempts[1].outcome", equalTo("ACCEPTED"))
                .extract().path("id");
        awaitStatus(id, "SUCCESS");
    }

    @Test(description = "AlphaPay hangs: orchestrator times out (1.5s) and fails over to BetaPay")
    public void failsOverOnTimeout() {
        PspSimulator.setMode(PspSimulator.ALPHAPAY, "TIMEOUT");
        deposit(paymentBody(100, "USD"))
                .then().statusCode(201)
                .body("psp", equalTo("betapay"))
                .body("routingAttempts[0].outcome", equalTo("TIMEOUT"))
                .body("routingAttempts[0].latencyMs", greaterThanOrEqualTo(1400))
                .body("routingAttempts[1].outcome", equalTo("ACCEPTED"));
    }

    @Test(description = "A business decline (422) is final: no failover, payment FAILED with the PSP reason")
    public void hardDeclineDoesNotFailOver() {
        PspSimulator.setMode(PspSimulator.ALPHAPAY, "DECLINE");
        deposit(paymentBody(100, "USD"))
                .then().statusCode(201)
                .body("status", equalTo("FAILED"))
                .body("routingAttempts", hasSize(1))
                .body("routingAttempts[0].outcome", equalTo("DECLINED"))
                .body("failureReason", containsString("DO_NOT_HONOR"));
    }

    @Test(description = "Every eligible PSP is down: payment FAILED with ALL_PSPS_UNAVAILABLE and every attempt recorded")
    public void allPspsDownFailsThePayment() {
        PspSimulator.setMode(PspSimulator.ALPHAPAY, "HTTP_500");
        PspSimulator.setMode(PspSimulator.BETAPAY, "HTTP_500");
        PspSimulator.setMode(PspSimulator.CRYPTOPAY, "HTTP_500");
        deposit(paymentBody(100, "USD"))
                .then().statusCode(201)
                .body("status", equalTo("FAILED"))
                .body("failureReason", equalTo("ALL_PSPS_UNAVAILABLE"))
                .body("routingAttempts.psp", org.hamcrest.Matchers.contains("alphapay", "betapay", "cryptopay"));
    }

    @Test(description = "After 3 consecutive failures AlphaPay's circuit opens: it is marked DOWN and skipped without being called")
    public void circuitBreakerSkipsUnhealthyPsp() {
        PspSimulator.setMode(PspSimulator.ALPHAPAY, "HTTP_500");
        for (int i = 0; i < 3; i++) {
            deposit(paymentBody(10, "USD")).then().statusCode(201).body("psp", equalTo("betapay"));
        }
        JsonPath psps = com.payroute.tests.support.PayRouteApi.manage().get("/manage/psps/health").then().statusCode(200).extract().jsonPath();
        Assert.assertEquals(psps.getString("find { it.id == 'psa_alphapay_main' }.health.status"), "DOWN");

        // Even though AlphaPay has recovered, the open breaker keeps traffic away during the cool-down.
        PspSimulator.setMode(PspSimulator.ALPHAPAY, "NORMAL");
        deposit(paymentBody(10, "USD"))
                .then().statusCode(201)
                .body("psp", equalTo("betapay"))
                .body("routingAttempts[0].psp", equalTo("alphapay"))
                .body("routingAttempts[0].outcome", equalTo("SKIPPED_UNHEALTHY"))
                .body("routingAttempts[0].latencyMs", org.hamcrest.Matchers.nullValue());
    }

    @Test(description = "CryptoPay converts KRW to USD at the (fake) fixed rate 1 USD = 1350 KRW")
    public void cryptoPayConvertsKrwToUsd() {
        String id = deposit(paymentBody(135000, "KRW"))
                .then().statusCode(201).body("psp", equalTo("cryptopay")).extract().path("id");
        JsonPath done = awaitStatus(id, "SUCCESS");
        Assert.assertEquals(done.getDouble("amount"), 135000.0);
        Assert.assertEquals(done.getString("currency"), "KRW");
        Assert.assertEquals(done.getDouble("settlement.amount"), 100.0);
        Assert.assertEquals(done.getString("settlement.currency"), "USD");
        Assert.assertEquals(done.getDouble("settlement.fxRate"), 1.0 / 1350, 1e-9);
    }

    /* ---------------------------------------------------------- explicit PSP choice (client portal) */

    @Test(description = "Customer picks BetaPay explicitly: routed there even though AlphaPay has higher priority")
    public void explicitPspChoiceIsHonoured() {
        deposit(paymentBody(100, "USD", TestConfig.BETAPAY_ACCOUNT))
                .then().statusCode(201)
                .body("routingMode", equalTo("SELECTED"))
                .body("pspAccountId", equalTo(TestConfig.BETAPAY_ACCOUNT))
                .body("routingAttempts", hasSize(1));
    }

    @Test(description = "Explicit choice means no failover: chosen PSP down -> FAILED SELECTED_PSP_UNAVAILABLE")
    public void explicitChoiceDoesNotFailOver() {
        PspSimulator.setMode(PspSimulator.BETAPAY, "HTTP_500");
        deposit(paymentBody(100, "USD", TestConfig.BETAPAY_ACCOUNT))
                .then().statusCode(201)
                .body("status", equalTo("FAILED"))
                .body("failureReason", equalTo("SELECTED_PSP_UNAVAILABLE"))
                .body("routingAttempts", hasSize(1));
    }

    @Test(description = "Chosen PSP can't take the payment (KRW on AlphaPay) -> 422 PSP_NOT_ELIGIBLE, nothing created")
    public void explicitChoiceMustBeEligible() {
        deposit(paymentBody(135000, "KRW", TestConfig.ALPHAPAY_ACCOUNT))
                .then().statusCode(422)
                .body("error.code", equalTo("PSP_NOT_ELIGIBLE"))
                .body("error.details.reason", equalTo("CURRENCY_NOT_SUPPORTED"));
    }

    /* ---------------------------------------------------------- per-brand PSP configuration */

    @Test(description = "Nova Games has no BetaPay: GBP has no route for Nova, and picking BetaPay is refused")
    public void brandOnlyUsesItsOwnPsps() {
        PayRouteApi.asBrand(TestConfig.NOVA_API_KEY).header("Idempotency-Key", PayRouteApi.newKey())
                .body(paymentBody(10, "GBP")).post("/payments/deposit")
                .then().statusCode(422).body("error.code", equalTo("NO_ROUTE"));
        PayRouteApi.asBrand(TestConfig.NOVA_API_KEY).header("Idempotency-Key", PayRouteApi.newKey())
                .body(paymentBody(10, "USD", TestConfig.BETAPAY_ACCOUNT)).post("/payments/deposit")
                .then().statusCode(422).body("error.code", equalTo("PSP_NOT_AVAILABLE"));
    }

    @Test(description = "Payment methods list only the brand's PSPs, with eligibility for the amount")
    public void paymentMethodsAreBrandSpecific() {
        JsonPath nova = PayRouteApi.asBrand(TestConfig.NOVA_API_KEY)
                .queryParam("type", "DEPOSIT").queryParam("currency", "USD").queryParam("amount", 5)
                .get("/payment-methods").then().statusCode(200).extract().jsonPath();
        Assert.assertEquals(nova.getList("data.id"), java.util.List.of(TestConfig.ALPHAPAY_ACCOUNT, TestConfig.CRYPTOPAY_ACCOUNT));
        Assert.assertTrue(nova.getBoolean("data.find { it.id == 'psa_alphapay_main' }.eligible"));
        Assert.assertEquals(nova.getString("data.find { it.id == 'psa_cryptopay_main' }.reason"), "BELOW_MIN_10");
    }
}
