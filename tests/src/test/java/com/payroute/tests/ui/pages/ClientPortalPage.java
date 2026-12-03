package com.payroute.tests.ui.pages;

import com.payroute.tests.config.TestConfig;
import java.time.Duration;
import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.ExpectedConditions;
import org.openqa.selenium.support.ui.Select;
import org.openqa.selenium.support.ui.WebDriverWait;

/** Client Portal (a brand's cashier): pick a PSP and deposit / withdraw. */
public class ClientPortalPage extends BasePage {

    public ClientPortalPage(WebDriver driver) {
        super(driver);
    }

    /** Fresh start, connected as the seeded "Acme Trading" brand. */
    public ClientPortalPage openAsAcme() {
        driver.get(TestConfig.CLIENT_PORTAL_URL);
        clearBrowserStorage();
        driver.navigate().refresh();
        clickable(testId("use-brand-acme-trading")).click();
        visible(testId("brand-name"));
        waitForMethods();
        return this;
    }

    public String brandName() {
        return visible(testId("brand-name")).getText().trim();
    }

    public ClientPortalPage customer(String customerId) {
        WebElement input = visible(testId("customer-id"));
        input.clear();
        input.sendKeys(customerId);
        input.sendKeys(org.openqa.selenium.Keys.TAB); // 'change' event
        return this;
    }

    public ClientPortalPage deposit() {
        clickable(testId("tab-deposit")).click();
        waitForMethods();
        return this;
    }

    public ClientPortalPage withdraw() {
        clickable(testId("tab-withdrawal")).click();
        waitForMethods();
        return this;
    }

    public ClientPortalPage amount(String amount) {
        WebElement input = visible(testId("amount"));
        input.clear();
        input.sendKeys(amount);
        waitForMethods();
        return this;
    }

    public ClientPortalPage currency(String ccy) {
        new Select(visible(testId("currency"))).selectByVisibleText(ccy);
        waitForMethods();
        return this;
    }

    /** "auto" or a PSP account id such as psa_betapay_main. */
    public ClientPortalPage paymentMethod(String methodId) {
        By card = testId("method-" + methodId);
        wait.until(d -> !d.findElement(card).getAttribute("class").contains("disabled"));
        clickable(card).click();
        wait.until(d -> d.findElement(card).getAttribute("class").contains("selected"));
        return this;
    }

    public boolean isMethodListed(String methodId) {
        return !all(testId("method-" + methodId)).isEmpty();
    }

    public ClientPortalPage submit() {
        WebElement result = visible(testId("result"));
        clickable(testId("submit-payment")).click();
        wait.until(ExpectedConditions.presenceOfNestedElementLocatedBy(result, testId("result-id")));
        return this;
    }

    public String resultPaymentId() {
        return visible(testId("result-id")).getText().trim();
    }

    public String resultStatus() {
        return status(visible(testId("result-status")));
    }

    public ClientPortalPage waitForResultStatus(String expected) {
        new WebDriverWait(driver, Duration.ofSeconds(TestConfig.WEBHOOK_WAIT_SECONDS))
                .until(d -> expected.equals(status(d.findElement(testId("result-status")))));
        return this;
    }

    /** Status shown in "My transactions" for a payment (the list refreshes itself every few seconds). */
    public String historyStatus(String paymentId) {
        By row = By.cssSelector("[data-testid='history-row'][data-payment-id='" + paymentId + "']");
        return status(visible(row).findElement(testId("status-badge")));
    }

    public ClientPortalPage waitForHistoryStatus(String paymentId, String expected) {
        By row = By.cssSelector("[data-testid='history-row'][data-payment-id='" + paymentId + "']");
        new WebDriverWait(driver, Duration.ofSeconds(TestConfig.WEBHOOK_WAIT_SECONDS))
                .ignoring(org.openqa.selenium.StaleElementReferenceException.class)
                .ignoring(org.openqa.selenium.NoSuchElementException.class)
                .until(d -> expected.equals(status(d.findElement(row).findElement(testId("status-badge")))));
        return this;
    }

    private void waitForMethods() {
        wait.ignoring(org.openqa.selenium.StaleElementReferenceException.class)
                .until(d -> !d.findElements(testId("method-auto")).isEmpty());
    }
}
