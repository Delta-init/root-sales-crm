import { Router, type Response, type NextFunction } from "express";
import { authenticate, requireReportOrg } from "../middleware/auth.js";
import { financeAging, financeCommission, financeExpenses, financePayroll, financeVat, financePl, financePlLines, financeManagementProfit, financeManagementLines, financeFinancial, financeFinancialLines, financeReconciliation, financeReconciliationLines, financeControls, financeControlsLines, financeExecutive, financeOverview, financeRevenue } from "../services/reportOrgFinanceService.js";
import { officeReportOrg, officeReportOrgOrganizations } from "../services/officeScope.js";
import { lockFor } from "../lib/office.js";
import { sendSuccess, sendError } from "../utils/response.js";
import type { AuthenticatedRequest } from "../types/index.js";

/*
 * The Report Org — the org that lives inside Root (2026-11-26). Its Finance and revenue section first: finance's
 * organizations, one organization's headline figures, the Revenue report (invoiced or collected, grouped and
 * filtered) and the Expense report, each asked of finance and passed on as it answers.
 *
 * Root admins, and decided here: finance's side of this checks nothing but Root's secret, so this is the only
 * place that says who may read the company's revenue. Somebody viewing as another person has that person's role.
 *
 * And somebody kept to an office who was given it (2026-12-16) — for their office's finance organization alone.
 * Every report goes through `answer` below, which puts that organization in front of whatever was asked for and
 * refuses an answer finance gives for another; so a report added here later is cut the same way without being told.
 */
const router = Router();
router.use(authenticate, requireReportOrg);

const answer = (title: string, run: (q: Record<string, unknown>) => Promise<unknown>) =>
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      sendSuccess(res, title, await officeReportOrg(lockFor(req.admin), run, req.query as Record<string, unknown>));
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status) return sendError(res, (error as Error).message, status);
      next(error);
    }
  };

// The one answer that is not a report for an organization: the list of them — kept to an office, their own only.
router.get("/finance/organizations", async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, "Finance organizations", await officeReportOrgOrganizations(lockFor(req.admin)));
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    if (status) return sendError(res, (error as Error).message, status);
    next(error);
  }
});
router.get("/finance/overview", answer("Finance overview", financeOverview));
router.get("/finance/revenue", answer("Revenue report", financeRevenue));
router.get("/finance/expenses", answer("Expense report", financeExpenses));
router.get("/finance/aging", answer("What is still owed", financeAging));
router.get("/finance/commission", answer("Commission report", financeCommission));
router.get("/finance/payroll", answer("Payroll report", financePayroll));
router.get("/finance/vat", answer("VAT and income rows", financeVat));
router.get("/finance/pl", answer("Profit and loss", financePl));
router.get("/finance/pl-lines", answer("Profit and loss line", financePlLines));
router.get("/finance/management-profit", answer("Management profitability", financeManagementProfit));
router.get("/finance/management-profit-lines", answer("Management profitability records", financeManagementLines));
router.get("/finance/financial", answer("Cash flow and financial position", financeFinancial));
router.get("/finance/financial-lines", answer("Cash flow and financial position records", financeFinancialLines));
router.get("/finance/reconciliation", answer("Reconciliation", financeReconciliation));
router.get("/finance/reconciliation-lines", answer("Reconciliation records", financeReconciliationLines));
router.get("/finance/controls", answer("Financial controls", financeControls));
router.get("/finance/controls-lines", answer("Financial controls records", financeControlsLines));
router.get("/finance/executive", answer("Executive dashboard", financeExecutive));

export default router;
