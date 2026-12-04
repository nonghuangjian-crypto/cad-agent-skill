import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import {
  checkPngHasContent,
  getTimeoutMs,
  inspectExportFile,
  measureAndVerifyModel,
  resolveCliExecutable,
  sha256File,
  verifyNativeInspection,
  writeReportSafely,
} from "./cad-utils.mjs";
import { withSolidCraft } from "./mcp-client.mjs";

const USAGE = [
  "Usage: node verify-part.mjs <solidcraft-cli path or command> <part.sc|part.step>",
  "  [--step <export.step>] [--preview <render.png>] [--check-export <file>...]",
  "  [--spec <expected.json>] [--report <out.json>] [--overwrite]",
].join("\n");

function parseArgs(argv) {
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  const positional = [];
  const options = { overwrite: false, checkExports: [] };
  const valueFlags = new Set(["--step", "--preview", "--spec", "--report"]);

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--check-export") {
      let consumed = 0;
      while (i + 1 < argv.length && !argv[i + 1].startsWith("-")) {
        options.checkExports.push(argv[++i]);
        consumed++;
      }
      if (consumed === 0) throw new Error("Missing value for --check-export");
    } else if (valueFlags.has(token)) {
      const value = argv[++i];
      if (!value || value.startsWith("-")) throw new Error(`Missing value for ${token}`);
      options[token.slice(2)] = value;
    } else if (token === "--overwrite") {
      options.overwrite = true;
    } else if (token.startsWith("-")) {
      throw new Error(`Unknown option: ${token}`);
    } else {
      positional.push(token);
    }
  }
  if (positional.length !== 2) throw new Error("Expected <solidcraft-cli> and <part> arguments");
  return { help: false, cliArg: positional[0], partArg: positional[1], ...options };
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

let cli;
let timeoutMs;
const partPath = resolve(parsed.partArg);
const stepPath = parsed.step ? resolve(parsed.step) : null;
const previewPath = parsed.preview ? resolve(parsed.preview) : null;
const specPath = parsed.spec ? resolve(parsed.spec) : null;
const reportPath = parsed.report ? resolve(parsed.report) : null;
const exportPaths = parsed.checkExports.map(p => resolve(p));

let spec = {};
const inputDigests = {};
try {
  cli = await resolveCliExecutable(parsed.cliArg);
  timeoutMs = getTimeoutMs();
  await access(partPath);
  inputDigests.part = { path: partPath, ...(await sha256File(partPath)) };
  if (stepPath) {
    await access(stepPath);
    inputDigests.step = { path: stepPath, ...(await sha256File(stepPath)) };
  }
  if (previewPath) {
    await access(previewPath);
    inputDigests.preview = { path: previewPath, ...(await sha256File(previewPath)) };
  }
  if (exportPaths.length) {
    inputDigests.exports = [];
    for (const expPath of exportPaths) {
      await access(expPath);
      inputDigests.exports.push({ path: expPath, ...(await sha256File(expPath)) });
    }
  }
  if (specPath) {
    inputDigests.spec = { path: specPath, ...(await sha256File(specPath)) };
    spec = JSON.parse(await readFile(specPath, "utf8"));
  }
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

const workDir = dirname(partPath);
const allowPaths = [workDir];
if (stepPath) allowPaths.push(dirname(stepPath));
if (reportPath) allowPaths.push(dirname(reportPath));

const isNativeSc = extname(partPath).toLowerCase() === ".sc";
const dimTol = spec.tolerances?.dimensions_mm ?? 0.01;
const report = {
  part: partPath,
  step: stepPath,
  preview: previewPath,
  spec: specPath,
  inputs: inputDigests,
  elapsed_ms: {},
  verification_scope: {
    geometry_checks_passed: false,
    visual_review_passed: false,
    engineering_approval: false,
  },
};

const totalStart = performance.now();
try {
  const primaryStart = performance.now();
  await withSolidCraft(cli, workDir, async call => {
    report.engine = await call("version");
    await call("open", { path: partPath });
    report.primary = await measureAndVerifyModel(call, spec);
    if (isNativeSc) {
      const inspection = await verifyNativeInspection(call, {
        units: spec.units ?? null,
        required_params: spec.required_params ?? [],
      }, dimTol);
      report.inspection = {
        units: inspection.units,
        timeline: inspection.timeline,
        params: inspection.params ?? [],
      };
    }
  }, { timeoutMs, allowPaths });
  report.elapsed_ms.primary_reopen = Number((performance.now() - primaryStart).toFixed(1));

  if (stepPath) {
    const stepStart = performance.now();
    await withSolidCraft(cli, workDir, async call => {
      await call("open", { path: stepPath });
      report.step_reopen = await measureAndVerifyModel(call, spec);
    }, { timeoutMs, allowPaths });
    report.elapsed_ms.step_reopen = Number((performance.now() - stepStart).toFixed(1));
  }

  if (previewPath) {
    const pngCheck = await checkPngHasContent(previewPath);
    assert.ok(pngCheck.ok, `Preview check failed: ${pngCheck.reason ?? "invalid PNG"}`);
    report.preview_check = pngCheck;
  }

  if (exportPaths.length) {
    report.export_checks = [];
    for (const expPath of exportPaths) {
      const expCheck = await inspectExportFile(expPath);
      assert.ok(expCheck.ok, `Export signature check failed (${expPath}): ${expCheck.reason ?? "invalid"}`);
      report.export_checks.push(expCheck);
    }
  }

  // Confirm locked input artifacts were not silently modified during verification.
  for (const [key, snapshot] of Object.entries(inputDigests)) {
    const items = Array.isArray(snapshot) ? snapshot : [snapshot];
    for (const item of items) {
      const current = await sha256File(item.path);
      assert.equal(current.sha256, item.sha256, `INPUT_CHANGED_DURING_VERIFY: ${key}:${item.path}`);
    }
  }

  report.verification_scope.geometry_checks_passed = true;
  report.status = "PASS";
} catch (error) {
  report.status = "FAIL";
  report.error = String(error);
  throw error;
} finally {
  report.elapsed_ms.total = Number((performance.now() - totalStart).toFixed(1));
  if (reportPath) {
    const written = await writeReportSafely(reportPath, report, { overwrite: parsed.overwrite });
    if (!written.ok) {
      console.error(`Failed to write report at ${reportPath}: ${written.error?.message ?? written.error}`);
      if (report.status === "PASS") process.exitCode = 1;
    }
  }
  console.log(JSON.stringify({
    status: report.status,
    geometry_checks_passed: report.verification_scope.geometry_checks_passed,
    part: partPath,
    step: stepPath,
    report: reportPath,
    elapsed_ms: report.elapsed_ms,
  }));
}
