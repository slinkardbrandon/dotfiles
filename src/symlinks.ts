import { existsSync, lstatSync, readlinkSync, readdirSync, rmSync } from "fs";
import { join, basename, dirname } from "path";
import { log, DOTFILES_DIR, run } from "./utils";
import { detectPlatform, commandExists } from "./platform";

interface SymlinkEntry {
  source: string;
  target: string;
}

function getSymlinks(): SymlinkEntry[] {
  const home = process.env.HOME!;
  const fishConfigDir = join(home, ".config", "fish");
  const links: SymlinkEntry[] = [];

  // Fish configuration. config.fish itself is deliberately NOT symlinked —
  // it stays a real, untracked file so third-party installers (Rancher
  // Desktop, etc.) can append to it without touching anything git tracks.
  // The actual dotfiles-managed setup lives in conf.d/zz_dotfiles.fish below.
  links.push(
    { source: join(DOTFILES_DIR, "fish", "aliases.fish"), target: join(fishConfigDir, "aliases.fish") },
    { source: join(DOTFILES_DIR, "fish", "fish_plugins"), target: join(fishConfigDir, "fish_plugins") },
  );

  // Fish functions — symlink the entire directory so new funcsave'd
  // functions automatically land in the dotfiles repo
  links.push({
    source: join(DOTFILES_DIR, "fish", "functions"),
    target: join(fishConfigDir, "functions"),
  });

  // Fish conf.d — individual symlinks (can't replace the dir; Fisher owns it)
  links.push(
    {
      source: join(DOTFILES_DIR, "fish", "conf.d", "nvm_auto_init.fish"),
      target: join(fishConfigDir, "conf.d", "nvm_auto_init.fish"),
    },
    {
      source: join(DOTFILES_DIR, "fish", "conf.d", "zz_dotfiles.fish"),
      target: join(fishConfigDir, "conf.d", "zz_dotfiles.fish"),
    },
  );

  // Fish completions — individual symlinks (Fisher owns the dir)
  links.push({
    source: join(DOTFILES_DIR, "fish", "completions", "theme.fish"),
    target: join(fishConfigDir, "completions", "theme.fish"),
  });

  // Git configuration
  links.push(
    { source: join(DOTFILES_DIR, "git", ".gitconfig"), target: join(home, ".gitconfig") },
    { source: join(DOTFILES_DIR, "git", ".gitignore_global"), target: join(home, ".gitignore_global") },
  );

  // Alacritty configuration
  links.push({
    source: join(DOTFILES_DIR, "alacritty", "alacritty.toml"),
    target: join(home, ".config", "alacritty", "alacritty.toml"),
  });

  // Neovim configuration (symlink entire directory)
  links.push({
    source: join(DOTFILES_DIR, "nvim"),
    target: join(home, ".config", "nvim"),
  });

  // Tmux configuration
  links.push({
    source: join(DOTFILES_DIR, "tmux", "tmux.conf"),
    target: join(home, ".tmux.conf"),
  });


  // Lazygit configuration (macOS uses ~/Library/Application Support/)
  const lazygitConfigDir =
    detectPlatform() === "macos"
      ? join(home, "Library", "Application Support", "lazygit")
      : join(home, ".config", "lazygit");
  links.push({
    source: join(DOTFILES_DIR, "lazygit", "config.yml"),
    target: join(lazygitConfigDir, "config.yml"),
  });

  // Bat themes (used by delta for syntax highlighting)
  links.push({
    source: join(DOTFILES_DIR, "bat", "themes"),
    target: join(home, ".config", "bat", "themes"),
  });

  // Shared global coding-agent instructions. Claude reads CLAUDE.md; Pi reads
  // AGENTS.md, so point both at the same source of truth.
  links.push(
    { source: join(DOTFILES_DIR, "claude", "CLAUDE.md"), target: join(home, ".claude", "CLAUDE.md") },
    { source: join(DOTFILES_DIR, "claude", "CLAUDE.md"), target: join(home, ".pi", "agent", "AGENTS.md") },
  );

  // Pi's append-only system prompt fragment — static text, not machine-divergent
  // config, so it stays live-linked like CLAUDE.md/AGENTS.md above.
  links.push({
    source: join(DOTFILES_DIR, "pi", "APPEND_SYSTEM.md"),
    target: join(home, ".pi", "agent", "APPEND_SYSTEM.md"),
  });

  // Codex and Copilot CLI read the same global instructions. Codex also gets the
  // per-prompt brevity hook (agents/brevity.md); Copilot CLI drops per-prompt
  // hook output, so the static instructions are all it can get.
  links.push(
    { source: join(DOTFILES_DIR, "claude", "CLAUDE.md"), target: join(home, ".codex", "AGENTS.md") },
    { source: join(DOTFILES_DIR, "codex", "hooks.json"), target: join(home, ".codex", "hooks.json") },
    { source: join(DOTFILES_DIR, "claude", "CLAUDE.md"), target: join(home, ".copilot", "copilot-instructions.md") },
  );

  // Claude subagent definitions. Authored content that I maintain, not a
  // machine-divergent default, so it live-links like CLAUDE.md above. Linked as
  // a directory so a new agent is versioned without touching this file. Keep
  // these company-neutral: anything company specific belongs in a folder scoped
  // CLAUDE.md.
  links.push({
    source: join(DOTFILES_DIR, "claude", "agents"),
    target: join(home, ".claude", "agents"),
  });

  // Pi keybindings/extensions/agents are copy-once AI harness defaults, not
  // symlinks. They are managed by setupAiHarnessConfig() so work and personal
  // machines can diverge safely.

  return links;
}

