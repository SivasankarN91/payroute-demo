package com.payroute.tests.api;

import com.payroute.tests.support.PspSimulator;
import io.restassured.RestAssured;
import org.testng.annotations.AfterMethod;
import org.testng.annotations.BeforeClass;

/** Every test starts and ends with all PSPs healthy and in NORMAL mode. */
public abstract class BaseApiTest {

    @BeforeClass(alwaysRun = true)
    public void baseSetUp() {
        RestAssured.enableLoggingOfRequestAndResponseIfValidationFails();
        PspSimulator.resetAll();
    }

    @AfterMethod(alwaysRun = true)
    public void resetSimulators() {
        PspSimulator.resetAll();
    }
}
