import { execFile } from "node:child_process";
import { constants, promises as fs } from "node:fs";
import { homedir, userInfo } from "node:os";
import * as path from "node:path";
import { errorMessage, expandHome } from "./vault";

export { expandHome };

/** Rex's macOS bundle identifier; `open -b` finds the app wherever it lives. */
const REX_BUNDLE_ID = "com.superlogical.rex";

/** Where the Rex app keeps its CLI. It does not install one on PATH. */
const REX_BUNDLED_CLI = path.join(
  homedir(),
  "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex",
);

/** Rex's macOS preferences plist, read with `plutil -extract` for two small keys. */
const REX_PLIST = path.join(
  homedir(),
  "Library/Preferences",
  `${REX_BUNDLE_ID}.plist`,
);

/** The label Rex gives the Quick Terminal's session. */
const QUICK_TERMINAL_LABEL = "quick-terminal";

const COMMAND_TIMEOUT_MS = 10_000;
const SERVER_WAIT_MS = 5_000;
const SERVER_POLL_MS = 200;
const CLIENT_WAIT_MS = 5_000;
const CLIENT_POLL_MS = 200;
// How long a toggle may take to hide an already-visible Quick Terminal before
// we treat it as having stayed up.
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function run(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { env, timeout: COMMAND_TIMEOUT_MS },
      (error, stdout, stderr) => {
        if (error !== null) {
          if (error.killed && error.signal === "SIGTERM") {
            reject(
              new Error(
                `Timed out running ${path.basename(file)} after ${COMMAND_TIMEOUT_MS / 1000}s`,
              ),
            );
            return;
          }
          reject(new Error(stderr.trim() || stdout.trim() || error.message));
        } else {
          resolve(stdout);
        }
      },
    );
  });
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function runJson(
  ctx: Pick<Context, "rex" | "env">,
  args: string[],
): Promise<unknown> {
  return JSON.parse(await run(ctx.rex, args, ctx.env));
}

function currentUsername(): string {
  if (process.env.USER) return process.env.USER;
  try {
    return userInfo().username;
  } catch {
    return "";
  }
}

/**
 * Raycast hands extensions a minimal PATH, so search the user's extra
 * directories and the usual install locations for Homebrew, MacPorts, Nix,
 * mise, asdf, and bob when looking for nvim and rex. The pane itself runs in
 * the user's login-shell environment, so this PATH never reaches it.
 */
