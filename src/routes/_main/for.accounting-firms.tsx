import { createFileRoute } from "@tanstack/react-router";
import AccountingFirmsPage from "@/pages/AccountingFirmsPage";
import { ACCOUNTING_FAQS } from "@/content/accountingFirmsFaqs";
import { breadcrumbLd, faqLd, seo, webPageLd } from "@/lib/seo";

const description =
  "Month-end close software for accounting firms: collect documents, read statements, match bank to books and draft the MIS. A partner signs off first.";

export const Route = createFileRoute("/_main/for/accounting-firms")({
  component: AccountingFirmsPage,
  head: () =>
    seo({
      title: "Month-end close for accounting firms",
      description,
      path: "/for/accounting-firms",
      jsonLd: [
        webPageLd({
          name: "FynHelp for accounting firms",
          description,
          path: "/for/accounting-firms",
        }),
        faqLd(ACCOUNTING_FAQS),
        breadcrumbLd([
          { name: "Use cases", path: "/use-cases" },
          { name: "Accounting firms", path: "/for/accounting-firms" },
        ]),
      ],
    }),
});
