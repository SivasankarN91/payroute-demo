package com.payroute.tests.api;

import static com.payroute.tests.support.PayRouteApi.awaitStatus;
import static com.payroute.tests.support.PayRouteApi.createDeposit;
import static com.payroute.tests.support.PayRouteApi.createSuccessfulDeposit;
import static com.payroute.tests.support.PayRouteApi.newKey;
import static com.payroute.tests.support.PayRouteApi.paymentBody;
import static com.payroute.tests.support.PayRouteApi.refund;
import static com.payroute.tests.support.PayRouteApi.withdrawal;
import static com.payroute.tests.support.MoneyMatchers.money;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.startsWith;

import com.payroute.tests.support.PspSimulator;
import io.restassured.response.Response;
import java.util.List;
import java.util.Map;
import org.testng.Assert;
import org.testng.annotations.Test;

/**
 * Refund rules:
 *  - only SUCCESS deposits; partial refunds allowed; total never above the original amount
 *  - fully refunded -> REFUNDED (terminal); withdrawals can never be refunded
 */
public class RefundTest extends BaseApiTest {

    @Test(description = "Back office refund: operator refunds part of a deposit; recorded as initiated by the operator")
    public void backOfficePartialRefund() {
        String id = createSuccessfulDeposit(120, "USD").getString("id");
        com.payroute.tests.support.PayRouteApi.backOfficeRefund(id, 20, newKey())
                .then().statusCode(201)
                .body("payment.status", equalTo("SUCCESS"))
                .body("payment.refundedAmount", money(20));
        io.restassured.path.json.JsonPath detail = awaitStatus(id, "SUCCESS");
        Assert.assertEquals(detail.getString("refunds[0].initiatedBy"), "backoffice:qa.automation");
        Assert.assertEquals(detail.getList("events.to").get(detail.getList("events.to").size() - 1), "PARTIALLY_REFUNDED");
    }

    @Test(description = "A brand can't refund another brand's payment (404, no data leak)")
    public void brandCannotRefundAnotherBrandsPayment() {
        String id = createSuccessfulDeposit(15, "USD").getString("id");
        com.payroute.tests.support.PayRouteApi.asBrand(com.payroute.tests.config.TestConfig.NOVA_API_KEY)
                .header("Idempotency-Key", newKey())
                .body(Map.of("amount", 5))
                .post("/payments/{id}/refund", id)
                .then().statusCode(404).body("error.code", equalTo("PAYMENT_NOT_FOUND"));
    }

    @Test(description = "Full refund (no amount) moves SUCCESS -> REFUNDED; a second refund is refused")
    public void fullRefundThenNoMore() {
        String id = createSuccessfulDeposit(80, "USD").getString("id");

        refund(id, null).then().statusCode(201)
                .body("refund.id", startsWith("rfd_"))
                .body("refund.amount", money(80.0))
                .body("payment.status", equalTo("REFUNDED"))
                .body("payment.refundedAmount", money(80.0));

        refund(id, 1).then().statusCode(409).body("error.code", equalTo("INVALID_PAYMENT_STATE"));
        List<String> history = awaitStatus(id, "REFUNDED").getList("events.to");
        Assert.assertEquals(history.get(history.size() - 1), "REFUNDED");
    }

    @Test(description = "Two partial refunds: status stays SUCCESS after the first and becomes REFUNDED when fully refunded")
    public void partialRefundsAddUp() {
        String id = createSuccessfulDeposit(100, "USD").getString("id");
        refund(id, 30.5).then().statusCode(201)
                .body("payment.status", equalTo("SUCCESS"))
                .body("payment.refundedAmount", money(30.5));
        refund(id, 69.5).then().statusCode(201)
                .body("payment.status", equalTo("REFUNDED"))
                .body("payment.refundedAmount", money(100.0));
    }

    @Test(description = "Refund larger than the remaining refundable amount is refused with 422")
    public void refundCannotExceedRemaining() {
        String id = createSuccessfulDeposit(50, "USD").getString("id");
        refund(id, 20).then().statusCode(201);
        refund(id, 30.01).then().statusCode(422)
                .body("error.code", equalTo("REFUND_EXCEEDS_REMAINING"))
                .body("error.details.refundable", money(30.0));
    }

    @Test(description = "A PENDING payment cannot be refunded (money hasn't arrived yet)")
    public void pendingPaymentCannotBeRefunded() throws InterruptedException {
        PspSimulator.setMode(PspSimulator.ALPHAPAY, "WEBHOOK_LOST");
        String id = createDeposit(60, "USD");
        refund(id, 10).then().statusCode(409).body("error.code", equalTo("INVALID_PAYMENT_STATE"));
    }

    @Test(description = "A FAILED payment cannot be refunded")
    public void failedPaymentCannotBeRefunded() {
        PspSimulator.setMode(PspSimulator.ALPHAPAY, "DECLINE");
        String id = createDeposit(60, "USD");
        refund(id, 10).then().statusCode(409).body("error.code", equalTo("INVALID_PAYMENT_STATE"));
    }

    @Test(description = "Withdrawals can never be refunded")
    public void withdrawalCannotBeRefunded() {
        String id = withdrawal(paymentBody(40, "USD")).then().statusCode(201).extract().path("id");
        com.payroute.tests.support.PayRouteApi.approve(id).then().statusCode(200);
        awaitStatus(id, "SUCCESS");
        refund(id, 10).then().statusCode(422).body("error.code", equalTo("REFUND_NOT_ALLOWED"));
    }

    @Test(description = "Retrying a refund with the same Idempotency-Key refunds only once")
    public void refundIsIdempotent() {
        String id = createSuccessfulDeposit(90, "USD").getString("id");
        String key = newKey();
        Response first = refund(id, Map.of("amount", 10), key);
        Response retry = refund(id, Map.of("amount", 10), key);
        first.then().statusCode(201);
        retry.then().statusCode(201).header("Idempotent-Replayed", "true");
        Assert.assertEquals(retry.<String>path("refund.id"), first.<String>path("refund.id"));
        Assert.assertEquals(awaitStatus(id, "SUCCESS").getDouble("refundedAmount"), 10.0, "refunded once, not twice");
    }

    @Test(description = "If the PSP fails during a refund the reservation is released and nothing is refunded")
    public void pspFailureDuringRefundReleasesAmount() {
        String id = createSuccessfulDeposit(70, "USD").getString("id");
        PspSimulator.setMode(PspSimulator.ALPHAPAY, "HTTP_500");
        refund(id, 70).then().statusCode(502).body("error.code", equalTo("PSP_REFUND_FAILED"));
        Assert.assertEquals(awaitStatus(id, "SUCCESS").getDouble("refundedAmount"), 0.0);

        PspSimulator.setMode(PspSimulator.ALPHAPAY, "NORMAL");
        refund(id, 70).then().statusCode(201).body("payment.status", equalTo("REFUNDED"));
    }
}
