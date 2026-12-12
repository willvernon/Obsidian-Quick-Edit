import { environment } from "@raycast/api";
import { execFile } from "node:child_process";
import { constants, promises as fs } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";

/** Rex's macOS bundle identifier; `open -b` finds the app wherever it lives. */
const REX_BUNDLE_ID = "com.superlogical.rex";

/** Where the Rex app keeps its CLI. It does not install one on PATH. */
const REX_BUNDLED_CLI = path.join(
  homedir(),
  "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex",
);

const SYSTEM_DIRS = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

const SERVER_WAIT_MS = 5000;
const SERVER_POLL_MS = 200;
const ACTIVATE_WAIT_MS = 300;
// How long a toggle may take to hide the Quick Terminal before we treat it
// as having stayed up.
const HIDE_WAIT_MS = 500;

export interface QuickEditOptions {
  /** The note to open. */
  file: string;
  /** The vault root; the note must be inside it. */
  vault: string;
  /** `nvim`, another command name, or an absolute path. */
  nvim: string;
  /** Where the pane opens. */
  target: "quickTerminal" | "session";
  /** Label of the Rex session that hosts the pane, for the session target. */
  session: string;
  /** Colon-separated directories searched before the defaults. */
  extraPath?: string;
  /** Optional explicit path to the rex CLI. */
  rexPath?: string;
}

interface QuickTerminalTarget {
  sessionId?: string;
  windowId?: string;
}

/** Decode one JSON-in-data value from an exported preferences plist. */
function plistJson(plist: string, key: string): unknown {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(
    `<key>${escaped}</key>\\s*<data>([\\s\\S]*?)</data>`,
  ).exec(plist);
  if (match === null) return undefined;
  try {
    const text = Buffer.from(match[1].replace(/\s+/g, ""), "base64").toString(
      "utf8",
    );
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The Rex app remembers which session and window its Quick Terminal shows in
 * its preferences. The API has no call for it, so read them from there. Any
 * failure returns an empty target, and the script falls back to the session
 * labelled "quick-terminal".
 */
async function readQuickTerminalTarget(
  env: NodeJS.ProcessEnv,
): Promise<QuickTerminalTarget> {
  let plist: string;
  try {
    plist = await run("/usr/bin/defaults", ["export", REX_BUNDLE_ID, "-"], env);
  } catch {
    return {};
  }
  const session = plistJson(plist, "QuickTerminal.session.v1") as
    { sessionID?: unknown } | undefined;
  const tab = plistJson(plist, "QuickTerminal.tab.v1") as
    { windowID?: unknown } | undefined;
  return {
    sessionId:
      typeof session?.sessionID === "string" ? session.sessionID : undefined,
    windowId: typeof tab?.windowID === "string" ? tab.windowID : undefined,
  };
}

// The Quick Terminal is a panel above normal windows, so it is on screen
// exactly when Rex owns an on-screen window above layer 0. Reading window
// layers needs no Screen Recording or Accessibility permission.
const QUICK_TERMINAL_VISIBLE_JXA = `
ObjC.import("CoreGraphics");
const windows = ObjC.deepUnwrap(ObjC.castRefToObject(
  $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0)));
String(windows.some((w) => w.kCGWindowOwnerName === "Rex" && w.kCGWindowLayer > 0));
`;

/** Whether the Quick Terminal is on screen, or undefined if unknown. */
async function isQuickTerminalVisible(
  env: NodeJS.ProcessEnv,
): Promise<boolean | undefined> {
  try {
    const out = await run(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", QUICK_TERMINAL_VISIBLE_JXA],
      env,
    );
    return out.trim() === "true";
  } catch {
    return undefined;
  }
}

const TOGGLE_QUICK_TERMINAL_LUA = `
local clients = rex.call("client.list", { kinds = { "app" } })
for _, client in ipairs((clients or {}).clients or {}) do
  rex.client.perform{ client_id = client.client_id, action = "client.quick_terminal.toggle" }
end
`;

/**
 * Bring the Quick Terminal up with keyboard focus. Rex only offers a
 * toggle, and it is focus-aware: with Rex active it hides a focused panel
 * and otherwise shows and focuses it. Rex is already active (see quickEdit),
 * but the panel may or may not have focus, so toggle once, and if that hid
 * the panel, toggle again to bring it back focused.
 */
async function showQuickTerminal(
  rex: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const toggle = () => run(rex, ["do", "-e", TOGGLE_QUICK_TERMINAL_LUA], env);
  await toggle();
  const deadline = Date.now() + HIDE_WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(SERVER_POLL_MS / 2);
    const visible = await isQuickTerminalVisible(env);
    if (visible === undefined) return;
    if (!visible) {
      await toggle();
      return;
    }
  }
}

export function expandHome(input: string): string {
  if (input === "~") return homedir();
  if (input.startsWith("~/")) return path.join(homedir(), input.slice(2));
  return input;
}

/**
 * GUI apps hand their children a minimal PATH, so rebuild one from the
 * user's extra directories, the inherited PATH, and the usual install
 * locations for Homebrew, MacPorts, Nix, mise, asdf, and bob.
 */
export function searchPath(extraPath?: string): string[] {
  const home = homedir();
  const user = process.env.USER ?? "";
  const candidates = [
    ...(extraPath ?? "").split(":").map((dir) => expandHome(dir.trim())),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/opt/local/bin",
    path.join(home, ".local/bin"),
    path.join(home, "bin"),
    path.join(home, ".nix-profile/bin"),
    `/etc/profiles/per-user/${user}/bin`,
    "/run/current-system/sw/bin",
    "/nix/var/nix/profiles/default/bin",
    path.join(home, ".local/share/mise/shims"),
    path.join(home, ".asdf/shims"),
    path.join(home, ".local/share/bob/nvim-bin"),
    ...(process.env.PATH ?? "").split(":"),
    ...SYSTEM_DIRS,
  ];
  return [...new Set(candidates.filter((dir) => dir.length > 0))];
}

async function isExecutable(file: string): Promise<boolean> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) return false;
    await fs.access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function existingDirs(dirs: string[]): Promise<string[]> {
  const found: string[] = [];
  for (const dir of dirs) {
    try {
      if ((await fs.stat(dir)).isDirectory()) found.push(dir);
    } catch {
      // Skip directories that do not exist.
    }
  }
  return found;
}

