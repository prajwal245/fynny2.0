/**
 * seo:check. Fetches the public pages of a running site and fails on the mistakes that cost search and AI visibility.
 *
 *   node scripts/seo/check.mjs --start            start `vite dev` on a free port, check it, stop it (what CI does)
 *   node scripts/seo/check.mjs --url http://127.0.0.1:3999
 *   node scripts/seo/check.mjs --url https://www.fynhelp.com --posts 20
 *
 * Checks: title, description (at most 160), canonical, exactly one h1, unique titles and descriptions, no skipped heading level,
 * JSON-LD parses, every FAQPage answer is in the visible text, og:image has no whitespace, no banned claim or old price,
 * every sitemap URL answers 200 and is indexable, no internal link goes through a redirect or to a missing page.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { JSDOM } from "jsdom";

const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);

/** Words and prices that must not appear on a published page. Each exception says why it is allowed. */
export const BANNED = [
  { re: /\bnever writes?\b/i, why: "ledger-writing claim (task 1.2)" },
  { re: /does not (yet )?(write|post) (to|into) the ledger/i, why: "ledger-writing claim (task 1.2)" },
  { re: /never creates? (a )?ledgers?(?![a-z])(?! that)/i, why: "false: FynHelp can create one plain ledger when asked (docs/seo/CLAIMS.md)" },
  { re: /does not yet match GSTR-2B/i, why: "GSTR-2B matching is live (task 1.1)" },
  { re: /₹\s?(2,999|5,999|12,999)\b/, why: "old price (task 1.3)" },
  { re: /Professional plan/i, why: "old plan name (task 1.3)" },
  { re: /GST included/i, why: "prices are plus GST (task 1.3)" },
  { re: /Internal Linking Suggestions|Fact Check Notes|Focus keyword|Image prompt|\[Insert|Lorem ipsum/i, why: "unfinished text (task 1.5)" },
];
/** { path, re } pairs where a banned phrase is legitimate, for example a competitor's own price. Keep this short and commented. */
export const EXCEPTIONS = [];

const problems = [];
const bad = (path, msg) => problems.push(`${path}: ${msg}`);

const norm = (s) => s.replace(/\s+/g, " ").trim().toLowerCase();

async function free() {
  return new Promise((res) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });
}

async function get(base, path, init = {}) {
  // A local server answers noindex for any host that is not the site's own; asking as the site's host shows what visitors would get.
  return fetch(new URL(path, base), { redirect: "manual", headers: { "user-agent": "fynhelp-seo-check", "x-forwarded-host": "www.fynhelp.com" }, ...init });
}

function headingOrder(doc, path) {
  let prev = 0;
  for (const h of doc.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
    const level = Number(h.tagName[1]);
    if (prev && level > prev + 1) bad(path, `heading level skipped: h${prev} then h${level} ("${norm(h.textContent).slice(0, 50)}")`);
    prev = level;
  }
}

