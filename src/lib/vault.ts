import { promises as fs, type Dirent } from "node:fs";
import { homedir } from "node:os";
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
const PREVIEW_CACHE_MAX = 100;
const IGNORED = new Set(["node_modules"]);

export function expandHome(input: string): string {
  if (input === "~") return homedir();
  if (input.startsWith("~/")) return path.join(homedir(), input.slice(2));
  return input;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Walk the vault and return every .md file, newest first. */
export async function scanVault(vaultPath: string): Promise<VaultNote[]> {
  const root = path.resolve(expandHome(vaultPath.trim()));
  // Let root failures propagate so callers can surface missing/unreadable vaults.
  const realRoot = await fs.realpath(root);
  const rootEntries = await fs.readdir(root, { withFileTypes: true });

  const notes: VaultNote[] = [];
  const visited = new Set<string>([realRoot]);
  await walkEntries(root, "", rootEntries, notes, visited);
  notes.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return notes;
}

async function walkDirectory(
  root: string,
  relative: string,
  notes: VaultNote[],
  visited: Set<string>,
): Promise<void> {
  const directory = path.join(root, relative);
  // Symlinked folders are followed; the real path guards against loops.
  let real: string;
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
  await walkEntries(root, relative, entries, notes, visited);
}

async function walkEntries(
  root: string,
  relative: string,
  entries: Dirent[],
  notes: VaultNote[],
  visited: Set<string>,
): Promise<void> {
  await Promise.all(
    entries.map(async (entry) => {
      const name = entry.name;
      if (name.startsWith(".") || IGNORED.has(name)) return;
      const relativePath = relative ? `${relative}/${name}` : name;
      const fullPath = path.join(root, relativePath);

      if (entry.isDirectory()) {
        await walkDirectory(root, relativePath, notes, visited);
        return;
      }

      if (entry.isFile()) {
        if (!name.toLowerCase().endsWith(".md")) return;
        let stat;
        try {
          stat = await fs.stat(fullPath);
        } catch {
          return;
        }
        notes.push({
          title: name.slice(0, -3),
          relativePath,
          folder: relative,
          fullPath,
          mtimeMs: stat.mtimeMs,
        });
        return;
      }

      if (entry.isSymbolicLink()) {
        let stat;
        try {
          stat = await fs.stat(fullPath);
        } catch {
          return;
        }
        if (stat.isDirectory()) {
          await walkDirectory(root, relativePath, notes, visited);
        } else if (stat.isFile() && name.toLowerCase().endsWith(".md")) {
          notes.push({
            title: name.slice(0, -3),
            relativePath,
            folder: relative,
            fullPath,
            mtimeMs: stat.mtimeMs,
          });
        }
      }
    }),
  );
}

const previews = new Map<string, Promise<NotePreview>>();

/** Clear cached note previews (useful on refresh or in tests). */
export function clearPreviewCache(): void {
  previews.clear();
}

/** Read one note's body, cached (bounded LRU) until the file changes on disk. */
export function readPreview(note: VaultNote): Promise<NotePreview> {
  const key = `${note.fullPath}:${note.mtimeMs}`;
  const existing = previews.get(key);
  if (existing !== undefined) {
    // Refresh recency for LRU eviction.
    previews.delete(key);
    previews.set(key, existing);
    return existing;
  }

  // Keep only the current version of each note, and forget failures so
  // the next selection retries.
  const prefix = `${note.fullPath}:`;
  for (const cached of previews.keys()) {
    if (cached.startsWith(prefix)) previews.delete(cached);
  }
  while (previews.size >= PREVIEW_CACHE_MAX) {
    const oldest = previews.keys().next().value;
    if (oldest === undefined) break;
    previews.delete(oldest);
  }

  const preview = loadPreview(note.fullPath);
  previews.set(key, preview);
  preview.catch(() => {
    if (previews.get(key) === preview) previews.delete(key);
  });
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

  const truncated = size > bytesRead;
  if (truncated) {
    // Drop a trailing replacement char if the 64 KB cap split a UTF-8 sequence.
    text = text.replace(/\uFFFD+$/, "");
  }

  const { body, tags, aliases } = splitFrontmatter(text);
  return {
    markdown: body,
    tags,
    aliases,
    truncated,
  };
}

export interface Frontmatter {
  body: string;
  tags: string[];
  aliases: string[];
}

// A leading --- block is YAML frontmatter. Only tags and aliases are needed;
// everything else is dropped from the preview.
export function splitFrontmatter(raw: string): Frontmatter {
  const text = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
  const match = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??---[ \t]*(?:\r?\n|$)/.exec(
    text,
  );
  if (match === null) {
    return { body: text.trimStart(), tags: [], aliases: [] };
  }
  const yaml = match[1] ?? "";
  return {
    body: text.slice(match[0].length).trimStart(),
    tags: listValue(yaml, "tags"),
    aliases: listValue(yaml, "aliases"),
  };
}

function listValue(yaml: string, key: string): string[] {
  if (!yaml) return [];
  const inline = new RegExp(`^${key}:\\s*\\[(.*)\\]\\s*$`, "m").exec(yaml);
  if (inline !== null) {
    return uniqueNonEmpty(
      inline[1]
        .split(",")
        .map((value) => value.trim().replace(/^["']|["']$/g, "")),
    );
  }
  const block = new RegExp(
    `^${key}:\\s*\\r?\\n((?:[ \\t]*-[ \\t]*.*\\r?\\n?)+)`,
    "m",
  ).exec(yaml);
  if (block !== null) {
    return uniqueNonEmpty(
      block[1].split(/\r?\n/).map((line) =>
        line
          .replace(/^[ \t]*-[ \t]*/, "")
          .trim()
          .replace(/^["']|["']$/g, ""),
      ),
    );
  }
  return [];
}

function uniqueNonEmpty(values: string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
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
