import { describe, expect, it } from "vitest";
import { adviseLedger, gstHint, historyEntry, tdsHint } from "@/lib/practice/ledgerAdvice";

const LEDGERS = ["Office Expenses", "Repairs and Maintenance", "Sundry Creditors", "Salary", "Freight Outward", "Bank Charges", "Icici Bank Loan-87016", "Icici Bank Loan-87017"];
const h = (ledger: string, cp: string, amount = 1000, direction: "in" | "out" = "out") => historyEntry({ direction, ledger, amount, counterparty: cp, description: cp });
const line = (cp: string, amount = 1200) => ({ counterparty: cp, description: cp, reference: null, direction: "out" as const, amount });

describe("ledger advice", () => {
  it("leads with what earlier payments to the payee did, and says so in words", () => {
    const history = [800, 1000, 1500, 2400].map((a) => h("Office Expenses", "Anand Stationers", a));
    const a = adviseLedger(line("Anand Stationers"), LEDGERS, { history });
    expect(a.decision).toBe("suggest");
    expect(a.options[0]!.ledger).toBe("Office Expenses");
    expect(a.options[0]!.reason).toMatch(/4 earlier payments to this payee went to Office Expenses/);
    expect(a.options[0]!.reason).toMatch(/usual range/);
  });
  it("gives at most three options and each is a ledger that exists in Tally", () => {
    const history = [h("Office Expenses", "Anand Stationers"), h("Deleted Ledger", "Anand Stationers"), h("Deleted Ledger", "Anand Stationers"), h("Repairs and Maintenance", "Anand Stationers"), h("Salary", "Anand Stationers"), h("Freight Outward", "Anand Stationers")];
    const a = adviseLedger(line("Anand Stationers"), LEDGERS, { history });
    expect(a.options.length).toBeLessThanOrEqual(3);
    for (const o of a.options) expect(LEDGERS).toContain(o.ledger);
  });
  it("marks a single earlier example, or a split, as decide, with the reason", () => {
    const one = adviseLedger(line("Anand Stationers"), LEDGERS, { history: [h("Office Expenses", "Anand Stationers")] });
    expect(one.decision).toBe("decide");
    expect(one.why).toMatch(/Not sure enough/);
    const split = adviseLedger(line("Anand Stationers"), LEDGERS, { history: [...[1, 2, 3].map(() => h("Office Expenses", "Anand Stationers")), ...[1, 2, 3].map(() => h("Repairs and Maintenance", "Anand Stationers"))] });
    expect(split.decision).toBe("decide");
    expect(split.options.length).toBe(2);
  });
  it("lowers confidence and says why when the amount is far outside what the ledger usually takes", () => {
    const history = [900, 1000, 1100, 1200].map((a) => h("Office Expenses", "Anand Stationers", a));
    const usual = adviseLedger(line("Anand Stationers", 1000), LEDGERS, { history }).options[0]!;
    const odd = adviseLedger(line("Anand Stationers", 90000), LEDGERS, { history }).options[0]!;
    expect(odd.confidence).toBeLessThan(usual.confidence);
    expect(odd.reason).toMatch(/outside what it usually takes/);
  });
  it("never offers a ledger that is not in Tally, and says what to do when nothing fits", () => {
    const a = adviseLedger(line("Unknown Traders"), LEDGERS, { history: [h("Gone Ledger", "Unknown Traders"), h("Gone Ledger", "Unknown Traders"), h("Gone Ledger", "Unknown Traders")] });
    expect(a.options).toHaveLength(0);
    expect(a.decision).toBe("decide");
    expect(a.why).toMatch(/No existing ledger is close enough/);
  });
  it("history for the payee beats a ledger that only has a similar name", () => {
    const ledgers = ["Maintenance", "Repairs and Maintenance"];
    const history = [1, 2, 3, 4].map((a) => h("Repairs and Maintenance", "Maintenance", a * 500));
    const a = adviseLedger(line("Maintenance", 1500), ledgers, { history });
    expect(a.options[0]!.ledger).toBe("Repairs and Maintenance");
  });
  it("finds the numbered loan ledger from the number in the narration", () => {
    const a = adviseLedger({ counterparty: null, description: "BIL/Vehicle Loan XX87016 EMI", reference: null, direction: "out", amount: 41000 }, LEDGERS);
    expect(a.options[0]!.ledger).toBe("Icici Bank Loan-87016");
  });
  it("direction matters: a receipt is not advised from payments", () => {
    const a = adviseLedger({ ...line("Anand Stationers"), direction: "in" }, LEDGERS, { history: [1, 2, 3, 4].map(() => h("Office Expenses", "Anand Stationers")) });
    expect(a.options.find((o) => o.source === "history")).toBeUndefined();
  });
});

describe("GST and TDS hints", () => {
  it("reads the GST treatment from the narration", () => {
    expect(gstHint("SMS CHGS", "Bank Charges", "out")?.treatment).toBe("taxable");
    expect(gstHint("INT PD", "Interest Received", "in")?.treatment).toBe("exempt");
    expect(gstHint("freight to Hyderabad", "Freight Outward", "out")?.treatment).toBe("reverse_charge");
    expect(gstHint("salary march", "Salary", "out")?.treatment).toBe("outside_gst");
    expect(gstHint("random", "Misc", "out")).toBeNull();
  });
  it("names the TDS section, rate and limit, and says when this payment alone is below the limit", () => {
    const t = tdsHint("Professional fees to CA", "Audit Fees", "out", 20000)!;
    expect(t.section).toBe("194J");
    expect(t.text).toMatch(/50,000/);
    expect(t.text).toMatch(/below ₹50,000/);
    expect(tdsHint("rent for March", "Rent", "out", 90000)?.section).toBe("194I");
    expect(tdsHint("lorry freight", "Freight", "out", 40000)?.section).toBe("194C");
    expect(tdsHint("commission", "Commission", "out", 5000)?.section).toBe("194H");
    expect(tdsHint("rent", "Rent Received", "in", 90000)).toBeNull();
    expect(tdsHint("Anand Stationers", "Office Expenses", "out", 1000)).toBeNull();
  });
  it("advice carries both hints", () => {
    const a = adviseLedger({ counterparty: "Freight to Vizag lorry", description: "Freight to Vizag lorry", reference: null, direction: "out", amount: 45000 }, LEDGERS);
    expect(a.gst?.treatment).toBe("reverse_charge");
    expect(a.tds?.section).toBe("194C");
  });
});