function checkPage(path, html, seen) {
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  const title = doc.querySelector("title")?.textContent?.trim() ?? "";
  const desc = doc.querySelector('meta[name="description"]')?.getAttribute("content")?.trim() ?? "";
  const robots = doc.querySelector('meta[name="robots"]')?.getAttribute("content") ?? "";
  if (/noindex/i.test(robots)) return { dom, indexable: false };
  if (!title) bad(path, "no title");
  if (!desc) bad(path, "no meta description");
  if (desc.length > 160) bad(path, `meta description is ${desc.length} characters (max 160)`);
  const canon = doc.querySelector('link[rel="canonical"]')?.getAttribute("href");
  if (!canon) bad(path, "no canonical");
  const h1 = doc.querySelectorAll("h1").length;
  if (h1 !== 1) bad(path, `${h1} h1 elements (need exactly 1)`);
  for (const [kind, v] of [["title", title], ["description", desc]]) {
    if (!v) continue;
    const key = `${kind}:${norm(v)}`;
    if (seen.has(key)) bad(path, `same ${kind} as ${seen.get(key)}`);
    else seen.set(key, path);
  }
  headingOrder(doc, path);
  for (const sel of ['meta[property="og:image"]', 'meta[name="twitter:image"]']) {
    const v = doc.querySelector(sel)?.getAttribute("content") ?? "";
    if (/\s/.test(v)) bad(path, `${sel} contains whitespace`);
  }
  const text = norm(doc.body?.textContent ?? "");
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    let data;
    try {
      data = JSON.parse(s.textContent ?? "");
    } catch {
      bad(path, "JSON-LD does not parse");
      continue;
    }
    for (const node of [].concat(data["@graph"] ?? data)) {
      if (node?.["@type"] !== "FAQPage") continue;
      for (const q of node.mainEntity ?? []) {
        const a = norm(String(q.acceptedAnswer?.text ?? "").replace(/<[^>]+>/g, " "));
        if (a && !text.includes(a.slice(0, 80))) bad(path, `FAQ answer is in the data but not on the page: "${a.slice(0, 50)}"`);
      }
    }
  }
  for (const b of BANNED) {
    if (EXCEPTIONS.some((e) => e.path === path && e.re.test(text))) continue;
    const m = b.re.exec(doc.body?.textContent ?? "");
    if (m) bad(path, `"${m[0]}": ${b.why}`);
  }
  for (const img of doc.querySelectorAll("img:not([alt])")) bad(path, `image without alt: ${img.getAttribute("src")?.slice(0, 60)}`);
  return { dom, indexable: true };
}

export async function run(base) {
  const sm = await get(base, "/sitemap.xml");
  if (sm.status !== 200) {
    bad("/sitemap.xml", `status ${sm.status}`);
    return;
  }
  const locs = [...(await sm.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
  const posts = locs.filter((p) => p.startsWith("/blog/"));
  const pages = [...locs.filter((p) => !p.startsWith("/blog/")), ...posts.slice(0, Number(opt("posts", 12)))];
  const seen = new Map();
  const links = new Map();
  for (const path of pages) {
    const r = await get(base, path);
    if (r.status !== 200) {
      bad(path, `in the sitemap but answers ${r.status}`);
      continue;
    }
    if (/noindex/i.test(r.headers.get("x-robots-tag") ?? "")) bad(path, "in the sitemap but noindex (header)");
    const { dom, indexable } = checkPage(path, await r.text(), seen);
    if (!indexable) bad(path, "in the sitemap but noindex (meta)");
    for (const a of dom.window.document.querySelectorAll("a[href]")) {
      const h = a.getAttribute("href") ?? "";
      if (/^\/(?!\/)/.test(h) && !/^\/(app|login|signup|demo|api|admin|dashboard|onboarding|waitlist|blog-admin|u\/|shared|reset)/.test(h)) links.set(h.split("#")[0].split("?")[0] || "/", path);
    }
  }
  for (const [href, from] of links) {
    const r = await get(base, href, { method: "GET" });
    if (r.status >= 300 && r.status < 400) bad(from, `internal link ${href} goes through a redirect (${r.status} to ${r.headers.get("location")})`);
    else if (r.status >= 400) bad(from, `internal link ${href} answers ${r.status}`);
  }
  console.log(`Checked ${pages.length} pages and ${links.size} internal links.`);
}

async function main() {
  let base = opt("url", process.env.SEO_BASE_URL ?? "http://127.0.0.1:3999");
  let child = null;
  if (flag("start")) {
    const port = await free();
    base = `http://127.0.0.1:${port}`;
    child = spawn("npx", ["vite", "dev", "--port", String(port), "--host", "127.0.0.1"], { stdio: "ignore", detached: true });
    for (let i = 0; i < 60; i++) {
      try {
        if ((await fetch(base + "/robots.txt")).ok) break;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  try {
    await run(base);
  } finally {
    if (child?.pid) process.kill(-child.pid);
  }
  if (problems.length) {
    console.error(`\n${problems.length} problem(s):\n- ${problems.join("\n- ")}`);
    process.exit(1);
  }
  console.log("seo:check passed.");
}

import { fileURLToPath } from "node:url";
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
