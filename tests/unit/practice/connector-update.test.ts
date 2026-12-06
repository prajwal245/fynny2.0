// @vitest-environment node
/**
 * The connector's update, status file and pairing, tested end to end against a fake Tally and a fake FynHelp (a local server that runs the real
 * pairing and check-in code). What cannot be tested here (Windows, signing, the installer's screens) is listed in docs/TALLY_CONNECTOR_INSTALLER_SPEC.md.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { memoryDb } from "../../helpers/memoryDb";
import { updateOffer } from "@/lib/practice/tallyConnector";
// @ts-expect-error the connector is a plain script
import * as connector from "../../../public/downloads/fynhelp-tally-connector.mjs";

const NEW_BUILD = Buffer.from("pretend this is the new connector build ".repeat(40));
const SHA = createHash("sha256").update(NEW_BUILD).digest("hex");
const ctx = { firmId: "f1", firmName: "Firm", firmEmail: null, userId: "u1", role: "owner" as const };

const bodyOf = (req: IncomingMessage) => new Promise<string>((res) => { const c: Buffer[] = []; req.on("data", (d) => c.push(d)); req.on("end", () => res(Buffer.concat(c).toString("utf8"))); });
const listen = (s: Server) => new Promise<string>((res) => s.listen(0, "127.0.0.1", () => res(`http://127.0.0.1:${(s.address() as { port: number }).port}`)));

describe("versions and the offer", () => {
  it("compares versions the way people read them", () => {
    expect(connector.compareVersions("1.10.0", "1.9.2")).toBe(1);
    expect(connector.compareVersions("1.6.0", "1.6.0")).toBe(0);
    expect(connector.compareVersions("1.6.0", "2.0.0")).toBe(-1);
    expect(connector.compareVersions("banana", "1.0.0")).toBe(-1);
  });
  it("decides up to date, available or required, and ignores a half-filled offer", () => {
    expect(connector.updateDecision("1.7.0", { latest_version: "1.7.0" }).state).toBe("up_to_date");
    expect(connector.updateDecision("1.7.0", { latest_version: "1.8.0", download_url: "https://www.fynhelp.com/d/x", sha256: SHA })).toMatchObject({ state: "available", offer: { version: "1.8.0" } });
    expect(connector.updateDecision("1.7.0", { latest_version: "1.8.0" })).toMatchObject({ state: "available", offer: null });
    expect(connector.updateDecision("1.7.0", { latest_version: "1.8.0", min_version: "1.7.5" }).state).toBe("required");
  });
  it("the server offers a download only when every part is valid and on FynHelp's own site", () => {
    const ok = { CONNECTOR_LATEST_VERSION: "1.8.0", CONNECTOR_MIN_VERSION: "1.6.0", CONNECTOR_DOWNLOAD_URL: "https://www.fynhelp.com/downloads/FynHelp-Connector-Setup.exe", CONNECTOR_SHA256: SHA };
    expect(updateOffer(ok)).toEqual({ latest_version: "1.8.0", min_version: "1.6.0", download_url: ok.CONNECTOR_DOWNLOAD_URL, sha256: SHA });
    expect(updateOffer({ ...ok, CONNECTOR_DOWNLOAD_URL: "https://evil.example/x.exe" })).toEqual({ latest_version: "1.8.0", min_version: "1.6.0" });
    expect(updateOffer({ ...ok, CONNECTOR_DOWNLOAD_URL: "http://www.fynhelp.com/x.exe" }).download_url).toBeUndefined();
    expect(updateOffer({ ...ok, CONNECTOR_SHA256: "abc" }).sha256).toBeUndefined();
    expect(updateOffer({})).toEqual({});
  });
  it("refuses a download address that is not FynHelp's own", () => {
    expect(connector.downloadAllowed("https://www.fynhelp.com/d/x", "https://www.fynhelp.com")).toBe(true);
    expect(connector.downloadAllowed("https://evil.example/d/x", "https://www.fynhelp.com")).toBe(false);
    expect(connector.downloadAllowed("http://www.fynhelp.com/d/x", "https://www.fynhelp.com")).toBe(false);
    expect(connector.downloadAllowed("https://fynhelp.com.evil.example/x", "https://www.fynhelp.com")).toBe(false);
  });
});

describe("the connector against a fake Tally and a fake FynHelp", { timeout: 40_000 }, () => {
  let tally: Server, app: Server, tallyUrl = "", appUrl = "";
  let offer: Record<string, unknown> = {};
  let served: Buffer = NEW_BUILD;
  const calls: string[] = [];
  // The real pairing and check-in code, over HTTP.
  const world = memoryDb({ ca_tally_connectors: [], ca_tally_companies: [] });

  beforeAll(async () => {
    tally = createServer(async (req, res) => {
      const b = await bodyOf(req);
      res.setHeader("content-type", "text/xml");
      if (b.includes("FynHelpCompanies")) return res.end('<ENVELOPE><BODY><DATA><COLLECTION><COMPANY NAME="Acme Traders"><NAME>Acme Traders</NAME></COMPANY></COLLECTION></DATA></BODY></ENVELOPE>');
      res.end("<RESPONSE>Unknown Request, cannot be processed</RESPONSE>");
    });
    app = createServer(async (req, res) => {
      const b = await bodyOf(req);
      calls.push(req.url ?? "");
      const t = await import("@/lib/practice/tallyConnector.server");
      res.setHeader("content-type", "application/json");
      const url = req.url ?? "";
      if (url.startsWith("/dl/")) return res.end(served);
      if (url.startsWith("/api/public/tally-pair")) {
        const j = JSON.parse(b);
        const r = await t.redeemPairing(world.db, j.code, j.host_name, j.agent_version);
        res.statusCode = r.ok ? 200 : r.status;
        return res.end(JSON.stringify(r.ok ? { token: r.token, name: r.name } : { error: r.error }));
      }
      const connectorRow = await t.authConnector(world.db, req.headers.authorization ?? null);
      if (!connectorRow) { res.statusCode = 401; return res.end(JSON.stringify({ error: "Unknown or revoked connector token" })); }
      if (url.startsWith("/api/public/tally-hello")) return res.end(JSON.stringify({ ...(await t.hello(world.db, connectorRow, JSON.parse(b))), ...offer }));
      return res.end(JSON.stringify({ status: "synced", note: "ok", pending: [] }));
    });
    tallyUrl = await listen(tally);
    appUrl = await listen(app);
  });
  afterAll(() => { tally.close(); app.close(); });

  const spawnConnector = (dir: string, ...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const p = spawn(process.execPath, [join(process.cwd(), "public/downloads/fynhelp-tally-connector.mjs"), ...args], { cwd: dir });
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (out += d));
      p.on("close", (code) => resolve({ code, out }));
    });

  /** Pairs a fresh PC with a real code, then returns its folder. */
  async function pairedPc() {
    offer = {};
    const dir = mkdtempSync(join(tmpdir(), "fyn-pc-"));
    const t = await import("@/lib/practice/tallyConnector.server");
    const made = await t.createPairing(world.db, ctx, "Office PC");
    const r = await spawnConnector(dir, "--pair", made.code, "--server", appUrl, "--config", join(dir, "fynhelp-connector.json"), "--once");
    expect(existsSync(join(dir, "fynhelp-connector.json")), r.out).toBe(true);
    const cfgFile = join(dir, "fynhelp-connector.json");
    const cfg = JSON.parse(readFileSync(cfgFile, "utf8"));
    cfg.tallyUrl = tallyUrl;
    writeFileSync(cfgFile, JSON.stringify(cfg));
    return { dir, cfgFile, token: cfg.token as string };
  }

  it("pairing end to end: a code becomes a saved token, the code cannot be used twice, and the first check-in registers the version", async () => {
    const t = await import("@/lib/practice/tallyConnector.server");
    const dir = mkdtempSync(join(tmpdir(), "fyn-pc-"));
    const made = await t.createPairing(world.db, ctx, "Front desk PC");
    const cfgFile = join(dir, "fynhelp-connector.json");
    const ok = await spawnConnector(dir, "--pair", made.code, "--server", appUrl, "--config", cfgFile, "--once");
    expect(existsSync(cfgFile), ok.out).toBe(true);
    expect(ok.out).toMatch(/Paired as "Front desk PC"/);
    const cfg = JSON.parse(readFileSync(cfgFile, "utf8"));
    expect(cfg.token).toMatch(/^fyn_tc_/);
    // The same code again: its own plain message, and nothing saved.
    const dir2 = mkdtempSync(join(tmpdir(), "fyn-pc-"));
    const again = await spawnConnector(dir2, "--pair", made.code, "--server", appUrl, "--config", join(dir2, "fynhelp-connector.json"), "--once");
    expect(again.code).toBe(2);
    expect(existsSync(join(dir2, "fynhelp-connector.json"))).toBe(false);
    // The first check-in.
    cfg.tallyUrl = tallyUrl;
    writeFileSync(cfgFile, JSON.stringify(cfg));
    const run = await spawnConnector(dir, "--once", "--config", cfgFile);
    expect(run.code, run.out).toBe(0);
    const row = (world.tables["ca_tally_connectors"] as Record<string, unknown>[]).find((r) => r["agent_version"] === connector.VERSION);
    expect(row).toBeTruthy();
    expect(row!["last_seen_at"]).toBeTruthy();
    // No token anywhere the installer or support would read.
    expect(ok.out).not.toContain(cfg.token);
    expect(run.out).not.toContain(cfg.token);
  });

  it("stages a newer build only after its checksum matches, and writes a status file the tray can show", async () => {
    const pc = await pairedPc();
    offer = { latest_version: "1.8.0", min_version: "1.0.0", download_url: `${appUrl}/dl/connector.exe`, sha256: SHA };
    served = NEW_BUILD;
    const r = await spawnConnector(pc.dir, "--once", "--config", pc.cfgFile);
    expect(r.code, r.out).toBe(0);
    const staged = JSON.parse(readFileSync(join(pc.dir, "update", "staged.json"), "utf8"));
    expect(staged).toMatchObject({ version: "1.8.0", sha256: SHA, signatureChecked: false });
    expect(readFileSync(staged.file).equals(NEW_BUILD)).toBe(true);
    const status = JSON.parse(readFileSync(join(pc.dir, "fynhelp-connector-status.json"), "utf8"));
    expect(status).toMatchObject({ schema: 1, version: connector.VERSION, tray: "green", update: { state: "staged", latest: "1.8.0" }, internet: { reachable: true }, tally: { reachable: true, companies: ["Acme Traders"] } });
    expect(status.lastCheckIn).toBeTruthy();
    // The status and the staged record never hold the token.
    expect(JSON.stringify(status)).not.toContain(pc.token);
    expect(JSON.stringify(staged)).not.toContain(pc.token);
  });

  it("throws away a download whose checksum does not match", async () => {
    const pc = await pairedPc();
    offer = { latest_version: "1.8.0", min_version: "1.0.0", download_url: `${appUrl}/dl/connector.exe`, sha256: SHA };
    served = Buffer.from("tampered build");
    const r = await spawnConnector(pc.dir, "--once", "--config", pc.cfgFile);
    expect(r.out).toMatch(/does not match the checksum/);
    expect(existsSync(join(pc.dir, "update", "staged.json"))).toBe(false);
    expect(JSON.parse(readFileSync(join(pc.dir, "fynhelp-connector-status.json"), "utf8")).update.state).toBe("failed");
  });

  it("does not download from an address that is not FynHelp's", async () => {
    const pc = await pairedPc();
    offer = { latest_version: "1.8.0", min_version: "1.0.0", download_url: "https://evil.example/x.exe", sha256: SHA };
    const r = await spawnConnector(pc.dir, "--once", "--config", pc.cfgFile);
    expect(r.out).toMatch(/not on FynHelp's own site/);
    expect(existsSync(join(pc.dir, "update"))).toBe(false);
  });

  it("below the lowest accepted version, writing into Tally stops and the status says why", async () => {
    const pc = await pairedPc();
    offer = { latest_version: "9.9.9", min_version: "9.0.0" };
    calls.length = 0;
    const r = await spawnConnector(pc.dir, "--once", "--config", pc.cfgFile);
    expect(r.out).toMatch(/older than the lowest FynHelp accepts/);
    const status = JSON.parse(readFileSync(join(pc.dir, "fynhelp-connector-status.json"), "utf8"));
    expect(status.update).toMatchObject({ state: "required", min: "9.0.0" });
    expect(status.writingIntoTally).toBe(false);
    expect(calls.some((c) => c.startsWith("/api/public/tally-outbox"))).toBe(false);
  });

  it("the tray goes amber when Tally is closed and red when nothing answers", async () => {
    const pc = await pairedPc();
    offer = {};
    const cfg = JSON.parse(readFileSync(pc.cfgFile, "utf8"));
    cfg.tallyUrl = "http://127.0.0.1:9";
    writeFileSync(pc.cfgFile, JSON.stringify(cfg));
    await spawnConnector(pc.dir, "--once", "--config", pc.cfgFile);
    const amber = JSON.parse(readFileSync(join(pc.dir, "fynhelp-connector-status.json"), "utf8"));
    expect(amber.tray).toBe("amber");
    expect(amber.summary).toMatch(/Cannot reach TallyPrime/);
    cfg.server = "http://127.0.0.1:9";
    writeFileSync(pc.cfgFile, JSON.stringify(cfg));
    await spawnConnector(pc.dir, "--once", "--config", pc.cfgFile);
    const red = JSON.parse(readFileSync(join(pc.dir, "fynhelp-connector-status.json"), "utf8"));
    expect(red.tray).toBe("red");
    expect(red.internet.reachable).toBe(false);
  });
});
