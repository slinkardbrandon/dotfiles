# Dotfiles

Cross-platform dotfiles for **macOS** and **Ubuntu/WSL**.

## Quick Install

```bash
# One-liner (clones repo + runs setup)
curl -fsSL https://raw.githubusercontent.com/slinkardbrandon/dotfiles/main/install.sh | bash

# Or manually
git clone https://github.com/slinkardbrandon/dotfiles.git ~/dotfiles
bash ~/dotfiles/bootstrap.sh
```

The setup is interactive — it prompts for each step (packages, symlinks, shell, keys).

> **WSL first boot:** On a fresh Windows machine, open WSL via the **Ubuntu** app (not Alacritty) and run setup first. Setup writes the Windows Alacritty launcher + theme config into `%APPDATA%\alacritty\`, which doesn't exist until then — so open Alacritty only *after* setup completes.

## What's Included

### Shell & Terminal
- **Fish Shell** with Starship prompt, Fisher plugin manager
- **Alacritty** terminal config (Tokyo Night theme, FiraCode Nerd Font)
- **Tmux** with `Ctrl+a` prefix, vim-style pane navigation, Tokyo Night status bar

### Editor
- **Neovim** with custom Lua config:
  - Telescope (fuzzy finder — `Space f` / `Space p`)
  - LSP: TypeScript, ESLint, Go, Lua (auto-complete, go-to-definition, etc.)
  - Prettier format-on-save (only when prettier config detected)
  - DAP debugging with Jest/Vitest single-test support
  - Neo-tree file explorer, gitsigns, bufferline, which-key
  - Tokyo Night theme

### Git
- Aliases, pull rebase, auto-setup remote
- GPG commit signing (key stored in `~/.gitconfig.local`)
- Global gitignore

### Packages (auto-installed)
ripgrep, fd, bat, eza, fzf, jq, tree, htop, gh, git-lfs, go, tmux, neovim, pi

**macOS extras:** Homebrew casks (Chrome, Rectangle, 1Password, VS Code, Obsidian), macOS defaults, Dock cleanup

## How It Works

The setup is **Bun + TypeScript** — `bootstrap.sh` installs Bun, then everything runs through `setup.ts`.

```
dotfiles/
├── bootstrap.sh          # installs bun, runs setup.ts
├── setup.ts              # interactive orchestrator
├── src/                  # setup modules (packages, symlinks, AI harness defaults, fish, keys, macos)
├── fish/                 # shell config + functions (symlinked)
├── nvim/                 # neovim config (symlinked as directory)
├── tmux/                 # tmux.conf (symlinked)
├── git/                  # .gitconfig + .gitignore_global (symlinked)
├── alacritty/            # alacritty.toml (symlinked)
├── claude/               # shared global agent instructions + Claude defaults
├── pi/                   # Pi coding agent defaults (copy-once)
└── sync-repos.ts         # standalone utility entry point, not part of setup.ts (see Scripts below)
```

Most stable configs are **symlinked** — edit in `~/dotfiles/`, changes take effect immediately. AI harness runtime config is **copy-once** so company and personal machines can diverge safely.

## Machine-Specific Config

Shared config lives in the repo. Machine-specific stuff goes in local override files (gitignored):

| What | File |
|---|---|
| Fish config | `~/.config/fish/config.local.fish` |
| Fish aliases | `~/.config/fish/aliases.local.fish` |
| Git (GPG key, etc.) | `~/.gitconfig.local` |
| Claude settings | `~/.claude/settings.json` copied from `claude/settings.json` on first setup |
| Pi keybindings/extensions/agents | copied from `pi/` on first setup; reset explicitly with `bun run ai-setup -- --force` |
| Pi providers/auth/sessions | `~/.pi/agent/settings.json`, `~/.pi/agent/models.json`, `~/.pi/agent/auth.json`, `~/.pi/agent/sessions/` |

## Scripts

Standalone utilities that aren't wired into `setup.ts`/`sync.ts` — pulling the repo
doesn't install or schedule them. Each one is opt-in per machine.

### `sync-repos` (`sync-repos.ts` / `src/sync-repos.ts`)

Pulls every repo on `main`/`master` across a set of project directories, reinstalls deps
if a lockfile changed in the pull, and leaves feature-branch repos alone (listed, not
touched). Notifies once per run via `osascript`, aggregating into a running total if
nothing shows machine activity since the last run — so an idle or powered-off stretch
doesn't get silently replaced.

Which directories it checks comes from a config file, not a hardcoded path — copy
`sync-repos.conf.example` to `~/.config/sync-repos/config` and edit:

```
root ~/dev                  # scan recursively, at any depth (org-folder layouts included)
root ~/dev/open-source      # multiple roots are fine
repo ~/projects/foo         # or check one specific repo directly
```

A `root` scan stops descending the moment it finds a real repo (a directory with `.git`
as a directory, not a file), so a repo's own worktree subdirectories are never touched —
works whether your repos sit directly under the root or one level down in an org folder.

Run it manually with `bun run sync-repos`. To put it on a schedule, set up cron yourself
(not managed by this repo) — cron's `PATH` won't have `bun`, so give it the full path and
`--cwd`:

```
crontab -e
# add:
3 7 * * * ~/.bun/bin/bun run --cwd ~/dotfiles sync-repos >> ~/.config/sync-repos/log 2>&1
4 19 * * * ~/.bun/bin/bun run --cwd ~/dotfiles sync-repos >> ~/.config/sync-repos/log 2>&1
```

On macOS, cron won't wake a sleeping machine — if you want the morning run to actually
fire, add a wake schedule: `sudo pmset repeat wakeorpoweron MTWRFSU 06:50:00`.

## Keeping In Sync

A drift checker runs once per day when you open a terminal:
- Warns about uncommitted changes in `~/dotfiles/`
- Warns if you're behind or ahead of remote

New fish functions created via `funcsave` automatically land in the repo (the functions directory is symlinked).

AI harness defaults can be reseeded with `bun run ai-setup`. Existing local config is preserved by default; `bun run ai-setup -- --force` prints diffs and asks before replacing anything. Backups live under `~/.config/dotfiles/backups/ai-harness/`.

## Key Bindings

### Neovim
| Key | Action |
|---|---|
| `Space f` / `Space p` | Find files |
| `Space P` | Command palette |
| `Space sg` | Search grep across files |
| `Space e` | File explorer |
| `gd` / `gr` / `gi` | Go to definition / references / implementation |
| `K` | Hover docs |
| `Space ca` | Code action |
| `Space rn` | Rename symbol |
| `Space cf` | Format file |
| `Space db` | Toggle breakpoint |
| `Space dc` | Debug continue/start |
| `Space gb` | Git blame line |

### Tmux
| Key | Action |
|---|---|
| `Ctrl+a c` | New window |
| `Ctrl+a \|` | Split right |
| `Ctrl+a -` | Split down |
| `Ctrl+a h/j/k/l` | Navigate panes |
| `Alt+1-5` | Switch window |
| `Ctrl+a d` | Detach |
| `Ctrl+a r` | Reload config |
