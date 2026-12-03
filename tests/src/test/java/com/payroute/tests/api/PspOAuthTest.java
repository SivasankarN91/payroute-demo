package com.payroute.tests.api;

import static io.restassured.RestAssured.given;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.greaterThan;
import static org.hamcrest.Matchers.not;
import static org.hamcrest.Matchers.emptyOrNullString;

import com.payroute.tests.config.TestConfig;
import com.payroute.tests.reporting.ExtentRestFilter;
import com.payroute.tests.support.PspSimulator;
import io.restassured.http.ContentType;
import io.restassured.specification.RequestSpecification;
import java.util.Map;
import org.testng.annotations.Test;

/** OAuth 2.0 client-credentials on the PSP side: the orchestrator must authenticate before it can pay. */
public class PspOAuthTest extends BaseApiTest {

    private RequestSpecification psp(String key) {
        return given().baseUri(TestConfig.PSP_URLS.get(key)).filter(new ExtentRestFilter());
    }

    @Test(description = "Valid client credentials return a Bearer token with an expiry")
    public void validClientCredentialsIssueBearerToken() {
        String[] client = TestConfig.PSP_CLIENTS.get(PspSimulator.BETAPAY);
        psp(PspSimulator.BETAPAY)
                .contentType(ContentType.URLENC)
                .formParam("grant_type", "client_credentials")
                .formParam("client_id", client[0])
                .formParam("client_secret", client[1])
                .post("/oauth/token")
                .then()
                .statusCode(200)
                .body("token_type", equalTo("Bearer"))
                .body("access_token", not(emptyOrNullString()))
                .body("expires_in", greaterThan(0));
    }

    @Test(description = "Wrong client secret is rejected with 401 invalid_client")
    public void wrongClientSecretIsRejected() {
        psp(PspSimulator.ALPHAPAY)
                .contentType(ContentType.URLENC)
                .formParam("grant_type", "client_credentials")
                .formParam("client_id", "payroute-alphapay-client")
                .formParam("client_secret", "not-the-secret")
                .post("/oauth/token")
                .then()
                .statusCode(401)
                .body("error", equalTo("invalid_client"));
    }

    @Test(description = "Only the client_credentials grant is supported")
    public void unsupportedGrantTypeIsRejected() {
        psp(PspSimulator.ALPHAPAY)
                .contentType(ContentType.URLENC)
                .formParam("grant_type", "password")
                .post("/oauth/token")
                .then()
                .statusCode(400)
                .body("error", equalTo("unsupported_grant_type"));
    }

    @Test(description = "PSP payment API refuses calls without a token or with a forged token")
    public void paymentApiRequiresValidBearerToken() {
        Map<String, Object> body = Map.of("merchantReference", "x", "type", "DEPOSIT", "amount", 10, "currency", "USD",
                "callbackUrl", "http://localhost/none");
        psp(PspSimulator.ALPHAPAY).contentType(ContentType.JSON).body(body).post("/v1/payments")
                .then().statusCode(401).body("error", equalTo("invalid_token"));
        psp(PspSimulator.ALPHAPAY).contentType(ContentType.JSON).header("Authorization", "Bearer forged-token")
                .body(body).post("/v1/payments")
                .then().statusCode(401);
    }
}
