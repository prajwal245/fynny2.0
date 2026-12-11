import { describe, expect, it } from "vitest";
import { gzipSync } from "node:zlib";
import { undoable } from "@/v2/lib/agentTrust";
import { buildTallyExport, type ExportException } from "@/lib/practice/zohoExport";
import * as connector from "../../../public/downloads/fynhelp-tally-connector.mjs";

const line = (id: string, amount: number, narration: string): ExportException =>
  ({ id, clientId: "c1", date: "2026-01-15", amount, narration, side: "bank", status: "open", sentToTally: false } as unknown as ExportException);
const opts = { clientId: "c1", clientName: "Kaveri", period: "2026-01", bankLedger: "HDFC", company: "Kaveri" };

describe("Chaser Create and every send with an Undo countdown", () => {
  it("runs with the real browser timer, which refuses to be called as a method of another object", async () => {
    // Browsers throw "Illegal invocation" when setTimeout is called with a different `this`. Simulate that.
    const real = globalThis.setTimeout;
    globalThis.setTimeout = function (this: unknown, f: () => void, ms?: number) {
      if (this !== globalThis && this !== undefined) throw new TypeError("Illegal invocation");
      return real(f, ms);
    } as never;
    try {
      let ran = false;
      const u = undoable(() => { ran = true; }, 0);
      expect(await u.done).toBe("ran");
      expect(ran).toBe(true);
    } finally { globalThis.setTimeout = real; }
  });
});

describe("Export to Tally: the other side of a bank line is what the line is", () => {
  it("files credited bank interest as income, not as a new debtor", () => {
    const x = buildTallyExport([line("a", 1840, "SB INT CREDIT JAN26")], opts).xml;
    expect(x).toContain('<LEDGER NAME="Interest Received"');
    expect(x).toContain("<PARENT>Indirect Incomes</PARENT>");
    expect(x).not.toMatch(/Sundry Debtors/);
  });
  it("keeps the party on a payment nothing else identifies, under Sundry Creditors", () => {
    const x = buildTallyExport([line("b", -3540, "NEFT DR-APEX COURIERS-INV 77")], opts).xml;
    expect(x).toContain('<LEDGER NAME="Apex Couriers"');
    expect(x).toContain("<PARENT>Sundry Creditors</PARENT>");
    expect(x).not.toContain("Miscellaneous Expenses");
  });
  it("keeps rent, charges and the like on their own accounts", () => {
    const x = buildTallyExport([line("c", -1000, "SMS CHARGES"), line("d", -50000, "RENT FOR JAN")], opts).xml;
    expect(x).toContain('LEDGER NAME="Bank Charges"');
    expect(x).toContain('LEDGER NAME="Rent"');
  });
  it("loan interest charged is an expense", () => {
    const x = buildTallyExport([line("e", -900, "INT COLL OD ACCOUNT")], opts).xml;
    expect(x).toContain('LEDGER NAME="Interest Paid"');
    expect(x).toContain("<PARENT>Indirect Expenses</PARENT>");
  });
});

describe("a full month of Day Book reaches FynHelp", () => {
  it("is sent compressed above 1 MB and unchanged below", async () => {
    const big = "<ENVELOPE>" + "<VOUCHER>0123456789</VOUCHER>".repeat(120_000) + "</ENVELOPE>";
    const packed = connector.packBody(big, { "Content-Type": "application/xml" });
    expect(packed.headers["Content-Encoding"]).toBe("gzip");
    expect(packed.body.length).toBeLessThan(big.length / 5);
    const small = connector.packBody("<ENVELOPE/>", { "Content-Type": "application/xml" });
    expect(small.headers["Content-Encoding"]).toBeUndefined();
    const t = await import("@/lib/practice/tallyConnector.server");
    const back = await t.gunzipLimited(new Uint8Array(packed.body), t.MAX_LEDGER_BYTES);
    expect(new TextDecoder().decode(back)).toBe(big);
  });
  it("refuses a small upload that unpacks past the limit", async () => {
    const t = await import("@/lib/practice/tallyConnector.server");
    const bomb = new Uint8Array(gzipSync(Buffer.alloc(3 * 1024 * 1024, 0x20)));
    await expect(t.gunzipLimited(bomb, 1024 * 1024)).rejects.toThrow(/25 MB/);
  });
});
