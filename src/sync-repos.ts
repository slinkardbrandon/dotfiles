import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { log, run, runQuiet } from "./utils";

const HOME = homedir();

interface ConfigEntry {
  kind: "root" | "repo";
  path: string;
}

interface State {
  lastRun: number;
  sinceDate: string;
  checked: string[];
  pulled: string[];
  installed: string[];
  skipped: string[];
}

const LOCKFILE_INSTALLERS: Record<string, string[]> = {
  "package-lock.json": ["npm", "ci"],
  "yarn.lock": ["yarn", "install", "--frozen-lockfile"],
  "pnpm-lock.yaml": ["pnpm", "install", "--frozen-lockfile"],
  "bun.lock": ["bun", "install"],
  "bun.lockb": ["bun", "install"],
  "poetry.lock": ["poetry", "install"],
  "Pipfile.lock": ["pipenv", "install"],
  "Gemfile.lock": ["bundle", "install"],
};

// cron's PATH is just /usr/bin:/bin — no /opt/homebrew/bin, so `gh` isn't
// found. The credential helper for github.com shells out to `gh auth token`;
// without `gh` on PATH it fails silently, git falls through to an
// interactive prompt, and `git pull` dies with "could not read Username...
// Device not configured" on every repo. This isn't a keychain/lock-screen
// issue — confirmed by hand: pulls work fine under cron's minimal env once
// gh's dir is back on PATH.
function ensurePath() {
  const dirs = ["/opt/homebrew/bin", "/usr/local/bin"];
  // nvm's active node/npm live under a version-specific path, not Homebrew's
  // bin, and cron's PATH has neither. No "current" symlink exists, so take
  // the highest installed version (sorts correctly since nvm dirs are
  // zero-padded-free single/double digit majors here, same as `nvm ls`).
  const nvmDir = join(HOME, ".local/share/nvm");
  if (existsSync(nvmDir)) {
    const versions = readdirSync(nvmDir)
      .filter((v) => /^v\d+\.\d+\.\d+$/.test(v))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    if (versions.length) dirs.push(join(nvmDir, versions[0], "bin"));
  }
  for (const dir of dirs) {
    if (existsSync(dir) && !process.env.PATH?.split(":").includes(dir)) {
      process.env.PATH = `${dir}:${process.env.PATH ?? ""}`;
    }
  }
}

function expandHome(path: string): string {
  return path.startsWith("~") ? join(HOME, path.slice(1)) : path;
}

function configDir(): string {
  return join(process.env.XDG_CONFIG_HOME || join(HOME, ".config"), "sync-repos");
}

