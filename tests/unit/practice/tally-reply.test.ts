import { describe, expect, it } from "vitest";
import { parseTallyReply } from "@/lib/practice/tallyReply";
import { parseImportReply } from "@/lib/practice/tallyVoucher";

/** Replies shaped like TallyPrime's import responses (TallyHelp: Import Data, XML request and response formats). */
const reply = (o: Record<string, number | string> = {}, extra = "") => {
  const c = { CREATED: 0, ALTERED: 0, DELETED: 0, LASTVCHID: 7, LASTMID: 0, COMBINED: 0, IGNORED: 0, ERRORS: 0, CANCELLED: 0, ...o };
  return `<RESPONSE>${Object.entries(c).map(([k, v]) => `<${k}>${v}</${k}>`).join("")}${extra}</RESPONSE>`;
};

describe("reading Tally's answer to an import", () => {
  it("counts exactly one creation with nothing else as the only success", () => {
    const r = parseTallyReply(reply({ CREATED: 1 }));
    expect(r).toMatchObject({ ok: true, outcome: "created", created: 1, lastId: "7" });
  });

  it("is a failure when HTTP was fine but a line error is present, and shows the line error", () => {
    const r = parseTallyReply(reply({ CREATED: 0, ERRORS: 1 }, "<LINEERROR>Ledger &apos;Rent&apos; does not exist</LINEERROR>"));
    expect(r.ok).toBe(false);
    expect(r.outcome).toBe("rejected");
    expect(r.messages).toEqual(["Ledger 'Rent' does not exist"]);
    expect(r.detail).toBe("Ledger 'Rent' does not exist");
  });

  it("is a failure when a line error comes with a created count of one", () => {
    const r = parseTallyReply(reply({ CREATED: 1 }, "<LINEERROR>Voucher date is outside the financial year</LINEERROR>"));
    expect(r).toMatchObject({ ok: false, outcome: "rejected" });
  });

  it("keeps every line error, not only the first", () => {
    const r = parseTallyReply(reply({ ERRORS: 2 }, "<LINEERROR>First problem</LINEERROR><LINEERROR>Second problem</LINEERROR>"));
    expect(r.messages).toEqual(["First problem", "Second problem"]);
    expect(r.message).toBe("First problem");
  });

  it("treats errors, exceptions and a second creation as refusals", () => {
    expect(parseTallyReply(reply({ ERRORS: 1 })).outcome).toBe("rejected");
    expect(parseTallyReply(reply({ CREATED: 1, EXCEPTIONS: 1 })).outcome).toBe("rejected");
    const two = parseTallyReply(reply({ CREATED: 2 }));
    expect(two.outcome).toBe("rejected");
    expect(two.detail).toMatch(/2 vouchers/);
  });

  it("never calls an altered, combined or ignored voucher a success: Tally probably already holds it", () => {
    for (const k of ["ALTERED", "COMBINED", "IGNORED"]) {
      const r = parseTallyReply(reply({ CREATED: 0, [k]: 1 }));
      expect(r).toMatchObject({ ok: false, outcome: "exists" });
      expect(r.detail).toMatch(/already has this entry/);
    }
    // one created and one altered in the same answer is not a clean creation either
    expect(parseTallyReply(reply({ CREATED: 1, ALTERED: 1 })).ok).toBe(false);
  });

  it("reads a bare response sentence as a refusal and a non-Tally answer as unreadable", () => {
    expect(parseTallyReply("<RESPONSE>Unknown Request, cannot be processed</RESPONSE>")).toMatchObject({ ok: false, outcome: "rejected", message: "Unknown Request, cannot be processed" });
    expect(parseTallyReply("")).toMatchObject({ ok: false, outcome: "unreadable", detail: "Tally sent no answer." });
    expect(parseTallyReply("<html><body>502 Bad Gateway</body></html>").outcome).toBe("unreadable");
    expect(parseTallyReply(undefined as unknown as string).outcome).toBe("unreadable");
  });

  it("reads the normal reply, whose counters sit inside <RESPONSE>, as counters and not as a message", () => {
    const r = parseTallyReply("<RESPONSE><CREATED>1</CREATED><ERRORS>0</ERRORS></RESPONSE>");
    expect(r).toMatchObject({ ok: true, messages: [] });
    expect(parseTallyReply("<ENVELOPE><HEADER/><BODY><DATA><RESPONSE><CREATED>1</CREATED></RESPONSE></DATA></BODY></ENVELOPE>").ok).toBe(true);
  });

  it("zero created and zero errors is not a success", () => {
    expect(parseTallyReply(reply({ CREATED: 0 }))).toMatchObject({ ok: false, outcome: "rejected" });
  });

  it("the older parseImportReply gives the same verdict, with the diagnostics attached", () => {
    const ok = parseImportReply(reply({ CREATED: 1 }));
    expect(ok.ok).toBe(true);
    const bad = parseImportReply(reply({ ERRORS: 1 }, "<LINEERROR>Bad date</LINEERROR>"));
    expect(bad).toMatchObject({ ok: false, errors: 1, message: "Bad date" });
    expect(bad.reply.outcome).toBe("rejected");
    expect(parseImportReply("").message).toBe("Tally sent no answer.");
  });
});
