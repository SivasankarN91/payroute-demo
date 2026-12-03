package com.payroute.tests.api;

import static com.payroute.tests.support.PayRouteApi.awaitStatus;
import static com.payroute.tests.support.PayRouteApi.createDeposit;
import static io.restassured.RestAssured.given;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.payroute.tests.config.TestConfig;
import com.payroute.tests.support.WebhookSigner;
import io.restassured.path.json.JsonPath;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.awaitility.Awaitility;
import org.testng.Assert;
import org.testng.annotations.Test;

/**
 * Brand callbacks: every status change is POSTed to the brand's callback URL, HMAC-signed with
 * the brand's callback secret. The seeded brands point at the client portal's demo receiver,
 * which keeps what it got at GET /callbacks/log.
 */
public class BrandCallbackTest extends BaseApiTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    @SuppressWarnings("unchecked")
    private List<Map<String, Object>> callbacksFor(String paymentId) {
        return given().baseUri(TestConfig.CLIENT_PORTAL_URL).queryParam("paymentId", paymentId)
                .get("/callbacks/log").then().statusCode(200).extract().jsonPath().getList("data");
    }

    @Test(description = "Brand receives PENDING and SUCCESS callbacks for a deposit, and the back office shows each delivery")
    public void brandIsNotifiedOfEachStatusChange() {
        String id = createDeposit(25, "USD");
        awaitStatus(id, "SUCCESS");
        Awaitility.await("callbacks delivered").atMost(Duration.ofSeconds(TestConfig.WEBHOOK_WAIT_SECONDS))
                .until(() -> callbacksFor(id).size() >= 2);

        List<String> statuses = callbacksFor(id).stream().map(c -> (String) ((Map<?, ?>) c.get("body")).get("status")).toList();
        Assert.assertTrue(statuses.containsAll(List.of("PENDING", "SUCCESS")), "got " + statuses);

        JsonPath detail = awaitStatus(id, "SUCCESS");
        Assert.assertTrue(detail.getList("notifications.findAll { it.status == 'SUCCESS' && it.httpStatus == 200 }").size() >= 1);
    }

    @Test(description = "Callback signature verifies with the brand's callback secret (t=,v1= HMAC-SHA256)")
    public void callbackIsSignedWithBrandSecret() throws Exception {
        String id = createDeposit(26, "USD");
        Awaitility.await("callback delivered").atMost(Duration.ofSeconds(TestConfig.WEBHOOK_WAIT_SECONDS))
                .until(() -> !callbacksFor(id).isEmpty());
        Map<String, Object> cb = callbacksFor(id).get(0);
        String header = (String) cb.get("signature");
        Assert.assertNotNull(header, "signature header present");
        long t = Long.parseLong(header.replaceAll("^t=(\\d+),.*$", "$1"));
        // Verify over the exact raw bytes the receiver got, as a real brand backend must.
        String raw = (String) cb.get("raw");
        Assert.assertEquals(header, WebhookSigner.sign(TestConfig.ACME_CALLBACK_SECRET, raw, t));
        Assert.assertNotEquals(header, WebhookSigner.sign("whsec_some_other_brand", raw, t), "another brand's secret must not verify");
        Assert.assertEquals(JSON.readTree(raw).get("brandId").asText(), TestConfig.ACME_BRAND_ID);
    }
}