function parseConfig(configPath: string): ConfigEntry[] {
  if (!existsSync(configPath)) {
    throw new Error(`No config at ${configPath} (see sync-repos.conf.example)`);
  }
  const entries: ConfigEntry[] = [];
  for (const line of readFileSync(configPath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const [kind, ...rest] = trimmed.split(/\s+/);
    const path = expandHome(rest.join(" "));
    if (kind === "root" || kind === "repo") entries.push({ kind, path });
  }
  return entries;
}

const MAX_ROOT_SCAN_DEPTH = 4;

// A real clone has .git as a directory; a worktree has .git as a file pointing
// back at the main clone. We want the former, and we want to stop descending
// as soon as we find one, so an org-folder layout (root/org/repo) works without
// also wandering into a repo's own nested worktree directories.
function isRepoDir(dir: string): boolean {
  const gitPath = join(dir, ".git");
  return existsSync(gitPath) && statSync(gitPath).isDirectory();
}

function findRepos(dir: string, depthRemaining: number): string[] {
  if (isRepoDir(dir)) return [dir];
  if (depthRemaining <= 0) return [];

  const found: string[] = [];
  for (const sub of readdirSync(dir)) {
    if (sub.startsWith(".")) continue;
    const full = join(dir, sub);
    if (statSync(full).isDirectory()) found.push(...findRepos(full, depthRemaining - 1));
  }
  return found;
}

function resolveRepoDirs(entries: ConfigEntry[]): string[] {
  const dirs: string[] = [];
  for (const entry of entries) {
    if (entry.kind === "repo") {
      if (!isRepoDir(entry.path)) {
        log.warning(`config: "repo ${entry.path}" isn't a git repo (missing, moved, or not a .git directory) — skipping`);
        continue;
      }
      dirs.push(entry.path);
      continue;
    }
    if (!existsSync(entry.path)) {
      log.warning(`config: "root ${entry.path}" doesn't exist — skipping`);
      continue;
    }
    dirs.push(...findRepos(entry.path, MAX_ROOT_SCAN_DEPTH));
  }
  return dirs;
}

interface RepoResult {
  dir: string;
  pulled: boolean;
  installed?: { lockfile: string };
  skipped?: { reason: string };
}

async function checkRepo(dir: string): Promise<RepoResult> {
  const branch = await runQuiet(["git", "-C", dir, "symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "");
  if (!branch) return { dir, pulled: false, skipped: { reason: "detached HEAD" } };

  if (branch !== "main" && branch !== "master") {
    // --name-only instead of --quiet: --quiet only sets the exit code and prints
    // nothing, which runCapture can't see — this way "dirty" is just "any output".
    const dirty = (await runQuiet(["git", "-C", dir, "diff", "--name-only", "--ignore-submodules"]).catch(() => "")) !== "";
    return { dir, pulled: false, skipped: { reason: `on ${branch}${dirty ? ", uncommitted changes" : ""}` } };
  }

  log.step(`${dir} (${branch})`);
  const before = await runQuiet(["git", "-C", dir, "rev-parse", "HEAD"]);
  try {
    await run(["git", "-C", dir, "pull", "--ff-only"]);
  } catch {
    return { dir, pulled: false, skipped: { reason: `pull failed on ${branch}, check manually` } };
  }

  const after = await runQuiet(["git", "-C", dir, "rev-parse", "HEAD"]);
  if (before === after) return { dir, pulled: false };

  const changed = (await runQuiet(["git", "-C", dir, "diff", "--name-only", before, after])).split("\n");
  for (const lockfile of Object.keys(LOCKFILE_INSTALLERS)) {
    if (!changed.includes(lockfile)) continue;
    log.info(`${lockfile} changed, reinstalling in ${dir}`);
    try {
      await run(LOCKFILE_INSTALLERS[lockfile], { cwd: dir });
      return { dir, pulled: true, installed: { lockfile } };
    } catch {
      return { dir, pulled: true, skipped: { reason: `lockfile ${lockfile} changed, install failed` } };
    }
  }
  return { dir, pulled: true };
}

async function idleSeconds(): Promise<number> {
  try {
    const output = await runQuiet(["ioreg", "-c", "IOHIDSystem"]);
    const match = output.match(/"HIDIdleTime"\s*=\s*(\d+)/);
    return match ? Math.floor(Number(match[1]) / 1_000_000_000) : 0;
  } catch {
    return 0;
  }
}

function emptyState(): State {
  return { lastRun: 0, sinceDate: "", checked: [], pulled: [], installed: [], skipped: [] };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

function loadState(stateFile: string): State {
  if (!existsSync(stateFile)) return emptyState();
  try {
    const parsed = JSON.parse(readFileSync(stateFile, "utf8"));
    const valid =
      typeof parsed.lastRun === "number" &&
      typeof parsed.sinceDate === "string" &&
      isStringArray(parsed.checked) &&
      isStringArray(parsed.pulled) &&
      isStringArray(parsed.installed) &&
      isStringArray(parsed.skipped);
    if (!valid) {
      log.warning(`${stateFile} has an unexpected shape, starting fresh`);
      return emptyState();
    }
    return parsed;
  } catch {
    log.warning(`${stateFile} isn't valid JSON, starting fresh`);
    return emptyState();
  }
}

function dedupe(list: string[]): string[] {
  return [...new Set(list)].sort();
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Two overlapping runs (a slow manual run butting into the 7pm cron, say) would
// otherwise race on writing the state file and silently drop one run's results.
function acquireLock(lockFile: string): boolean {
  if (existsSync(lockFile)) {
    const pid = Number(readFileSync(lockFile, "utf8").trim());
    if (pid && isPidAlive(pid)) return false;
  }
  writeFileSync(lockFile, String(process.pid));
  return true;
}

function releaseLock(lockFile: string) {
  try {
    if (Number(readFileSync(lockFile, "utf8").trim()) === process.pid) rmSync(lockFile);
  } catch {}
}

async function notify(message: string) {
  try {
    await run(["osascript", "-e", `display notification "${message}" with title "sync-repos"`]);
  } catch {
    log.warning("Could not send notification (check System Settings > Notifications)");
  }
}

export async function syncRepos(configPath?: string) {
  ensurePath();
  const dir = configDir();
  mkdirSync(dir, { recursive: true });
  const lockFile = join(dir, "lock");
  if (!acquireLock(lockFile)) {
    log.warning("Another sync-repos run is already in progress, skipping");
    return;
  }
  try {
    await runSync(dir, configPath);
  } finally {
    releaseLock(lockFile);
  }
}

async function runSync(dir: string, configPath?: string) {
  const resolvedConfigPath = configPath ?? join(dir, "config");
  const stateFile = join(dir, "state");
  const entries = parseConfig(resolvedConfigPath);
  const repoDirs = resolveRepoDirs(entries);

  // Serial on purpose: parallel npm/yarn/pnpm installs across repos would thrash
  // the same machine's CPU/network for no real benefit.
  const results: RepoResult[] = [];
  for (const dir of repoDirs) {
    results.push(await checkRepo(dir));
  }

  const pulled = results.filter((r) => r.pulled).map((r) => r.dir);
  const installed = results.filter((r) => r.installed).map((r) => r.dir);
  const skipped = results.filter((r) => r.skipped).map((r) => r.dir);

  for (const r of results) {
    if (r.skipped) log.warning(`${r.dir}: ${r.skipped.reason}`);
  }

  const now = Date.now() / 1000;
  const state = loadState(stateFile);
  const gap = now - state.lastRun;
  const idle = await idleSeconds();

  let sinceDate: string;
  let cumChecked: string[], cumPulled: string[], cumInstalled: string[], cumSkipped: string[];

  if (state.lastRun === 0 || idle < gap) {
    sinceDate = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" });
    cumChecked = dedupe(repoDirs);
    cumPulled = dedupe(pulled);
    cumInstalled = dedupe(installed);
    cumSkipped = dedupe(skipped);
  } else {
    sinceDate = state.sinceDate;
    cumChecked = dedupe([...state.checked, ...repoDirs]);
    cumPulled = dedupe([...state.pulled, ...pulled]);
    cumInstalled = dedupe([...state.installed, ...installed]);
    cumSkipped = dedupe([...state.skipped, ...skipped]);
  }

  writeFileSync(
    stateFile,
    JSON.stringify(
      { lastRun: now, sinceDate, checked: cumChecked, pulled: cumPulled, installed: cumInstalled, skipped: cumSkipped },
      null,
      2
    )
  );

  const parts: string[] = [
    `${cumChecked.length} repo(s) checked`,
    `${cumPulled.length} updated since ${sinceDate}`,
  ];
  if (cumInstalled.length) parts.push(`${cumInstalled.length} lockfile(s) reinstalled`);
  if (cumSkipped.length) parts.push(`${cumSkipped.length} skipped`);

  const summary = parts.join(", ");

  log.success(summary);
  await notify(summary);
}
