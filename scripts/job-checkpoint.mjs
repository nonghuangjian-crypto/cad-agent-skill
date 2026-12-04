#!/usr/bin/env node
/**
 * Isolated CAD job state, parameter fingerprint lock, dependency SHA-256 staging,
 * verified checkpoint promotion, and non-destructive host-fault sealing (`partial`).
 *
 * Works cleanly across both SolidCraft and SolidWorks COM multi-stage workflows
 * using zero third-party npm dependencies.
 */
import { createHash, randomBytes } from "node:crypto";
import { access, copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectExportFile, sha256File } from "./cad-utils.mjs";

const MAX_JOB_BYTES = 4 * 1024 * 1024;
const MAX_JOB_DEPTH = 32;
const SAFE_JOB_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Deterministic canonical JSON serialization with sorted keys. */
export function canonicalStringify(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("NON_FINITE_NUMBER");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalStringify(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value).sort();
    const parts = keys.map(k => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`);
    return `{${parts.join(",")}}`;
  }
  throw new Error(`UNSUPPORTED_JSON_TYPE: ${typeof value}`);
}

/**
 * Strictly parse JSON rejecting BOM/garbage, sizes > 4 MiB, duplicate object keys,
 * non-finite literals, and nesting depth >= 32.
 */
export function parseStrictJson(text) {
  if (typeof text !== "string") throw new Error("Expected JSON string");
  if (Buffer.byteLength(text, "utf8") > MAX_JOB_BYTES) {
    throw new Error("JSON_INPUT_TOO_LARGE");
  }
  const clean = text.replace(/^\uFEFF/, "");
  let idx = 0;

  function skipWs() {
    while (idx < clean.length && (clean[idx] === " " || clean[idx] === "\t" || clean[idx] === "\n" || clean[idx] === "\r")) {
      idx++;
    }
  }

  function parseValue(depth) {
    skipWs();
    if (idx >= clean.length) throw new Error("UNEXPECTED_JSON_EOF");
    const ch = clean[idx];
    if (ch === "{") {
      if (depth >= MAX_JOB_DEPTH) throw new Error("JSON_DEPTH_LIMIT_EXCEEDED");
      idx++;
      skipWs();
      const obj = {};
      const seen = new Set();
      if (clean[idx] === "}") { idx++; return obj; }
      while (true) {
        skipWs();
        if (clean[idx] !== '"') throw new Error("EXPECTED_OBJECT_KEY");
        const key = parseString();
        if (seen.has(key)) throw new Error(`DUPLICATE_JSON_KEY: ${key}`);
        seen.add(key);
        skipWs();
        if (clean[idx] !== ":") throw new Error("EXPECTED_COLON");
        idx++;
        obj[key] = parseValue(depth + 1);
        skipWs();
        if (clean[idx] === "}") { idx++; return obj; }
        if (clean[idx] !== ",") throw new Error("EXPECTED_COMMA_OR_BRACE");
        idx++;
      }
    }
    if (ch === "[") {
      if (depth >= MAX_JOB_DEPTH) throw new Error("JSON_DEPTH_LIMIT_EXCEEDED");
      idx++;
      skipWs();
      const arr = [];
      if (clean[idx] === "]") { idx++; return arr; }
      while (true) {
        arr.push(parseValue(depth + 1));
        skipWs();
        if (clean[idx] === "]") { idx++; return arr; }
        if (clean[idx] !== ",") throw new Error("EXPECTED_COMMA_OR_BRACKET");
        idx++;
      }
    }
    if (ch === '"') return parseString();
    if (clean.startsWith("true", idx)) { idx += 4; return true; }
    if (clean.startsWith("false", idx)) { idx += 5; return false; }
    if (clean.startsWith("null", idx)) { idx += 4; return null; }
    if (ch === "-" || (ch >= "0" && ch <= "9")) return parseNumber();
    throw new Error(`UNEXPECTED_JSON_TOKEN at ${idx}`);
  }

  function parseString() {
    const start = idx;
    idx++; // skip opening quote
    while (idx < clean.length) {
      const ch = clean[idx];
      if (ch === "\\") { idx += 2; continue; }
      if (ch === '"') {
        idx++;
        return JSON.parse(clean.slice(start, idx));
      }
      if (ch.charCodeAt(0) < 0x20) throw new Error("UNESCAPED_CONTROL_CHAR");
      idx++;
    }
    throw new Error("UNTERMINATED_JSON_STRING");
  }

  function parseNumber() {
    const slice = clean.slice(idx);
    const m = slice.match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (!m) throw new Error("INVALID_JSON_NUMBER");
    idx += m[0].length;
    const num = Number(m[0]);
    if (!Number.isFinite(num)) throw new Error("NON_FINITE_NUMBER");
    return num;
  }

  const parsed = parseValue(0);
  skipWs();
  if (idx !== clean.length) throw new Error("TRAILING_JSON_DATA");
  return parsed;
}

function ensureContained(baseDir, candidatePath) {
  const base = resolve(baseDir);
  const target = resolve(candidatePath);
  const rel = relative(base, target);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`PATH_ESCAPES_ROOT: ${candidatePath}`);
  }
  return target;
}

/**
 * Initialize an isolated run folder for a job specification, lock its `job_id` to
 * its canonical parameter JSON, and stage dependencies under `references/` with SHA-256 verification.
 */
export async function initJobRun({ workspaceDir, job, hostPid = null } = {}) {
  if (!workspaceDir) throw new Error("Missing workspaceDir");
  if (!job || typeof job !== "object" || Array.isArray(job)) throw new Error("Expected job object");
  if (typeof job.job_id !== "string" || !SAFE_JOB_ID_RE.test(job.job_id)) {
    throw new Error(`INVALID_JOB_ID: ${job.job_id}`);
  }

  const root = resolve(workspaceDir);
  const jobDir = ensureContained(root, join(root, "jobs", job.job_id));
  await mkdir(jobDir, { recursive: true });

  const canonicalJob = canonicalStringify(job);
  const fingerprint = createHash("sha256").update(canonicalJob).digest("hex");
  const requestPath = join(jobDir, "request.json");

  try {
    await access(requestPath);
    const existing = parseStrictJson(await readFile(requestPath, "utf8"));
    if (canonicalStringify(existing) !== canonicalJob) {
      throw new Error(`JOB_ID_SPEC_MISMATCH: job_id '${job.job_id}' already exists with different parameters`);
    }
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    await writeFile(requestPath, JSON.stringify(job, null, 2) + "\n", { flag: "wx" });
  }

  const runName = `run-${Date.now()}-${randomBytes(4).toString("hex")}`;
  const runDir = ensureContained(jobDir, join(jobDir, runName));
  await mkdir(runDir, { recursive: true });
  await writeFile(join(runDir, "normalized.json"), JSON.stringify(job, null, 2) + "\n", { flag: "wx" });

  const stagedDeps = [];
  const deps = Array.isArray(job.dependencies) ? job.dependencies : [];
  for (let i = 0; i < deps.length; i++) {
    const dep = deps[i];
    if (!dep || typeof dep.id !== "string" || !SAFE_JOB_ID_RE.test(dep.id)) {
      throw new Error(`INVALID_DEPENDENCY_ID at index ${i}`);
    }
    if (typeof dep.path !== "string" || !dep.path) {
      throw new Error(`MISSING_DEPENDENCY_PATH: ${dep.id}`);
    }
    const sourcePath = isAbsolute(dep.path) ? resolve(dep.path) : ensureContained(root, join(root, dep.path));
    await stat(sourcePath);
    const actualSource = await sha256File(sourcePath);
    if (dep.sha256 && actualSource.sha256 !== dep.sha256.toLowerCase()) {
      throw new Error(`DEPENDENCY_HASH_MISMATCH: ${dep.id}`);
    }

    const nestedRef = job.document_type === "drawing" && i > 0 ? join("references", "references") : "references";
    const refDir = ensureContained(runDir, join(runDir, nestedRef));
    await mkdir(refDir, { recursive: true });
    const targetPath = join(refDir, `${dep.id}${extname(sourcePath).toUpperCase() || ""}`);
    await copyFile(sourcePath, targetPath);
    const copied = await sha256File(targetPath);
    if (copied.sha256 !== actualSource.sha256) {
      throw new Error(`STAGED_COPY_CORRUPTED: ${dep.id}`);
    }
    stagedDeps.push({
      id: dep.id,
      relative_path: relative(runDir, targetPath).replace(/\\/g, "/"),
      sha256: copied.sha256,
      bytes: copied.bytes,
    });
  }

  const state = {
    job_id: job.job_id,
    document_type: job.document_type ?? null,
    fingerprint,
    status: "running",
    stage: "initialized",
    host_pid: hostPid,
    created_at: new Date().toISOString(),
    dependencies: stagedDeps,
    checkpoints: [],
    last_checkpoint: null,
    fault: null,
  };
  await writeFile(join(runDir, "job_state.json"), JSON.stringify(state, null, 2) + "\n", { flag: "wx" });
  return { jobDir, runDir, state };
}

/** Promote a verified artifact stage into checkpoint history and write checkpoint.json. */
export async function promoteCheckpoint({ runDir, stage, artifactPath, solidworksMajor = null } = {}) {
  if (!runDir || !stage || !artifactPath) {
    throw new Error("promoteCheckpoint requires runDir, stage, and artifactPath");
  }
  const absRun = resolve(runDir);
  const statePath = join(absRun, "job_state.json");
  const state = parseStrictJson(await readFile(statePath, "utf8"));
  const absArtifact = resolve(artifactPath);
  const digest = await sha256File(absArtifact);
  const inspection = await inspectExportFile(absArtifact, { solidworksMajor });
  if (!inspection.ok) {
    throw new Error(`CHECKPOINT_ARTIFACT_INVALID: ${inspection.reason ?? basename(absArtifact)}`);
  }

  const entry = {
    stage,
    artifact_name: basename(absArtifact),
    artifact_path: absArtifact,
    sha256: digest.sha256,
    bytes: digest.bytes,
    container: inspection.container ?? inspection.format,
    recorded_at: new Date().toISOString(),
  };
  state.status = "checkpointed";
  state.stage = stage;
  state.checkpoints.push(entry);
  state.last_checkpoint = entry;
  await writeFile(join(absRun, "checkpoint.json"), JSON.stringify(entry, null, 2) + "\n");
  await writeFile(statePath, JSON.stringify(state, null, 2) + "\n");
  return state;
}

/** Non-destructively mark an interrupted CAD run as `partial` without deleting prior checkpoints. */
export async function sealHostFault({ runDir, reason, hostPid = null } = {}) {
  if (!runDir || !reason) throw new Error("sealHostFault requires runDir and reason");
  const absRun = resolve(runDir);
  const statePath = join(absRun, "job_state.json");
  const state = parseStrictJson(await readFile(statePath, "utf8"));
  state.status = "partial";
  state.fault = {
    reason,
    host_pid: hostPid ?? state.host_pid,
    sealed_at: new Date().toISOString(),
    recovery_action: state.last_checkpoint
      ? `Bind a blank CAD session, verify checkpoint hash ${state.last_checkpoint.sha256.slice(0, 12)}..., and resume in a new run directory.`
      : "Inspect stderr/logs, bind a clean CAD host session, and restart from the locked request.json.",
  };
  await writeFile(statePath, JSON.stringify(state, null, 2) + "\n");
  return state;
}

/** Read and return current job_state.json from a run directory. */
export async function inspectJobRun(runDir) {
  const statePath = join(resolve(runDir), "job_state.json");
  return parseStrictJson(await readFile(statePath, "utf8"));
}

const USAGE = [
  "Usage:",
  "  node job-checkpoint.mjs init --workspace <dir> --job <spec.json> [--host-pid <pid>]",
  "  node job-checkpoint.mjs checkpoint --run <run-dir> --stage <name> --artifact <file> [--sw-major <n>]",
  "  node job-checkpoint.mjs seal-fault --run <run-dir> --reason <text> [--host-pid <pid>]",
  "  node job-checkpoint.mjs inspect --run <run-dir>",
].join("\n");

function parseCli(argv) {
  if (!argv.length || argv.includes("--help") || argv.includes("-h")) return { help: true };
  const cmd = argv[0];
  if (!["init", "checkpoint", "seal-fault", "inspect"].includes(cmd)) {
    throw new Error(`Unknown command: ${cmd}`);
  }
  const opts = {};
  for (let i = 1; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith("--")) throw new Error(`Unexpected token: ${k}`);
    const v = argv[++i];
    if (!v || v.startsWith("--")) throw new Error(`Missing value for ${k}`);
    opts[k.slice(2)] = v;
  }
  return { help: false, cmd, opts };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let parsed;
  try {
    parsed = parseCli(process.argv.slice(2));
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`);
    process.exit(2);
  }
  if (parsed.help) {
    console.log(USAGE);
    process.exit(0);
  }
  try {
    const { cmd, opts } = parsed;
    if (cmd === "init") {
      if (!opts.workspace || !opts.job) throw new Error("init requires --workspace and --job");
      const job = parseStrictJson(await readFile(resolve(opts.job), "utf8"));
      const pid = opts["host-pid"] ? Number(opts["host-pid"]) : null;
      const out = await initJobRun({ workspaceDir: opts.workspace, job, hostPid: pid });
      console.log(JSON.stringify({ ok: true, run_dir: out.runDir, job_state: out.state }, null, 2));
    } else if (cmd === "checkpoint") {
      const out = await promoteCheckpoint({
        runDir: opts.run,
        stage: opts.stage,
        artifactPath: opts.artifact,
        solidworksMajor: opts["sw-major"] ?? null,
      });
      console.log(JSON.stringify({ ok: true, job_state: out }, null, 2));
    } else if (cmd === "seal-fault") {
      const pid = opts["host-pid"] ? Number(opts["host-pid"]) : null;
      const out = await sealHostFault({ runDir: opts.run, reason: opts.reason, hostPid: pid });
      console.log(JSON.stringify({ ok: true, job_state: out }, null, 2));
    } else if (cmd === "inspect") {
      if (!opts.run) throw new Error("inspect requires --run");
      const out = await inspectJobRun(opts.run);
      console.log(JSON.stringify({ ok: true, job_state: out }, null, 2));
    }
  } catch (err) {
    console.error(JSON.stringify({ ok: false, error: err.message }));
    process.exit(1);
  }
}
