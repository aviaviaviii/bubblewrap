// newsletter/apps-script.gs runs in Google Apps Script, not Node, so it's loaded into a
// sandbox with stand-ins for SpreadsheetApp, LockService and ContentService.
// Covers the honeypot, email checks, duplicates, the lock, first-run sheet setup
// and JSON replies that never echo the email.
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const code = readFileSync("newsletter/apps-script.gs", "utf8");

function sandbox({ existingSheet = true } = {}) {
  const rows: unknown[][] = existingSheet ? [["signed up", "email", "page"]] : [];
  let sheetExists = existingSheet;
  const lock = { waited: 0, released: 0 };
  let flushed = 0;
  const sheet = {
    frozen: 0,
    getLastRow: () => rows.length,
    getRange: (r: number, c: number, n: number) => ({ getValues: () => rows.slice(r - 1, r - 1 + n).map((row) => [row[c - 1]]) }),
    appendRow: (row: unknown[]) => rows.push(row),
    setFrozenRows: (n: number) => (sheet.frozen = n),
  };
  const ctx: Record<string, any> = {
    SpreadsheetApp: {
      flush: () => {
        flushed += 1;
      },
      getActiveSpreadsheet: () => ({
        getSheetByName: (name: string) => (sheetExists && name === "signups" ? sheet : null),
        insertSheet: (name: string) => {
          expect(name).toBe("signups");
          sheetExists = true;
          return sheet;
        },
      }),
    },
    LockService: { getScriptLock: () => ({ waitLock: () => lock.waited++, releaseLock: () => lock.released++ }) },
    ContentService: {
      MimeType: { TEXT: "text/plain", JSON: "application/json" },
      createTextOutput: (t: string) => ({ text: t, setMimeType(m: string) { return { text: t, mime: m }; } }),
    },
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  const post = (parameter: Record<string, string>) => ctx.doPost({ parameter });
  const json = (res: { text: string; mime: string }) => ({ ...res, body: JSON.parse(res.text) as Record<string, unknown> });
  return { ctx, rows, sheet, lock, get flushed() { return flushed; }, post, json };
}

let s: ReturnType<typeof sandbox>;
beforeEach(() => (s = sandbox()));

describe("newsletter Apps Script", () => {
  it("GET says it's open", () => {
    expect(s.ctx.doGet()).toEqual({ text: "bubblewrap signups are open", mime: "text/plain" });
  });

  it("adds a signup with the time, the lowercased email and the page, then replies {ok: true}", () => {
    const res = s.json(s.post({ email: "  Reader@Example.COM ", page: "/live" }));
    expect(res.mime).toBe("application/json");
    expect(res.body).toEqual({ ok: true });
    expect(res.text).not.toMatch(/reader@example\.com/i);
    expect(res.body).not.toHaveProperty("email");
    expect(s.rows).toHaveLength(2);
    expect(s.flushed).toBe(1);
    const [time, email, page] = s.rows[1];
    expect(Object.prototype.toString.call(time)).toBe("[object Date]"); // made in the sandbox, so not instanceof Date
    expect([email, page]).toEqual(["reader@example.com", "/live"]);
  });

  it("skips duplicates, whatever their case, and still replies {ok: true}", () => {
    expect(s.json(s.post({ email: "a@b.co" })).body).toEqual({ ok: true });
    expect(s.json(s.post({ email: "A@B.CO" })).body).toEqual({ ok: true });
    expect(s.rows).toHaveLength(2);
    expect(s.flushed).toBe(1);
  });

  it("ignores bots that fill the honeypot, and still answers {ok: true}", () => {
    const res = s.json(s.post({ email: "bot@spam.co", website: "http://spam" }));
    expect(res.body).toEqual({ ok: true });
    expect(res.text).not.toMatch(/bot@spam\.co/i);
    expect(res.body).not.toHaveProperty("email");
    expect(s.rows).toHaveLength(1);
    expect(s.flushed).toBe(0);
  });

  it.each(["", "no-at-sign", "a@b", "a b@c.de", "@b.co", "a@"])("refuses %j", (email) => {
    const res = s.json(s.post({ email }));
    expect(res.body).toEqual({ ok: false, error: "invalid_email" });
    expect(res.body).not.toHaveProperty("email");
    if (email) expect(res.text).not.toContain(email);
    expect(s.rows).toHaveLength(1);
  });

  it("refuses emails over 254 characters", () => {
    expect(s.json(s.post({ email: `${"a".repeat(250)}@b.co` })).body).toEqual({ ok: false, error: "invalid_email" });
  });

  it("cuts the page field to 200 characters", () => {
    s.post({ email: "a@b.co", page: "/".repeat(500) });
    expect(String(s.rows[1][2])).toHaveLength(200);
  });

  it("takes the lock and always releases it", () => {
    s.post({ email: "a@b.co" });
    expect(s.lock).toEqual({ waited: 1, released: 1 });
  });

  it("replies write_failed and releases the lock if the sheet throws", () => {
    s.sheet.appendRow = () => {
      throw new Error("quota");
    };
    const res = s.json(s.post({ email: "a@b.co" }));
    expect(res.body).toEqual({ ok: false, error: "write_failed" });
    expect(res.body).not.toHaveProperty("email");
    expect(res.text).not.toMatch(/quota|a@b\.co/i);
    expect(s.lock.released).toBe(1);
    expect(s.rows).toHaveLength(1);
  });

  it("replies write_failed if the lock cannot be taken", () => {
    s = sandbox();
    s.ctx.LockService.getScriptLock = () => ({
      waitLock: () => {
        throw new Error("timeout");
      },
      releaseLock: () => {
        s.lock.released++;
      },
    });
    // Re-evaluate? The script already bound doPost to the old LockService.
    // Override on the context used by doPost: doPost closes over LockService from ctx,
    // so changing ctx.LockService should work if doPost looks up LockService at call time
    // (it does: LockService.getScriptLock()).
    const res = s.json(s.ctx.doPost({ parameter: { email: "a@b.co" } }));
    expect(res.body).toEqual({ ok: false, error: "write_failed" });
    expect(s.rows).toHaveLength(1);
  });

  it("creates the signups tab with headers on the first signup", () => {
    s = sandbox({ existingSheet: false });
    expect(s.json(s.post({ email: "first@b.co" })).body).toEqual({ ok: true });
    expect(s.rows[0]).toEqual(["signed up", "email", "page"]);
    expect(s.rows[1][1]).toBe("first@b.co");
    expect(s.sheet.frozen).toBe(1);
    expect(s.flushed).toBe(1);
  });

  it("copes with a request that has no parameters", () => {
    expect(s.json(s.ctx.doPost(undefined)).body).toEqual({ ok: false, error: "invalid_email" });
  });
});
