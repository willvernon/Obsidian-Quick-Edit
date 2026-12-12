import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { homedir, tmpdir } from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import {
  expandHome,
  isInside,
  parseQuickTerminalTarget,
  quickEdit,
  resolveExecutable,
  searchPath,
} from "../src/lib/rex";

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "rex-quick-test-"));
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

describe("expandHome", () => {
  it("expands bare ~ and ~/ prefixes while leaving other paths untouched", () => {
    assert.equal(expandHome("~"), homedir());
    assert.equal(expandHome("~/Notes"), path.join(homedir(), "Notes"));
    assert.equal(expandHome("/abs/path"), "/abs/path");
    assert.equal(expandHome("~other/Notes"), "~other/Notes");
  });
});

describe("isInside", () => {
  it("accepts descendants and rejects parent, traversal, and sibling prefix matches", () => {
    assert.equal(isInside("/vault", "/vault/note.md"), true);
    assert.equal(isInside("/vault", "/vault/sub/note.md"), true);
    assert.equal(isInside("/vault", "/vault"), false);
    assert.equal(isInside("/vault", "/vault/../other.md"), false);
    assert.equal(isInside("/vault", "/vault2/note.md"), false);
  });
});

describe("searchPath", () => {
  it("puts expanded extraPath entries first and deduplicates directories", () => {
    const dirs = searchPath("~/.custom/bin : /opt/homebrew/bin : ");
    assert.equal(dirs[0], path.join(homedir(), ".custom/bin"));
    assert.equal(dirs[1], "/opt/homebrew/bin");
    assert.equal(
      dirs.filter((d) => d === "/opt/homebrew/bin").length,
      1,
    );
    assert.equal(dirs.includes(""), false);
  });
});

describe("resolveExecutable", () => {
  it("resolves executables by PATH order and absolute path, ignoring non-executables", async () => {
    await withTempDir(async (dir) => {
      const first = path.join(dir, "first");
      const second = path.join(dir, "second");
      await fs.mkdir(first);
      await fs.mkdir(second);

      const nonExec = path.join(first, "tool");
      const execFile = path.join(second, "tool");
      await fs.writeFile(nonExec, "#!/bin/sh\n", { mode: 0o644 });
      await fs.writeFile(execFile, "#!/bin/sh\n", { mode: 0o755 });

      assert.equal(await resolveExecutable("tool", [first, second]), execFile);
      assert.equal(await resolveExecutable(execFile, []), execFile);
      assert.equal(await resolveExecutable(nonExec, []), undefined);
      assert.equal(await resolveExecutable(first, []), undefined);
      assert.equal(await resolveExecutable("   ", [first, second]), undefined);
    });
  });
});

describe("parseQuickTerminalTarget", () => {
  it("decodes session and window IDs from base64 plist payloads", () => {
    const sessionB64 = Buffer.from(
      JSON.stringify({ serverID: "srv", sessionID: "session:123" }),
      "utf8",
    ).toString("base64");
    const tabB64 = Buffer.from(
      JSON.stringify({
        sessionID: { serverID: "srv", sessionID: "session:fallback" },
        windowID: "window:456",
      }),
      "utf8",
    ).toString("base64");

    assert.deepEqual(parseQuickTerminalTarget(sessionB64, tabB64), {
      sessionId: "session:123",
      windowId: "window:456",
    });
    assert.deepEqual(parseQuickTerminalTarget(undefined, tabB64), {
      sessionId: "session:fallback",
      windowId: "window:456",
    });
  });

  it("returns empty target on malformed payloads", () => {
    assert.deepEqual(parseQuickTerminalTarget("not-json", "!!!"), {
      sessionId: undefined,
      windowId: undefined,
    });
  });
});

describe("quickEdit boundary validation", () => {
  it("rejects files outside the vault before invoking Rex", async () => {
    await withTempDir(async (base) => {
      const vault = path.join(base, "vault");
      const outside = path.join(base, "outside.md");
      await fs.mkdir(vault);
      await fs.writeFile(outside, "secret");

      await assert.rejects(
        () =>
          quickEdit({
            file: outside,
            vault,
            nvim: "nvim",
            target: "quickTerminal",
            session: "notes",
          }),
        /outside the vault/,
      );
    });
  });

  it("rejects missing files cleanly", async () => {
    await withTempDir(async (vault) => {
      await assert.rejects(
        () =>
          quickEdit({
            file: path.join(vault, "missing.md"),
            vault,
            nvim: "nvim",
            target: "quickTerminal",
            session: "notes",
          }),
        /Cannot resolve/,
      );
    });
  });
});
