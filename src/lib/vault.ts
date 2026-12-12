import { promises as fs } from "node:fs";
import * as path from "node:path";

/** One Markdown file found in the vault. */
export interface VaultNote {
  /** File name without the .md extension. */
  title: string;
  /** Path below the vault root, with .md, using forward slashes. */
  relativePath: string;
  /** Folder path below the vault root; empty for notes at the root. */
  folder: string;
  /** Absolute path on disk. */
  fullPath: string;
  /** Modification time, for sorting and for the preview cache key. */
  mtimeMs: number;
}

/** What the detail pane shows for one note. */
export interface NotePreview {
  /** Markdown body with the YAML frontmatter removed. */
  markdown: string;
  tags: string[];
  aliases: string[];
  /** Set when the file was longer than the read cap. */
  truncated: boolean;
}

const READ_CAP_BYTES = 64 * 1024;
const IGNORED = new Set(["node_modules"]);

/** Walk the vault and return every .md file, newest first. */
export async function scanVault(vaultPath: string): Promise<VaultNote[]> {
  const notes: VaultNote[] = [];
  await walk(vaultPath, "", notes, new Set());
  notes.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return notes;
}

async function walk(
  root: string,
  relative: string,
  notes: VaultNote[],
  visited: Set<string>,
): Promise<void> {
  const directory = path.join(root, relative);
  // Symlinked folders are followed; the real path guards against loops.
  let real;
  try {
    real = await fs.realpath(directory);
  } catch {
    return;
  }
  if (visited.has(real)) return;
  visited.add(real);

  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const name = entry.name;
    if (name.startsWith(".") || IGNORED.has(name)) continue;
    const relativePath = relative ? `${relative}/${name}` : name;
    const fullPath = path.join(root, relativePath);
    let stat;
    try {
      // stat, not the Dirent type, so symlinks resolve to their targets.
      stat = await fs.stat(fullPath);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      await walk(root, relativePath, notes, visited);
    } else if (stat.isFile() && name.toLowerCase().endsWith(".md")) {
      const title = name.slice(0, -3);
      notes.push({
        title,
        relativePath,
        folder: relative,
        fullPath,
        mtimeMs: stat.mtimeMs,
      });
    }
  }
}

const previews = new Map<string, Promise<NotePreview>>();

/** Read one note's body, cached until the file changes on disk. */
export function readPreview(note: VaultNote): Promise<NotePreview> {
  const key = `${note.fullPath}:${note.mtimeMs}`;
  let preview = previews.get(key);
  if (preview === undefined) {
    // Keep only the current version of each note, and forget failures so
    // the next selection retries.
    for (const cached of previews.keys()) {
      if (cached.startsWith(`${note.fullPath}:`)) previews.delete(cached);
    }
    preview = loadPreview(note.fullPath);
    previews.set(key, preview);
    preview.catch(() => previews.delete(key));
  }
  return preview;
}

async function loadPreview(fullPath: string): Promise<NotePreview> {
  const handle = await fs.open(fullPath, "r");
  let bytesRead = 0;
  let size = 0;
  let text = "";
  try {
    const stat = await handle.stat();
    size = stat.size;
    const buffer = Buffer.alloc(Math.min(READ_CAP_BYTES, size));
    bytesRead = (await handle.read(buffer, 0, buffer.length, 0)).bytesRead;
    text = buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }

  const { body, tags, aliases } = splitFrontmatter(text);
  return {
    markdown: body,
    tags,
    aliases,
    truncated: size > bytesRead,
  };
}

interface Frontmatter {
  body: string;
  tags: string[];
  aliases: string[];
}

// A leading --- block is YAML frontmatter. Only tags and aliases are needed;
// everything else is dropped from the preview.
function splitFrontmatter(text: string): Frontmatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (match === null) {
    return { body: text.trimStart(), tags: [], aliases: [] };
  }
  const yaml = match[1];
  return {
    body: text.slice(match[0].length).trimStart(),
    tags: listValue(yaml, "tags"),
    aliases: listValue(yaml, "aliases"),
  };
}

function listValue(yaml: string, key: string): string[] {
  const inline = new RegExp(`^${key}:\\s*\\[(.*)\\]\\s*$`, "m").exec(yaml);
  if (inline !== null) {
    return inline[1]
      .split(",")
      .map((value) => value.trim().replace(/^["']|["']$/g, ""))
      .filter((value) => value.length > 0);
  }
  const block = new RegExp(
    `^${key}:\\s*\\r?\\n((?:[ \\t]*-[ \\t]*.*\\r?\\n?)+)`,
    "m",
  ).exec(yaml);
  if (block !== null) {
    return block[1]
      .split(/\r?\n/)
      .map((line) =>
        line
          .replace(/^[ \t]*-[ \t]*/, "")
          .trim()
          .replace(/^["']|["']$/g, ""),
      )
      .filter((value) => value.length > 0);
  }
  return [];
}

/** Folder segments and name tokens, so the fuzzy search finds subfolders. */
export function keywordsFor(note: VaultNote): string[] {
  const words = new Set<string>();
  for (const segment of note.folder.split("/")) {
    if (segment) words.add(segment);
  }
  for (const token of note.title.split(/[\s\-_.[\]()]+/)) {
    if (token) words.add(token);
  }
  return [...words];
}
