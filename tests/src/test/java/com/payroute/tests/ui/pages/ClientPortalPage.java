package com.payroute.tests.ui.pages;

import com.payroute.tests.config.TestConfig;
import java.time.Duration;
import org.openqa.selenium.By;
import org.openqa.selenium.NoSuchElementException;
import org.openqa.selenium.StaleElementReferenceException;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.ExpectedConditions;
import org.openqa.selenium.support.ui.Select;
import org.openqa.selenium.support.ui.WebDriverWait;

/** A brand's client portal (cashier) at CLIENT_PORTAL_URL/<brand-slug>/: sign up / sign in, deposit, withdraw. */
public class ClientPortalPage extends BasePage {

    public ClientPortalPage(WebDriver driver) {
        super(driver);
    }

    /** Fresh start (signed out) on a brand's cashier. */
    public ClientPortalPage open(String brandSlug) {
        driver.get(TestConfig.CLIENT_PORTAL_URL + "/" + brandSlug + "/");
        clearBrowserStorage();
        driver.navigate().refresh();
        visible(testId("auth-form"));
        return this;
    }

    public ClientPortalPage signUp(String name, String email, String password) {
        clickable(testId("tab-signup")).click();
        type(testId("signup-name"), name);
        type(testId("auth-email"), email);
        type(testId("auth-password"), password);
        clickable(testId("auth-submit")).click();
        waitForCashier();
        return this;
    }

    public ClientPortalPage signIn(String email, String password) {
        type(testId("auth-email"), email);
        type(testId("auth-password"), password);
        clickable(testId("auth-submit")).click();
        waitForCashier();
        return this;
    }

    private void waitForCashier() {
        visible(testId("customer-name"));
        waitForMethods();
    }

    public String brandName() {
        return visible(testId("brand-name")).getText().trim();
    }

    public String kycStatus() {
        return status(visible(testId("kyc-status")));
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

    public boolean isWithdrawLockedByKyc() {
        return !all(testId("kyc-note")).isEmpty() && !driver.findElement(testId("submit-payment")).isEnabled();
    }

    /** The cashier polls the customer's profile; waits until withdrawals unlock after the CRM verifies KYC. */
    public ClientPortalPage waitForWithdrawUnlocked() {
        new WebDriverWait(driver, Duration.ofSeconds(15))
                .ignoring(StaleElementReferenceException.class)
                .until(d -> d.findElements(testId("kyc-note")).isEmpty() && d.findElement(testId("submit-payment")).isEnabled());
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
        wait.ignoring(StaleElementReferenceException.class).until(d -> !d.findElement(card).getAttribute("class").contains("disabled"));
        clickable(card).click();
        wait.ignoring(StaleElementReferenceException.class).until(d -> d.findElement(card).getAttribute("class").contains("selected"));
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
                .ignoring(StaleElementReferenceException.class)
                .until(d -> expected.equals(status(d.findElement(testId("result-status")))));
        return this;
    }

    public ClientPortalPage waitForHistoryStatus(String paymentId, String expected) {
        By row = By.cssSelector("[data-testid='history-row'][data-payment-id='" + paymentId + "']");
        new WebDriverWait(driver, Duration.ofSeconds(TestConfig.WEBHOOK_WAIT_SECONDS))
                .ignoring(StaleElementReferenceException.class)
                .ignoring(NoSuchElementException.class)
                .until(d -> expected.equals(status(d.findElement(row).findElement(testId("status-badge")))));
        return this;
    }

    private void waitForMethods() {
        wait.ignoring(StaleElementReferenceException.class).until(d -> !d.findElements(testId("method-auto")).isEmpty());
    }
}
