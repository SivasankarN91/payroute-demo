package com.payroute.tests.support;

import static io.restassured.RestAssured.given;

import com.payroute.tests.config.TestConfig;
import io.restassured.http.ContentType;
import java.util.Map;

/**
 * Controls the mock PSPs' failure modes (NORMAL, HTTP_500, TIMEOUT, DECLINE,
 * INSUFFICIENT_FUNDS, WRONG_SIGNING_KEY, WEBHOOK_LOST) and resets everything between tests.
 */
public final class PspSimulator {
    private PspSimulator() {}

    static {
        RestDefaults.apply();
    }

    public static final String ALPHAPAY = "alphapay";
    public static final String BETAPAY = "betapay";
    public static final String CRYPTOPAY = "cryptopay";

    public static void setMode(String psp, String mode) {
        given().baseUri(TestConfig.PSP_URLS.get(psp))
                .contentType(ContentType.JSON)
                .body(Map.of("mode", mode))
                .post("/_sim/mode")
                .then()
                .statusCode(200);
    }

    /** All PSPs back to NORMAL, balances reset, and the orchestrator's circuit breakers closed. */
    public static void resetAll() {
        for (String url : TestConfig.PSP_URLS.values()) {
            given().baseUri(url).post("/_sim/reset").then().statusCode(200);
        }
        given().baseUri(TestConfig.ORCHESTRATOR_URL)
                .header("X-Admin-Token", TestConfig.ADMIN_TOKEN)
                .post("/manage/psps/health/reset")
                .then()
                .statusCode(200);
    }

    /** OAuth 2.0 client-credentials token straight from a PSP (used to call PSP APIs directly). */
    public static String token(String psp) {
        String[] client = TestConfig.PSP_CLIENTS.get(psp);
        return given().baseUri(TestConfig.PSP_URLS.get(psp))
                .contentType(ContentType.URLENC)
                .formParam("grant_type", "client_credentials")
                .formParam("client_id", client[0])
                .formParam("client_secret", client[1])
                .post("/oauth/token")
                .then()
                .statusCode(200)
                .extract()
                .path("access_token");
    }
}
