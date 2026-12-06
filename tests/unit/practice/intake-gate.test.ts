// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assessIntake, resendMessage } from "@/lib/practice/intake/gate";
import { readIntakeFacts } from "@/lib/practice/intake/readFacts.server";
import { garbleRatio, imageSize, printedPages, wordShare } from "@/lib/practice/intake/facts";

const FIX = "tests/fixtures/intake";
const DEMO = "demo/sample-pack";
const file = (p: string) => new Uint8Array(readFileSync(p));
const CLEAN_OCR = "HDFC BANK LIMITED SUNRISE TRADERS PRIVATE LIMITED Account No : 50200012345678 Statement of account From : 01/10/2026 To : 31/10/2026 Date Narration Withdrawal Deposit Balance 01/10/26 NEFT CR-SHARMA STEELS-INV 2201 3,50,000.00 16,00,000.00 02/10/26 UPI-RAVI TRADERS-PAYMENT 48,500.00 16,48,500.00 03/10/26 NEFT DR-SUNON MODULAR INDIA 8,00,029.21 8,48,470.79";
const GARBLED_OCR = "HD~B ~NK L1M!T£D ~~ SUN#I5E T^A~ERS ,; 5O2^^0l2 ~4 ‹ ~~ o1/1O/2 ~ ;; NE~T C^ - ~H4RM4 S: ~~ !! 3,5^,0O0 .. ~ ¦¦ U1I- R4V1 ,, ~ ~~ 48,5O^ ~ ^^ ~~~ £~ ¦ ;; ~ ^^ ~~ | | ~ ~~ ~ ¦¦ ^^ ~ ^ ~~";
const codes = (i: { code: string }[]) => i.map((x) => x.code);

describe("the facts", () => {
  it("reads page numbers a statement prints", () => {
    expect(printedPages("Page 1 of 3 ... Page 3 of 3")).toEqual({ total: 3, seen: [1, 3] });
    expect(printedPages("Page No .: 2/5")).toEqual({ total: 5, seen: [2] });
    expect(printedPages("no page numbers here")).toEqual({ total: null, seen: [] });
  });
  it("reads a picture's size from its header", () => {
    expect(imageSize(file(`${FIX}/blurry.png`))).toEqual({ w: 1240, h: 1754 });
    expect(imageSize(file(`${FIX}/lowres.jpg`))).toEqual({ w: 420, h: 594 });
    expect(imageSize(new Uint8Array([1, 2, 3]))).toBeNull();
  });
  it("tells clean text from text read off a blurred scan", () => {
    expect(garbleRatio(CLEAN_OCR)).toBeLessThan(0.05);
    expect(garbleRatio(GARBLED_OCR)).toBeGreaterThan(0.3);
    expect(wordShare(CLEAN_OCR)).toBeGreaterThan(0.8);
    expect(wordShare(GARBLED_OCR)).toBeLessThan(0.5);
  });
});

