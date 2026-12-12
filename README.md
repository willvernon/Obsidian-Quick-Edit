# Vault Quick

Search a folder of Markdown notes (an Obsidian vault, or any folder) from
Raycast, read the note in the detail pane, and edit it in a floating Neovim pane
in Rex. No Obsidian window, no local HTTP server, nothing leaves the machine.

```
Raycast: Search Notes              Rex                          Neovim
List isShowingDetail   ──Enter──▶  Quick Terminal panel     ──▶  your own config, QUICK_NOTE=1
reads .md from disk                assets/quick-edit.lua
```

The pane runs your normal Neovim config, so your colorscheme, keymaps, and
markdown plugins all apply. `QUICK_NOTE=1` is set in the pane so a config can
tell it is a throwaway prose window rather than a coding session.

Everything ships in this extension. There is no separate script to install.

| Piece | Where |
| --- | --- |
| Raycast command and Rex launcher | `src/` |
| Rex Lua script (run with `rex do`) | `assets/quick-edit.lua` |
| Optional Neovim tweaks | `examples/nvim/quick-note.lua` |

## Requirements

- macOS and [Raycast](https://raycast.com).
- [Rex](https://www.superlogical.com/rex). The `rex` CLI inside the app is found
  automatically.
- Neovim, any recent version, with whatever config you use.
- Node 22+ and npm, only to build and install the extension.
- Obsidian is optional. It is only used by the **Open in Obsidian** action.

## Install

1. Clone this repository and, inside it, run `npm install`, then `npm run dev`.
   `ray develop` adds the extension to Raycast. It stays installed after you
   stop the dev server.
2. In Rex, turn on **Remote Control** (Settings → Privacy) so the extension can
   show the Quick Terminal (or switch sessions). Without it the pane still
   opens, but unseen.
3. Optional: in Rex → Settings → Quick Terminal, pin it to the edge you want
   (top, for example) and set its size. Notes open wherever it lives.
4. Open Raycast → Extensions → Vault Quick and set **Vault** to your notes
   folder.

If you fork this to publish it, change `author` in `package.json` to your own
Raycast handle.

### Preferences

| Preference | Default | What it does |
| --- | --- | --- |
| Vault | none (required) | The folder searched for `.md` files. Hidden folders and `node_modules` are skipped; symlinked folders are followed. |
| Neovim Command | `nvim` | A command name or an absolute path. Use a wrapper script if you want a separate config, for example `NVIM_APPNAME=notes exec nvim "$@"`. |
| Open In | Quick Terminal | **Quick Terminal** opens the note over Rex's Quick Terminal, which takes its position and size from Rex's settings, and leaves the main window on its current session. **Session** opens a centered 65% × 75% pane in the Rex Session and switches the main window to it. |
| Rex Session | `notes` | The session used by the **Session** option. It is created on first use. |
| Extra PATH | none | Colon-separated directories searched first for `nvim` and `rex`, and added to the front of the pane's `PATH`. |
| Rex CLI Path | none | Only needed if `rex` is neither inside the Rex app nor on `PATH`. |
| Obsidian Vault Name | the folder name | Used for `obsidian://` links. |

Raycast starts extensions with a minimal `PATH`. The extension adds the usual
install locations itself: Homebrew, `/usr/local`, MacPorts, `~/.local/bin`,
`~/bin`, Nix profiles, mise and asdf shims, and bob's `nvim-bin`. Anything else
goes in **Extra PATH**.

## Optional: a cleaner pane in Neovim

Without changes, the pane looks like your normal editor, with line numbers,
statusline and so on. To strip that only for quick edits, copy
`examples/nvim/quick-note.lua` to `~/.config/nvim/plugin/`. It does nothing
unless `QUICK_NOTE=1` is set. It turns off numbers, sign and fold columns,
winbar, statusline and tabline, turns on soft wrap and `conceallevel=2`, and
hides lualine if it is installed.

If a plugin keeps redrawing its own bars, gate that plugin on the variable. For
example, in a lazy.nvim spec:

```lua
{ "nvim-lualine/lualine.nvim", cond = function() return vim.env.QUICK_NOTE ~= "1" end }
```

## How an edit goes

`Enter` on a note (**Quick Edit in Rex**):

1. Checks that the note is inside the vault. Either the path as written or the
   resolved path counts, so notes in symlinked folders work.
2. Finds `rex` and your Neovim, starts Rex if it is not running, and waits up to
   5 seconds for its server.
3. With **Open In** set to Quick Terminal (the default):
   1. activates Rex, and reads which session and window the Quick Terminal
      shows from Rex's preferences. If that fails, it uses the session
      labelled `quick-terminal`;
   2. runs `rex do assets/quick-edit.lua`, which covers that window with a
      floating layer running `nvim -n -i NONE <note>` with `QUICK_NOTE=1`
      (no swap file, no shada writes). Your Quick Terminal shells are still
      underneath;
   3. toggles the Quick Terminal into view. Rex only offers a toggle, and with
      Rex active it hides a panel that already has focus. So if the first
      toggle hides the panel, the extension toggles it again, and the panel
      comes back with the note focused.
4. With **Open In** set to Session, the script uses the session it runs in
   (only when started from inside Rex) or the **Rex Session** session. It
   creates that session the first time, opens a centered 65% × 75% layer,
   switches the main window to it, and brings Rex to the front.
5. Closes Raycast. If anything fails, Raycast stays open and shows the reason
   in a toast.

Quitting Neovim (`:wq`) closes the terminal, and the layer disappears.

## Troubleshooting

- **"Cannot find nvim".** Set **Neovim Command** to the absolute path
  (`command -v nvim` in your shell), or add its folder to **Extra PATH**.
- **"Rex CLI not found".** Make sure Rex is installed, or set **Rex CLI Path**.
- **"Rex server did not answer".** Open Rex once by hand, then try again.
- **The pane opens but nothing shows.** Remote Control is off, so the Quick
  Terminal toggle (or `session.select`) is ignored.
- **"No Quick Terminal session found".** Open the Quick Terminal in Rex once
  so it creates its session, then try again.
- **The note opens in the wrong place.** The Quick Terminal's position and size
  come from Rex → Settings → Quick Terminal, not from this extension.
- **LSP or plugins in the pane can't find tools.** Add their folders to
  **Extra PATH**. They are prepended to the pane's `PATH`.
- **Icons show as boxes.** Your config uses Nerd Font icons and the terminal
  font is not a Nerd Font.

## Notes and non-goals

- `-n` means no swap file, so a note already open elsewhere in Neovim will not
  warn you. Close the other copy first.
- Activating Rex brings its main window forward behind the Quick Terminal. The
  main window keeps the session it was on.
- This extension changes no `.md` file associations and needs no Obsidian or
  Neovim plugins.
- Rex is closed source; review its telemetry settings before editing sensitive
  notes. The extension reads and writes local files directly. The only network
  traffic is the npm install.
- Editing a note that is also open, unsaved, in Obsidian is a write race.
  Nothing guards against it, by design.

## Upgrading from the bridge-script version

Earlier versions used `~/.local/bin/rex-quick-edit` and
`~/.config/rex/scripts/quick-edit.lua`. The extension no longer uses either, so
both can be deleted.
