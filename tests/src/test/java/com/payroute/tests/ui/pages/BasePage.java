package com.payroute.tests.ui.pages;

import java.time.Duration;
import java.util.List;
import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.ExpectedConditions;
import org.openqa.selenium.support.ui.WebDriverWait;

/** Shared waits and locator helpers. Locators use data-testid / ids so styling changes don't break tests. */
public abstract class BasePage {
    protected final WebDriver driver;
    protected final WebDriverWait wait;

    protected BasePage(WebDriver driver) {
        this.driver = driver;
        this.wait = new WebDriverWait(driver, Duration.ofSeconds(15));
    }

    protected static By testId(String id) {
        return By.cssSelector("[data-testid='" + id + "']");
    }

    protected WebElement visible(By by) {
        return wait.until(ExpectedConditions.visibilityOfElementLocated(by));
    }

    protected WebElement clickable(By by) {
        return wait.until(ExpectedConditions.elementToBeClickable(by));
    }

    protected void type(By by, String text) {
        WebElement el = visible(by);
        el.clear();
        el.sendKeys(text);
    }

    protected List<WebElement> all(By by) {
        return driver.findElements(by);
    }

    /** Badges render "AWAITING APPROVAL"; tests compare with the API value "AWAITING_APPROVAL". */
    protected static String status(WebElement badge) {
        return badge.getText().trim().replace(' ', '_');
    }

    protected void clearBrowserStorage() {
        ((org.openqa.selenium.JavascriptExecutor) driver).executeScript("localStorage.clear(); sessionStorage.clear();");
    }
}
