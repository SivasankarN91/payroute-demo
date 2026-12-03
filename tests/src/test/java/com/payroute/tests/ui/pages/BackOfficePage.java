package com.payroute.tests.ui.pages;

import com.payroute.tests.config.TestConfig;
import java.time.Duration;
import java.util.List;
import org.openqa.selenium.By;
import org.openqa.selenium.StaleElementReferenceException;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.ExpectedConditions;
import org.openqa.selenium.support.ui.WebDriverWait;

/** Back Office: approvals queue and transaction detail (approve / reject / refund). */
public class BackOfficePage extends BasePage {

    public BackOfficePage(WebDriver driver) {
        super(driver);
    }

    private static By approvalRow(String paymentId) {
        return By.cssSelector("[data-testid='approval-row'][data-payment-id='" + paymentId + "']");
    }

    public BackOfficePage openApprovals() {
        driver.get(TestConfig.BACKOFFICE_URL + "/#/approvals");
        visible(testId("approvals-table"));
        return this;
    }

    public boolean isAwaitingApproval(String paymentId) {
        new WebDriverWait(driver, Duration.ofSeconds(8)).ignoring(StaleElementReferenceException.class)
                .until(ExpectedConditions.presenceOfElementLocated(approvalRow(paymentId)));
        return true;
    }

    public BackOfficePage approveFromQueue(String paymentId) {
        isAwaitingApproval(paymentId);
        clickable(By.cssSelector("[data-testid='approval-row'][data-payment-id='" + paymentId + "'] [data-testid='approve']")).click();
        wait.until(ExpectedConditions.invisibilityOfElementLocated(approvalRow(paymentId)));
        return this;
    }

    public TransactionDetail openTransaction(String paymentId) {
        driver.get(TestConfig.BACKOFFICE_URL + "/#/transactions/" + paymentId);
        wait.until(ExpectedConditions.textToBe(testId("detail-id"), paymentId));
        return new TransactionDetail();
    }

    /** Transaction detail page (nested page object: shares the driver and waits). */
    public class TransactionDetail {

        public String status() {
            return BasePage.status(visible(testId("detail-status")));
        }

        public TransactionDetail waitForStatus(String expected) {
            new WebDriverWait(driver, Duration.ofSeconds(TestConfig.WEBHOOK_WAIT_SECONDS))
                    .ignoring(StaleElementReferenceException.class)
                    .until(d -> expected.equals(BasePage.status(d.findElement(testId("detail-status")))));
            return this;
        }

        public TransactionDetail reject(String reason) {
            clickable(testId("detail-reject")).click();
            WebElement box = visible(testId("reject-reason"));
            box.sendKeys(reason);
            clickable(testId("modal-ok")).click();
            return waitForStatus("REJECTED");
        }

        public TransactionDetail refund(String amount) {
            WebElement input = visible(testId("refund-amount"));
            input.clear();
            input.sendKeys(amount);
            clickable(testId("refund-submit")).click();
            clickable(testId("modal-ok")).click();
            wait.until(ExpectedConditions.invisibilityOfElementLocated(testId("modal")));
            return this;
        }

        public String refundedAmount() {
            return visible(testId("detail-refunded")).getText().trim();
        }

        public String approval() {
            return visible(testId("detail-approval")).getText().trim();
        }

        public List<String> stateHistory() {
            return all(testId("event-to")).stream().map(BasePage::status).toList();
        }

        public TransactionDetail waitForRefunded(String text) {
            wait.ignoring(StaleElementReferenceException.class)
                    .until(d -> d.findElement(testId("detail-refunded")).getText().trim().equals(text));
            return this;
        }
    }
}
