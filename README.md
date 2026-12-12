# Vault Quick

Search a local Obsidian vault from Raycast, read the note in the detail pane, and
edit it in a floating Neovim pane over Rex. No Obsidian window, no local HTTP
server, nothing leaves the machine.

```
Raycast: Search Notes              Rex                          Neovim
List isShowingDetail   ──Enter──▶  floating layer, 65%×75%  ──▶  your own config, QUICK_NOTE=1
reads .md from disk                rex-quick-edit → Lua           no chrome, note rendering
```

The pane runs your normal Neovim config, so colorscheme, keymaps, and markdown
plugins are the ones you already use. `QUICK_NOTE=1` tells the config it is a
throwaway prose window, not a coding session.

| Piece | Path |
| --- | --- |
| Rex script | `~/.config/rex/scripts/quick-edit.lua` |
| Bridge executable | `~/.local/bin/rex-quick-edit` |
| Raycast extension | this folder |
| Neovim hooks | `~/.config/nvim` (see below) |

## Requirements

- macOS, Raycast, Rex 1.x (the `rex` CLI ships inside the Rex app).
- Neovim 0.12+ with your config. This flow was built against the LazyVim config
  in `~/DotFiles`; any config works if it honors `QUICK_NOTE` as described below.
- A Nerd Font in the terminal.
- Node 22+ for the extension; `python3` for the bridge script.

## Setup

1. In Rex, turn on **Remote Control** (Settings → Privacy) so the bridge can
   bring the notes session to the front. Without it the pane still opens, in the
   background.
2. In this folder: `npm install`, then `npm run dev` while you develop.
3. Raycast → Extensions → Vault Quick → set **Vault** to the vault folder
   (`~/Notes`), and **Obsidian Vault Name** if it differs from the folder name.

The bridge defaults to `~/.local/bin/rex-quick-edit`; change it in the extension
preferences if the script lives elsewhere.

## The three Neovim hooks

`QUICK_NOTE=1` is only ever set by the bridge. The config branches on it in
three places:

1. `ftplugin/markdown.lua` — strips numbers, sign column, fold column, winbar,
   and statusline, and sets `conceallevel = 2` for the pane.
2. `lua/plugins/lualine.lua` and `lua/plugins/ui.lua` (dropbar) — `cond` skips
   the statusline and breadcrumbs, which would otherwise re-assert themselves
   after the ftplugin runs.
3. `lua/plugins/treesitter.lua` — nvim-treesitter is pinned to its archived
   master branch, whose markdown injections query crashes on Neovim 0.12 for
   every fenced code block. The config swaps in the injections query Neovim
   ships. This fixes normal editing as well, not just the pane.

## How an edit goes

`Enter` on a note runs `~/.local/bin/rex-quick-edit <note> <vault>`. The script
canonicalizes both paths, refuses a note outside the vault, starts Rex if needed,
and runs `quick-edit.lua` through the Rex CLI with a JSON payload. The script:

1. uses the session it was started from, or the dedicated `notes` session,
   creating that session and one shell window on first use;
2. opens a floating layer at 65% × 75% running
   `nvim -n -i NONE <note>` with `QUICK_NOTE=1` — no swap file, no shada writes;
3. focuses the layer and selects the session in the Rex app.

`:wq` (or `<leader>q`) ends Neovim, the terminal closes, the layer disappears.
`<leader>x` quits without saving.

## Troubleshooting

- **Fenced code blocks throw "attempt to call method 'range'".** The markdown
  injections override is missing from `treesitter.lua`.
- **Numbers or a statusline still show.** A plugin re-applied its chrome; gate
  it with the same `cond` or extend the `QUICK_NOTE` branch.
- **Icons show as boxes.** The terminal needs a Nerd Font.
- **Nothing appears in Rex.** Check `pgrep -x Rex` and
  `"$HOME/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex" ls`.
  The bridge prints its reason on stderr, and Raycast shows it as a failure toast.
- **Rex opens on another session.** Remote Control is off, so the
  `session.select` call is ignored.
- **The bridge can't find `nvim` or `rex`.** It rebuilds `PATH` itself
  (`/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`); a Homebrew prefix
  elsewhere needs an edit to the script.
- **The pane takes a moment to open.** Your config starts in about 335 ms with
  the note (cmp and its sources dominate); a whole second is not coming back.

## Notes and non-goals

- `-n` means no swap file: a note already open elsewhere in Neovim will not warn
  you. Close the other copy first.
- Edits from Raycast land in the `notes` session, not next to your work. That is
  deliberate: Raycast runs outside Rex, so there is no "current" session to
  borrow. After closing a note, `ctrl+a s` switches back.
- No `.md` file-association changes, no Obsidian plugins, no extra Neovim
  plugins for this flow.
- Rex is closed-source; review its telemetry settings before editing sensitive
  notes. Everything here reads and writes local files directly; the only network
  traffic is the one-time npm downloads.
- Editing a note that is also open, unsaved, in Obsidian is a write race.
  Nothing guards against it by design.
