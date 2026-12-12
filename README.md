# Vault Quick

Search a folder of Markdown notes (an Obsidian vault, or any folder) from
Raycast, read the note in the detail pane, and edit it in Neovim in Rex's Quick
Terminal. No Obsidian window, no local HTTP server, nothing leaves the machine.

```
Raycast: Search Notes              Rex                          Neovim
List isShowingDetail   ──Enter──▶  Quick Terminal panel     ──▶  your own config, QUICK_NOTE=1
reads .md from disk                rex split + rex zoom
```

The pane runs your normal Neovim config, so your colorscheme, keymaps, and
markdown plugins all apply. `QUICK_NOTE=1` is set in the pane so a config can
tell it is a throwaway prose window rather than a coding session.

Everything ships in this extension, and there is nothing else to install. It
drives Rex only through its documented CLI (`rex split`, `rex zoom`, `rex run`,
`rex new`) and one app action, so there are no scripts to keep in sync.

| Piece | Where |
| --- | --- |
| Raycast command | `src/search-notes.tsx` |
| Rex launcher | `src/lib/rex.ts` |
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
   show the Quick Terminal (or switch sessions). If Remote Control is off, the
   extension closes the pane it created and reports the error so hidden panes
   don't pile up.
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
| Open In | Quick Terminal | **Quick Terminal** opens the note as a zoomed pane in Rex's Quick Terminal, which takes its position and size from Rex's settings, and leaves the main window on its current session. **Session** opens the note in a new tab of the Rex Session and shows that tab in the main window. |
| Rex Session | `notes` | The session used by the **Session** option. It is created on first use. |
| Extra PATH | none | Colon-separated directories searched first for `nvim` and `rex`. |
| Rex CLI Path | none | Only needed if `rex` is neither inside the Rex app nor on `PATH`. |
| Obsidian Vault Name | the folder name | Used for `obsidian://` links. |

Raycast starts extensions with a minimal `PATH`, so to find `nvim` and `rex` the
extension also searches the usual install locations: Homebrew, `/usr/local`,
MacPorts, `~/.local/bin`, `~/bin`, Nix profiles, mise and asdf shims, and bob's
`nvim-bin`. Anything else goes in **Extra PATH**. The pane itself starts in your
login shell's environment, like any other Rex terminal, so Neovim and its
plugins see your normal `PATH`.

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

## Optional: Obsidian-style rendering in Neovim

Out of the box, Neovim shows a note as raw Markdown: `#` marks, `**`, and
`- [ ]` stay visible. For something closer to Obsidian's Live Preview, add
[render-markdown.nvim](https://github.com/MeanderingProgrammer/render-markdown.nvim).
It styles headings and hides their `#` marks, and draws code blocks, tables,
quotes, callouts, and checkboxes in place. The line under the cursor shows the
raw Markdown so you can edit it. For example, with lazy.nvim:

```lua
{
  "MeanderingProgrammer/render-markdown.nvim",
  ft = "markdown",
  dependencies = { "nvim-treesitter/nvim-treesitter", "nvim-tree/nvim-web-devicons" },
  opts = { file_types = { "markdown" } },
}
```

- It needs the `markdown` and `markdown_inline` treesitter parsers, and a Nerd
  Font for its icons.
- It works in every Markdown buffer, not just the quick-edit pane.
- If you use obsidian.nvim, set `ui = { enable = false }` in its setup so the
  two don't draw over each other. obsidian.nvim's links, completion, and daily
  notes keep working. Remove headlines.nvim if you have it, since it styles the
  same things.
- Its colors come from your colorscheme. To match your Obsidian theme instead,
  set its highlight groups (`RenderMarkdownH1`–`H6`, `RenderMarkdownCode`,
  `RenderMarkdownQuote`, and so on; the plugin's README lists them all)
  from your theme's CSS variables, in a `ColorScheme` autocmd so a colorscheme
  reload doesn't reset them.

## How an edit goes

`Enter` on a note (**Quick Edit in Rex**):

1. Checks that the note is inside the vault. Either the path as written or the
   resolved path counts, so notes in symlinked folders work.
2. Finds `rex` and your Neovim, starts Rex if it is not running, and waits up to
   5 seconds for its server.
3. With **Open In** set to Quick Terminal (the default):
   1. reads which session and tab the Quick Terminal shows from Rex's
      preferences. (The panel always shows its remembered tab, so
      the note has to go into that one.) If that fails, it uses the session
      labelled `quick-terminal`;
   2. opens the note as a pane in that tab and zooms it to fill the panel:
      ```sh
      rex split -s <quick terminal> -w <its tab> --label <note> \
        --env QUICK_NOTE=1 -c <vault> -- nvim -n -i NONE <note>
      rex zoom -s <quick terminal> -b <new pane> --on
      ```
      `-n -i NONE` means no swap file and no shada writes. It is an ordinary
      pane: moving focus to your other panes unzooms it, `ctrl+a z` (or your
      zoom key) toggles it, and quitting Neovim closes it and restores your
      layout;
   3. shows the Quick Terminal with `client.quick_terminal.toggle`, Rex's only
      Quick Terminal action. The panel drops down over whatever app you are
      in and takes keyboard focus without activating Rex, so your app stays
      put and Rex's main window is never raised. The toggle hides a panel
      that already has focus, so if the first toggle hides it, the extension
      toggles again and the panel comes back with the note focused.
4. With **Open In** set to Session, it creates the **Rex Session** directly with
   the note in its first tab on first use (`rex new -- nvim ...`) or opens a
   new tab in the existing session (`rex run`), shows that tab in the main
   window (`session.select`), and brings Rex to the front. Quitting Neovim
   closes the tab.
5. Closes Raycast. If anything fails, Raycast stays open and shows the reason
   in a toast.

## Troubleshooting

- **"Cannot find nvim".** Set **Neovim Command** to the absolute path
  (`command -v nvim` in your shell), or add its folder to **Extra PATH**.
- **"Rex CLI not found".** Make sure Rex is installed, or set **Rex CLI Path**.
- **"Rex server did not answer".** Open Rex once by hand, then try again.
- **"Rex refused …".** Remote Control is off, so Rex ignores the Quick Terminal
  toggle and `session.select`. The extension closes the pane/tab it created so
  retries don't leave hidden Neovim instances behind.
- **"Cannot open Quick Terminal pane".** Open the Quick Terminal in Rex once
  so it creates its session, then try again.
- **Several notes are open at once.** Each quick edit adds its own split.
  Unzoom to see them all; quitting Neovim in each one closes it.
- **The note opens in the wrong place.** The Quick Terminal's position and size
  come from Rex → Settings → Quick Terminal, not from this extension.
- **LSP or plugins in the pane can't find tools.** The pane uses your login
  shell's `PATH`; add the folders there (for example in `~/.zprofile`), the
  same as for any other Rex terminal.
- **Icons show as boxes.** Your config uses Nerd Font icons and the terminal
  font is not a Nerd Font.

## Notes and non-goals

- `-n` means no swap file, so a note already open elsewhere in Neovim will not
  warn you. Close the other copy first.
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
