package com.payroute.tests.ui;

import com.payroute.tests.config.TestConfig;
import com.payroute.tests.reporting.ExtentManager;
import com.payroute.tests.support.PspSimulator;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.chrome.ChromeDriver;
import org.openqa.selenium.chrome.ChromeOptions;
import org.testng.annotations.AfterClass;
import org.testng.annotations.AfterMethod;
import org.testng.annotations.BeforeClass;

/**
 * Starts one Chrome per test class (headless by default; -Dheadless=false to watch). Selenium Manager fetches the driver.
 * step("...") adds a captioned screenshot to the Extent report, so each UI journey reads as a visual walkthrough;
 * failures get a screenshot automatically (see ExtentTestListener).
 */
public abstract class BaseUiTest {
    protected WebDriver driver;

    @BeforeClass(alwaysRun = true)
    public void startBrowser() {
        PspSimulator.resetAll();
        ChromeOptions options = new ChromeOptions();
        if (TestConfig.HEADLESS) options.addArguments("--headless=new");
        options.addArguments("--window-size=1366,850", "--no-sandbox", "--disable-dev-shm-usage");
        driver = new ChromeDriver(options);
        ExtentManager.setDriver(driver);
    }

    /** Captioned screenshot of the current page in the report. */
    protected void step(String caption) {
        ExtentManager.screenshot(caption);
    }

    @AfterMethod(alwaysRun = true)
    public void resetSimulators() {
        PspSimulator.resetAll();
    }

    @AfterClass(alwaysRun = true)
    public void stopBrowser() {
        ExtentManager.setDriver(null);
        if (driver != null) driver.quit();
    }
}
