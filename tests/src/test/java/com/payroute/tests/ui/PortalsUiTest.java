package com.payroute.tests.ui;

import static com.payroute.tests.support.PayRouteApi.asBrand;
import static com.payroute.tests.support.PayRouteApi.awaitStatus;
import static com.payroute.tests.support.PayRouteApi.createSuccessfulDeposit;
import static com.payroute.tests.support.PayRouteApi.createWithdrawal;

import com.payroute.tests.config.TestConfig;
import com.payroute.tests.ui.pages.AdminLoginPage;
import com.payroute.tests.ui.pages.BackOfficePage;
import com.payroute.tests.ui.pages.ClientPortalPage;
import com.payroute.tests.ui.pages.ConsoleBrandPage;
import java.util.List;
import java.util.UUID;
import org.testng.Assert;
import org.testng.annotations.Test;

/**
 * End-to-end UI checks across the three portals (Page Object Model).
 * Data that is only a precondition is created through the API; the browser does what a user would.
 */
public class PortalsUiTest extends BaseUiTest {

    private static String uniq() {
        return UUID.randomUUID().toString().substring(0, 6);
    }

    @Test(description = "Console: create a brand with an allowed origin and a PSP; the API key is shown once and works")
    public void consoleCreatesBrandAndShowsKeyOnce() {
        new AdminLoginPage(driver).signIn(TestConfig.CONSOLE_URL, "ui.tester");
        ConsoleBrandPage page = new ConsoleBrandPage(driver).openNew()
                .name("UI Brand " + uniq())
                .allowedOrigins("https://www.ui-brand.example")
                .callbackUrl("https://api.ui-brand.example/callbacks")
                .assignPspAccount(TestConfig.ALPHAPAY_ACCOUNT);
        String apiKey = page.createAndReadApiKey();
        Assert.assertTrue(apiKey.startsWith("pk_test_"), "API key shown after creation");
        String brandId = page.currentBrandId();

        driver.navigate().refresh();
        Assert.assertFalse(page.isApiKeyPanelShown(), "the full key is never shown again");
        Assert.assertEquals(page.keyPrefix(), apiKey.substring(0, 12));

        // The key the UI showed is a working credential for that brand.
        Assert.assertEquals(asBrand(apiKey).get("/brand").then().statusCode(200).extract().<String>path("id"), brandId);
    }

    @Test(description = "Client portal: customer picks BetaPay explicitly, deposits, sees SUCCESS and the transaction in history")
    public void clientPortalDepositWithChosenPsp() {
        String customer = "ui-cust-" + uniq();
        ClientPortalPage cashier = new ClientPortalPage(driver).openAsAcme().customer(customer)
                .deposit().currency("USD").amount("25").paymentMethod(TestConfig.BETAPAY_ACCOUNT).submit();
        String id = cashier.resultPaymentId();
        cashier.waitForResultStatus("SUCCESS").waitForHistoryStatus(id, "SUCCESS");

        Assert.assertEquals(awaitStatus(id, "SUCCESS").getString("pspAccountId"), TestConfig.BETAPAY_ACCOUNT);
        Assert.assertEquals(awaitStatus(id, "SUCCESS").getString("routingMode"), "SELECTED");
    }

    @Test(description = "Client portal only offers the brand's PSPs (Acme has all three)")
    public void clientPortalListsBrandPsps() {
        ClientPortalPage cashier = new ClientPortalPage(driver).openAsAcme().deposit().currency("USD");
        Assert.assertEquals(cashier.brandName(), "Acme Trading");
        for (String acc : List.of(TestConfig.ALPHAPAY_ACCOUNT, TestConfig.BETAPAY_ACCOUNT, TestConfig.CRYPTOPAY_ACCOUNT)) {
            Assert.assertTrue(cashier.isMethodListed(acc), acc + " should be offered");
        }
    }

    @Test(description = "Withdrawal journey: requested in the client portal, approved in the back office, then SUCCESS for the customer")
    public void withdrawalApprovedInBackOffice() {
        String customer = "ui-cust-" + uniq();
        ClientPortalPage cashier = new ClientPortalPage(driver).openAsAcme().customer(customer)
                .withdraw().currency("USD").amount("30").paymentMethod("auto").submit();
        String id = cashier.resultPaymentId();
        Assert.assertEquals(cashier.resultStatus(), "AWAITING_APPROVAL");

        new AdminLoginPage(driver).signIn(TestConfig.BACKOFFICE_URL, "ui.approver");
        new BackOfficePage(driver).openApprovals().approveFromQueue(id);
        BackOfficePage.TransactionDetail detail = new BackOfficePage(driver).openTransaction(id).waitForStatus("SUCCESS");
        Assert.assertTrue(detail.approval().startsWith("ui.approver"), "approver recorded: " + detail.approval());
        Assert.assertEquals(detail.stateHistory(), List.of("AWAITING_APPROVAL", "APPROVED", "PENDING", "SUCCESS"));

        new ClientPortalPage(driver).openAsAcme().customer(customer).waitForHistoryStatus(id, "SUCCESS");
    }

    @Test(description = "Back office rejects a withdrawal with a reason")
    public void backOfficeRejectsWithdrawal() {
        String id = createWithdrawal(55, "USD");
        new AdminLoginPage(driver).signIn(TestConfig.BACKOFFICE_URL, "ui.approver");
        BackOfficePage.TransactionDetail detail = new BackOfficePage(driver).openTransaction(id).reject("Customer failed KYC");
        Assert.assertEquals(detail.status(), "REJECTED");
        Assert.assertTrue(detail.approval().contains("Customer failed KYC"));
    }

    @Test(description = "Back office partial refund: refunded amount updates and the history shows PARTIALLY_REFUNDED")
    public void backOfficePartialRefund() {
        String id = createSuccessfulDeposit(80, "USD").getString("id");
        new AdminLoginPage(driver).signIn(TestConfig.BACKOFFICE_URL, "ui.refunds");
        BackOfficePage.TransactionDetail detail = new BackOfficePage(driver).openTransaction(id).refund("30").waitForRefunded("30.00 USD");
        Assert.assertEquals(detail.status(), "SUCCESS");
        List<String> history = detail.stateHistory();
        Assert.assertEquals(history.get(history.size() - 1), "PARTIALLY_REFUNDED");
    }
}
