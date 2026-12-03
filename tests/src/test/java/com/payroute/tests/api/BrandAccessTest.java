package com.payroute.tests.api;

import static com.payroute.tests.support.PayRouteApi.asBrand;
import static com.payroute.tests.support.PayRouteApi.createDeposit;
import static com.payroute.tests.support.PayRouteApi.orchestrator;
import static com.payroute.tests.support.PayRouteApi.unauthenticated;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.containsString;

import com.payroute.tests.config.TestConfig;
import org.testng.annotations.Test;

/**
 * Brand (client) authentication and the "production origin" check:
 * a brand's API key works only from the origins configured for it in the console.
 */
public class BrandAccessTest extends BaseApiTest {

    @Test(description = "Missing API key -> 401 API_KEY_REQUIRED")
    public void missingApiKeyIsRejected() {
        unauthenticated().get("/brand").then().statusCode(401).body("error.code", equalTo("API_KEY_REQUIRED"));
    }

    @Test(description = "Unknown API key -> 401 INVALID_API_KEY")
    public void wrongApiKeyIsRejected() {
        asBrand("pk_test_not_a_real_key").get("/brand").then().statusCode(401).body("error.code", equalTo("INVALID_API_KEY"));
    }

    @Test(description = "API key identifies the brand")
    public void apiKeyIdentifiesBrand() {
        orchestrator().get("/brand").then().statusCode(200)
                .body("id", equalTo(TestConfig.ACME_BRAND_ID))
                .body("name", equalTo("Acme Trading"));
    }

    @Test(description = "Browser call from an allowed origin succeeds and gets CORS headers for that origin")
    public void allowedOriginGetsCorsHeaders() {
        orchestrator().header("Origin", TestConfig.CLIENT_ORIGIN).get("/brand")
                .then().statusCode(200)
                .header("Access-Control-Allow-Origin", TestConfig.CLIENT_ORIGIN)
                .header("Access-Control-Expose-Headers", containsString("Idempotent-Replayed"));
    }

    @Test(description = "Browser call from an origin the brand did not configure -> 403 ORIGIN_NOT_ALLOWED")
    public void foreignOriginIsRejected() {
        orchestrator().header("Origin", "https://phishing-copy.example").get("/brand")
                .then().statusCode(403)
                .body("error.code", equalTo("ORIGIN_NOT_ALLOWED"))
                .header("Access-Control-Allow-Origin", (String) null);
    }

    @Test(description = "CORS preflight: allowed for a configured brand origin (204), refused otherwise (403)")
    public void corsPreflight() {
        unauthenticated().header("Origin", TestConfig.CLIENT_ORIGIN)
                .header("Access-Control-Request-Method", "POST")
                .options("/payments/deposit")
                .then().statusCode(204)
                .header("Access-Control-Allow-Origin", TestConfig.CLIENT_ORIGIN)
                .header("Access-Control-Allow-Headers", containsString("X-Api-Key"));
        unauthenticated().header("Origin", "https://phishing-copy.example")
                .header("Access-Control-Request-Method", "POST")
                .options("/payments/deposit")
                .then().statusCode(403);
    }

    @Test(description = "Server-to-server calls (no Origin header) are allowed with a valid key")
    public void serverToServerNeedsNoOrigin() {
        orchestrator().get("/payment-methods").then().statusCode(200);
    }

    @Test(description = "Brand isolation: one brand can't read another brand's payment (404, not 403, so nothing leaks)")
    public void brandCannotSeeOtherBrandsPayments() {
        String acmePayment = createDeposit(12, "USD");
        asBrand(TestConfig.NOVA_API_KEY).get("/payments/{id}", acmePayment)
                .then().statusCode(404).body("error.code", equalTo("PAYMENT_NOT_FOUND"));
    }

    @Test(description = "Management API needs the admin token")
    public void managementApiNeedsAdminToken() {
        unauthenticated().get("/manage/brands").then().statusCode(401).body("error.code", equalTo("ADMIN_TOKEN_INVALID"));
        orchestrator().get("/manage/brands").then().statusCode(401); // a brand API key is not enough
    }

    @Test(description = "Management API from a non-admin browser origin is refused")
    public void managementApiChecksOrigin() {
        com.payroute.tests.support.PayRouteApi.manage().header("Origin", TestConfig.CLIENT_ORIGIN).get("/manage/brands")
                .then().statusCode(403).body("error.code", equalTo("ORIGIN_NOT_ALLOWED"));
    }
}
