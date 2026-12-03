package com.payroute.tests.api;

import static com.payroute.tests.support.PayRouteApi.approve;
import static com.payroute.tests.support.PayRouteApi.awaitStatus;
import static com.payroute.tests.support.PayRouteApi.createDeposit;
import static com.payroute.tests.support.PayRouteApi.createWithdrawal;
import static com.payroute.tests.support.PayRouteApi.paymentBody;
import static com.payroute.tests.support.PayRouteApi.reject;
import static com.payroute.tests.support.PayRouteApi.withdrawal;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.empty;
import static org.hamcrest.Matchers.nullValue;

import com.payroute.tests.config.TestConfig;
import com.payroute.tests.support.PspSimulator;
import io.restassured.path.json.JsonPath;
import java.util.List;
import org.testng.Assert;
import org.testng.annotations.Test;

/**
 * Withdrawals (payouts) need a back-office decision before any PSP is called:
 * AWAITING_APPROVAL -> (approve) -> PENDING -> SUCCESS/FAILED, or (reject) -> REJECTED.
 */
public class WithdrawalTest extends BaseApiTest {

    @Test(description = "A new withdrawal waits in AWAITING_APPROVAL and nothing is sent to a PSP")
    public void withdrawalWaitsForApproval() {
        withdrawal(paymentBody(50, "EUR"))
                .then().statusCode(201)
                .body("type", equalTo("WITHDRAWAL"))
                .body("status", equalTo("AWAITING_APPROVAL"))
                .body("psp", nullValue())
                .body("pspReference", nullValue())
                .body("routingAttempts", empty())
                .body("approval.required", equalTo(true))
                .body("approval.decidedBy", nullValue());
    }

    @Test(description = "Approve: routed to AlphaPay, settled by webhook; the operator is recorded in the history")
    public void approvedWithdrawalIsRoutedAndSettles() {
        String id = createWithdrawal(50, "EUR");
        approve(id).then().statusCode(200)
                .body("status", equalTo("PENDING"))
                .body("pspAccountId", equalTo(TestConfig.ALPHAPAY_ACCOUNT))
                .body("approval.decidedBy", equalTo("admin@acme-trading.test"));

        JsonPath done = awaitStatus(id, "SUCCESS");
        List<String> history = done.getList("events.to");
        Assert.assertEquals(history, List.of("AWAITING_APPROVAL", "APPROVED", "PENDING", "SUCCESS"));
        Assert.assertEquals(done.getString("events[1].source"), "crm:admin@acme-trading.test");
    }

    @Test(description = "Reject with a reason: REJECTED, reason stored, no PSP ever called")
    public void rejectedWithdrawalIsClosed() {
        String id = createWithdrawal(75, "USD");
        reject(id, "KYC documents expired").then().statusCode(200)
                .body("status", equalTo("REJECTED"))
                .body("approval.reason", equalTo("KYC documents expired"))
                .body("approval.decidedBy", equalTo("admin@acme-trading.test"))
                .body("routingAttempts", empty());
    }

    @Test(description = "Reject needs a reason (400)")
    public void rejectWithoutReasonIsRefused() {
        String id = createWithdrawal(20, "USD");
        reject(id, "").then().statusCode(400).body("error.code", equalTo("VALIDATION_ERROR"));
        awaitStatus(id, "AWAITING_APPROVAL");
    }

    @Test(description = "A decision is final: approving twice, or rejecting after approval, is refused (409)")
    public void decisionCannotBeMadeTwice() {
        String id = createWithdrawal(30, "USD");
        approve(id).then().statusCode(200);
        approve(id).then().statusCode(409).body("error.code", equalTo("INVALID_PAYMENT_STATE"));
        reject(id, "changed my mind").then().statusCode(409);
    }

    @Test(description = "Deposits never go through approval (422 APPROVAL_NOT_REQUIRED)")
    public void depositCannotBeApproved() {
        String id = createDeposit(10, "USD");
        approve(id).then().statusCode(422).body("error.code", equalTo("APPROVAL_NOT_REQUIRED"));
    }

    @Test(description = "Approved payout fails at the PSP with INSUFFICIENT_FUNDS (async webhook) -> FAILED with the reason")
    public void approvedWithdrawalFailsWithInsufficientFunds() {
        PspSimulator.setMode(PspSimulator.ALPHAPAY, "INSUFFICIENT_FUNDS");
        String id = createWithdrawal(200, "USD");
        approve(id).then().statusCode(200).body("status", equalTo("PENDING"));

        JsonPath failed = awaitStatus(id, "FAILED", "SUCCESS");
        Assert.assertEquals(failed.getString("status"), "FAILED");
        Assert.assertEquals(failed.getString("failureReason"), "INSUFFICIENT_FUNDS");
        Assert.assertNull(failed.get("settlement"), "a failed payout must not have a settlement");
    }

    @Test(description = "Approval uses failover too: AlphaPay down at approval time -> routed to BetaPay")
    public void approvalFailsOverWhenPspIsDown() {
        String id = createWithdrawal(40, "USD");
        PspSimulator.setMode(PspSimulator.ALPHAPAY, "HTTP_500");
        approve(id).then().statusCode(200)
                .body("pspAccountId", equalTo(TestConfig.BETAPAY_ACCOUNT))
                .body("routingAttempts[0].outcome", equalTo("HTTP_5XX"))
                .body("routingAttempts[1].outcome", equalTo("ACCEPTED"));
    }
}
