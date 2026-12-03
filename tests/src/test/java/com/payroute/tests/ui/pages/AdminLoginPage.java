package com.payroute.tests.ui.pages;

import com.payroute.tests.config.TestConfig;
import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;

/** Sign-in screen shared by the Orchestration Console and the Back Office. */
public class AdminLoginPage extends BasePage {

    public AdminLoginPage(WebDriver driver) {
        super(driver);
    }

    /** Opens the portal fresh (no session) and signs in with the demo admin token. */
    public void signIn(String portalUrl, String operator) {
        driver.get(portalUrl);
        clearBrowserStorage();
        driver.navigate().refresh();
        type(By.id("login-operator"), operator);
        type(By.id("login-token"), TestConfig.ADMIN_TOKEN);
        clickable(By.id("login-submit")).click();
        visible(By.id("view"));
    }
}
