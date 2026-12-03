package com.payroute.tests.reporting;

import com.aventstack.extentreports.ExtentReports;
import com.aventstack.extentreports.ExtentTest;
import com.aventstack.extentreports.reporter.ExtentSparkReporter;
import com.aventstack.extentreports.reporter.configuration.Theme;
import com.payroute.tests.config.TestConfig;

/** Single Extent report per run: target/extent-report/index.html */
public final class ExtentManager {
    private ExtentManager() {}

    private static ExtentReports extent;
    private static final ThreadLocal<ExtentTest> CURRENT = new ThreadLocal<>();

    public static synchronized ExtentReports reports() {
        if (extent == null) {
            ExtentSparkReporter spark = new ExtentSparkReporter("target/extent-report/index.html");
            spark.config().setDocumentTitle("PayRoute Test Report");
            spark.config().setReportName("PayRoute payment orchestration regression");
            spark.config().setTheme(Theme.STANDARD);
            extent = new ExtentReports();
            extent.attachReporter(spark);
            extent.setSystemInfo("Orchestrator", TestConfig.ORCHESTRATOR_URL);
            extent.setSystemInfo("Java", System.getProperty("java.version"));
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
}
