/**
 * Zero-side-effect package & dual-backend runtime preflight for solidcraft-3d.
 * Never downloads files, modifies config, closes documents, or launches desktop CAD software.
 * Only spawns a temporary headless stdio MCP probe when `--probe-mcp` is explicitly passed.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { access } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getTimeoutMs, resolveCliExecutable } from "./cad-utils.mjs";
import { withSolidCraft } from "./mcp-client.mjs";

const REQUIRED_FILES = [
  "SKILL.md",
  "capabilities.yaml",
  "README.md",
  "references/workflow.md",
  "references/solidworks-com.md",
  "references/autocad-2d-dxf.md",
  "scripts/install.mjs",
  "scripts/preflight.mjs",
  "scripts/mcp-client.mjs",
  "scripts/cad-utils.mjs",
  "scripts/job-checkpoint.mjs",
  "scripts/smoke-test.mjs",
  "scripts/verify-part.mjs",
  "examples/two-hole-plate/commands.json",
  "examples/two-hole-plate/verification-sample.json",
];

const USAGE = [
  "Usage: node preflight.mjs [--mode reference|cli] [--backend solidcraft|solidworks|autocad|all]",
  "  [--cli <solidcraft-cli>] [--probe-mcp]",
].join("\n");

function parseArgs(argv) {
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  let mode = "reference";
  let backend = "solidcraft";
  let cli = "solidcraft-cli";
  let probeMcp = false;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--mode") {
      mode = argv[++i];
      if (!["reference", "cli"].includes(mode)) throw new Error(`Invalid --mode: ${mode}`);
    } else if (token === "--backend") {
      backend = argv[++i];
      if (!["solidcraft", "solidworks", "autocad", "all"].includes(backend)) throw new Error(`Invalid --backend: ${backend}`);
    } else if (token === "--cli") {
      cli = argv[++i];
      if (!cli || cli.startsWith("-")) throw new Error("Missing value for --cli");
    } else if (token === "--probe-mcp") {
      probeMcp = true;
    } else {
      throw new Error(`Unknown option: ${token}`);
    }
  }
  return { help: false, mode, backend, cli, probeMcp };
}

function findOnPath(commandName) {
  const finder = process.platform === "win32" ? "where.exe" : "which";
  try {
    const out = execFileSync(finder, [commandName], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.split(/\r?\n/).map(s => s.trim()).filter(Boolean)[0] ?? null;
  } catch {
    return null;
  }
}

function queryRegDefault(keyPath) {
  try {
    const out = execFileSync("reg.exe", ["query", keyPath, "/ve"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const line = out.split(/\r?\n/).find(l => l.includes("REG_"));
    if (!line) return null;
    const match = line.match(/REG_\w+\s+(.*)$/);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

function discoverSolidWorksReleases() {
  const found = {};
  try {
    const out = execFileSync("reg.exe", ["query", "HKCR", "/f", "SldWorks.Application.", "/k"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const rawLine of out.split(/\r?\n/)) {
      const match = rawLine.trim().match(/^HKEY_CLASSES_ROOT\\SldWorks\.Application\.(\d{1,3})$/i);
      if (!match) continue;
      const major = Number(match[1]);
      const clsid = queryRegDefault(`HKCR\\SldWorks.Application.${major}\\CLSID`);
      const cmd = clsid ? queryRegDefault(`HKCR\\CLSID\\${clsid}\\LocalServer32`) : null;
      if (!cmd) continue;
      const exeMatch = cmd.match(/"?([^"\r\n]*?SLDWORKS\.exe)"?/i);
      if (!exeMatch) continue;
      const exePath = exeMatch[1].trim();
      const installDir = dirname(exePath);
      found[major] = {
        clsid,
        executable: exePath,
        install_dir: installDir,
        available: isAbsolute(exePath)
          && existsSync(exePath)
          && existsSync(join(installDir, "SolidWorks.Interop.sldworks.dll")),
      };
    }
  } catch {
    // Registry lookup is optional when SOLIDWORKS_INSTALL_DIR + SOLIDWORKS_REVISION_MAJOR are explicitly set.
  }
  return found;
}

function detectPython312() {
  for (const bin of ["python", "py"]) {
    const args = bin === "py" ? ["-3", "--version"] : ["--version"];
    try {
      const out = execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
      const m = out.match(/Python\s+(\d+)\.(\d+)\.(\d+)/i);
      if (m) {
        const major = Number(m[1]);
        const minor = Number(m[2]);
        return { found: true, command: bin, version: `${major}.${minor}.${m[3]}`, supported: major > 3 || (major === 3 && minor >= 12) };
      }
    } catch {
      // Try next Python launcher.
    }
  }
  return { found: false, command: null, version: null, supported: false };
}

function listRunningSolidWorksPids() {
  try {
    const out = execFileSync("tasklist.exe", ["/FI", "IMAGENAME eq SLDWORKS.exe", "/FO", "CSV", "/NH"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const pids = [];
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/^"SLDWORKS\.exe","(\d+)"/i);
      if (m) pids.push(Number(m[1]));
    }
    return pids;
  } catch {
    return [];
  }
}

function inspectSolidWorksReadOnly(env = process.env) {
  if (process.platform !== "win32") {
    return {
      ok: false,
      status: "BLOCKED",
      stage: "platform",
      error: "SolidWorks COM backend requires Windows x64.",
      read_only: true,
    };
  }

  const systemRoot = env.SystemRoot || "";
  const ps51 = isAbsolute(systemRoot)
    ? join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : null;
  const ps51Ok = Boolean(ps51 && existsSync(ps51));
  const pyInfo = detectPython312();

  const rawTargetPid = env.SOLIDWORKS_TARGET_PID ?? "0";
  if (!/^\d+$/.test(rawTargetPid) || Number(rawTargetPid) > 2147483647) {
    return {
      ok: false,
      status: "BLOCKED",
      stage: "target_pid",
      error: "SOLIDWORKS_TARGET_PID must be a decimal process ID.",
      read_only: true,
    };
  }
  const targetPid = Number(rawTargetPid);
  const runningPids = listRunningSolidWorksPids();

  const rawMajor = env.SOLIDWORKS_REVISION_MAJOR;
  if (rawMajor !== undefined && rawMajor !== "" && !/^[1-9]\d{0,2}$/.test(rawMajor)) {
    return {
      ok: false,
      status: "BLOCKED",
      stage: "configuration",
      error: "SOLIDWORKS_REVISION_MAJOR must be a positive integer COM major (e.g. 22).",
      read_only: true,
    };
  }

  const releases = discoverSolidWorksReleases();
  let selectedMajor = rawMajor ? Number(rawMajor) : null;
  let installDir = env.SOLIDWORKS_INSTALL_DIR ? resolve(env.SOLIDWORKS_INSTALL_DIR) : null;

  if (!installDir) {
    const usableMajors = Object.entries(releases)
      .filter(([, info]) => info.available)
      .map(([maj]) => Number(maj))
      .sort((a, b) => a - b);

    if (selectedMajor == null) {
      if (releases[22]?.available) selectedMajor = 22;
      else if (usableMajors.length === 1) selectedMajor = usableMajors[0];
      else if (usableMajors.length > 1) {
        return {
          ok: false,
          status: "BLOCKED",
          stage: "configuration",
          registered_majors: usableMajors,
          error: `Multiple SolidWorks COM majors registered (${usableMajors.join(", ")}); set SOLIDWORKS_REVISION_MAJOR.`,
          read_only: true,
        };
      }
    }
    if (selectedMajor != null && releases[selectedMajor]?.available) {
      installDir = releases[selectedMajor].install_dir;
    }
  } else if (selectedMajor == null) {
    selectedMajor = 22;
  }

  const installOk = Boolean(
    installDir
    && isAbsolute(installDir)
    && existsSync(join(installDir, "SLDWORKS.exe"))
    && existsSync(join(installDir, "SolidWorks.Interop.sldworks.dll")),
  );

  const programData = env.ProgramData || "";
  const defaultTemplateDir = selectedMajor != null && isAbsolute(programData)
    ? join(programData, "SolidWorks", `SolidWorks ${selectedMajor + 1992}`, "templates")
    : null;

  const templateMap = {
    part: { envKey: "SOLIDWORKS_PART_TEMPLATE", file: "gb_part.prtdot" },
    assembly: { envKey: "SOLIDWORKS_ASSEMBLY_TEMPLATE", file: "gb_assembly.asmdot" },
    drawing: { envKey: "SOLIDWORKS_DRAWING_TEMPLATE", file: "gb_a4.drwdot" },
  };
  const templates = {};
  const missingTemplates = [];
  for (const [kind, spec] of Object.entries(templateMap)) {
    const candidate = env[spec.envKey] || (defaultTemplateDir ? join(defaultTemplateDir, spec.file) : null);
    const exists = Boolean(candidate && isAbsolute(candidate) && existsSync(candidate));
    templates[kind] = { path: candidate, exists };
    if (!exists) missingTemplates.push(`${kind}:${candidate ?? "unresolved"}`);
  }

  const optionalSheets = {};
  if (templates.drawing.path) {
    const drwDir = dirname(templates.drawing.path);
    for (const size of [0, 1, 2, 3]) {
      optionalSheets[`A${size}`] = existsSync(join(drwDir, `gb_a${size}.drwdot`));
    }
  }

  const pidMatch = targetPid === 0 || runningPids.includes(targetPid);
  const ready = ps51Ok && pyInfo.supported && installOk && missingTemplates.length === 0 && pidMatch;
  let stage = "ready";
  let error = null;
  if (!ps51Ok) { stage = "powershell"; error = "Missing 64-bit Windows PowerShell 5.1 executable."; }
  else if (!pyInfo.supported) { stage = "python_version"; error = "Python 3.12+ required for SolidWorks COM automation."; }
  else if (!installOk) { stage = "installation"; error = "No usable SolidWorks SLDWORKS.exe + Interop PIA found (set SOLIDWORKS_INSTALL_DIR / SOLIDWORKS_REVISION_MAJOR)."; }
  else if (!pidMatch) { stage = "target_pid"; error = `SOLIDWORKS_TARGET_PID=${targetPid} is not active among running PIDs: ${runningPids.join(", ") || "none"}.`; }
  else if (missingTemplates.length) { stage = "templates"; error = `Missing GB templates: ${missingTemplates.join(", ")}`; }

  return {
    ok: ready,
    status: ready ? "PASS" : "BLOCKED",
    stage,
    selected_major: selectedMajor,
    install_directory: installDir,
    powershell_51: ps51Ok,
    python: pyInfo,
    running_pids: runningPids,
    target_pid: targetPid,
    templates,
    optional_sheet_templates: optionalSheets,
    read_only: true,
    ...(error ? { error } : {}),
  };
}

function inspectAutoCadReadOnly(env = process.env) {
  if (process.platform !== "win32") {
    return {
      ok: false,
      status: "BLOCKED",
      stage: "platform",
      error: "AutoCAD Core Console discovery currently supports Windows hosts or PATH accoreconsole.",
      read_only: true,
    };
  }

  const candidates = [];
  if (env.AUTOCAD_CORE_CONSOLE && isAbsolute(env.AUTOCAD_CORE_CONSOLE)) {
    candidates.push(resolve(env.AUTOCAD_CORE_CONSOLE));
  }
  const onPath = findOnPath("accoreconsole.exe");
  if (onPath) candidates.push(onPath);

  try {
    const out = execFileSync("reg.exe", ["query", "HKLM\\SOFTWARE\\Autodesk\\AutoCAD", "/s", "/v", "AcadLocation"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const rawLine of out.split(/\r?\n/)) {
      const m = rawLine.match(/AcadLocation\s+REG_SZ\s+(.+)$/i);
      if (m) candidates.push(join(m[1].trim(), "accoreconsole.exe"));
    }
  } catch {
    // Registry lookup is optional.
  }

  for (const drive of ["C:", "D:", "E:"]) {
    for (const yr of [2026, 2025, 2024, 2023, 2022, 2021, 2020]) {
      candidates.push(`${drive}\\Program Files\\Autodesk\\AutoCAD ${yr}\\accoreconsole.exe`);
      candidates.push(`${drive}\\AutoCAD ${yr}\\accoreconsole.exe`);
    }
  }

  const unique = [...new Set(candidates)];
  const found = unique.filter(p => isAbsolute(p) && existsSync(p));
  const selected = found[0] ?? null;
  return {
    ok: Boolean(selected),
    status: selected ? "PASS" : "BLOCKED",
    accoreconsole: selected,
    discovered: found,
    read_only: true,
    ...(selected ? {} : { error: "accoreconsole.exe not found (set AUTOCAD_CORE_CONSOLE if installed in a custom directory)." }),
  };
}

let parsed;
try {
  parsed = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(`${error.message}\n${USAGE}`);
  process.exit(2);
}

if (parsed.help) {
  console.log(USAGE);
  process.exit(0);
}

const skillRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const missingFiles = [];
for (const rel of REQUIRED_FILES) {
  try {
    await access(join(skillRoot, rel));
  } catch {
    missingFiles.push(rel);
  }
}

const nodeMajor = Number(process.versions.node.split(".")[0]);
const nodeSupported = Number.isFinite(nodeMajor) && nodeMajor >= 20;

const result = {
  skill_root: skillRoot,
  requested_mode: parsed.mode,
  requested_backend: parsed.backend,
  package_complete: missingFiles.length === 0,
  missing_files: missingFiles,
  platform: process.platform,
  node_version: process.versions.node,
  node_supported: nodeSupported,
  cli_checked: false,
  cli_found: null,
  cli_resolved: null,
  mcp_probed: false,
  engine: null,
  solidworks_checked: false,
  solidworks: null,
  autocad_checked: false,
  autocad: null,
  network_accessed: false,
  configuration_changed: false,
};

let ok = result.package_complete && result.node_supported;
if (parsed.mode === "cli") {
  const checkSc = parsed.backend === "solidcraft" || parsed.backend === "all";
  const checkSw = parsed.backend === "solidworks" || parsed.backend === "all";
  const checkAcad = parsed.backend === "autocad" || parsed.backend === "all";

  if (checkSc) {
    result.cli_checked = true;
    try {
      const resolvedArg = await resolveCliExecutable(parsed.cli);
      const isPath = /[\\/]/.test(parsed.cli) || parsed.cli.startsWith(".");
      const located = isPath ? resolvedArg : findOnPath(resolvedArg);
      result.cli_found = Boolean(located);
      result.cli_resolved = located;
      ok = ok && result.cli_found;

      if (result.cli_found && parsed.probeMcp) {
        const timeoutMs = getTimeoutMs();
        result.mcp_probed = true;
        result.engine = await withSolidCraft(located, resolve(skillRoot, "examples/two-hole-plate"),
          call => call("version"), { timeoutMs });
      }
    } catch (error) {
      result.cli_found = false;
      result.cli_error = String(error.message ?? error);
      ok = false;
    }
  }

  if (checkSw) {
    result.solidworks_checked = true;
    result.solidworks = inspectSolidWorksReadOnly(process.env);
    if (parsed.backend === "solidworks") {
      ok = ok && result.solidworks.ok;
    }
  }

  if (checkAcad) {
    result.autocad_checked = true;
    result.autocad = inspectAutoCadReadOnly(process.env);
    if (parsed.backend === "autocad") {
      ok = ok && result.autocad.ok;
    }
  }

  if (parsed.backend === "all") {
    ok = result.package_complete && result.node_supported && (Boolean(result.cli_found) || Boolean(result.solidworks?.ok) || Boolean(result.autocad?.ok));
  }
}

result.ok = ok;
if (!result.package_complete) {
  result.next_action = "Restore missing Skill package files before use.";
} else if (!result.node_supported) {
  result.next_action = "Install Node.js 20+ to run solidcraft-3d verification scripts.";
} else if (parsed.mode === "reference") {
  result.next_action = "Read SKILL.md and capabilities.yaml; pass --mode cli --backend solidcraft|solidworks|autocad|all to check local CAD hosts.";
} else if (!ok) {
  result.next_action = "Requested CAD backend is not ready; do not fabricate geometry, drawings, or exports.";
} else {
  result.next_action = "Environment ready for verified CAD workflow execution.";
}

console.log(JSON.stringify(result, null, 2));
process.exit(ok ? 0 : 2);
