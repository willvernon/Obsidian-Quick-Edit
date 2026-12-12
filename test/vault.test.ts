import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import {
  clearPreviewCache,
  keywordsFor,
  readPreview,
  scanVault,
  splitFrontmatter,
} from "../src/lib/vault";

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "vault-quick-test-"));
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

describe("splitFrontmatter", () => {
  it("returns trimmed body when no frontmatter is present", () => {
    const result = splitFrontmatter("\n\n# Hello\nBody");
    assert.deepEqual(result, { body: "# Hello\nBody", tags: [], aliases: [] });
  });

  it("extracts inline and block lists and deduplicates values", () => {
    const md = [
      "---",
      "title: Ignored",
      'tags: [work, "daily", work, \'notes\']',
      "aliases:",
      "  - First Alias",
      '  - "Second Alias"',
      "  - First Alias",
      "---",
      "",
      "# Body",
    ].join("\n");
    assert.deepEqual(splitFrontmatter(md), {
      body: "# Body",
      tags: ["work", "daily", "notes"],
      aliases: ["First Alias", "Second Alias"],
    });
  });

  it("preserves body before horizontal rules when frontmatter is empty", () => {
    const md = ["---", "---", "# Keep Me", "", "Important", "", "---", "Foot"].join(
      "\n",
    );
    assert.deepEqual(splitFrontmatter(md), {
      body: "# Keep Me\n\nImportant\n\n---\nFoot",
      tags: [],
      aliases: [],
    });
  });

  it("handles UTF-8 BOM and CRLF line endings", () => {
    const md = "\uFEFF---\r\ntags: [bom]\r\n---\r\n\r\nHello\r\n";
    assert.deepEqual(splitFrontmatter(md), {
      body: "Hello\r\n",
      tags: ["bom"],
      aliases: [],
    });
  });
});

describe("scanVault", () => {
  it("rejects when the vault root does not exist", async () => {
    const missing = path.join(tmpdir(), `missing-vault-${Date.now()}`);
    await assert.rejects(() => scanVault(missing));
  });

  it("scans nested markdown notes, ignores hidden/node_modules/non-md, and sorts newest first", async () => {
    await withTempDir(async (vault) => {
      await fs.mkdir(path.join(vault, "sub/deep"), { recursive: true });
      await fs.mkdir(path.join(vault, ".obsidian"), { recursive: true });
      await fs.mkdir(path.join(vault, "node_modules/pkg"), { recursive: true });

      const older = path.join(vault, "Older.md");
      const newer = path.join(vault, "sub/deep/Newer.MD");
      await fs.writeFile(older, "# Older");
      await fs.writeFile(newer, "# Newer");
      await fs.writeFile(path.join(vault, "image.png"), "not md");
      await fs.writeFile(path.join(vault, ".obsidian/hidden.md"), "hidden");
      await fs.writeFile(path.join(vault, "node_modules/pkg/readme.md"), "dep");

      await fs.utimes(older, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
      await fs.utimes(newer, new Date(1_700_000_100_000), new Date(1_700_000_100_000));

      const notes = await scanVault(vault);
      assert.deepEqual(
        notes.map((n) => ({
          title: n.title,
          relativePath: n.relativePath,
          folder: n.folder,
        })),
        [
          {
            title: "Newer",
            relativePath: "sub/deep/Newer.MD",
            folder: "sub/deep",
          },
          { title: "Older", relativePath: "Older.md", folder: "" },
        ],
      );
    });
  });

  it("follows symlinked folders and files without looping or failing on broken symlinks", async () => {
    await withTempDir(async (base) => {
      const vault = path.join(base, "vault");
      const external = path.join(base, "external");
      await fs.mkdir(vault);
      await fs.mkdir(external);

      await fs.writeFile(path.join(external, "Linked.md"), "# Linked");
      await fs.writeFile(path.join(base, "Single.md"), "# Single");
      await fs.symlink(external, path.join(vault, "ext"));
      await fs.symlink(vault, path.join(external, "loop"));
      await fs.symlink(
        path.join(base, "Single.md"),
        path.join(vault, "SingleLink.md"),
      );
      await fs.symlink(
        path.join(base, "does-not-exist.md"),
        path.join(vault, "Broken.md"),
      );

      const notes = await scanVault(vault);
      const paths = notes.map((n) => n.relativePath).sort();
      assert.deepEqual(paths, ["SingleLink.md", "ext/Linked.md"]);
    });
  });
});

describe("readPreview", () => {
  it("strips trailing replacement chars when truncating mid-UTF-8 sequence at 64 KB", async () => {
    clearPreviewCache();
    await withTempDir(async (vault) => {
      // 4-byte emoji repeated so byte 65536 splits a character (65536 % 4 === 0,
      // so prefix with 1 ASCII byte to guarantee a split across the 64 KB cap).
      const content = `a${"🚀".repeat(20_000)}`;
      const fullPath = path.join(vault, "Big.md");
      await fs.writeFile(fullPath, content, "utf8");
      const stat = await fs.stat(fullPath);

      const preview = await readPreview({
        title: "Big",
        relativePath: "Big.md",
        folder: "",
        fullPath,
        mtimeMs: stat.mtimeMs,
      });

      assert.equal(preview.truncated, true);
      assert.equal(preview.markdown.endsWith("\uFFFD"), false);
      assert.ok(preview.markdown.startsWith("a🚀"));
    });
  });

  it("refreshes when mtimeMs changes and forgets rejected reads", async () => {
    clearPreviewCache();
    await withTempDir(async (vault) => {
      const fullPath = path.join(vault, "Dynamic.md");
      const note = {
        title: "Dynamic",
        relativePath: "Dynamic.md",
        folder: "",
        fullPath,
        mtimeMs: 1,
      };

      await assert.rejects(() => readPreview(note));

      await fs.writeFile(fullPath, "Version 1");
      const first = await readPreview(note);
      assert.equal(first.markdown, "Version 1");

      await fs.writeFile(fullPath, "Version 2");
      const second = await readPreview({ ...note, mtimeMs: 2 });
      assert.equal(second.markdown, "Version 2");
    });
  });
});

describe("keywordsFor", () => {
  it("splits folder segments and punctuation-separated title tokens without duplicates", () => {
    const words = keywordsFor({
      title: "2026-12-12_Daily Note (Draft)",
      relativePath: "Projects/Daily/2026-12-12_Daily Note (Draft).md",
      folder: "Projects/Daily",
      fullPath: "/vault/Projects/Daily/2026-12-12_Daily Note (Draft).md",
      mtimeMs: 0,
    });
    assert.deepEqual(words, [
      "Projects",
      "Daily",
      "2026",
      "12",
      "Note",
      "Draft",
    ]);
  });
});
