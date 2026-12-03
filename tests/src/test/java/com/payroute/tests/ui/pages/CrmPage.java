package com.payroute.tests.ui.pages;

import com.payroute.tests.config.TestConfig;
import java.time.Duration;
import java.util.List;
import org.openqa.selenium.By;
import org.openqa.selenium.StaleElementReferenceException;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.ExpectedConditions;
import org.openqa.selenium.support.ui.Select;
import org.openqa.selenium.support.ui.WebDriverWait;

/** A brand's CRM (back office) at CRM_URL/<brand-slug>/: sign-in, customers/KYC, approvals, transaction detail. */
public class CrmPage extends BasePage {

    public CrmPage(WebDriver driver) {
        super(driver);
    }

    /** Signs in to a brand's CRM from a clean state (works for a CRM URL shown by the console too). */
    public CrmPage signIn(String crmUrl, String email, String password) {
        driver.get(crmUrl);
        clearBrowserStorage();
        driver.navigate().refresh();
        type(By.id("login-email"), email);
        type(By.id("login-password"), password);
        clickable(By.id("login-submit")).click();
        visible(testId("crm-user"));
        return this;
    }

    public CrmPage signIn(String brandSlug, String email) {
        return signIn(TestConfig.CRM_URL + "/" + brandSlug + "/", email, TestConfig.DEMO_PASSWORD);
    }

    public String brandName() {
        return visible(testId("crm-brand-name")).getText().trim();
    }

    public String signedInAs() {
        return visible(testId("crm-user")).getText().trim();
    }

    private String base() {
        String url = driver.getCurrentUrl();
        int hash = url.indexOf('#');
        return hash < 0 ? url : url.substring(0, hash);
    }

    /* ---------------- customers */

    public CrmPage openCustomer(String customerId) {
        driver.get(base() + "#/customers/" + customerId);
        visible(testId("customer-name"));
        return this;
    }

    public CrmPage setKyc(String kycStatus) {
        new Select(visible(testId("kyc-select"))).selectByVisibleText(kycStatus);
        clickable(testId("kyc-save")).click();
        new WebDriverWait(driver, Duration.ofSeconds(10)).ignoring(StaleElementReferenceException.class)
                .until(d -> kycStatus.equals(status(d.findElement(testId("customer-kyc")))));
        return this;
    }

    public String customerKyc() {
        return status(visible(testId("customer-kyc")));
    }

    /* ---------------- approvals */

    private static By approvalRow(String paymentId) {
        return By.cssSelector("[data-testid='approval-row'][data-payment-id='" + paymentId + "']");
    }

    public CrmPage openApprovals() {
        driver.get(base() + "#/approvals");
        visible(testId("approvals-table"));
        return this;
    }

    public CrmPage approveFromQueue(String paymentId) {
        new WebDriverWait(driver, Duration.ofSeconds(10)).ignoring(StaleElementReferenceException.class)
                .until(ExpectedConditions.presenceOfElementLocated(approvalRow(paymentId)));
        clickable(By.cssSelector("[data-testid='approval-row'][data-payment-id='" + paymentId + "'] [data-testid='approve']")).click();
        wait.until(ExpectedConditions.invisibilityOfElementLocated(approvalRow(paymentId)));
        return this;
    }

    /* ---------------- transaction detail */

    public CrmPage openTransaction(String paymentId) {
        driver.get(base() + "#/transactions/" + paymentId);
        wait.until(ExpectedConditions.textToBe(testId("detail-id"), paymentId));
        return this;
    }

    public String transactionStatus() {
        return status(visible(testId("detail-status")));
    }

    public CrmPage waitForTransactionStatus(String expected) {
        new WebDriverWait(driver, Duration.ofSeconds(TestConfig.WEBHOOK_WAIT_SECONDS))
                .ignoring(StaleElementReferenceException.class)
                .until(d -> expected.equals(status(d.findElement(testId("detail-status")))));
        return this;
    }

    public CrmPage reject(String reason) {
        clickable(testId("detail-reject")).click();
        WebElement box = visible(testId("reject-reason"));
        box.sendKeys(reason);
        clickable(testId("modal-ok")).click();
        return waitForTransactionStatus("REJECTED");
    }

    public CrmPage refund(String amount) {
        WebElement input = visible(testId("refund-amount"));
        input.clear();
        input.sendKeys(amount);
        clickable(testId("refund-submit")).click();
        clickable(testId("modal-ok")).click();
        wait.until(ExpectedConditions.invisibilityOfElementLocated(testId("modal")));
        return this;
    }

    public CrmPage waitForRefunded(String text) {
        wait.ignoring(StaleElementReferenceException.class)
                .until(d -> d.findElement(testId("detail-refunded")).getText().trim().equals(text));
        return this;
    }

    public String approval() {
        return visible(testId("detail-approval")).getText().trim();
    }

    public List<String> stateHistory() {
        return all(testId("event-to")).stream().map(BasePage::status).toList();
    }
}
