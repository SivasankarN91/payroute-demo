package com.payroute.tests.ui.pages;

import com.payroute.tests.config.TestConfig;
import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.ExpectedConditions;

/** Orchestration Console: onboard a brand (creates its CRM, first CRM admin and API key). */
public class ConsoleBrandPage extends BasePage {

    /** One-time credentials shown after onboarding. */
    public record Onboarded(String brandId, String crmUrl, String crmAdminEmail, String crmAdminPassword, String apiKey, String portalUrl) {}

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

    public ConsoleBrandPage crmAdmin(String name, String email) {
        type(By.id("crm-admin-name"), name);
        type(By.id("crm-admin-email"), email);
        return this;
    }

    public ConsoleBrandPage assignPspAccount(String accountId) {
        WebElement cb = visible(testId("brand-psp-" + accountId));
        if (!cb.isSelected()) cb.click();
        return this;
    }

    public Onboarded onboard() {
        clickable(testId("brand-save")).click();
        visible(testId("onboarding-panel"));
        wait.until(ExpectedConditions.urlMatches(".*#/brands/brd_[0-9a-f]+$"));
        String url = driver.getCurrentUrl();
        return new Onboarded(
                url.substring(url.lastIndexOf('/') + 1),
                visible(testId("onboarding-crm-url")).getAttribute("href"),
                visible(testId("crm-admin-email")).getText().trim(),
                visible(testId("crm-admin-password")).getText().trim(),
                visible(testId("api-key-value")).getText().trim(),
                visible(testId("onboarding-portal-url")).getAttribute("href"));
    }

    public boolean isOnboardingPanelShown() {
        return !all(testId("onboarding-panel")).isEmpty();
    }

    public String keyPrefix() {
        return visible(testId("brand-key-prefix")).getText().replace("…", "").trim();
    }
}
