# Vault Quick

Search a local Obsidian vault from Raycast, read the note in the detail pane, and
edit it in a floating Neovim pane over Rex. No Obsidian window, no local HTTP
server, nothing leaves the machine.

```
Raycast: Search Notes              Rex                         Neovim
List isShowingDetail   ──Enter──▶  floating layer, 65%×75%  ──▶  NVIM_APPNAME=nvim-notes
reads .md from disk                rex-quick-edit → Lua          render-markdown preview
```

Three pieces, each usable alone:

| Piece | Path |
| --- | --- |
| Neovim profile | `~/.config/nvim-notes/init.lua` |
| Rex script | `~/.config/rex/scripts/quick-edit.lua` |
| Bridge executable | `~/.local/bin/rex-quick-edit` |
| Raycast extension | this folder |

The Neovim and Rex files live in the dotfiles repo (`~/.config` is stowed);
`rex-quick-edit` is a plain script in `~/.local/bin`.

## Requirements

- macOS, Raycast, Rex 1.x (the `rex` CLI ships inside the Rex app).
- Neovim 0.12 or newer. The markdown Tree-sitter parsers ship with it, so no
  parser build step exists. `nvim-notes` installs its one plugin
  (render-markdown.nvim) on first launch.
- A Nerd Font in the terminal for heading, checkbox, and callout icons.
- Node 22+ for the extension; `python3` for the bridge script.

## Setup

1. Open any note with the profile once, to install the plugin:
   `NVIM_APPNAME=nvim-notes nvim ~/Notes/Some\ Note.md`
2. In Rex, turn on **Remote Control** (Settings → Privacy) so the bridge can
   bring the notes session to the front. Without it the pane still opens, in the
   background.
3. In this folder: `npm install`, then `npm run dev` and keep it running while
   you develop.
4. Raycast → Extensions → Vault Quick → set **Vault** to the vault folder
   (`~/Notes`), and **Obsidian Vault Name** if it differs from the folder name.

The bridge defaults to `~/.local/bin/rex-quick-edit`; change it in the extension
preferences if the script lives elsewhere.

## How an edit goes

`Enter` on a note runs `~/.local/bin/rex-quick-edit <note> <vault>`. The script
canonicalizes both paths, refuses a note outside the vault, starts Rex if needed,
and runs `quick-edit.lua` through the Rex CLI with a JSON payload. The script:

1. uses the session it was started from, or the dedicated `notes` session,
   creating that session and one shell window on first use;
2. opens a floating layer at 65% × 75% running
   `nvim <note>` with `shell=none` and `NVIM_APPNAME=nvim-notes`;
3. focuses the layer and selects the session in the Rex app.

`:wq` (or `<leader>q`) ends Neovim, the terminal closes, the layer disappears.
`<leader>x` quits without saving.

## Troubleshooting

- **Icons show as boxes.** The Rex profile needs a Nerd Font.
- **Nothing appears in Rex.** Check `pgrep -x Rex` and
  `"$HOME/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex" ls`.
  The bridge prints its reason on stderr, and Raycast shows it as a failure toast.
- **Rex opens on another session.** Remote Control is off, so the
  `session.select` call is ignored.
- **The bridge can't find `nvim` or `rex`.** It rebuilds `PATH` itself
  (`/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`); a Homebrew prefix
  elsewhere needs an edit to the script.
- **Edits from Raycast land in the `notes` session, not next to my work.**
  That is deliberate: Raycast runs outside Rex, so there is no "current" session
  to borrow. After closing a note, `ctrl+a s` switches back.

## Notes and non-goals

- Frontmatter stays visible as plain text. Rendering it would need a yaml
  Tree-sitter parser and a build step; a quick edit does not miss it.
- No `.md` file-association changes, no Obsidian plugins, no extra Neovim
  plugins or LSPs in this profile.
- Rex is closed-source; review its telemetry settings before editing sensitive
  notes. Everything here reads and writes local files directly; the only network
  traffic is the one-time plugin and npm downloads.
- Editing a note that is also open, unsaved, in Obsidian is a write race.
  Nothing guards against it by design.