// config.fish used to be a live symlink into the repo. Any machine still on
// that setup has a dangling/repo-pointing symlink now that config.fish was
// renamed out from under it — remove it so a real, untracked file can take
// its place (Rancher Desktop etc. write into that file directly).
function migrateFishConfigFile() {
  const home = process.env.HOME!;
  const target = join(home, ".config", "fish", "config.fish");

  try {
    const stat = lstatSync(target);
    if (!stat.isSymbolicLink()) return;
    if (!readlinkSync(target).startsWith(DOTFILES_DIR)) return;
    rmSync(target);
    log.success(`Migrated: ${target} is now a plain file (was a dotfiles symlink)`);
  } catch {
    // Target doesn't exist, nothing to migrate
  }
}

function cleanupTmuxSessionRestore() {
  const home = process.env.HOME!;
  const paths = [
    join(home, ".tmux", "tmux-kill.sh"),
    join(home, ".tmux", "resurrect"),
    join(home, ".tmux", "plugins", "tmux-resurrect"),
    join(home, ".tmux", "plugins", "tmux-continuum"),
  ];

  for (const path of paths) {
    if (!existsSync(path)) continue;
    rmSync(path, { recursive: true, force: true });
    log.success(`Removed tmux session restore artifact: ${path}`);
  }
}

async function createSymlink(source: string, target: string) {
  // Ensure source exists
  if (!existsSync(source)) {
    log.warning(`Source does not exist, skipping: ${source}`);
    return;
  }

  // Create parent directory
  const parentDir = dirname(target);
  await run(["mkdir", "-p", parentDir]);

  // Handle existing target
  try {
    const stat = lstatSync(target);
    if (stat.isSymbolicLink()) {
      // Check if it already points to the right place
      if (readlinkSync(target) === source) {
        log.info(`Already linked: ${target}`);
        return;
      }
      await Bun.spawn(["rm", target]).exited;
    } else {
      log.warning(`Backing up: ${target} -> ${target}.backup`);
      await Bun.spawn(["mv", target, `${target}.backup`]).exited;
    }
  } catch {
    // Target doesn't exist, that's fine
  }

  await Bun.spawn(["ln", "-s", source, target]).exited;
  log.success(`Linked: ${basename(target)} -> ${source}`);
}

export async function setupSymlinks() {
  log.step("Creating symlinks");

  migrateFishConfigFile();

  const links = getSymlinks();

  for (const { source, target } of links) {
    await createSymlink(source, target);
  }

  log.success("All symlinks created");
  cleanupTmuxSessionRestore();
  log.info("Fisher plugins will auto-install on first Fish shell launch");

  // Compile custom terminfo for undercurl support in tmux
  const tiFile = join(DOTFILES_DIR, "tmux", "tmux-256color.ti");
  if (existsSync(tiFile)) {
    try {
      await run(["tic", "-x", tiFile]);
      log.success("Compiled tmux terminfo (undercurl support)");
    } catch {
      log.warning("Could not compile terminfo — run manually: tic -x tmux/tmux-256color.ti");
    }
  }

  // Rebuild bat theme cache so delta picks up symlinked themes
  if (await commandExists("bat")) {
    try {
      await run(["bat", "cache", "--build"]);
      log.success("Bat theme cache rebuilt");
    } catch {
      log.warning("Could not rebuild bat cache — run manually: bat cache --build");
    }
  }
}
