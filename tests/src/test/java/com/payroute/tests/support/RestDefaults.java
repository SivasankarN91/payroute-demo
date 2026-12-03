package com.payroute.tests.support;

import io.restassured.RestAssured;
import io.restassured.config.EncoderConfig;
import io.restassured.config.RestAssuredConfig;
import io.restassured.http.ContentType;

/**
 * Global REST Assured settings. REST Assured defaults form bodies to ISO-8859-1, which
 * Node/Express rejects (415), so all text content types are sent as UTF-8.
 */
public final class RestDefaults {
    private RestDefaults() {}

    private static volatile boolean applied;

    public static synchronized void apply() {
        if (applied) return;
        RestAssured.config = RestAssuredConfig.config().encoderConfig(
                EncoderConfig.encoderConfig()
                        .defaultContentCharset("UTF-8")
                        .defaultCharsetForContentType("UTF-8", ContentType.URLENC)
                        .defaultCharsetForContentType("UTF-8", ContentType.JSON));
        applied = true;
    }
}
