import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { loadVouchers, integrityNotes } from "@/lib/practice/reviewChecks.server";

const H = ["Date", "Particulars", "", "", "Vch Type", "Vch No.", "Debit Amount", "Credit Amount"];
const rows = [["Day Book"], H,
  ["1-Apr-25", "Cash", "", "", "Sales", "1", 1000, ""], ["", "Sales", "", "", "", "", "", 1000],
  ["2-Apr-25", "Cash", "", "", "Receipt (Optional)", "2", 500, ""], ["", "Debtor", "", "", "", "", "", 500],
];
const book = () => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Day Book"); return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" })); };

// A stand-in for the database: two uploads of the same Day Book under the same client.
function fakeDb(files: { id: string; name: string }[]) {
  const q: Record<string, unknown> = {};
  const chain = { select: () => chain, eq: () => chain, limit: async () => ({ data: files.map((f) => ({ id: f.id, original_filename: f.name, storage_path: `p/${f.id}`, side: "books", extract_finished_at: "t" })) }) };
  void q;
  return {
    from: () => chain,
    storage: { from: () => ({ download: async () => { const b = book(); return { data: { arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }, error: null }; } }) },
  } as never;
}

describe("the same Day Book uploaded twice is counted once (D-050)", () => {
  it("counts vouchers and Optional vouchers once, and says an identical copy was skipped", async () => {
    const two = await loadVouchers(fakeDb([{ id: "a", name: "Day Book.xlsx" }, { id: "b", name: "Day Book (1).xlsx" }]), { firmId: "firm-twice" } as never, "biz-twice");
    expect(two.files).toBe(1);
    expect(two.vouchers).toHaveLength(1);
    expect(two.integrity.inFile).toBe(2);
    expect(two.integrity.setAside.optional.count).toBe(1);
    expect(two.integrity.identicalCopies).toEqual(["Day Book (1).xlsx (same as Day Book.xlsx)"]);
    expect(integrityNotes(two.integrity).join(" ")).toMatch(/identical copy of a Day Book was read once/);
  });
});

describe("set-aside note reads correctly for one voucher and for many (D-024)", () => {
  it("one voucher: 'voucher', 'was', 'it'", () => {
    const n = integrityNotes({ inFile: 1, read: 0, unreadableDate: 0, problem: null, setAside: { optional: { count: 0, amount: 0 }, memorandum: { count: 0, amount: 0 }, cancelled: { count: 1, amount: 0 } } });
    expect(n.join(" ")).toContain("1 Cancelled voucher (₹0.00) was set aside: it does not post to the books");
    expect(n.join(" ")).not.toMatch(/vouchers \(₹0/);
  });
  it("many vouchers: 'vouchers', 'were', 'they'", () => {
    const n = integrityNotes({ inFile: 3, read: 0, unreadableDate: 0, problem: null, setAside: { optional: { count: 3, amount: 900 }, memorandum: { count: 0, amount: 0 }, cancelled: { count: 0, amount: 0 } } });
    expect(n.join(" ")).toContain("3 Optional vouchers (₹900.00) were set aside: they do not post");
  });
});
