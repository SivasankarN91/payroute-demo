package com.payroute.tests.ui;

import static com.payroute.tests.support.PayRouteApi.asBrand;
import static com.payroute.tests.support.PayRouteApi.awaitStatus;
import static com.payroute.tests.support.PayRouteApi.createSuccessfulDeposit;
import static com.payroute.tests.support.PayRouteApi.createWithdrawal;

import com.payroute.tests.config.TestConfig;
import com.payroute.tests.ui.pages.AdminLoginPage;
import com.payroute.tests.ui.pages.ClientPortalPage;
import com.payroute.tests.ui.pages.ConsoleBrandPage;
import com.payroute.tests.ui.pages.CrmPage;
import java.util.List;
import java.util.UUID;
import org.testng.Assert;
import org.testng.annotations.Test;

/**
 * End-to-end UI journeys across the platform (Page Object Model):
 * Console (platform) -> brand CRM (brand staff) -> client portal (brand customers).
 * Data that is only a precondition is created through the API; the browser does what a user would.
 */
public class PortalsUiTest extends BaseUiTest {

    private static String uniq() {
        return UUID.randomUUID().toString().substring(0, 6);
    }

    @Test(description = "Console onboards a brand: one-time CRM admin login + API key; the new CRM signs in and starts empty")
    public void onboardBrandAndSignInToItsCrm() {
        new AdminLoginPage(driver).signIn(TestConfig.CONSOLE_URL, "ui.tester");
        String name = "UI Brand " + uniq();
        ConsoleBrandPage console = new ConsoleBrandPage(driver).openNew()
                .name(name)
                .crmAdmin("Uma Admin", "uma." + uniq() + "@ui-brand.test")
                .assignPspAccount(TestConfig.ALPHAPAY_ACCOUNT);
        step("Console: new brand form with its first CRM admin and AlphaPay assigned");
        ConsoleBrandPage.Onboarded out = console.onboard();
        step("Console: brand onboarded. One-time CRM login and API key shown once");
        Assert.assertTrue(out.apiKey().startsWith("pk_test_"), "API key shown once");

        driver.navigate().refresh();
        Assert.assertFalse(console.isOnboardingPanelShown(), "one-time secrets are never shown again");
        Assert.assertEquals(console.keyPrefix(), out.apiKey().substring(0, 12));
        Assert.assertEquals(asBrand(out.apiKey()).get("/brand").then().statusCode(200).extract().<String>path("id"), out.brandId());

        CrmPage crm = new CrmPage(driver).signIn(out.crmUrl(), out.crmAdminEmail(), out.crmAdminPassword());
        step("New brand's own CRM: admin signed in with the one-time password");
        Assert.assertEquals(crm.brandName(), name);
        Assert.assertTrue(crm.signedInAs().contains("ADMIN"));
    }

    @Test(description = "Customer signs up on Acme's cashier, deposits with a chosen PSP; withdrawals stay locked until KYC")
    public void signupDepositAndKycLock() {
        ClientPortalPage cashier = new ClientPortalPage(driver).open(TestConfig.ACME_SLUG)
                .signUp("UI Customer", "ui." + uniq() + "@example.test", "Secret-123");
        step("Acme cashier: new customer signed up (KYC pending), Acme's payment methods listed");
        Assert.assertEquals(cashier.brandName(), "Acme Trading");
        Assert.assertEquals(cashier.kycStatus(), "PENDING");
        for (String acc : List.of(TestConfig.ALPHAPAY_ACCOUNT, TestConfig.BETAPAY_ACCOUNT, TestConfig.CRYPTOPAY_ACCOUNT)) {
            Assert.assertTrue(cashier.isMethodListed(acc), acc + " should be offered by Acme");
        }

        cashier.deposit().currency("USD").amount("25").paymentMethod(TestConfig.BETAPAY_ACCOUNT).submit();
        String id = cashier.resultPaymentId();
        cashier.waitForResultStatus("SUCCESS").waitForHistoryStatus(id, "SUCCESS");
        step("Deposit via the chosen PSP (BetaPay) settled by its signed webhook: SUCCESS");
        Assert.assertEquals(awaitStatus(id, "SUCCESS").getString("pspAccountId"), TestConfig.BETAPAY_ACCOUNT);

        cashier.withdraw();
        step("Withdraw tab locked: KYC still pending");
        Assert.assertTrue(cashier.isWithdrawLockedByKyc(), "withdrawal must be locked while KYC is PENDING");
    }

