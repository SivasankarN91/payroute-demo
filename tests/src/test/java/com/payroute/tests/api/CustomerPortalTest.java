package com.payroute.tests.api;

import static com.payroute.tests.support.PayRouteApi.asCustomer;
import static com.payroute.tests.support.PayRouteApi.awaitStatus;
import static com.payroute.tests.support.PayRouteApi.crm;
import static com.payroute.tests.support.PayRouteApi.customerLogin;
import static com.payroute.tests.support.PayRouteApi.customerPay;
import static com.payroute.tests.support.PayRouteApi.customerSignup;
import static com.payroute.tests.support.PayRouteApi.uniqueEmail;
import static com.payroute.tests.support.PayRouteApi.unauthenticated;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.startsWith;

import com.payroute.tests.config.TestConfig;
import java.util.Map;
import org.testng.Assert;
import org.testng.annotations.Test;

/**
 * A brand's end users on its client portal: self sign-up, sign-in, deposits, and the KYC rule
 * (withdrawals need KYC VERIFIED, set by the brand's CRM). Customers can only see their own money.
 */
public class CustomerPortalTest extends BaseApiTest {

    private static final String PWD = "Secret-123";

    @Test(description = "Sign-up creates a PENDING-KYC customer and signs them in")
    public void signupCreatesPendingCustomer() {
        String email = uniqueEmail("signup");
        String token = customerSignup(TestConfig.ACME_SLUG, email, PWD, "Sign Up");
        asCustomer(token).get("/customer/me").then().statusCode(200)
                .body("customer.email", equalTo(email))
                .body("customer.kycStatus", equalTo("PENDING"))
                .body("customer.source", equalTo("self-signup"))
                .body("brand.slug", equalTo(TestConfig.ACME_SLUG))
                .body("canWithdraw", equalTo(false));
    }

    @Test(description = "Same email can't sign up twice at one brand (409), but can at another brand")
    public void emailUniquePerBrand() {
        String email = uniqueEmail("dup");
        customerSignup(TestConfig.ACME_SLUG, email, PWD, "First");
        unauthenticated().body(Map.of("brand", TestConfig.ACME_SLUG, "email", email, "password", PWD, "name", "Second"))
                .post("/customer/signup").then().statusCode(409).body("error.code", equalTo("CUSTOMER_EXISTS"));
        customerSignup(TestConfig.NOVA_SLUG, email, PWD, "Other brand"); // separate brand, separate account
    }

    @Test(description = "Wrong password and unknown email both give the same 401 (no account probing)")
    public void badLoginIsGeneric() {
        customerLogin(TestConfig.ACME_SLUG, TestConfig.ACME_CUSTOMER_VERIFIED, "wrong-password")
                .then().statusCode(401).body("error.code", equalTo("INVALID_CREDENTIALS"));
        customerLogin(TestConfig.ACME_SLUG, "nobody@example.test", "whatever1")
                .then().statusCode(401).body("error.code", equalTo("INVALID_CREDENTIALS"));
        // A customer of Acme has no account at Nova.
        customerLogin(TestConfig.NOVA_SLUG, TestConfig.ACME_CUSTOMER_VERIFIED, TestConfig.DEMO_PASSWORD).then().statusCode(401);
    }

    @Test(description = "Weak password is rejected at sign-up (400)")
    public void weakPasswordRejected() {
        unauthenticated().body(Map.of("brand", TestConfig.ACME_SLUG, "email", uniqueEmail("weak"), "password", "short", "name", "Weak"))
                .post("/customer/signup").then().statusCode(400).body("error.code", equalTo("VALIDATION_ERROR"));
    }

    @Test(description = "New customer can deposit right away; the payment is linked to them, not to anything in the request body")
    public void newCustomerCanDeposit() {
        String email = uniqueEmail("dep");
        String token = customerSignup(TestConfig.ACME_SLUG, email, PWD, "Depositor");
        String id = asCustomer(token).header("Idempotency-Key", com.payroute.tests.support.PayRouteApi.newKey())
                .body(Map.of("amount", 30, "currency", "USD", "customerId", TestConfig.ACME_CUSTOMER_VERIFIED_ID)) // spoof attempt ignored
                .post("/customer/deposit")
                .then().statusCode(201)
                .body("customerEmail", equalTo(email))
                .body("customerId", startsWith("cus_"))
                .extract().path("id");
        Assert.assertNotEquals(awaitStatus(id, "SUCCESS").getString("customerId"), TestConfig.ACME_CUSTOMER_VERIFIED_ID);
    }

