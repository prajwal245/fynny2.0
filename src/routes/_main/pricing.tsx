import { createFileRoute } from "@tanstack/react-router";
import PricingPage from "@/pages/PricingPage";
import { PRICING_FAQS } from "@/content/faqs";
import { breadcrumbLd, faqLd, productLd, seo, softwareLd } from "@/lib/seo";

export const Route = createFileRoute("/_main/pricing")({
  component: PricingPage,
  head: () =>
    seo({
      title: "Pricing for CA firms: per client, unlimited users",
      description:
        "FynHelp pricing for CA firms: Essential ₹1,999, Firm ₹4,499, Scale ₹9,999 a month plus GST. Unlimited users. 14-day free trial, no card.",
      path: "/pricing",
      image: "/og/pricing.png",
      imageAlt: "FynHelp pricing for CA firms",
      jsonLd: [softwareLd(), productLd(), faqLd(PRICING_FAQS), breadcrumbLd([{ name: "Pricing", path: "/pricing" }])],
    }),
});
