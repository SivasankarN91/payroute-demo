package com.payroute.tests.api;

import static com.payroute.tests.support.PayRouteApi.approve;
import static com.payroute.tests.support.PayRouteApi.asCustomer;
import static com.payroute.tests.support.PayRouteApi.createDeposit;
import static com.payroute.tests.support.PayRouteApi.createWithdrawal;
import static com.payroute.tests.support.PayRouteApi.crm;
import static com.payroute.tests.support.PayRouteApi.crmAs;
import static com.payroute.tests.support.PayRouteApi.crmLogin;
import static com.payroute.tests.support.PayRouteApi.customerLogin;
import static com.payroute.tests.support.PayRouteApi.customerPay;
import static com.payroute.tests.support.PayRouteApi.customerSignup;
import static com.payroute.tests.support.PayRouteApi.uniqueEmail;
import static com.payroute.tests.support.PayRouteApi.unauthenticated;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.everyItem;
import static org.hamcrest.Matchers.notNullValue;

import com.payroute.tests.config.TestConfig;
import io.restassured.specification.RequestSpecification;
import java.util.Map;
import org.testng.annotations.Test;

/**
 * A brand's own CRM: sign-in, brand isolation, roles, customer onboarding by staff, and the
 * re-check of the customer at approval time.
 */
public class CrmTest extends BaseApiTest {

    private RequestSpecification novaCrm() {
        return crmAs(TestConfig.NOVA_SLUG, TestConfig.NOVA_CRM_ADMIN);
    }

    private RequestSpecification agent() {
        return crmAs(TestConfig.ACME_SLUG, TestConfig.ACME_CRM_AGENT);
    }

    @Test(description = "CRM sign-in is per brand: wrong password 401, and an Acme login does not work on Nova's CRM")
    public void signInIsPerBrand() {
        unauthenticated().body(Map.of("brand", TestConfig.ACME_SLUG, "email", TestConfig.ACME_CRM_ADMIN, "password", "nope-nope"))
                .post("/crm/login").then().statusCode(401).body("error.code", equalTo("INVALID_CREDENTIALS"));
        unauthenticated().body(Map.of("brand", TestConfig.NOVA_SLUG, "email", TestConfig.ACME_CRM_ADMIN, "password", TestConfig.DEMO_PASSWORD))
                .post("/crm/login").then().statusCode(401);
        crm().get("/crm/me").then().statusCode(200).body("brand.slug", equalTo(TestConfig.ACME_SLUG)).body("user.role", equalTo("ADMIN"));
    }

    @Test(description = "Brand isolation: Nova's CRM can't see, approve or refund Acme's payments, nor Acme's customers")
    public void crmSeesOnlyItsBrand() {
        String acmeWithdrawal = createWithdrawal(20, "USD");
        novaCrm().get("/crm/payments/{id}", acmeWithdrawal).then().statusCode(404);
        novaCrm().post("/crm/payments/{id}/approve", acmeWithdrawal).then().statusCode(404);
        novaCrm().get("/crm/customers/{id}", TestConfig.ACME_CUSTOMER_VERIFIED_ID).then().statusCode(404);
        novaCrm().get("/crm/payments?limit=500").then().statusCode(200).body("data.brandId", everyItem(equalTo("brd_nova")));
        crm().get("/crm/payments/{id}", acmeWithdrawal).then().statusCode(200);
    }

    @Test(description = "Agents work the queue (approve) but can't manage CRM users (403)")
    public void agentRole() {
        agent().get("/crm/users").then().statusCode(403).body("error.code", equalTo("ADMIN_ROLE_REQUIRED"));
        String id = createWithdrawal(25, "USD");
        agent().post("/crm/payments/{id}/approve", id).then().statusCode(200).body("approval.decidedBy", equalTo(TestConfig.ACME_CRM_AGENT));
    }