    @Test(description = "KYC gate: withdrawal refused while PENDING (403 KYC_REQUIRED); allowed after the CRM verifies the customer")
    public void withdrawalNeedsVerifiedKyc() {
        String token = customerSignup(TestConfig.ACME_SLUG, uniqueEmail("kyc"), PWD, "Kyc Person");
        customerPay(token, "withdrawal", 10, "USD").then().statusCode(403).body("error.code", equalTo("KYC_REQUIRED"));

        String customerId = asCustomer(token).get("/customer/me").then().extract().path("customer.id");
        crm().body(Map.of("kycStatus", "VERIFIED")).patch("/crm/customers/{id}", customerId).then().statusCode(200);

        customerPay(token, "withdrawal", 10, "USD").then().statusCode(201).body("status", equalTo("AWAITING_APPROVAL"));
        asCustomer(token).get("/customer/me").then().body("canWithdraw", equalTo(true));
    }

    @Test(description = "Blocked customer: signed out at once, can't sign in or pay; unblocking restores access")
    public void blockedCustomerIsLockedOut() {
        String email = uniqueEmail("block");
        String token = customerSignup(TestConfig.ACME_SLUG, email, PWD, "Block Me");
        String customerId = asCustomer(token).get("/customer/me").then().extract().path("customer.id");

        crm().body(Map.of("status", "BLOCKED")).patch("/crm/customers/{id}", customerId).then().statusCode(200);
        asCustomer(token).get("/customer/me").then().statusCode(401); // session ended
        customerLogin(TestConfig.ACME_SLUG, email, PWD).then().statusCode(403).body("error.code", equalTo("CUSTOMER_BLOCKED"));

        crm().body(Map.of("status", "ACTIVE")).patch("/crm/customers/{id}", customerId).then().statusCode(200);
        customerLogin(TestConfig.ACME_SLUG, email, PWD).then().statusCode(200);
    }

    @Test(description = "A customer only sees their own payments; another customer's payment id gives 404")
    public void customersAreIsolated() {
        String a = customerSignup(TestConfig.ACME_SLUG, uniqueEmail("iso-a"), PWD, "Iso A");
        String b = customerSignup(TestConfig.ACME_SLUG, uniqueEmail("iso-b"), PWD, "Iso B");
        String paymentOfA = customerPay(a, "deposit", 12, "USD").then().statusCode(201).extract().path("id");
        asCustomer(b).get("/customer/payments/{id}", paymentOfA).then().statusCode(404);
        asCustomer(b).get("/customer/payments").then().statusCode(200).body("count", equalTo(0));
        asCustomer(a).get("/customer/payments").then().statusCode(200).body("data[0].id", equalTo(paymentOfA));
    }

    @Test(description = "Customer API needs a session, and a CRM token is not a customer session")
    public void customerApiNeedsCustomerSession() {
        unauthenticated().get("/customer/me").then().statusCode(401);
        crm().get("/customer/me").then().statusCode(401);
    }

    @Test(description = "Client portal origin check: a page on a foreign origin can't sign customers in")
    public void portalOriginIsChecked() {
        unauthenticated().header("Origin", "https://phishing-copy.example")
                .body(Map.of("brand", TestConfig.ACME_SLUG, "email", TestConfig.ACME_CUSTOMER_VERIFIED, "password", TestConfig.DEMO_PASSWORD))
                .post("/customer/login").then().statusCode(403).body("error.code", equalTo("ORIGIN_NOT_ALLOWED"));
        unauthenticated().header("Origin", TestConfig.CLIENT_ORIGIN)
                .body(Map.of("brand", TestConfig.ACME_SLUG, "email", TestConfig.ACME_CUSTOMER_VERIFIED, "password", TestConfig.DEMO_PASSWORD))
                .post("/customer/login").then().statusCode(200).header("Access-Control-Allow-Origin", TestConfig.CLIENT_ORIGIN);
    }
}
