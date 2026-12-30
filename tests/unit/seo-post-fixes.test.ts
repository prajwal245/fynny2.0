// @vitest-environment node
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript module
import { applyRules, boldToHeadings, plan, removeJunk, sqlFor } from "../../scripts/seo/postFixes.mjs";
// @ts-expect-error plain JavaScript module
import { RULES } from "../../scripts/seo/postFixRules.mjs";

describe("post-fix tool", () => {
  it("applies the longest rule first and reports a rule that matched nothing", () => {
    const r = applyRules("a b. a b c.", [{ task: "t", find: "a b", replace: "X" }, { task: "t", find: "a b c.", replace: "Y" }, { task: "t", find: "zzz", replace: "Q" }]);
    expect(r.content).toBe("X. Y");
    expect(r.hits.find((h: { find: string }) => h.find === "zzz").matches).toBe(0);
  });
  it("removes pasted worksheet lines and nothing else", () => {
    const html = "<p>Conclusion</p><p>Internal Linking Suggestions</p><p>Fact Check Notes</p><p><strong>6. Detailed Blog Sections</strong><br></p><p>Real text</p>";
    const r = removeJunk(html);
    expect(r.content).toBe("<p>Conclusion</p><p>Real text</p>");
    expect(r.removed).toBe(3);
  });
  it("cuts the worksheet sections to the end of the post, and keeps real headings that follow none of them", () => {
    const html = "<h2>Real</h2><p>Body</p><h3><strong>18. Internal Linking Suggestions</strong></h3><ol><li>x</li></ol><h3><strong>19. Fact Check Notes</strong></h3><p>Verify</p>";
    expect(removeJunk(html).content).toBe("<h2>Real</h2><p>Body</p>");
    const mid = "<h3>Internal Linking Suggestions</h3><p>a</p><h2>Keep me</h2><p>b</p>";
    expect(removeJunk(mid).content).toBe("<h2>Keep me</h2><p>b</p>");
  });
  it("turns a numbered bold title into an h2 and leaves other bold text alone", () => {
    const r = boldToHeadings("<p><strong>1. Why do CA firms need this?</strong></p><p><strong>Short Answer. </strong>Because.</p><p><strong>Key Takeaway.</strong></p>");
    expect(r.content).toBe("<h2>1. Why do CA firms need this?</h2><p><strong>Short Answer. </strong>Because.</p><p><strong>Key Takeaway.</strong></p>");
  });
  it("quotes text safely in SQL, even if it contains the quote tag", () => {
    const { up, down } = sqlFor([{ id: "11111111-1111-1111-1111-111111111111", slug: "a-b", status: "published", before: "x", after: "has $post$ inside" }]);
    expect(up).toContain("where id = '11111111-1111-1111-1111-111111111111'");
    expect(down).toContain("$post$x$post$");
    expect(up).toContain("$postx$has $post$ inside$postx$");
  });
});

describe("the rules, applied to the exported posts", () => {
  it("every rule matches something, and no old claim, price or worksheet line is left in a changed post", async () => {
    const { updates, unused } = await plan(RULES);
    expect(unused).toEqual([]);
    const banned = [/never writes/i, /does not yet match/i, /2,999|5,999|12,999/, /Professional plan/, /GST included/, /Internal Linking Suggestions/, /Fact Check Notes/, /does not write to the ledger/i, /never creates? (a )?ledgers?/i];
    for (const u of updates as { slug: string; after: string }[]) for (const b of banned) expect(`${u.slug}: ${b.test(u.after)}`).toBe(`${u.slug}: false`);
  });
  it("leaves the correct facts: Essential, Firm and Scale prices", async () => {
    const { updates } = await plan(RULES);
    const all = (updates as { after: string }[]).map((u) => u.after).join("\n");
    expect(all).toContain("₹1,999");
    expect(all).toContain("₹4,499");
    expect(all).toContain("₹9,999");
    expect(all).toContain("₹5,689");
  });
});