/** Resolve a command name or path to an absolute executable, or undefined. */
export async function resolveExecutable(
  command: string,
  dirs: string[],
): Promise<string | undefined> {
  const expanded = expandHome(command.trim());
  if (expanded.includes("/")) {
    const absolute = path.resolve(expanded);
    return (await isExecutable(absolute)) ? absolute : undefined;
  }
  for (const dir of dirs) {
    const candidate = path.join(dir, expanded);
    if (await isExecutable(candidate)) return candidate;
  }
  return undefined;
}

function run(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { env }, (error, stdout, stderr) => {
      if (error !== null) {
        reject(new Error(stderr.trim() || stdout.trim() || error.message));
      } else {
        resolve(stdout);
      }
    });
  });
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Start Rex if needed and wait until its server answers. */
async function ensureRexServer(
  rex: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  try {
    await run(rex, ["ls"], env);
    return;
  } catch {
    // Not running yet; start the app below.
  }
  try {
    await run("/usr/bin/open", ["-g", "-b", REX_BUNDLE_ID], env);
  } catch (error) {
    throw new Error(`Cannot start Rex: ${(error as Error).message}`);
  }
  const deadline = Date.now() + SERVER_WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(SERVER_POLL_MS);
    try {
      await run(rex, ["ls"], env);
      return;
    } catch {
      // Keep waiting.
    }
  }
  throw new Error(
    `Rex server did not answer within ${SERVER_WAIT_MS / 1000} seconds`,
  );
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/** Open one note in a floating Neovim layer in Rex. Rejects with a reason. */
export async function quickEdit(options: QuickEditOptions): Promise<void> {
  const file = path.resolve(expandHome(options.file));
  const vault = path.resolve(expandHome(options.vault));
  const realFile = await fs.realpath(file).catch(() => {
    throw new Error(`Cannot resolve ${file}`);
  });
  const realVault = await fs.realpath(vault).catch(() => {
    throw new Error(`Cannot resolve the vault ${vault}`);
  });
  // Accept the note if it sits in the vault either as written (it may be
  // inside a symlinked folder) or after resolving links.
  if (!isInside(vault, file) && !isInside(realVault, realFile)) {
    throw new Error(`The note is outside the vault: ${file}`);
  }

  const dirs = searchPath(options.extraPath);
  const env = { ...process.env, PATH: dirs.join(":") };

  const rexCandidates = [options.rexPath?.trim(), REX_BUNDLED_CLI, "rex"];
  let rex: string | undefined;
  for (const candidate of rexCandidates) {
    if (!candidate) continue;
    rex = await resolveExecutable(candidate, dirs);
    if (rex !== undefined) break;
  }
  if (rex === undefined) {
    throw new Error("Rex CLI not found. Is Rex installed?");
  }

  const nvimCommand = options.nvim.trim() || "nvim";
  const nvim = await resolveExecutable(nvimCommand, dirs);
  if (nvim === undefined) {
    throw new Error(
      `Cannot find ${nvimCommand}. Set Neovim Command or Extra PATH in the extension preferences.`,
    );
  }

  await ensureRexServer(rex, env);

  const quickTerminal = options.target !== "session";
  let quickTerminalArgs = {};
  if (quickTerminal) {
    // Rex's toggle only gives the panel keyboard focus while Rex is the
    // active app; from another app it leaves a visible panel unfocused.
    // Activate Rex first; showQuickTerminal toggles once the layer exists.
    await run("/usr/bin/open", ["-b", REX_BUNDLE_ID], env).catch(() => {
      // Still worth trying; the panel just may not get focus.
    });
    await sleep(ACTIVATE_WAIT_MS);
    const target = await readQuickTerminalTarget(env);
    quickTerminalArgs = {
      qt_session: target.sessionId,
      qt_window: target.windowId,
    };
  }

  const script = path.join(environment.assetsPath, "quick-edit.lua");
  const payload = JSON.stringify({
    file,
    cwd: vault,
    nvim,
    target: quickTerminal ? "quick_terminal" : "session",
    ...quickTerminalArgs,
    session: options.session.trim() || "notes",
    // The pane's shell already has the system directories; prepend only the
    // user and package-manager ones that exist, so plugins find their tools.
    path_prepend: await existingDirs(
      dirs.filter((dir) => !SYSTEM_DIRS.includes(dir)),
    ),
  });
  await run(rex, ["do", script, "--args", payload], env);

  if (quickTerminal) {
    await showQuickTerminal(rex, env);
    return;
  }

  // Bring Rex to the front now that the pane exists.
  await run("/usr/bin/open", ["-b", REX_BUNDLE_ID], env).catch(() => {
    // The pane is open; failing to raise the window is not worth a toast.
  });
}
