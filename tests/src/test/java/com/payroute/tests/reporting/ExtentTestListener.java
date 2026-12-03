package com.payroute.tests.reporting;

import com.aventstack.extentreports.ExtentTest;
import com.aventstack.extentreports.MediaEntityBuilder;
import java.util.Arrays;
import java.util.stream.Collectors;
import org.testng.ISuite;
import org.testng.ISuiteListener;
import org.testng.ITestListener;
import org.testng.ITestResult;

/** TestNG listener that mirrors every test into the Extent report (with screenshots for UI failures). */
public class ExtentTestListener implements ITestListener, ISuiteListener {

    @Override
    public void onTestStart(ITestResult result) {
        String name = result.getTestClass().getRealClass().getSimpleName() + " › " + result.getMethod().getMethodName();
        if (result.getParameters().length > 0) {
            name += " " + Arrays.stream(result.getParameters()).map(String::valueOf).collect(Collectors.joining(", ", "[", "]"));
        }
        ExtentTest test = ExtentManager.reports().createTest(name, result.getMethod().getDescription());
        test.assignCategory(result.getTestContext().getName());
        for (String g : result.getMethod().getGroups()) test.assignCategory(g);
        ExtentManager.set(test);
    }

    @Override
    public void onTestSuccess(ITestResult result) {
        ExtentManager.current().pass("Passed");
        ExtentManager.clear();
    }

    @Override
    public void onTestFailure(ITestResult result) {
        ExtentTest test = ExtentManager.current();
        test.fail(result.getThrowable());
        Object screenshot = result.getAttribute("screenshotBase64");
        if (screenshot != null) {
            test.fail("Screenshot at failure",
                    MediaEntityBuilder.createScreenCaptureFromBase64String(screenshot.toString()).build());
        }
        ExtentManager.clear();
    }

    @Override
    public void onTestSkipped(ITestResult result) {
        if (ExtentManager.current() == null) onTestStart(result);
        ExtentManager.current().skip(result.getThrowable() == null ? "Skipped" : result.getThrowable().toString());
        ExtentManager.clear();
    }

    @Override
    public void onFinish(ISuite suite) {
        ExtentManager.reports().flush();
    }
}