    @Test(description = "Full journey: CRM verifies KYC -> customer withdraws -> CRM approves -> customer sees SUCCESS")
    public void kycApprovalJourney() {
        String email = "journey." + uniq() + "@example.test";
        ClientPortalPage cashier = new ClientPortalPage(driver).open(TestConfig.ACME_SLUG).signUp("Journey Person", email, "Secret-123");
        String customerId = com.payroute.tests.support.PayRouteApi.crm().queryParam("q", email).get("/crm/customers")
                .then().extract().path("data[0].id");

        // Brand staff verify the customer in Acme's CRM (a separate browser session would be another user;
        // here the same browser switches apps, which is enough to exercise both UIs).
        CrmPage crm = new CrmPage(driver).signIn(TestConfig.ACME_SLUG, TestConfig.ACME_CRM_AGENT).openCustomer(customerId).setKyc("VERIFIED");
        step("Acme CRM (agent): customer's KYC set to VERIFIED");
        Assert.assertEquals(crm.customerKyc(), "VERIFIED");

        cashier = new ClientPortalPage(driver).open(TestConfig.ACME_SLUG).signIn(email, "Secret-123");
        cashier.withdraw().waitForWithdrawUnlocked().currency("USD").amount("30").paymentMethod("auto").submit();
        String id = cashier.resultPaymentId();
        step("Cashier: withdrawal requested, waiting for the brand's approval");
        Assert.assertEquals(cashier.resultStatus(), "AWAITING_APPROVAL");

        crm = new CrmPage(driver).signIn(TestConfig.ACME_SLUG, TestConfig.ACME_CRM_AGENT).openApprovals();
        step("Acme CRM: withdrawal in the approvals queue");
        crm.approveFromQueue(id);
        crm.openTransaction(id).waitForTransactionStatus("SUCCESS");
        step("Acme CRM: approved, routed to a PSP and settled. Routing attempts and state history");
        Assert.assertTrue(crm.approval().startsWith(TestConfig.ACME_CRM_AGENT), "approver recorded: " + crm.approval());
        Assert.assertEquals(crm.stateHistory(), List.of("AWAITING_APPROVAL", "APPROVED", "PENDING", "SUCCESS"));

        new ClientPortalPage(driver).open(TestConfig.ACME_SLUG).signIn(email, "Secret-123").waitForHistoryStatus(id, "SUCCESS");
        step("Cashier: the customer sees the withdrawal as SUCCESS");
    }

    @Test(description = "CRM rejects a withdrawal with a reason")
    public void crmRejectsWithdrawal() {
        String id = createWithdrawal(55, "USD");
        CrmPage crm = new CrmPage(driver).signIn(TestConfig.ACME_SLUG, TestConfig.ACME_CRM_ADMIN).openTransaction(id).reject("Source of funds not confirmed");
        step("Acme CRM: withdrawal rejected with a reason");
        Assert.assertEquals(crm.transactionStatus(), "REJECTED");
        Assert.assertTrue(crm.approval().contains("Source of funds not confirmed"));
    }

    @Test(description = "CRM partial refund: refunded amount updates and the history shows PARTIALLY_REFUNDED")
    public void crmPartialRefund() {
        String id = createSuccessfulDeposit(80, "USD").getString("id");
        CrmPage crm = new CrmPage(driver).signIn(TestConfig.ACME_SLUG, TestConfig.ACME_CRM_ADMIN).openTransaction(id).refund("30").waitForRefunded("30.00 USD");
        step("Acme CRM: partial refund of 30 USD recorded");
        Assert.assertEquals(crm.transactionStatus(), "SUCCESS");
        List<String> history = crm.stateHistory();
        Assert.assertEquals(history.get(history.size() - 1), "PARTIALLY_REFUNDED");
    }

    @Test(description = "A brand's CRM only shows its own brand: Nova's CRM can't open an Acme transaction")
    public void crmIsBrandScoped() {
        String acmePayment = createWithdrawal(21, "USD");
        CrmPage nova = new CrmPage(driver).signIn(TestConfig.NOVA_SLUG, TestConfig.NOVA_CRM_ADMIN);
        Assert.assertEquals(nova.brandName(), "Nova Games");
        driver.get(driver.getCurrentUrl().replaceAll("#.*$", "") + "#/transactions/" + acmePayment);
        Assert.assertTrue(new org.openqa.selenium.support.ui.WebDriverWait(driver, java.time.Duration.ofSeconds(10))
                .until(d -> d.findElement(org.openqa.selenium.By.cssSelector("[data-testid='error']")).getText().contains("PAYMENT_NOT_FOUND")));
        step("Nova Games CRM: an Acme transaction is not found (brand isolation)");
    }
}
