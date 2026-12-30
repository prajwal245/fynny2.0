/**
 * Corrections to blog posts that live in the database, as pure functions plus a command line that never touches the database.
 *
 *   node scripts/seo/postFixes.mjs                    dry run: says what would change in each post (default)
 *   node scripts/seo/postFixes.mjs --write-sql        also writes docs/seo/out/post-fixes.up.sql and .down.sql
 *
 * It reads the export in docs/seo/backup/ and never connects to Supabase. A person reviews the SQL and runs it.
 * The rollback restores each post's content from the same export.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
export const BACKUP = join(root, "docs/seo/backup/blog_posts.2026-12-30.json");

/** Applies exact-text rules, longest find first. A rule that matches nothing is reported, so a stale rule is never silent. */
export function applyRules(content, rules) {
  let out = content;
  const hits = [];
  for (const r of [...rules].sort((a, b) => b.find.length - a.find.length)) {
    const n = out.split(r.find).length - 1;
    hits.push({ task: r.task, find: r.find, matches: n });
    if (n) out = out.split(r.find).join(r.replace);
  }
  return { content: out, hits };
}

/** Lines pasted in from the writer's worksheet: the contents entries and headings that are not part of the article. */
const JUNK = [
  /<p>\s*Internal Linking Suggestions\s*<\/p>\s*/gi,
  /<p>\s*Fact Check Notes\s*<\/p>\s*/gi,
  /<p>\s*<strong>\s*(?:\d+\.\s*)?Detailed Blog Sections?\s*<\/strong>\s*(?:<br\s*\/?>)?\s*<\/p>\s*/gi,
];
const WORKSHEET_TITLE = /Internal Linking Suggestions|Fact Check Notes/i;
/**
 * The worksheet sections the writer's template adds after the article ("18. Internal Linking Suggestions", "19. Fact Check Notes") are cut:
 * from each such heading to the next heading that is not one of them, or to the end of the post.
 */
function cutWorksheetSections(content) {
  let out = content;
  let cut = 0;
  const head = /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi;
  for (let guard = 0; guard < 6; guard++) {
    const marks = [...out.matchAll(head)].map((m) => ({ at: m.index, end: m.index + m[0].length, title: m[2].replace(/<[^>]+>/g, "") }));
    const i = marks.findIndex((m) => WORKSHEET_TITLE.test(m.title));
    if (i < 0) break;
    const next = marks.slice(i + 1).find((m) => !WORKSHEET_TITLE.test(m.title));
    out = out.slice(0, marks[i].at) + (next ? out.slice(next.at) : "");
    cut++;
  }
  return { content: out, cut };
}

export function removeJunk(content) {
  let out = content;
  let removed = 0;
  for (const re of JUNK) out = out.replace(re, () => (removed++, ""));
  const c = cutWorksheetSections(out);
  return { content: c.content, removed: removed + c.cut };
}

/**
 * A numbered section title written as a bold paragraph becomes an h2 ("1. Why do CA firms ...?"), and a bold question that stands alone
 * in a paragraph after the "Frequently Asked Questions" entry becomes an h3. Anything else is left alone.
 */
export function boldToHeadings(content) {
  let h2 = 0;
  let h3 = 0;
  const faqAt = content.search(/<p>\s*<strong>\s*Frequently Asked Questions\s*<\/strong>\s*<\/p>/i);
  let out = content.replace(/<p>\s*<strong>\s*(\d{1,2}\.\s+[^<]{6,160})<\/strong>\s*(?:<br\s*\/?>)?\s*<\/p>/gi, (_m, t) => (h2++, `<h2>${t.trim()}</h2>`));
  const faq = out.search(/<p>\s*<strong>\s*Frequently Asked Questions\s*<\/strong>\s*<\/p>/i);
  if (faq >= 0) {
    const head = out.slice(0, faq);
    const tail = out.slice(faq).replace(/<p>\s*<strong>\s*([^<]{6,200}\?)\s*<\/strong>\s*(?:<br\s*\/?>)?\s*<\/p>/gi, (_m, q) => (h3++, `<h3>${q.trim()}</h3>`));
    out = head + tail;
  }
  void faqAt;
  return { content: out, h2, h3 };
}

const dq = (s) => {
  let tag = "post";
  while (s.includes(`$${tag}$`)) tag += "x";
  return `$${tag}$${s}$${tag}$`;
};

export function sqlFor(updates) {
  const up = ["-- Blog fixes from the AEO/GEO plan. Review, then run in a transaction. Rollback: post-fixes.down.sql.", "begin;"];
  const down = ["-- Restores each post's content from docs/seo/backup/blog_posts.2026-12-30.json.", "begin;"];
  for (const u of updates) {
    up.push(`update public.blog_posts set content = ${dq(u.after)} where slug = '${u.slug.replace(/'/g, "''")}' and status = '${u.status}';`);
    down.push(`update public.blog_posts set content = ${dq(u.before)} where slug = '${u.slug.replace(/'/g, "''")}';`);
  }
  up.push("commit;");
  down.push("commit;");
  return { up: up.join("\n") + "\n", down: down.join("\n") + "\n" };
}

export async function plan(rules, { headings = true } = {}) {
  const posts = JSON.parse(readFileSync(BACKUP, "utf8"));
  const report = [];
  const updates = [];
  for (const p of posts) {
    const before = p.content ?? "";
    let after = before;
    const notes = [];
    const forPost = rules.filter((r) => !r.slugs || r.slugs.includes(p.slug));
    const a = applyRules(after, forPost);
    after = a.content;
    notes.push(...a.hits.filter((h) => h.matches).map((h) => `${h.task}: ${h.matches}x`));
    const j = removeJunk(after);
    after = j.content;
    if (j.removed) notes.push(`1.5: removed ${j.removed} leftover line(s)`);
    if (headings) {
      const b = boldToHeadings(after);
      after = b.content;
      if (b.h2 || b.h3) notes.push(`2.4: ${b.h2} h2, ${b.h3} h3`);
    }
    if (after !== before) {
      updates.push({ slug: p.slug, status: p.status, before, after });
      report.push({ slug: p.slug, status: p.status, notes });
    }
  }
  const unused = rules.filter((r) => !posts.some((p) => (!r.slugs || r.slugs.includes(p.slug)) && (p.content ?? "").includes(r.find)));
  return { report, updates, unused };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { RULES } = await import("./postFixRules.mjs");
  const { report, updates, unused } = await plan(RULES);
  for (const r of report) console.log(`${r.status.slice(0, 3)}  ${r.slug}\n       ${r.notes.join("; ")}`);
  console.log(`\n${updates.length} post(s) would change. ${unused.length} rule(s) matched nothing${unused.length ? ":" : "."}`);
  for (const u of unused) console.log(`  unused [${u.task}] ${u.find.slice(0, 80)}`);
  if (process.argv.includes("--write-sql")) {
    const out = join(root, "docs/seo/out");
    mkdirSync(out, { recursive: true });
    const { up, down } = sqlFor(updates);
    writeFileSync(join(out, "post-fixes.up.sql"), up);
    writeFileSync(join(out, "post-fixes.down.sql"), down);
    console.log(`Wrote docs/seo/out/post-fixes.up.sql and post-fixes.down.sql (not run).`);
  } else console.log("Dry run only. Add --write-sql to write the SQL files.");
}
