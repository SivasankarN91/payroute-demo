package com.payroute.tests.support;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Builds the X-PayRoute-Signature header exactly like a PSP would:
 * t=&lt;unix seconds&gt;,v1=hex(HMAC-SHA256(secret, t + "." + rawBody))
 * Lets tests forge valid, tampered, stale and wrongly-keyed webhooks.
 */
public final class WebhookSigner {
    private WebhookSigner() {}

    public static String sign(String secret, String rawBody) {
        return sign(secret, rawBody, Instant.now().getEpochSecond());
    }

    public static String sign(String secret, String rawBody, long timestamp) {
        return "t=" + timestamp + ",v1=" + hmacHex(secret, timestamp + "." + rawBody);
    }

    static String hmacHex(String secret, String data) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            byte[] raw = mac.doFinal(data.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(raw.length * 2);
            for (byte b : raw) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Exception e) {
            throw new IllegalStateException("HMAC failed", e);
        }
    }
}
