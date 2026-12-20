// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const track = vi.fn();
vi.mock("@/lib/analytics", () => ({ track: (...a: unknown[]) => track(...a) }));

import LaunchPage from "../LaunchPage";
import { WORKBENCH_AGENTS } from "../LaunchWorkbench";
import { CALENDLY_URL } from "@/components/site/cta";
import { LAUNCH_CODE, captureLaunchCode, clearLaunchCode, getLaunchCode } from "@/lib/launchCode";
import { PLAN_ORDER, PLANS } from "@/lib/practice/billing/plans";

beforeAll(() => {
  (globalThis as Record<string, unknown>).IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };
});
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  track.mockClear();
});
afterEach(cleanup);

const text = (c: HTMLElement) => c.textContent ?? "";

describe("launch page: positioning and copy", () => {
  it("leads with the new promise and the two ways in", () => {
    const { container } = render(<LaunchPage />);
    expect(container.querySelector("h1")?.textContent).toBe("Your month-end close, run by agents. Signed by you.");
    const t = text(container);
    expect(t).toContain("Start your free 30 days");
    expect(t).toContain("Book a 15-minute walkthrough");
    expect(t).toContain("No migration. Nothing changes in your Tally. Your clients don’t install anything.");
  });

  it("shows the sections in the agreed order", () => {
    const t = text(render(<LaunchPage />).container);
    const order = [
      "Launch offer: the first 100 CA firms get 30 days free",
      "Your month-end close, run by agents",
      "Works with the tools your firm and your clients already use.",
      "Four agents run the month",
      "Ten WhatsApp messages to get one bank statement.",
      "Seven agents. One close. You make every decision.",
      "Your name is on the report. So you stay in control.",
      "A month at a CA firm",
      "Priced per active client",
      "Before FynHelp, I ran Dark Capital",
      "Straight answers.",
      "Close this month faster.",
    ].map((s) => t.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("uses the Tally and Zoho line, the role lines, the four pains and the control list", () => {
    const t = text(render(<LaunchPage />).container);
    expect(t).toContain("Connects to Tally and Zoho Books");
    for (const l of ["Follows up with clients, so your juniors don’t have to.", "Reads statements and bills, and flags anything it isn’t sure about.", "Matches bank to books, and hands you only the exceptions.", "Drafts the MIS. Every number links back to its source.", "Review, approve, sign."]) expect(t).toContain(l);
    for (const p of ["Three days matching in Excel.", "Rework because documents came late or wrong.", "Signing a report you didn’t build.", "Every figure opens to its source."]) expect(t).toContain(p);
    expect(t).toContain("Export all your firm’s data whenever you want.");
    expect(t).toContain("Illustrative");
  });

  it("takes plans, prices and included clients from the pricing source, and says GST is extra", () => {
    const t = text(render(<LaunchPage />).container);
    for (const k of PLAN_ORDER) {
      const p = PLANS[k];
      expect(t).toContain(p.name);
      expect(t).toContain(`₹${p.monthly.toLocaleString("en-IN")}`);
      expect(t).toContain(`${p.clientsIncluded} active clients included`);
    }
    expect(t).toContain(`Prices exclude 18% GST. First 100 firms: 30 days free with code ${LAUNCH_CODE}.`);
    expect(t).toContain("If FynHelp saves your team about 9 hours a month, the Firm plan pays for itself.");
  });

  it("answers the new questions, says GST reconciliation is live and checks only, and keeps the roadmap honest", () => {
    const t = text(render(<LaunchPage />).container);
    for (const q of ["Does FynHelp file returns?", "Does it change anything in Tally?", "Do my clients need to install an app?", "What GST work does it do?", "What’s coming next?"]) expect(t).toContain(q);
    expect(t).toContain("Matching is rule-based");
    expect(t).toContain("It checks only. Your firm files.");
    expect(t).not.toContain("GST reconciliation against GSTR-2B is next on our roadmap.");
    expect(t).toContain("loan interest and principal reconciliation, are next on our roadmap");
  });

  it("shows the agent team as product screens, and lets a visitor pick each agent", () => {
    const { container } = render(<LaunchPage />);
    const tabs = [...container.querySelectorAll('#agents [role="tab"]')];
    expect(tabs.map((t) => t.querySelector(".n")?.textContent)).toEqual(WORKBENCH_AGENTS);
    expect(WORKBENCH_AGENTS).toEqual(["Chaser", "Extract", "Recon", "GST", "Year-end", "Posting", "Narrate"]);
    const panel = () => container.querySelector("#wb-panel")?.textContent ?? "";
    expect(panel()).toContain("Kapoor & Sons");
    expect(panel()).toContain("You set when and how often it follows up.");
    const expectations: [string, string][] = [["Extract", "Held for review"], ["Recon", "409"], ["GST", "Credit at risk"], ["Year-end", "It never says Passed."], ["Posting", "Approve"], ["Narrate", "Net operating result"]];
    for (const [name, s] of expectations) {
      fireEvent.click(tabs.find((t) => t.querySelector(".n")?.textContent === name)!);
      expect(panel()).toContain(s);
    }
    expect(container.querySelector('#agents [role="tab"][aria-selected="true"]')?.textContent).toContain("Narrate");
    expect(text(container)).toContain("Agents prepare");
    expect(text(container)).toContain("The partner signs");
  });

  it("keeps a readable log of what the agents did, with no repeated lines", () => {
    const { container } = render(<LaunchPage />);
    const log = container.querySelector('[role="log"]');
    expect(log?.textContent).toContain("Sharma Traders");
    const lines = [...(log?.children ?? [])].map((c) => c.textContent);
    expect(new Set(lines).size).toBe(lines.length);
  });
});
