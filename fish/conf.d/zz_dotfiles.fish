# ~/.config/fish/conf.d/zz_dotfiles.fish
# Core fish setup. Lives in conf.d (not config.fish) so config.fish stays a
# real, untracked file that third-party installers (Rancher Desktop, etc.)
# can freely append to without touching anything git tracks. "zz_" keeps this
# loading after other conf.d fragments (Fisher plugins, nvm_auto_init.fish).

if status is-interactive
    # Check for dotfiles drift (once per day)
    dotfiles_check

    # Auto-install Fisher if not present
    if not functions -q fisher
        echo "Installing Fisher plugin manager..."
        curl -sL https://raw.githubusercontent.com/jorgebucaran/fisher/main/functions/fisher.fish | source
        fisher install jorgebucaran/fisher
        echo "Fisher installed! Installing plugins..."
        fisher update
    end
end

# Set PATH
# Homebrew (macOS)
if test -d /opt/homebrew/bin
    set -gx PATH /opt/homebrew/bin /opt/homebrew/sbin $PATH
else if test -d /usr/local/bin
    set -gx PATH /usr/local/bin $PATH
end

# libpq (keg-only — psql client without a full postgres server)
if test -d /opt/homebrew/opt/libpq/bin
    set -gx PATH /opt/homebrew/opt/libpq/bin $PATH
end

# Linuxbrew
if test -d /home/linuxbrew/.linuxbrew/bin
    set -gx PATH /home/linuxbrew/.linuxbrew/bin $PATH
end

set -gx PATH $HOME/.local/bin $PATH
set -gx PATH $HOME/.cargo/bin $PATH
set -gx PATH $HOME/.bun/bin $PATH

# Rancher Desktop
if test -d "$HOME/.rd/bin"
    set -gx PATH $HOME/.rd/bin $PATH
end

# Go
if test -d "$HOME/go/bin"
    set -gx PATH $HOME/go/bin $PATH
end

# Initialize Starship prompt
if command -v starship >/dev/null 2>&1
    starship init fish | source
end

# Load aliases
if test -f $HOME/.config/fish/aliases.fish
    source $HOME/.config/fish/aliases.fish
end

# Environment variables
set -gx EDITOR nvim
set -gx VISUAL nvim

# The mempalace-pi package auto-ingests with `mempalace mine <dir>` and no
# flags — projects mode instead of convos, and a wing derived from the session
# directory name. This gates that one call; diary prompts and MCP tools still
# work. pi/extensions/mempalace-ingest does the ingest correctly instead.
set -gx MEMPALACE_SUSPEND_AUTOSAVE 1

# Bun configuration
set -gx BUN_INSTALL "$HOME/.bun"

# Disable greeting
set fish_greeting

# Source machine-local overrides (not tracked in git)
if test -f $HOME/.config/fish/config.local.fish
    source $HOME/.config/fish/config.local.fish
end

# pnpm
switch (uname)
    case Darwin
        set -gx PNPM_HOME "$HOME/Library/pnpm"
    case '*'
        set -gx PNPM_HOME "$HOME/.local/share/pnpm"
end
if test -d "$PNPM_HOME"
    if not string match -q -- $PNPM_HOME $PATH
        set -gx PATH "$PNPM_HOME" $PATH
    end
end
