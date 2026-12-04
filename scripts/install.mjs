#!/usr/bin/env node
/**
 * Safe cross-host installer for solidcraft-3d.
 *
 *   node scripts/install.mjs --dry-run
 *   node scripts/install.mjs --target claude
 *
 * Never deletes foreign directories and never edits agent MCP configuration files.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SKILL_NAME = "solidcraft-3d";
const TARGETS = {
  claude: ".claude/skills",
  codex: ".codex/skills",
  cursor: ".cursor/skills",
  codebuddy: ".codebuddy/skills",
  workbuddy: ".workbuddy/skills",
  qwenworkcn: ".qwenworkcn/skills",
  agents: ".agents/skills",
};
const SKIP_DIRS = new Set([".git", "node_modules", "outputs", "runtime", "__pycache__"]);
const SKIP_FILES = new Set([".DS_Store", "Thumbs.db"]);

const argv = process.argv.slice(2);
const has = flag => argv.includes(flag);
const valueOf = flag => {
  const joined = argv.find(a => a.startsWith(`${flag}=`));
  if (joined !== undefined) return joined.slice(flag.length + 1).trim() || null;
  const idx = argv.indexOf(flag);
  return idx >= 0 && argv[idx + 1] && !argv[idx + 1].startsWith("-") ? argv[idx + 1] : null;
};

if (has("--help") || has("-h")) {
  console.log(`
solidcraft-3d cross-host installer

  node scripts/install.mjs --target claude

Options:
  --target a,b        install into hosts (${Object.keys(TARGETS).join(", ")}, or "all")
  --dry-run           print planned actions without writing files
  --force-reinstall   back up existing folder to .bak-<timestamp> before copying fresh
  --help              show this help message
`);
  process.exit(0);
}

const knownFlags = new Set(["--dry-run", "--force-reinstall", "--target", "--help", "-h"]);
for (let i = 0; i < argv.length; i++) {
  const token = argv[i];
  if (token.startsWith("--target=")) continue;
  if (!knownFlags.has(token)) {
    console.error(`Unknown option: ${token}`);
    process.exit(2);
  }
  if (token === "--target") i++;
}

const explicitTarget = valueOf("--target");
if (!explicitTarget && argv.some(a => a === "--target" || a.startsWith("--target="))) {
  console.error("--target requires a value, for example: --target claude");
  process.exit(2);
}

const dryRun = has("--dry-run");
const forceReinstall = has("--force-reinstall");
const sourceRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function isOurInstall(dir) {
  const skillMd = path.join(dir, "SKILL.md");
  if (!fs.existsSync(skillMd)) return false;
  try {
    const content = fs.readFileSync(skillMd, "utf8").slice(0, 600);
    return /^---[\s\S]*?\bname:\s*solidcraft-3d\b/.test(content);
  } catch {
    return false;
  }
}

function selectHosts() {
  if (explicitTarget) {
    if (explicitTarget === "all") return Object.keys(TARGETS);
    const names = explicitTarget.split(",").map(s => s.trim()).filter(Boolean);
    const unknown = names.filter(n => !TARGETS[n]);
    if (unknown.length) {
      console.error(`Unknown target: ${unknown.join(", ")}`);
      console.error(`Valid targets: ${Object.keys(TARGETS).join(", ")}, all`);
      process.exit(2);
    }
    return names;
  }
  return Object.keys(TARGETS).filter(name => fs.existsSync(path.join(os.homedir(), TARGETS[name])));
}

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      copyTree(path.join(src, entry.name), path.join(dst, entry.name));
    } else if (entry.isFile()) {
      if (SKIP_FILES.has(entry.name)) continue;
      fs.copyFileSync(path.join(src, entry.name), path.join(dst, entry.name));
    }
  }
}

function installHost(host) {
  const root = path.join(os.homedir(), TARGETS[host]);
  const dest = path.join(root, SKILL_NAME);
  console.log(`\n[${host}] -> ${dest}`);

  if (path.resolve(dest) === path.resolve(sourceRoot)) {
    console.log("  already running from target installation directory; skipped");
    return "skipped_self";
  }

  if (!fs.existsSync(root)) {
    if (!explicitTarget) {
      console.log("  skills root missing, skipped");
      return "skipped";
    }
    if (dryRun) console.log(`  [dry-run] mkdir -p ${root}`);
    else fs.mkdirSync(root, { recursive: true });
  }

  if (fs.existsSync(dest)) {
    if (!forceReinstall) {
      const ours = isOurInstall(dest);
      console.log(ours
        ? "  existing solidcraft-3d folder found; refusing silent overwrite (pass --force-reinstall to back up & replace)"
        : "  foreign folder exists at destination; refusing to touch it (pass --force-reinstall to back up & replace)");
      return "refused";
    }
    const backup = `${dest}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    if (dryRun) console.log(`  [dry-run] rename ${dest} -> ${path.basename(backup)}`);
    else fs.renameSync(dest, backup);
  }

  if (dryRun) {
    console.log(`  [dry-run] copy ${sourceRoot} -> ${dest}`);
    return "planned";
  }
  copyTree(sourceRoot, dest);
  console.log("  installed");
  return "installed";
}

const hosts = selectHosts();
if (!hosts.length) {
  console.error("No existing agent skills directory detected. Pass --target explicitly (e.g. --target claude).");
  process.exit(1);
}

const outcomes = Object.fromEntries(hosts.map(h => [h, installHost(h)]));
console.log("\nSummary:", JSON.stringify(outcomes));
if (Object.values(outcomes).includes("refused")) process.exitCode = 1;