export function searchPath(extraPath?: string): string[] {
  const home = homedir();
  const user = currentUsername();
  const candidates = [
    ...(extraPath ?? "").split(":").map((dir) => expandHome(dir.trim())),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/opt/local/bin",
    path.join(home, ".local/bin"),
    path.join(home, "bin"),
    path.join(home, ".nix-profile/bin"),
    ...(user ? [`/etc/profiles/per-user/${user}/bin`] : []),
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
  if (!expanded) return undefined;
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

export function isInside(parent: string, child: string): boolean {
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

/**
 * Start Rex if needed and wait until its server answers.
 * Returns true if this call launched the Rex app.
 */
async function ensureRexServer(
  rex: string,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  try {
    await run(rex, ["ls"], env);
    return false;
  } catch {
    // Not running yet; start the app below.
  }
  try {
    await run("/usr/bin/open", ["-g", "-b", REX_BUNDLE_ID], env);
  } catch (error) {
    throw new Error(`Cannot start Rex: ${errorMessage(error)}`);
  }
  const deadline = Date.now() + SERVER_WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(SERVER_POLL_MS);
    try {
      await run(rex, ["ls"], env);
      return true;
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

function findLocalAppClientId(data: unknown): string | undefined {
  if (!isRecord(data) || !Array.isArray(data.clients)) return undefined;
  const apps: { clientId: string; transport?: string }[] = [];
  for (const item of data.clients) {
    if (!isRecord(item) || typeof item.client_id !== "string") continue;
    const info = isRecord(item.info) ? item.info : undefined;
    if (info?.kind !== "app" || info?.platform !== "macos") continue;
    const principal = isRecord(item.principal) ? item.principal : undefined;
    apps.push({
      clientId: item.client_id,
      transport:
        typeof principal?.transport === "string"
          ? principal.transport
          : undefined,
    });
  }
  return (
    apps.find((client) => client.transport === "unix")?.clientId ??
    apps[0]?.clientId
  );
}

/**
 * The Rex app on this Mac, as a client id for `rex -C`. Other devices (an
 * iPhone, another Mac) may be connected too; the local app is the one on
 * the server's Unix socket. When Rex was just launched, wait briefly for
 * the GUI client to finish connecting after the server comes up.
 */
async function localAppClient(
  ctx: Pick<Context, "rex" | "env">,
  waitMs = 0,
): Promise<string> {
  const deadline = Date.now() + waitMs;
  while (true) {
    const data = await runJson(ctx, ["client", "ls", "--json"]);
    const clientId = findLocalAppClientId(data);
    if (clientId !== undefined) return clientId;
    if (Date.now() >= deadline) {
      throw new Error("The Rex app is not connected. Open Rex and try again.");
    }
    await sleep(CLIENT_POLL_MS);
  }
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
      `Rex refused ${action} (${errorMessage(error)}). Turn on Remote Control in Rex → Settings → Privacy.`,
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

export interface QuickTerminalTarget {
  sessionId?: string;
  windowId?: string;
}

function decodeBase64Json(base64: string | undefined): unknown {
  if (!base64) return undefined;
  try {
    const text = Buffer.from(base64.replace(/\s+/g, ""), "base64").toString(
      "utf8",
    );
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Parse base64 JSON payloads extracted from Rex's QuickTerminal plist keys. */
export function parseQuickTerminalTarget(
  sessionBase64?: string,
  tabBase64?: string,
): QuickTerminalTarget {
  const session = decodeBase64Json(sessionBase64);
  const tab = decodeBase64Json(tabBase64);

  let sessionId: string | undefined;
  if (isRecord(session) && typeof session.sessionID === "string") {
    sessionId = session.sessionID;
  } else if (
    isRecord(tab) &&
    isRecord(tab.sessionID) &&
    typeof tab.sessionID.sessionID === "string"
  ) {
    sessionId = tab.sessionID.sessionID;
  }

  const windowId =
    isRecord(tab) && typeof tab.windowID === "string"
      ? tab.windowID
      : undefined;

  return { sessionId, windowId };
}

async function extractPlistKey(
  keyPath: string,
  env: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  try {
    return (
      await run(
        "/usr/bin/plutil",
        ["-extract", keyPath, "raw", "-o", "-", REX_PLIST],
        env,
      )
    ).trim();
  } catch {
    return undefined;
  }
}

/**
 * The Rex app remembers which session and tab its Quick Terminal shows in
 * its preferences; the CLI has no command for it. Extract just those two keys
 * with `plutil` (~200 bytes each instead of exporting the whole plist).
 * Any failure returns an empty target, and the caller falls back to the
 * session labelled "quick-terminal".
 */
async function readQuickTerminalTarget(
  env: NodeJS.ProcessEnv,
): Promise<QuickTerminalTarget> {
  const [sessionRaw, tabRaw] = await Promise.all([
    extractPlistKey("QuickTerminal\\.session\\.v1", env),
    extractPlistKey("QuickTerminal\\.tab\\.v1", env),
  ]);
  return parseQuickTerminalTarget(sessionRaw, tabRaw);
}

// The Quick Terminal is a panel above normal windows, so it is on screen
// exactly when Rex owns an on-screen window above layer 0. Reading window
// layers needs no Screen Recording or Accessibility permission.
const QUICK_TERMINAL_VISIBLE_JXA = `
ObjC.import("CoreGraphics");
const raw = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0);
const windows = raw ? ObjC.deepUnwrap(ObjC.castRefToObject(raw)) : [];
String(Array.isArray(windows) && windows.some((w) => w.kCGWindowOwnerName === "Rex" && w.kCGWindowLayer > 0));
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
 * it already has focus and otherwise shows and focuses it. Check visibility
 * first so the common case (already hidden) returns immediately after one
 * toggle instead of polling; only poll to detect an accidental hide when
 * the panel was already visible.
 */
async function showQuickTerminal(ctx: Context, client: string): Promise<void> {
  const wasVisible = await isQuickTerminalVisible(ctx.env);
  const toggle = () => appAction(ctx, client, "client.quick_terminal.toggle");
  await toggle();
  if (wasVisible !== true) return;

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

function firstBlockId(data: unknown): string | undefined {
  if (!isRecord(data) || !Array.isArray(data.block_ids)) return undefined;
  return typeof data.block_ids[0] === "string" ? data.block_ids[0] : undefined;
}

/**
 * Open the note as a zoomed pane in the Quick Terminal:
 *
 *   rex split -s <quick terminal> -w <its tab> ... -- nvim <note>
 *   rex zoom  -s <quick terminal> -b <new pane> --on
 *
 * then show the panel. If zooming or showing fails, close the pane we just
 * created so failed attempts leave no orphaned Neovim panes behind.
 */
async function openInQuickTerminal(
  ctx: Context,
  client: string,
): Promise<void> {
  const target = await readQuickTerminalTarget(ctx.env);
  const preferredSession = target.sessionId ?? QUICK_TERMINAL_LABEL;
  const split = (session: string, window?: string) =>
    runJson(ctx, [
      "split",
      "-s",
      session,
      ...(window ? ["-w", window] : []),
      ...paneOptions(ctx),
      ...noteCommand(ctx),
    ]);

  // Try remembered session + tab, then remembered session's active tab, then
  // the fallback "quick-terminal" label in case the stored session id is stale.
  const attempts: { session: string; window?: string }[] = [];
  if (target.windowId !== undefined) {
    attempts.push({ session: preferredSession, window: target.windowId });
  }
  attempts.push({ session: preferredSession });
  if (preferredSession !== QUICK_TERMINAL_LABEL) {
    attempts.push({ session: QUICK_TERMINAL_LABEL });
  }

  let created: unknown;
  let usedSession = preferredSession;
  let lastError: unknown;
  for (const attempt of attempts) {
    try {
      created = await split(attempt.session, attempt.window);
      usedSession = attempt.session;
      lastError = undefined;
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError !== undefined) {
    throw new Error(
      `Cannot open Quick Terminal pane. Open the Quick Terminal in Rex once, then try again. (${errorMessage(lastError)})`,
    );
  }

  const block = firstBlockId(created);
  if (block === undefined) throw new Error("rex split returned no pane");

  try {
    await run(
      ctx.rex,
      ["zoom", "-s", usedSession, "-b", block, "--on"],
      ctx.env,
    );
    await showQuickTerminal(ctx, client);
  } catch (error) {
    await run(
      ctx.rex,
      ["block", "close", "-s", usedSession, block],
      ctx.env,
    ).catch(() => {});
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Session target

function findSessionByLabel(data: unknown, label: string): string | undefined {
  if (!isRecord(data) || !Array.isArray(data.sessions)) return undefined;
  for (const item of data.sessions) {
    if (
      isRecord(item) &&
      item.label === label &&
      typeof item.session_id === "string"
    ) {
      return item.session_id;
    }
  }
  return undefined;
}

/**
 * Open the note in a tab of a dedicated session in the main window:
 *
 *   rex new <label> --window <note> ... -- nvim <note>   (first time only)
 *   rex run -s <session> ... -- nvim <note>              (subsequent notes)
 *   rex -C <app> do session.select session_id=... window_id=...
 *
 * Creating the session directly with the note avoids leaving an idle shell
 * tab behind. If selecting the tab fails, roll back what we just created.
 */
async function openInSession(
  ctx: Context,
  client: string,
  label: string,
): Promise<void> {
  const existing = findSessionByLabel(
    await runJson(ctx, ["ls", "--json"]),
    label,
  );

  let sessionId: string;
  let windowId: string | undefined;
  let createdSession = false;

  if (existing === undefined) {
    const created = await runJson(ctx, [
      "new",
      label,
      "--window",
      ctx.label,
      "--env",
      "QUICK_NOTE=1",
      "-c",
      ctx.vault,
      "--json",
      ...noteCommand(ctx),
    ]);
    if (!isRecord(created) || typeof created.session_id !== "string") {
      throw new Error("rex new returned no session");
    }
    sessionId = created.session_id;
    createdSession = true;
    const firstWindow =
      Array.isArray(created.initial_windows) &&
      isRecord(created.initial_windows[0])
        ? created.initial_windows[0]
        : undefined;
    windowId =
      typeof firstWindow?.window_id === "string"
        ? firstWindow.window_id
        : undefined;
  } else {
    sessionId = existing;
    const tab = await runJson(ctx, [
      "run",
      "-s",
      sessionId,
      ...paneOptions(ctx),
      ...noteCommand(ctx),
    ]);
    windowId =
      isRecord(tab) && typeof tab.window_id === "string"
        ? tab.window_id
        : undefined;
  }

  try {
    const select = [`session_id=${sessionId}`];
    if (windowId) select.push(`window_id=${windowId}`);
    await appAction(ctx, client, "session.select", select);
  } catch (error) {
    if (createdSession) {
      await run(ctx.rex, ["kill", sessionId], ctx.env).catch(() => {});
    } else if (windowId) {
      await run(
        ctx.rex,
        ["window", "close", "-s", sessionId, windowId],
        ctx.env,
      ).catch(() => {});
    }
    throw error;
  }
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

  const startedApp = await ensureRexServer(rex, env);
  // Check the local Rex app client before creating any pane or session so we
  // never leave an orphaned Neovim behind when the app is not connected.
  const client = await localAppClient(
    { rex, env },
    startedApp ? CLIENT_WAIT_MS : 0,
  );

  const ctx: Context = {
    rex,
    env,
    nvim,
    file,
    vault,
    label: path.basename(file).replace(/\.md$/i, ""),
  };
  if (options.target === "session") {
    await openInSession(ctx, client, options.session.trim() || "notes");
  } else {
    await openInQuickTerminal(ctx, client);
  }
}
