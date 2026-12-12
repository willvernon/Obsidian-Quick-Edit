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

/** The label Rex gives the Quick Terminal's session. */
const QUICK_TERMINAL_LABEL = "quick-terminal";

const SERVER_WAIT_MS = 5000;
const SERVER_POLL_MS = 200;
// How long a toggle may take to hide the Quick Terminal before we treat it
// as having stayed up.
const HIDE_WAIT_MS = 500;
const HIDE_POLL_MS = 100;

export interface QuickEditOptions {
  /** The note to open. */
  file: string;
  /** The vault root; the note must be inside it. */
  vault: string;
  /** `nvim`, another command name, or an absolute path. */
  nvim: string;
  /** Where the pane opens. */
  target: "quickTerminal" | "session";
  /** Label of the Rex session for the session target. */
  session: string;
  /** Colon-separated directories searched first for nvim and rex. */
  extraPath?: string;
  /** Optional explicit path to the rex CLI. */
  rexPath?: string;
}

/** What both targets need to open the note. */
interface Context {
  rex: string;
  env: NodeJS.ProcessEnv;
  nvim: string;
  file: string;
  vault: string;
  /** Pane label: the note's name without .md. */
  label: string;
}

// ---------------------------------------------------------------------------
// Small helpers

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

async function runJson<T>(
  ctx: Pick<Context, "rex" | "env">,
  args: string[],
): Promise<T> {
  return JSON.parse(await run(ctx.rex, args, ctx.env)) as T;
}

export function expandHome(input: string): string {
  if (input === "~") return homedir();
  if (input.startsWith("~/")) return path.join(homedir(), input.slice(2));
  return input;
}

/**
 * Raycast hands extensions a minimal PATH, so search the user's extra
 * directories and the usual install locations for Homebrew, MacPorts, Nix,
 * mise, asdf, and bob when looking for nvim and rex. The pane itself runs in
 * the user's login-shell environment, so this PATH never reaches it.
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
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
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

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

// ---------------------------------------------------------------------------
// Rex app and server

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

async function activateRex(env: NodeJS.ProcessEnv): Promise<void> {
  await run("/usr/bin/open", ["-b", REX_BUNDLE_ID], env).catch(() => {
    // Not worth failing over; the pane exists either way.
  });
}

interface ClientList {
  clients?: {
    client_id: string;
    info?: { kind?: string; platform?: string };
    principal?: { transport?: string };
  }[];
}

/**
 * The Rex app on this Mac, as a client id for `rex -C`. Other devices (an
 * iPhone, another Mac) may be connected too; the local app is the one on
 * the server's Unix socket.
 */
async function localAppClient(ctx: Context): Promise<string> {
  const { clients = [] } = await runJson<ClientList>(ctx, [
    "client",
    "ls",
    "--json",
  ]);
  const apps = clients.filter(
    (client) =>
      client.info?.kind === "app" && client.info?.platform === "macos",
  );
  const local =
    apps.find((client) => client.principal?.transport === "unix") ?? apps[0];
  if (local === undefined) {
    throw new Error("The Rex app is not connected. Open Rex and try again.");
  }
  return local.client_id;
}

/** Run an app action. Needs Remote Control in Rex's settings. */
async function appAction(
  ctx: Context,
  client: string,
  action: string,
  args: string[] = [],
): Promise<void> {
  try {
    await run(ctx.rex, ["-C", client, "do", action, ...args], ctx.env);
  } catch (error) {
    throw new Error(
      `Rex refused ${action} (${(error as Error).message}). Turn on Remote Control in Rex → Settings → Privacy.`,
    );
  }
}

/** The command that opens the note: `-- nvim -n -i NONE <note>`. */
function noteCommand(ctx: Context): string[] {
  // -n: no swap file; -i NONE: leave shada alone for a throwaway pane.
  return ["--", ctx.nvim, "-n", "-i", "NONE", ctx.file];
}

/**
 * Options shared by `rex split` and `rex run`. The pane runs in the user's
 * login-shell environment (Rex's default), so it gets their normal PATH;
 * QUICK_NOTE=1 tells their Neovim config this is a throwaway prose pane.
 */
function paneOptions(ctx: Context): string[] {
  return [
    "--label",
    ctx.label,
    "--env",
    "QUICK_NOTE=1",
    "-c",
    ctx.vault,
    "--json",
  ];
}

// ---------------------------------------------------------------------------
// Quick Terminal target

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
 * The Rex app remembers which session and tab its Quick Terminal shows in
 * its preferences; the CLI has no command for it. The tab matters: the panel
 * always shows its remembered tab, so a pane added to any other tab of the
 * session would never appear. Any failure returns an empty target, and the
 * caller falls back to the session labelled "quick-terminal".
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