describe("the seven test files each get the right message", () => {
  const sunrise = { clientName: "Sunrise Traders Private Limited", otherClients: [{ id: "c2", name: "Greenleaf Organics LLP" }] };

  it("1. a blurry scan is held, and says what came out of it", async () => {
    const f = await readIntakeFacts(file(`${FIX}/blurry.png`), "blurry.png", { ocrText: GARBLED_OCR, linesRead: 0 });
    const i = assessIntake(f, sunrise);
    expect(codes(i)).toEqual(["too_blurry"]);
    expect(i[0]).toMatchObject({ severity: "hold", askClient: true });
    expect(i[0]!.why).toMatch(/readable characters|stray symbols|broken/);
    expect(i[0]!.clientAsk).toMatch(/too blurry.*PDF from net banking/);
  });
  it("   the same picture read cleanly is not called blurry", async () => {
    const f = await readIntakeFacts(file(`${FIX}/blurry.png`), "page.png", { ocrText: CLEAN_OCR, linesRead: 3 });
    expect(codes(assessIntake(f, sunrise))).toEqual([]);
  });
  it("   a tiny picture is held as too small, with its size", async () => {
    const f = await readIntakeFacts(file(`${FIX}/lowres.jpg`), "lowres.jpg", { ocrText: "", linesRead: 0 });
    const i = assessIntake(f, sunrise);
    expect(codes(i)).toContain("low_resolution");
    expect(i.find((x) => x.code === "low_resolution")!.why).toContain("420 by 594 pixels");
  });
  it("2. a statement with a page missing names the page", async () => {
    const f = await readIntakeFacts(file(`${FIX}/cutpage.pdf`), "cutpage.pdf", { linesRead: 4 });
    expect(f.pages).toBe(2);
    const i = assessIntake(f, sunrise);
    expect(codes(i)).toEqual(["missing_page"]);
    expect(i[0]!.why).toMatch(/says it has 3 pages; this file has 2\. Missing: page 2/);
    expect(i[0]!.clientAsk).toMatch(/missing page 2 \(it says 3 pages in all\)/);
  });
  it("3. a September statement for an October request is the wrong period", async () => {
    const f = await readIntakeFacts(file(`${DEMO}/01_HDFC_Current_Sep2026.pdf`), "01_HDFC_Current_Sep2026.pdf", { linesRead: 26 });
    const i = assessIntake(f, { ...sunrise, month: "2026-10" });
    expect(codes(i)).toEqual(["wrong_period"]);
    expect(i[0]!.why).toBe("01_HDFC_Current_Sep2026.pdf covers 2026-09-01 to 2026-09-30. The month asked for is October 2026.");
    expect(i[0]!.clientAsk).toMatch(/is for September 2026, but we need October 2026/);
    // The right month raises nothing.
    expect(codes(assessIntake(f, { ...sunrise, month: "2026-09" }))).toEqual([]);
  });
  it("4. another client's statement is flagged, and says whose it looks like", async () => {
    const f = await readIntakeFacts(file(`${DEMO}/01_HDFC_Current_Sep2026.pdf`), "stmt.pdf", { linesRead: 26 });
    const i = assessIntake(f, { clientName: "Greenleaf Organics LLP", otherClients: [{ id: "c1", name: "Sunrise Traders Private Limited" }] });
    expect(codes(i)).toEqual(["wrong_client"]);
    expect(i[0]).toMatchObject({ severity: "hold", askClient: false });
    expect(i[0]!.why).toMatch(/names Sunrise Traders Private Limited, not Greenleaf Organics LLP/);
    expect(i[0]!.fix).toMatch(/Move it to Sunrise Traders Private Limited/);
  });
  it("5. a locked file is held, and opens with the password", async () => {
    const f = await readIntakeFacts(file(`${FIX}/locked.pdf`), "locked.pdf");
    expect(f.errorCode).toBe("password_protected");
    const i = assessIntake(f, sunrise);
    expect(codes(i)).toEqual(["locked"]);
    expect(i[0]!.clientAsk).toMatch(/locked with a password/);
    const wrong = await readIntakeFacts(file(`${FIX}/locked.pdf`), "locked.pdf", { password: "nope" });
    expect(codes(assessIntake(wrong, sunrise))).toEqual(["wrong_password"]);
    const open = await readIntakeFacts(file(`${FIX}/locked.pdf`), "locked.pdf", { password: "fyn-test-open", linesRead: 4 });
    expect(open.errorCode).toBeNull();
    expect(codes(assessIntake(open, sunrise))).toEqual([]);
  });
  it("6. an empty file is held, blank page or zero bytes", async () => {
    const blank = assessIntake(await readIntakeFacts(file(`${FIX}/empty.pdf`), "empty.pdf"), sunrise);
    expect(codes(blank)).toEqual(["empty"]);
    expect(blank[0]!.why).toMatch(/holds no text/);
    const zero = assessIntake(await readIntakeFacts(new Uint8Array(0), "nothing.pdf"), sunrise);
    expect(codes(zero)).toEqual(["empty"]);
    expect(zero[0]!.why).toBe("nothing.pdf has no content (0 bytes).");
  });
  it("7. a GST return sent as a bank statement is the wrong type", async () => {
    const f = await readIntakeFacts(file(`${DEMO}/07_GSTR2B_Sep2026.json`), "07_GSTR2B_Sep2026.json");
    expect(f.documentKind).toBe("gstr2b");
    const i = assessIntake(f, { ...sunrise, expectBankStatement: true, month: "2026-09" });
    expect(codes(i)).toEqual(["wrong_type"]);
    expect(i[0]!.why).toMatch(/is a gstr2b, not a bank statement/);
    expect(i[0]!.clientAsk).toMatch(/not a bank statement.*September 2026/);
  });
});

describe("no false alarm, and the message to the client", () => {
  it("a clean statement for the right client, month and pages raises nothing", async () => {
    const f = await readIntakeFacts(file(`${DEMO}/01_HDFC_Current_Sep2026.pdf`), "01_HDFC_Current_Sep2026.pdf", { linesRead: 26, check: { status: "pass" } });
    expect(assessIntake(f, { clientName: "Sunrise Traders Private Limited", month: "2026-09", otherClients: [{ id: "x", name: "Greenleaf Organics LLP" }], expectBankStatement: true })).toEqual([]);
  });
  it("a statement whose balances do not tie says lines are missing, with the tie-out's own words", () => {
    const i = assessIntake({ filename: "s.pdf", bytes: 100, kind: "pdf", pages: 2, text: "Page 1 of 2 ... Page 2 of 2", textChars: 900, linesRead: 20, check: { status: "fail", reason: "Between 12/09 and 14/09 the balance jumps by ₹3,00,000 with no line." } }, { month: "2026-09" });
    expect(codes(i)).toEqual(["missing_lines"]);
    expect(i[0]!.why).toContain("jumps by ₹3,00,000");
  });
  it("one message to the client collects the asks, and nothing is sent when no issue needs the client", () => {
    const i = assessIntake({ filename: "locked.pdf", bytes: 100, kind: "pdf", errorCode: "password_protected" }, {});
    const m = resendMessage(i, "Mr. Rao");
    expect(m).toMatch(/^Hello Mr\. Rao,/);
    expect(m).toMatch(/locked with a password/);
    expect(resendMessage([], "Mr. Rao")).toBe("");
  });
});
