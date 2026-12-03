package com.payroute.tests.api;

import static com.payroute.tests.support.PayRouteApi.asBrand;
import static com.payroute.tests.support.PayRouteApi.awaitStatus;
import static com.payroute.tests.support.PayRouteApi.manage;
import static com.payroute.tests.support.PayRouteApi.newKey;
import static com.payroute.tests.support.PayRouteApi.paymentBody;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.not;
import static org.hamcrest.Matchers.startsWith;

import com.payroute.tests.config.TestConfig;
import io.restassured.path.json.JsonPath;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.testng.Assert;
import org.testng.annotations.Test;

/**
 * Orchestration Console API: onboarding a new PSP account and a new brand, end to end.
 * Proves configuration is data, not code: a PSP account added at runtime takes real traffic.
 */
public class PlatformConfigTest extends BaseApiTest {

    private static String unique(String prefix) {
        return prefix + " " + UUID.randomUUID().toString().substring(0, 6);
    }

    /** Ask the BetaPay sandbox for a new merchant and register it as a PSP account. */
    private JsonPath createSandboxBetaPayAccount(int priority) {
        JsonPath creds = manage().body(Map.of("provider", "betapay")).post("/manage/psp-accounts/sandbox-credentials")
                .then().statusCode(201).extract().jsonPath();
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("provider", "betapay");
        body.put("name", unique("BetaPay QA MID"));
        body.put("baseUrl", creds.getString("baseUrl"));
        body.put("clientId", creds.getString("clientId"));
        body.put("clientSecret", creds.getString("clientSecret"));
        body.put("webhookSecret", creds.getString("webhookSecret"));
        body.put("supportedTypes", List.of("DEPOSIT", "WITHDRAWAL"));
        body.put("limits", Map.of("USD", Map.of("min", 1, "max", 5000)));
        body.put("priority", priority);
        return manage().body(body).post("/manage/psp-accounts").then().statusCode(201).extract().jsonPath();
    }

    private JsonPath createBrand(String name, List<String> accounts) {
        return manage().body(Map.of(
                        "name", name,
                        "allowedOrigins", List.of("https://www.qa-brand.example", TestConfig.CLIENT_ORIGIN),
                        "callbackUrl", "https://api.qa-brand.example/callbacks",
                        "pspAccountIds", accounts,
                        "crmAdmin", Map.of("name", "QA Admin", "email", "qa.admin@qa-brand.test")))
                .post("/manage/brands").then().statusCode(201).extract().jsonPath();
    }

    @Test(description = "Onboarding a brand creates its CRM: a URL slug and a first CRM admin whose one-time password signs in")
    public void onboardingCreatesTheBrandsCrm() {
        String name = unique("QA Onboard");
        JsonPath brand = createBrand(name, List.of(TestConfig.ALPHAPAY_ACCOUNT));
        String slug = brand.getString("slug");
        Assert.assertTrue(slug.startsWith("qa-onboard-"), "slug derived from the name: " + slug);
        Assert.assertEquals(brand.getString("crmAdmin.role"), "ADMIN");
        String tempPassword = brand.getString("crmAdmin.temporaryPassword");
        Assert.assertNotNull(tempPassword, "first admin password is returned once");

        String token = com.payroute.tests.support.PayRouteApi.crmLogin(slug, "qa.admin@qa-brand.test", tempPassword);
        com.payroute.tests.support.PayRouteApi.unauthenticated().auth().oauth2(token).get("/crm/me")
                .then().statusCode(200)
                .body("brand.name", equalTo(name))
                .body("user.role", equalTo("ADMIN"));
        // A brand-new CRM starts empty: it can't see any other brand's data.
        com.payroute.tests.support.PayRouteApi.unauthenticated().auth().oauth2(token).get("/crm/payments")
                .then().statusCode(200).body("count", equalTo(0));
        // The platform can list the brand's CRM logins (but never their passwords).
        manage().get("/manage/brands/{id}/crm-users", brand.getString("id"))
                .then().statusCode(200)
                .body("data[0].email", equalTo("qa.admin@qa-brand.test"))
                .body("data[0].passwordHash", org.hamcrest.Matchers.nullValue());
    }

    @Test(description = "A brand can't be onboarded without its first CRM admin")
    public void brandNeedsCrmAdmin() {
        manage().body(Map.of("name", unique("QA No Admin"))).post("/manage/brands")
                .then().statusCode(400).body("error.code", equalTo("VALIDATION_ERROR"));
    }

    @Test(description = "Approvals belong to the brand's CRM: the platform console can no longer approve")
    public void consoleCannotApprove() {
        String id = com.payroute.tests.support.PayRouteApi.createWithdrawal(15, "USD");
        manage().post("/manage/payments/{id}/approve", id).then().statusCode(404);
    }

