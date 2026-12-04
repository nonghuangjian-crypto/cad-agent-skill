import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  checkPngHasContent,
  getTimeoutMs,
  measureAndVerifyModel,
  resolveCliExecutable,
  sha256File,
  verifyNativeInspection,
  writeReportSafely,
} from "./cad-utils.mjs";
import { withSolidCraft } from "./mcp-client.mjs";

const [cliArgument, outputArgument, ...extraArgs] = process.argv.slice(2);
if (!cliArgument || !outputArgument || extraArgs.length) {
  console.error("Usage: node smoke-test.mjs <solidcraft-cli path or command> <new output directory>");
  process.exit(2);
}

let cli;
let timeoutMs;
try {
  cli = await resolveCliExecutable(cliArgument);
  timeoutMs = getTimeoutMs();
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

const output = resolve(outputArgument);
const files = {
  initial: join(output, "plate-06.sc"),
  revised: join(output, "plate-08.sc"),
  step: join(output, "plate-08.step"),
  preview: join(output, "plate-08.png"),
  recipe: join(output, "model-commands.json"),
  report: join(output, "verification.json"),
};

const sample = { length: 60, width: 40, holeDiameter: 8, holePitch: 36, thickness: 6 };
const revision = { ...sample, thickness: 8 };
const edit = { name: "plate_thickness", expression: "8 mm" };
const tolerances = { dimensions_mm: 0.01, volume_relative: 0.002 };

const recipe = await readFile(new URL("../examples/two-hole-plate/commands.json", import.meta.url), "utf8");
const { commands } = JSON.parse(recipe);
assert.ok(Array.isArray(commands) && commands.length > 0, "missing sample build commands");

function expectedSpec(spec) {
  return {
    body_count: 1,
    closed: true,
    tolerances,
    bbox: { min: [-spec.length / 2, -spec.width / 2, 0], max: [spec.length / 2, spec.width / 2, spec.thickness] },
    volume_mm3: (spec.length * spec.width - 2 * Math.PI * (spec.holeDiameter / 2) ** 2) * spec.thickness,
    cylinders: [-spec.holePitch / 2, spec.holePitch / 2].map(x => ({
      origin_xy: [x, 0],
      diameter_mm: spec.holeDiameter,
      axis_abs: [null, null, 1],
      extent_length_mm: spec.thickness,
    })),
  };
}

async function measurePlate(call, spec) {
  const target = expectedSpec(spec);
  const measured = await measureAndVerifyModel(call, target);
  console.log("measure", JSON.stringify({ body_count: measured.body_count, bodies: [measured.measured] }));
  console.log("topology", JSON.stringify({ cylinders: measured.cylinders }));
  return {
    expected: {
      bbox: target.bbox,
      volume_mm3: target.volume_mm3,
      hole_centers_x_mm: [-spec.holePitch / 2, spec.holePitch / 2],
      hole_diameter_mm: spec.holeDiameter,
    },
    measured: measured.measured,
    cylinders: measured.cylinders,
  };
}

await mkdir(output, { recursive: true });
await writeFile(files.recipe, recipe, { flag: "wx" });

const report = {
  sample,
  revision,
  units: "mm",
  source: "Bundled synthetic verification sample",
  tolerances,
  measurements: {},
  elapsed_ms: {},
};

async function timed(name, operation) {
  const phaseStart = performance.now();
  const result = await operation();
  report.elapsed_ms[name] = Number((performance.now() - phaseStart).toFixed(1));
  return result;
}

const start = performance.now();
try {
  await withSolidCraft(cli, output, async call => {
    report.engine = await call("version");
    const built = await timed("build", () => call("batch", { commands, rollback: true, verbose: false, timings: true }));
    assert.ok(!built.failed, JSON.stringify(built.failed));
    report.engine_build_ms = built.total_ms;
    report.measurements.initial = await measurePlate(call, sample);
    await call("save", { path: files.initial });

    const changed = await timed("edit_and_rebuild", () => call("set_parameter", edit));
    console.log("parameter change", JSON.stringify(changed));
    assert.ok(changed.recomputed > 0 && !changed.errors?.length, JSON.stringify(changed));
    report.parameter_change = changed;
    report.measurements.revised = await measurePlate(call, revision);
    await call("save", { path: files.revised });
    await timed("export_step", () => call("export", { path: files.step, format: "step" }));

    try {
      await timed("render_preview", () =>
        call("screenshot", { path: files.preview, view: "iso", width: 1000, height: 760, grid: false, axes: false }));
      const pngCheck = await checkPngHasContent(files.preview);
      assert.ok(pngCheck.ok, pngCheck.reason ?? "PNG content check failed");
      report.preview_details = pngCheck;
      report.preview = "PASS";
    } catch (error) {
      report.preview = String(error);
    }
  }, { timeoutMs });

  await timed("native_reopen_and_measure", () => withSolidCraft(cli, output, async call => {
    await call("open", { path: files.revised });
    report.measurements.reopened_native = await measurePlate(call, revision);
    const inspection = await verifyNativeInspection(call, {
      units: "mm",
      min_timeline_length: 4,
      required_params: [{ name: "plate_thickness", value_mm: revision.thickness }],
    }, tolerances.dimensions_mm);
    report.reopened_history = inspection.timeline;
  }, { timeoutMs }));

  await timed("step_reopen_and_measure", () => withSolidCraft(cli, output, async call => {
    await call("open", { path: files.step });
    report.measurements.reopened_step = await measurePlate(call, revision);
  }, { timeoutMs }));

  report.files = {};
  for (const [key, filePath] of Object.entries(files)) {
    if (key === "report" || (key === "preview" && report.preview !== "PASS")) continue;
    report.files[key] = await sha256File(filePath);
  }
  report.verification_scope = {
    geometry_checks_passed: true,
    visual_review_passed: false,
    engineering_approval: false,
  };
  report.status = "PASS";
} catch (error) {
  report.status = "FAIL";
  report.error = String(error);
  throw error;
} finally {
  report.elapsed_ms.total = Number((performance.now() - start).toFixed(1));
  const written = await writeReportSafely(files.report, report, { overwrite: false });
  if (!written.ok) {
    console.error(`Failed to write verification report at ${files.report}: ${written.error?.message ?? written.error}`);
    if (report.status === "PASS") process.exitCode = 1;
  }
  console.log(JSON.stringify({
    status: report.status,
    preview: report.preview ?? "NOT_RUN",
    elapsed_ms: report.elapsed_ms,
    output,
  }));
}
