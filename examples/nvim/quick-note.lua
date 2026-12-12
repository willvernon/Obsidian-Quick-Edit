-- Optional: make the Raycast quick-edit pane a plain prose window.
--
-- Copy this file to ~/.config/nvim/plugin/quick-note.lua (or the plugin/
-- folder of whatever NVIM_APPNAME you use). It does nothing unless Neovim was
-- started by the extension, which sets QUICK_NOTE=1.

if vim.env.QUICK_NOTE ~= "1" then
  return
end

local function strip_chrome()
  vim.wo.number = false
  vim.wo.relativenumber = false
  vim.wo.signcolumn = "no"
  vim.wo.foldcolumn = "0"
  vim.wo.winbar = ""
  vim.wo.wrap = true
  vim.wo.linebreak = true
  vim.wo.conceallevel = 2
  vim.o.laststatus = 0
  vim.o.showtabline = 0
  vim.o.ruler = false
end

local group = vim.api.nvim_create_augroup("QuickNote", { clear = true })

-- Plugins and ftplugins can turn chrome back on after startup, so apply again
-- once everything has loaded and whenever a buffer gets its filetype.
vim.api.nvim_create_autocmd({ "VimEnter", "FileType", "BufWinEnter" }, {
  group = group,
  callback = function()
    vim.schedule(strip_chrome)
  end,
})

-- lualine keeps redrawing its statusline; hide it if it is installed.
vim.api.nvim_create_autocmd("VimEnter", {
  group = group,
  callback = function()
    vim.schedule(function()
      local ok, lualine = pcall(require, "lualine")
      if ok and lualine.hide then
        lualine.hide({ place = { "statusline", "tabline", "winbar" }, unhide = false })
      end
    end)
  end,
})
