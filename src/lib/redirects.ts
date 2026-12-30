/**
 * Old URLs that must answer with one permanent redirect, or "gone", before the app renders anything.
 * Used by the server entry (src/server.ts), and by the blog tooling so internal links never point at a redirect.
 *
 * Order of work when this ships: run docs/seo/out/blog-structure.up.sql first (it renames the posts and archives the merged ones),
 * then deploy this file. Deploying it first would send visitors of a renamed post to a page that does not exist yet.
 */
const POST = (slug: string) => `/blog/${slug}`;

import data from "./blogRedirects.json";

/** Posts merged into another page: the old address redirects to the page that kept the content. */
export const MERGED_POSTS: Record<string, string> = data.merged;

/** Posts that keep their content under a readable address. */
export const RENAMED_POSTS: Record<string, string> = data.renamed;

/** Old pages with no good replacement: tell search engines they are gone (410), not just missing. */
export const GONE_PATHS: string[] = data.gone;

export const POST_REDIRECTS: Record<string, string> = Object.fromEntries(
  Object.entries({ ...MERGED_POSTS, ...RENAMED_POSTS }).map(([from, to]) => [POST(from), POST(to)]),
);

/** The permanent redirect or the 410 for a request, or null when the URL is not one of the old ones. */
export function legacyResponse(request: Request): Response | null {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const url = new URL(request.url);
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  const to = POST_REDIRECTS[path];
  if (to) return new Response(null, { status: 301, headers: { location: to + url.search } });
  if (GONE_PATHS.includes(path)) {
    return new Response("This page has been removed. See https://www.fynhelp.com/blog for current articles.", {
      status: 410,
      headers: { "content-type": "text/plain; charset=utf-8", "x-robots-tag": "noindex" },
    });
  }
  return null;
}

/** A blog address rewritten to where it now lives; unchanged when it is not an old one. */
export function currentPostPath(path: string): string {
  return POST_REDIRECTS[path] ?? path;
}
