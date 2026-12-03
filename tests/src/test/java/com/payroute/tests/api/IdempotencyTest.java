package com.payroute.tests.api;

import static com.payroute.tests.support.PayRouteApi.deposit;
import static com.payroute.tests.support.PayRouteApi.newKey;
import static com.payroute.tests.support.PayRouteApi.orchestrator;
import static com.payroute.tests.support.PayRouteApi.paymentBody;
import static org.hamcrest.Matchers.equalTo;

import io.restassured.response.Response;
import java.util.Map;
import org.testng.Assert;
import org.testng.annotations.Test;

/**
 * Idempotency-Key: a client (or a network retry) sending the same request twice must
 * never create two payments, i.e. never charge a customer twice.
 */
public class IdempotencyTest extends BaseApiTest {

    @Test(description = "Same key + same body: second call replays the first response, no second payment")
    public void sameKeySameBodyReplaysOriginalResponse() {
        String key = newKey();
        Map<String, Object> body = paymentBody(25, "USD");

        Response first = deposit(body, key);
        first.then().statusCode(201);
        Response second = deposit(body, key);
        second.then().statusCode(201).header("Idempotent-Replayed", "true");

        Assert.assertEquals(second.<String>path("id"), first.<String>path("id"), "same payment id");
        Assert.assertEquals(second.<String>path("pspReference"), first.<String>path("pspReference"), "PSP called only once");
        Assert.assertNull(first.header("Idempotent-Replayed"), "first call is not a replay");
    }

    @Test(description = "Same key + different body is rejected with 422 IDEMPOTENCY_KEY_REUSED")
    public void sameKeyDifferentBodyIsRejected() {
        String key = newKey();
        deposit(paymentBody(10, "USD"), key).then().statusCode(201);
        deposit(paymentBody(99, "USD"), key)
                .then().statusCode(422)
                .body("error.code", equalTo("IDEMPOTENCY_KEY_REUSED"));
    }

    @Test(description = "Missing Idempotency-Key header is rejected with 400")
    public void missingKeyIsRejected() {
        orchestrator().body(paymentBody(10, "USD")).post("/payments/deposit")
                .then().statusCode(400)
                .body("error.code", equalTo("IDEMPOTENCY_KEY_REQUIRED"));
    }

    @Test(description = "Validation errors are stored too: retrying a bad request with the same key gives the same 400")
    public void validationErrorIsReplayed() {
        String key = newKey();
        Map<String, Object> bad = Map.of("amount", -1, "currency", "USD");
        deposit(new java.util.HashMap<>(bad), key).then().statusCode(400);
        deposit(new java.util.HashMap<>(bad), key)
                .then().statusCode(400)
                .header("Idempotent-Replayed", "true")
                .body("error.code", equalTo("VALIDATION_ERROR"));
    }

    @Test(description = "Keys are scoped per brand: two brands using the same key get two different payments")
    public void keyIsScopedPerBrand() {
        String key = newKey();
        Map<String, Object> body = paymentBody(15, "USD");
        String acme = deposit(body, key).then().statusCode(201).extract().path("id");
        String nova = com.payroute.tests.support.PayRouteApi.asBrand(com.payroute.tests.config.TestConfig.NOVA_API_KEY)
                .header("Idempotency-Key", key).body(body).post("/payments/deposit")
                .then().statusCode(201).header("Idempotent-Replayed", (String) null).extract().path("id");
        Assert.assertNotEquals(nova, acme);
    }

    @Test(description = "Keys are scoped per endpoint: same key on deposit and withdrawal creates two payments")
    public void keyIsScopedPerEndpoint() {
        String key = newKey();
        Map<String, Object> body = paymentBody(15, "USD");
        String depositId = deposit(body, key).then().statusCode(201).extract().path("id");
        String withdrawalId = orchestrator().header("Idempotency-Key", key).body(body).post("/payments/withdrawal")
                .then().statusCode(201).extract().path("id");
        Assert.assertNotEquals(withdrawalId, depositId);
    }
}