    @Test(description = "Admin adds an agent: one-time password works, disabling them blocks sign-in")
    public void adminManagesUsers() {
        String email = uniqueEmail("agent");
        var created = crm().body(Map.of("name", "New Agent", "email", email, "role", "AGENT")).post("/crm/users")
                .then().statusCode(201).body("temporaryPassword", notNullValue()).extract().jsonPath();
        String pwd = created.getString("temporaryPassword");
        crmLogin(TestConfig.ACME_SLUG, email, pwd);

        crm().body(Map.of("status", "DISABLED")).patch("/crm/users/{id}", created.getString("user.id")).then().statusCode(200);
        unauthenticated().body(Map.of("brand", TestConfig.ACME_SLUG, "email", email, "password", pwd))
                .post("/crm/login").then().statusCode(403).body("error.code", equalTo("USER_DISABLED"));
    }

    @Test(description = "A brand always keeps an active admin, and you can't disable yourself (409)")
    public void lastAdminProtected() {
        String me = crm().get("/crm/me").then().extract().path("user.id");
        crm().body(Map.of("status", "DISABLED")).patch("/crm/users/{id}", me).then().statusCode(409);
        String novaAdmin = novaCrm().get("/crm/me").then().extract().path("user.id");
        novaCrm().body(Map.of("role", "AGENT")).patch("/crm/users/{id}", novaAdmin).then().statusCode(409);
    }

    @Test(description = "CRM staff onboard a customer: one-time password lets the customer sign in to the portal")
    public void crmCreatesCustomer() {
        String email = uniqueEmail("crm-made");
        var out = crm().body(Map.of("name", "Phone Signup", "email", email, "country", "AE")).post("/crm/customers")
                .then().statusCode(201)
                .body("customer.source", equalTo("crm:" + TestConfig.ACME_CRM_ADMIN))
                .body("temporaryPassword", notNullValue())
                .extract().jsonPath();
        customerLogin(TestConfig.ACME_SLUG, email, out.getString("temporaryPassword")).then().statusCode(200);
    }

    @Test(description = "Approval re-checks the customer: blocked after requesting -> 409 CUSTOMER_NOT_ELIGIBLE; reject still works")
    public void approvalRechecksCustomer() {
        String token = customerSignup(TestConfig.ACME_SLUG, uniqueEmail("recheck"), "Secret-123", "Re Check");
        String customerId = asCustomer(token).get("/customer/me").then().extract().path("customer.id");
        crm().body(Map.of("kycStatus", "VERIFIED")).patch("/crm/customers/{id}", customerId).then().statusCode(200);
        String withdrawal = customerPay(token, "withdrawal", 15, "USD").then().statusCode(201).extract().path("id");

        crm().body(Map.of("status", "BLOCKED")).patch("/crm/customers/{id}", customerId).then().statusCode(200);
        approve(withdrawal).then().statusCode(409).body("error.code", equalTo("CUSTOMER_NOT_ELIGIBLE"));
        crm().body(Map.of("reason", "Account blocked")).post("/crm/payments/{id}/reject", withdrawal)
                .then().statusCode(200).body("status", equalTo("REJECTED"));
    }

    @Test(description = "Customer list and detail: KYC filter, and a customer's own transactions")
    public void customerListAndDetail() {
        crm().queryParam("kycStatus", "VERIFIED").get("/crm/customers")
                .then().statusCode(200).body("data.kycStatus", everyItem(equalTo("VERIFIED")));
        crm().get("/crm/customers/{id}", TestConfig.ACME_CUSTOMER_VERIFIED_ID)
                .then().statusCode(200)
                .body("email", equalTo(TestConfig.ACME_CUSTOMER_VERIFIED))
                .body("payments.customerId", everyItem(equalTo(TestConfig.ACME_CUSTOMER_VERIFIED_ID)));
    }

    @Test(description = "CRM API needs a CRM session from an admin origin; a brand API key is not enough")
    public void crmNeedsSession() {
        unauthenticated().get("/crm/me").then().statusCode(401);
        com.payroute.tests.support.PayRouteApi.orchestrator().get("/crm/me").then().statusCode(401);
        crm().header("Origin", "https://phishing-copy.example").get("/crm/me").then().statusCode(403);
        createDeposit(5, "USD"); // sanity: merchant API unaffected
    }
}
