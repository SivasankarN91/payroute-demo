package com.payroute.tests.api;

import static com.payroute.tests.support.PayRouteApi.awaitStatus;
import static com.payroute.tests.support.PayRouteApi.deposit;
import static com.payroute.tests.support.PayRouteApi.get;
import static com.payroute.tests.support.PayRouteApi.orchestrator;
import static com.payroute.tests.support.PayRouteApi.paymentBody;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.startsWith;

import io.restassured.path.json.JsonPath;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.testng.Assert;
import org.testng.annotations.DataProvider;
import org.testng.annotations.Test;

/** Deposit happy path and input validation. */
public class DepositTest extends BaseApiTest {

    @Test(description = "USD deposit is routed to AlphaPay, goes PENDING, and the signed webhook moves it to SUCCESS")
    public void depositHappyPathCreatedPendingSuccess() {
        String id = deposit(paymentBody(100, "USD"))
                .then()
                .statusCode(201)
                .body("id", startsWith("pay_"))
                .body("status", equalTo("PENDING"))
                .body("psp", equalTo("alphapay"))
                .body("pspReference", startsWith("AL-"))
                .body("routingAttempts", hasSize(1))
                .body("routingAttempts[0].outcome", equalTo("ACCEPTED"))
                .extract().path("id");

        JsonPath done = awaitStatus(id, "SUCCESS");
        Assert.assertEquals(done.getDouble("settlement.amount"), 100.0);
        Assert.assertEquals(done.getString("settlement.currency"), "USD");

        List<String> history = done.getList("events.to");
        Assert.assertEquals(history, List.of("CREATED", "PENDING", "SUCCESS"), "state machine path");
        Assert.assertEquals(done.getString("events[2].source"), "webhook:psa_alphapay_main");
    }

    @DataProvider
    public Object[][] invalidDeposits() {
        return new Object[][] {
            {"negative amount", Map.of("amount", -5, "currency", "USD")},
            {"zero amount", Map.of("amount", 0, "currency", "USD")},
            {"amount as string", Map.of("amount", "100", "currency", "USD")},
            {"missing currency", Map.of("amount", 10)},
            {"lower-case currency", Map.of("amount", 10, "currency", "usd")},
            {"3 decimals", Map.of("amount", 10.123, "currency", "USD")},
            {"decimals on KRW", Map.of("amount", 15000.5, "currency", "KRW")},
        };
    }

    @Test(dataProvider = "invalidDeposits", description = "Invalid deposit requests are rejected with 400 before any PSP is called")
    public void invalidDepositIsRejected(String scenario, Map<String, Object> body) {
        deposit(new HashMap<>(body))
                .then()
                .statusCode(400)
                .body("error.code", equalTo("VALIDATION_ERROR"));
    }

    @Test(description = "Unknown payment id returns 404 PAYMENT_NOT_FOUND")
    public void unknownPaymentReturns404() {
        get("pay_does_not_exist").then().statusCode(404).body("error.code", equalTo("PAYMENT_NOT_FOUND"));
    }

    @Test(description = "Malformed JSON body returns 400 INVALID_JSON")
    public void malformedJsonReturns400() {
        orchestrator().header("Idempotency-Key", "bad-json-" + System.nanoTime())
                .body("{\"amount\": 10, ")
                .post("/payments/deposit")
                .then()
                .statusCode(400)
                .body("error.code", equalTo("INVALID_JSON"));
    }
}