/**
 * Bring the Quick Terminal up with keyboard focus, over whatever app is in
 * front. The panel takes keyboard focus without activating Rex, so the app
 * you were in stays where it is and Rex's main window is never raised. (Do
 * not activate Rex here: that raises the main window and hides the panel.)
 *
 * Rex's only Quick Terminal action is a toggle, which hides the panel when
 * it already has focus and otherwise shows and focuses it. Launching from
 * Raycast takes focus away from the panel, so one toggle normally shows it;
 * if it hid the panel instead, toggle again to bring it back focused.
 */
async function showQuickTerminal(ctx: Context, client: string): Promise<void> {
  const toggle = () => appAction(ctx, client, "client.quick_terminal.toggle");
  await toggle();
  const deadline = Date.now() + HIDE_WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(HIDE_POLL_MS);
    const visible = await isQuickTerminalVisible(ctx.env);
    if (visible === undefined) return;
    if (!visible) {
      await toggle();
      return;
    }
  }
}

/**
 * Open the note as a zoomed pane in the Quick Terminal:
 *
 *   rex split -s <quick terminal> -w <its tab> ... -- nvim <note>
 *   rex zoom  -s <quick terminal> -b <new pane> --on
 *
 * then show the panel. The zoomed pane fills the panel, but it is an ordinary
 * pane: moving focus to another pane unzooms it, and quitting Neovim closes
 * it and restores the layout. Rex's main window is left alone.
 */
async function openInQuickTerminal(ctx: Context): Promise<void> {
  const target = await readQuickTerminalTarget(ctx.env);
  const session = target.sessionId ?? QUICK_TERMINAL_LABEL;
  const split = (window?: string) =>
    runJson<{ block_ids?: string[] }>(ctx, [
      "split",
      "-s",
      session,
      ...(window ? ["-w", window] : []),
      ...paneOptions(ctx),
      ...noteCommand(ctx),
    ]);

  let created;
  try {
    created = await split(target.windowId);
  } catch (error) {
    if (target.windowId === undefined) {
      throw new Error(
        `No Quick Terminal session found. Open the Quick Terminal in Rex once, then try again. (${(error as Error).message})`,
      );
    }
    // The remembered tab may be gone; use the session's active tab.
    created = await split();
  }
  const block = created.block_ids?.[0];
  if (block === undefined) throw new Error("rex split returned no pane");

  await run(ctx.rex, ["zoom", "-s", session, "-b", block, "--on"], ctx.env);
  await showQuickTerminal(ctx, await localAppClient(ctx));
}

// ---------------------------------------------------------------------------
// Session target

/**
 * Open the note in a new tab of a dedicated session in the main window:
 *
 *   rex new <label>                       (first time only)
 *   rex run -s <session> ... -- nvim <note>
 *   rex -C <app> do session.select session_id=... window_id=...
 *
 * Quitting Neovim closes the tab.
 */
async function openInSession(ctx: Context, label: string): Promise<void> {
  const { sessions = [] } = await runJson<{
    sessions?: { session_id: string; label?: string }[];
  }>(ctx, ["ls", "--json"]);
  let session = sessions.find((s) => s.label === label)?.session_id;
  if (session === undefined) {
    const created = await runJson<{ session_id?: string }>(ctx, [
      "new",
      label,
      "-c",
      ctx.vault,
      "--json",
    ]);
    session = created.session_id;
    if (session === undefined) throw new Error("rex new returned no session");
  }

  const tab = await runJson<{ window_id?: string }>(ctx, [
    "run",
    "-s",
    session,
    ...paneOptions(ctx),
    ...noteCommand(ctx),
  ]);

  const select = ["session_id=" + session];
  if (tab.window_id) select.push("window_id=" + tab.window_id);
  await appAction(ctx, await localAppClient(ctx), "session.select", select);
  await activateRex(ctx.env);
}

// ---------------------------------------------------------------------------

/** Open one note in Neovim in Rex. Rejects with a reason. */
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

  let rex: string | undefined;
  for (const candidate of [options.rexPath?.trim(), REX_BUNDLED_CLI, "rex"]) {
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

  const ctx: Context = {
    rex,
    env,
    nvim,
    file,
    vault,
    label: path.basename(file).replace(/\.md$/i, ""),
  };
  if (options.target === "session") {
    await openInSession(ctx, options.session.trim() || "notes");
  } else {
    await openInQuickTerminal(ctx);
  }
}
