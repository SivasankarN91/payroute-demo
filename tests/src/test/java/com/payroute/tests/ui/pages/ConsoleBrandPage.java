package com.payroute.tests.ui.pages;

import com.payroute.tests.config.TestConfig;
import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.ExpectedConditions;

/** Orchestration Console: create / view a brand. */
public class ConsoleBrandPage extends BasePage {

    public ConsoleBrandPage(WebDriver driver) {
        super(driver);
    }

    public ConsoleBrandPage openNew() {
        driver.get(TestConfig.CONSOLE_URL + "/#/brands/new");
        visible(testId("brand-form"));
        return this;
    }

    public ConsoleBrandPage name(String name) {
        type(By.id("brand-name"), name);
        return this;
    }

    public ConsoleBrandPage allowedOrigins(String... origins) {
        type(By.id("brand-origins"), String.join("\n", origins));
        return this;
    }

    public ConsoleBrandPage callbackUrl(String url) {
        type(By.id("brand-callback"), url);
        return this;
    }

    public ConsoleBrandPage assignPspAccount(String accountId) {
        WebElement cb = visible(testId("brand-psp-" + accountId));
        if (!cb.isSelected()) cb.click();
        return this;
    }

    /** Submits the form and returns the API key that is shown once. */
    public String createAndReadApiKey() {
        clickable(testId("brand-save")).click();
        return visible(testId("api-key-value")).getText().trim();
    }

    public boolean isApiKeyPanelShown() {
        return !all(testId("api-key-panel")).isEmpty();
    }

    public String keyPrefix() {
        return visible(testId("brand-key-prefix")).getText().replace("…", "").trim();
    }

    public String currentBrandId() {
        wait.until(ExpectedConditions.urlMatches(".*#/brands/brd_[0-9a-f]+$"));
        String url = driver.getCurrentUrl();
        return url.substring(url.lastIndexOf('/') + 1);
    }
}
