package com.payroute.tests.reporting;

import com.aventstack.extentreports.ExtentReports;
import com.aventstack.extentreports.ExtentTest;
import com.aventstack.extentreports.reporter.ExtentSparkReporter;
import com.aventstack.extentreports.reporter.configuration.Theme;
import com.payroute.tests.config.TestConfig;
import org.openqa.selenium.OutputType;
import org.openqa.selenium.TakesScreenshot;
import org.openqa.selenium.WebDriver;

/**
 * Single Extent report per run: target/extent-report/index.html (one self-contained file;
 * screenshots are embedded). In GitHub Actions it is published to GitHub Pages, labelled with the
 * commit and a link back to the CI run.
 */
public final class ExtentManager {
    private ExtentManager() {}

    private static ExtentReports extent;
    private static final ThreadLocal<ExtentTest> CURRENT = new ThreadLocal<>();
    private static volatile WebDriver driver;

    public static synchronized ExtentReports reports() {
        if (extent == null) {
            ExtentSparkReporter spark = new ExtentSparkReporter("target/extent-report/index.html");
            spark.config().setDocumentTitle("PayRoute · automated test report");
            spark.config().setReportName("PayRoute: API (REST Assured) + UI (Selenium POM) regression");
            spark.config().setTheme(Theme.STANDARD);
            spark.config().setTimeStampFormat("dd MMM yyyy HH:mm:ss");
            extent = new ExtentReports();
            extent.attachReporter(spark);
            extent.setSystemInfo("Project", "PayRoute payment orchestration demo");
            extent.setSystemInfo("Stack under test", "Orchestrator + 3 mock PSPs + console / CRM / client portal");
            extent.setSystemInfo("Frameworks", "Java 17 · TestNG · REST Assured · Selenium (Page Object Model) · Awaitility");
            extent.setSystemInfo("Orchestrator URL", TestConfig.ORCHESTRATOR_URL);
            extent.setSystemInfo("Java", System.getProperty("java.version"));
            String sha = System.getenv("GITHUB_SHA");
            String repo = System.getenv("GITHUB_REPOSITORY");
            String run = System.getenv("GITHUB_RUN_ID");
            if (sha != null) extent.setSystemInfo("Commit", sha.substring(0, Math.min(7, sha.length())));
            if (repo != null && run != null) {
                extent.setSystemInfo("CI run", "https://github.com/" + repo + "/actions/runs/" + run);
                extent.setSystemInfo("Source code", "https://github.com/" + repo);
            } else {
                extent.setSystemInfo("Run", "local");
            }
        }
        return extent;
    }

    public static void set(ExtentTest test) {
        CURRENT.set(test);
    }

    public static ExtentTest current() {
        return CURRENT.get();
    }

    public static void clear() {
        CURRENT.remove();
    }

    /** The UI tests register their browser so steps and failures can be captured. */
    public static void setDriver(WebDriver d) {
        driver = d;
    }

    public static String screenshotBase64() {
        WebDriver d = driver;
        if (d == null) return null;
        try {
            return ((TakesScreenshot) d).getScreenshotAs(OutputType.BASE64);
        } catch (RuntimeException e) {
            return null;
        }
    }

    /**
     * Inline screenshot markup: Extent's own media entities show base64 images as a small
     * "base64 img" link, so the picture is embedded directly to make each UI journey read
     * top-to-bottom like a storyboard.
     */
    public static String inlineImage(String caption, String base64Png) {
        String safe = caption.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
        return "<div style='font-weight:600;margin:2px 0 6px'>" + safe + "</div>"
                + "<img alt='" + safe.replace("'", "&#39;") + "' src='data:image/png;base64," + base64Png
                + "' style='max-width:100%;width:760px;border:1px solid #d9dee7;border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,.08)'>";
    }

    /** Adds a captioned screenshot of the current browser page to the running test. */
    public static void screenshot(String caption) {
        ExtentTest test = current();
        String shot = screenshotBase64();
        if (test == null || shot == null) return;
        test.info(inlineImage(caption, shot));
    }
}
