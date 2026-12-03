package com.payroute.tests.ui;

import com.payroute.tests.config.TestConfig;
import com.payroute.tests.support.PspSimulator;
import org.openqa.selenium.OutputType;
import org.openqa.selenium.TakesScreenshot;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.chrome.ChromeDriver;
import org.openqa.selenium.chrome.ChromeOptions;
import org.testng.ITestResult;
import org.testng.annotations.AfterClass;
import org.testng.annotations.AfterMethod;
import org.testng.annotations.BeforeClass;

/** Starts one Chrome per test class (headless by default; -Dheadless=false to watch). Selenium Manager fetches the driver. */
public abstract class BaseUiTest {
    protected WebDriver driver;

    @BeforeClass(alwaysRun = true)
    public void startBrowser() {
        PspSimulator.resetAll();
        ChromeOptions options = new ChromeOptions();
        if (TestConfig.HEADLESS) options.addArguments("--headless=new");
        options.addArguments("--window-size=1400,900", "--no-sandbox", "--disable-dev-shm-usage");
        driver = new ChromeDriver(options);
    }

    @AfterMethod(alwaysRun = true)
    public void captureOnFailure(ITestResult result) {
        if (!result.isSuccess() && driver != null) {
            result.setAttribute("screenshotBase64", ((TakesScreenshot) driver).getScreenshotAs(OutputType.BASE64));
        }
        PspSimulator.resetAll();
    }

    @AfterClass(alwaysRun = true)
    public void stopBrowser() {
        if (driver != null) driver.quit();
    }
}
