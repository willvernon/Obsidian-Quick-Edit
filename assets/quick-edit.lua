-- quick-edit.lua: open a Markdown note in the user's own Neovim inside a
-- floating Rex layer. QUICK_NOTE=1 lets the Neovim config strip coding chrome.
--
-- Shipped with the Raycast extension and run by it as:
--   rex do quick-edit.lua --args '{"file": ..., "cwd": ..., "nvim": ...,
--                                  "target": "quick_terminal" | "session",
--                                  "session": ..., "path_prepend": [...]}'
--
-- target "quick_terminal" (default) opens the note over Rex's Quick Terminal,
-- so the main window keeps whatever session it was on. The extension passes
-- the Quick Terminal's session and window ids, read from Rex's preferences,
-- and shows the panel itself once the layer exists.
--
-- target "session" opens a centered floating layer in a dedicated session
-- and switches the main window to it.
--
-- Rex API calls return (nil, err) instead of raising, so every one is checked.

local TERMINAL = "com.superlogical.terminal.shell"
local QUICK_TERMINAL_LABEL = "quick-terminal"
-- Session target: 65% wide by 75% tall, centered in the window.
local SESSION_BOUNDS = { 0.175, 0.125, 0.65, 0.75 }
-- Quick Terminal target: cover the panel; Rex already sizes and pins it.
local QUICK_TERMINAL_BOUNDS = { 0, 0, 1, 1 }

local function fail(message)
  error("quick-edit: " .. message, 0)
end

local function call(method, args)
  local result, err = rex.call(method, args)
  if result == nil then fail(method .. ": " .. tostring(err)) end
  return result
end

local args = rex.args or {}
local file, cwd = args.file, args.cwd
if type(file) ~= "string" or file == "" then fail("missing file argument") end
if type(cwd) ~= "string" or cwd == "" then fail("missing cwd argument") end

local nvim = args.nvim
if type(nvim) ~= "string" or nvim == "" then nvim = "nvim" end

local session_label = args.session
if type(session_label) ~= "string" or session_label == "" then session_label = "notes" end

local path_prepend = {}
if type(args.path_prepend) == "table" then
  for _, dir in ipairs(args.path_prepend) do
    if type(dir) == "string" and dir ~= "" then table.insert(path_prepend, dir) end
  end
end

local handle = io.open(file, "r")
if handle == nil then fail("cannot read " .. file) end
handle:close()

local function find_session(label)
  for _, session in ipairs(call("session.list").sessions or {}) do
    if session.label == label then return session.session_id end
  end
  return nil
end

local function app_clients()
  local clients = rex.call("client.list", { kinds = { "app" } })
  return (clients or {}).clients or {}
end

local quick_terminal = args.target ~= "session"
local session_id, window_id, bounds

if quick_terminal then
  session_id = args.qt_session
  if type(session_id) ~= "string" or session_id == "" then
    session_id = find_session(QUICK_TERMINAL_LABEL)
  end
  if session_id == nil then
    fail("no Quick Terminal session found; open the Quick Terminal in Rex once")
  end
  call("session.attach", { session_id = session_id })
  local view = call("session.view", { session_id = session_id })
  -- Prefer the window the Quick Terminal shows; fall back to the active one.
  for _, window in ipairs(view.windows or {}) do
    if window.window_id == args.qt_window then window_id = window.window_id end
  end
  window_id = window_id or view.active_window_id
  if window_id == nil then fail("the Quick Terminal session has no window") end
  bounds = QUICK_TERMINAL_BOUNDS
else
  -- Use the session the script runs in when there is one (a Rex keybinding),
  -- otherwise reuse the dedicated notes session, creating it the first time.
  session_id = rex.session_id or find_session(session_label)
  if session_id == nil then
    session_id = call("session.create", { label = session_label }).session_id
  end
  call("session.attach", { session_id = session_id })

  -- A floating layer needs a window. The notes session gets one plain shell,
  -- started in the vault, the first time anything opens it.
  local view = call("session.view", { session_id = session_id })
  if (view.windows or {})[1] == nil then
    call("session.new_window", {
      session_id = session_id,
      window_label = session_label,
      layout = rex.layout.block{ flavor = TERMINAL, options = { cwd = cwd } },
    })
  end
  bounds = SESSION_BOUNDS
end

local name = file:match("([^/]+)$") or file
name = (name:gsub("%.md$", ""))

local layer = call("session.new_layer", {
  session_id = session_id,
  window_id = window_id,
  bounds = bounds,
  focus = true,
  layout = rex.layout.block{
    flavor = TERMINAL,
    label = name,
    options = {
      -- A command array, so spaces and quotes in the path need no escaping.
      -- -n: no swap file; -i NONE: leave shada alone for a throwaway pane.
      command = { nvim, "-n", "-i", "NONE", file },
      shell = "none",
      cwd = cwd,
      env = { QUICK_NOTE = "1" },
      path_prepend = path_prepend,
    },
  },
})

if not quick_terminal then
  -- Show the session in the Rex app. Needs Remote Control in Rex's settings;
  -- without it the pane still opens, unseen.
  for _, client in ipairs(app_clients()) do
    rex.client.perform{
      client_id = client.client_id,
      action = "session.select",
      args = { session_id = session_id },
    }
  end
end

return {
  ok = true,
  session_id = session_id,
  layer_id = layer.layer_id,
  block_id = (layer.block_ids or {})[1],
}