    @Test(description = "Add PSP account with sandbox credentials + new brand -> the brand's deposit goes through the NEW account and its own webhook secret")
    public void newPspAccountAndBrandWorkEndToEnd() {
        JsonPath account = createSandboxBetaPayAccount(5);
        String accountId = account.getString("id");
        Assert.assertTrue(account.getString("clientSecret").startsWith("••••"), "secrets are masked after save");
        Assert.assertTrue(account.getString("webhookSecret").startsWith("••••"));
        // The host is whatever the PSPs use to reach us (localhost locally, the service name under Docker).
        Assert.assertTrue(account.getString("webhookUrl").endsWith("/webhooks/" + accountId),
                "each PSP account gets its own webhook URL: " + account.getString("webhookUrl"));

        JsonPath brand = createBrand(unique("QA Brand"), List.of(accountId));
        String apiKey = brand.getString("apiKey");
        Assert.assertTrue(apiKey.startsWith("pk_test_"), "API key returned once on creation");

        String paymentId = asBrand(apiKey).header("Idempotency-Key", newKey()).body(paymentBody(42, "USD"))
                .post("/payments/deposit")
                .then().statusCode(201)
                .body("pspAccountId", equalTo(accountId))
                .body("brandId", equalTo(brand.getString("id")))
                .extract().path("id");
        JsonPath done = awaitStatus(paymentId, "SUCCESS");
        Assert.assertEquals(done.getString("events[2].source"), "webhook:" + accountId, "settled by the new account's signed webhook");
    }

    @Test(description = "API key is shown once: brand list/detail only expose the prefix")
    public void apiKeyIsNeverListed() {
        JsonPath brand = createBrand(unique("QA Keys"), List.of(TestConfig.ALPHAPAY_ACCOUNT));
        String apiKey = brand.getString("apiKey");
        manage().get("/manage/brands/{id}", brand.getString("id")).then().statusCode(200)
                .body("apiKey", equalTo(null))
                .body("apiKeyPrefix", equalTo(apiKey.substring(0, 12)));
        manage().get("/manage/brands").then().statusCode(200).body("apiKey", not(hasItem(apiKey)));
    }

    @Test(description = "Rotating the API key: old key stops working immediately, new key works")
    public void rotateApiKey() {
        JsonPath brand = createBrand(unique("QA Rotate"), List.of(TestConfig.ALPHAPAY_ACCOUNT));
        String oldKey = brand.getString("apiKey");
        String newKey = manage().post("/manage/brands/{id}/rotate-key", brand.getString("id"))
                .then().statusCode(200).body("apiKey", startsWith("pk_test_")).extract().path("apiKey");
        asBrand(oldKey).get("/brand").then().statusCode(401);
        asBrand(newKey).get("/brand").then().statusCode(200);
    }

    @Test(description = "Disabling a brand blocks its API key (403 BRAND_DISABLED)")
    public void disabledBrandIsBlocked() {
        JsonPath brand = createBrand(unique("QA Disable"), List.of(TestConfig.ALPHAPAY_ACCOUNT));
        manage().body(Map.of("status", "DISABLED")).patch("/manage/brands/{id}", brand.getString("id")).then().statusCode(200);
        asBrand(brand.getString("apiKey")).get("/brand").then().statusCode(403).body("error.code", equalTo("BRAND_DISABLED"));
    }

    @Test(description = "Allowed origins must be bare origins: a URL with a path is rejected (400)")
    public void originWithPathIsRejected() {
        manage().body(Map.of("name", unique("QA Origin"), "allowedOrigins", List.of("https://shop.example.com/checkout")))
                .post("/manage/brands")
                .then().statusCode(400)
                .body("error.code", equalTo("VALIDATION_ERROR"));
    }

    @Test(description = "Brand names are unique (409)")
    public void duplicateBrandNameIsRejected() {
        manage().body(Map.of("name", "Acme Trading", "crmAdmin", Map.of("name", "Dup Admin", "email", "dup@acme.test"))).post("/manage/brands").then().statusCode(409).body("error.code", equalTo("BRAND_EXISTS"));
    }

    @Test(description = "PSP account validation: unknown provider, bad URL, bad limits are all reported")
    public void invalidPspAccountIsRejected() {
        manage().body(Map.of("provider", "nopay", "name", "x", "baseUrl", "not-a-url",
                        "limits", Map.of("usd", Map.of("min", 10, "max", 1))))
                .post("/manage/psp-accounts")
                .then().statusCode(400)
                .body("error.code", equalTo("VALIDATION_ERROR"))
                .body("error.details.size()", org.hamcrest.Matchers.greaterThanOrEqualTo(4));
    }

    @Test(description = "Disabling a PSP account removes it from routing at once")
    public void disabledAccountIsNotRouted() {
        JsonPath account = createSandboxBetaPayAccount(5);
        String accountId = account.getString("id");
        JsonPath brand = createBrand(unique("QA Toggle"), List.of(accountId, TestConfig.ALPHAPAY_ACCOUNT));
        manage().body(Map.of("enabled", false)).patch("/manage/psp-accounts/{id}", accountId).then().statusCode(200);
        asBrand(brand.getString("apiKey")).header("Idempotency-Key", newKey()).body(paymentBody(10, "USD"))
                .post("/payments/deposit")
                .then().statusCode(201)
                .body("pspAccountId", equalTo(TestConfig.ALPHAPAY_ACCOUNT));
    }
}
