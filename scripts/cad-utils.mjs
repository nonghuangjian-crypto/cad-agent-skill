import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { inflateSync } from "node:zlib";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const OLE2_SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const CHANNELS_BY_COLOR_TYPE = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** Resolve a CLI binary path (verifying existence) or preserve a bare PATH command name. */
export async function resolveCliExecutable(cliArgument) {
  if (!cliArgument || typeof cliArgument !== "string" || !cliArgument.trim()) {
    throw new Error("Missing SolidCraft CLI path or command");
  }
  const isPathLike = /[\\/]/.test(cliArgument) || cliArgument.startsWith(".");
  const cli = isPathLike ? resolve(cliArgument) : cliArgument;
  if (isPathLike) {
    try {
      await access(cli);
    } catch {
      throw new Error(`SolidCraft CLI executable not found at: ${cli}`);
    }
  }
  return cli;
}

/** Parse SOLIDCRAFT_TIMEOUT_MS from env, defaulting to 30000 ms when unset or blank. */
export function getTimeoutMs(env = process.env) {
  const raw = env?.SOLIDCRAFT_TIMEOUT_MS;
  if (raw === undefined || String(raw).trim() === "") return 30000;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`SOLIDCRAFT_TIMEOUT_MS must be a positive number, got: ${raw}`);
  }
  return parsed;
}

/** Compute file size in bytes and lowercase SHA-256 hex digest. */
export async function sha256File(filePath) {
  const buf = await readFile(filePath);
  return {
    bytes: buf.length,
    sha256: createHash("sha256").update(buf).digest("hex"),
  };
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Verify a PNG file has a valid header and contains non-uniform (non-blank) image pixels
 * using pure Node.js zlib decompression (supports standard 8-bit non-interlaced PNGs).
 */
export async function checkPngHasContent(pngPath) {
  const buf = await readFile(pngPath);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { ok: false, reason: "INVALID_PNG_SIGNATURE" };
  }

  let offset = 8;
  let ihdr = null;
  const idats = [];

  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      return { ok: false, reason: "TRUNCATED_PNG_CHUNK" };
    }
    const chunkData = buf.subarray(dataStart, dataEnd);
    if (type === "IHDR" && length >= 13) {
      ihdr = {
        width: chunkData.readUInt32BE(0),
        height: chunkData.readUInt32BE(4),
        bitDepth: chunkData[8],
        colorType: chunkData[9],
        compression: chunkData[10],
        filter: chunkData[11],
        interlace: chunkData[12],
      };
    } else if (type === "IDAT") {
      idats.push(chunkData);
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (!ihdr || ihdr.width === 0 || ihdr.height === 0 || idats.length === 0) {
    return { ok: false, reason: "INVALID_PNG_IHDR_OR_IDAT" };
  }

  const bpp = CHANNELS_BY_COLOR_TYPE[ihdr.colorType];
  if (!bpp || ihdr.bitDepth !== 8 || ihdr.compression !== 0 || ihdr.filter !== 0 || ihdr.interlace !== 0) {
    return { ok: true, nonBlank: null, checkedHeaderOnly: true, ...ihdr };
  }

  const stride = ihdr.width * bpp;
  const expectedBytes = ihdr.height * (1 + stride);
  if (expectedBytes > 64 * 1024 * 1024) {
    return { ok: true, nonBlank: null, checkedHeaderOnly: true, ...ihdr };
  }

  let raw;
  try {
    raw = inflateSync(Buffer.concat(idats), { maxOutputLength: 64 * 1024 * 1024 });
  } catch {
    return { ok: false, reason: "CORRUPT_PNG_IDAT" };
  }
  if (raw.length < expectedBytes) {
    return { ok: false, reason: "TRUNCATED_PNG_SCANLINES" };
  }

  let prevRow = new Uint8Array(stride);
  let firstPixel = null;

  for (let y = 0; y < ihdr.height; y++) {
    const rowStart = y * (1 + stride);
    const filterType = raw[rowStart];
    const currRow = new Uint8Array(stride);

    for (let x = 0; x < stride; x++) {
      const xByte = raw[rowStart + 1 + x];
      const a = x >= bpp ? currRow[x - bpp] : 0;
      const b = prevRow[x];
      const c = x >= bpp ? prevRow[x - bpp] : 0;
      if (filterType === 0) currRow[x] = xByte;
      else if (filterType === 1) currRow[x] = (xByte + a) & 0xff;
      else if (filterType === 2) currRow[x] = (xByte + b) & 0xff;
      else if (filterType === 3) currRow[x] = (xByte + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) currRow[x] = (xByte + paethPredictor(a, b, c)) & 0xff;
      else return { ok: false, reason: `UNSUPPORTED_PNG_FILTER_${filterType}` };
    }

    if (!firstPixel) {
      firstPixel = currRow.slice(0, bpp);
    }
    for (let x = 0; x < stride; x++) {
      if (currRow[x] !== firstPixel[x % bpp]) {
        return { ok: true, nonBlank: true, width: ihdr.width, height: ihdr.height, colorType: ihdr.colorType };
      }
    }
    prevRow = currRow;
  }

  return { ok: false, reason: "BLANK_OR_UNIFORM_IMAGE", width: ihdr.width, height: ihdr.height, colorType: ihdr.colorType };
}

/** Assert that a finite measured scalar lies within +/-tolerance of reference. */
export function near(actual, reference, tolerance, message) {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - reference) <= tolerance,
    `${message}: expected ${reference}, measured ${actual}, tolerance ${tolerance}`,
  );
}

/** Deterministic geometric ordering independent of native or STEP face IDs. */
export function sortCylindersGeometrically(cylinders) {
  return [...cylinders].sort((a, b) =>
    (a.origin[0] - b.origin[0])
    || (a.origin[1] - b.origin[1])
    || (a.origin[2] - b.origin[2])
    || (a.radius - b.radius));
}

function originDistanceSq(actualOrigin, expectedSpec) {
  const target = Array.isArray(expectedSpec.origin) ? expectedSpec.origin : expectedSpec.origin_xy;
  if (!Array.isArray(target)) return 0;
  let sum = 0;
  for (let i = 0; i < target.length; i++) {
    if (target[i] != null) sum += (actualOrigin[i] - target[i]) ** 2;
  }
  return sum;
}

/**
 * Pair measured cylindrical holes against expected specs strictly by geometry
 * (origin, radius/diameter, axis, extent) rather than unstable STEP face IDs.
 */
export function matchCylindersGeometrically(measuredCylinders, expectedCylinders, dimTol = 0.01) {
  assert.equal(measuredCylinders.length, expectedCylinders.length,
    `expected ${expectedCylinders.length} cylindrical holes, measured ${measuredCylinders.length}`);
  const remaining = sortCylindersGeometrically(measuredCylinders);
  const matched = [];

  for (const exp of expectedCylinders) {
    let bestIndex = 0;
    let bestScore = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const m = remaining[i];
      const diaDiff = Number.isFinite(exp.diameter_mm) ? (m.radius * 2 - exp.diameter_mm) ** 2 : 0;
      const score = originDistanceSq(m.origin, exp) + diaDiff;
      if (score < bestScore) {
        bestScore = score;
        bestIndex = i;
      }
    }
    const [hole] = remaining.splice(bestIndex, 1);
    if (exp.diameter_mm != null) {
      near(hole.radius * 2, exp.diameter_mm, dimTol, "hole diameter");
    }
    const coords = Array.isArray(exp.origin) ? exp.origin : exp.origin_xy;
    if (Array.isArray(coords)) {
      coords.forEach((coord, idx) => {
        if (coord != null) near(hole.origin[idx], coord, dimTol, `hole origin axis ${idx}`);
      });
    }
    if (Array.isArray(exp.axis)) {
      exp.axis.forEach((comp, idx) => {
        if (comp != null) near(hole.axis[idx], comp, 1e-4, `hole axis component ${idx}`);
      });
    }
    if (Array.isArray(exp.axis_abs)) {
      exp.axis_abs.forEach((comp, idx) => {
        if (comp != null) near(Math.abs(hole.axis[idx]), Math.abs(comp), 1e-6, `hole abs axis ${idx}`);
      });
    }
    if (exp.extent_length_mm != null) {
      near(hole.extent[1] - hole.extent[0], exp.extent_length_mm, dimTol, "through-hole extent length");
    }
    matched.push(hole);
  }
  return sortCylindersGeometrically(matched);
}

/** Call SolidCraft `measure` (and `body_topology` when applicable) and verify geometric expectations. */
export async function measureAndVerifyModel(call, spec = {}) {
  const dimTol = spec.tolerances?.dimensions_mm ?? 0.01;
  const volRelTol = spec.tolerances?.volume_relative ?? 0.002;
  const expectedBodyCount = spec.body_count === undefined ? 1 : spec.body_count;

  const results = await call("measure", { summary: true });
  if (expectedBodyCount !== null) {
    assert.equal(results.body_count, expectedBodyCount, `expected ${expectedBodyCount} solid body(ies)`);
  }
  const bodies = results.bodies ?? [];
  assert.ok(bodies.length > 0, "no measured solid bodies returned");
  const primary = bodies[0];

  const expectClosed = spec.closed === undefined ? true : spec.closed;
  if (expectClosed !== null) {
    assert.equal(primary.closed, expectClosed, `expected primary body closed === ${expectClosed}`);
  }
  if (spec.bbox) {
    for (const bound of ["min", "max"]) {
      if (Array.isArray(spec.bbox[bound])) {
        spec.bbox[bound].forEach((ref, idx) => {
          if (ref != null) near(primary.bbox[bound][idx], ref, dimTol, `bbox ${bound} axis ${idx}`);
        });
      }
    }
  }
  if (spec.volume_mm3 != null) {
    near(primary.volume_mm3, spec.volume_mm3, spec.volume_mm3 * volRelTol, "body volume mm3");
  }

  let cylinders = [];
  if (expectedBodyCount === 1 || Array.isArray(spec.cylinders)) {
    const topology = await call("body_topology", { body: primary.name, faces: "cylinders" });
    const rawCylinders = topology?.cylinders ?? [];
    cylinders = Array.isArray(spec.cylinders)
      ? matchCylindersGeometrically(rawCylinders, spec.cylinders, dimTol)
      : sortCylindersGeometrically(rawCylinders);
  }

  return { measured: primary, body_count: results.body_count, bodies, cylinders };
}

/** Verify reopened native `.sc` design history (timeline error-free) and named parameters via `inspect_design`. */
export async function verifyNativeInspection(call, { units = null, required_params = [], min_timeline_length = 0 } = {}, dimTol = 0.01) {
  const inspection = await call("inspect_design", {
    measure: false,
    sketches: false,
    timeline: "summary",
    bodies: "names",
    joints: false,
  });
  if (units) {
    assert.equal(inspection.units, units, `expected units ${units}`);
  }
  assert.ok(Array.isArray(inspection.timeline), "inspect_design did not return timeline array");
  assert.ok(inspection.timeline.every(feature => !feature.error), "native feature rebuild errors");
  if (min_timeline_length > 0) {
    assert.ok(inspection.timeline.length >= min_timeline_length,
      `expected at least ${min_timeline_length} timeline features`);
  }
  for (const req of required_params) {
    const param = inspection.params?.find(p => p.name === req.name);
    assert.ok(param, `saved parameter '${req.name}' was not recovered`);
    const expectedVal = req.value_mm ?? req.value;
    if (expectedVal != null) {
      near(param.value_mm ?? param.value, expectedVal, req.tolerance ?? dimTol, `saved parameter '${req.name}'`);
    }
  }
  return inspection;
}

/** Persist JSON report safely without masking upstream errors inside `finally`. */
export async function writeReportSafely(reportPath, report, { overwrite = false } = {}) {
  try {
    await mkdir(dirname(reportPath), { recursive: true });
    await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n", { flag: overwrite ? "w" : "wx" });
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

const DWG_VERSIONS = {
  AC1012: "R13",
  AC1014: "R14",
  AC1015: "AutoCAD 2000",
  AC1018: "AutoCAD 2004",
  AC1021: "AutoCAD 2007",
  AC1024: "AutoCAD 2010",
  AC1027: "AutoCAD 2013",
  AC1032: "AutoCAD 2018+",
};

function inspectAsciiDxfMetadata(buf) {
  const txt = buf.toString("latin1");
  const lines = txt.split(/\r?\n/);
  const meta = {
    acadver: null,
    codepage: null,
    insunits: null,
    extmin: null,
    extmax: null,
    warnings: [],
  };
  let inHeader = false;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i].trim();
    const val = lines[i + 1].trim();
    if (code === "0" && val === "SECTION" && (lines[i + 3] || "").trim() === "HEADER") {
      inHeader = true;
      continue;
    }
    if (inHeader && code === "0" && val === "ENDSEC") break;
    if (!inHeader || code !== "9") continue;

    if (val === "$ACADVER") meta.acadver = (lines[i + 3] || "").trim();
    else if (val === "$DWGCODEPAGE") meta.codepage = (lines[i + 3] || "").trim();
    else if (val === "$INSUNITS") meta.insunits = Number((lines[i + 3] || "").trim());
    else if (val === "$EXTMIN" || val === "$EXTMAX") {
      const coords = [];
      for (let j = i + 2; j + 1 < lines.length && lines[j].trim() !== "9" && lines[j].trim() !== "0"; j += 2) {
        const gc = lines[j].trim();
        if (gc === "10" || gc === "20" || gc === "30") coords.push(Number(lines[j + 1].trim()));
      }
      if (val === "$EXTMIN") meta.extmin = coords;
      else meta.extmax = coords;
    }
  }

  const hasUninitializedExt =
    (Array.isArray(meta.extmin) && meta.extmin.some(v => Math.abs(v) >= 1e19))
    || (Array.isArray(meta.extmax) && meta.extmax.some(v => Math.abs(v) >= 1e19));
  if (hasUninitializedExt) {
    meta.warnings.push("uninitialized_extents");
  }

  const hasHighBytes = buf.some(b => b >= 0x80);
  const verNum = Number((meta.acadver || "").replace(/^AC/, ""));
  if (meta.codepage === "ANSI_1252" && hasHighBytes && verNum <= 1021) {
    meta.warnings.push("codepage_mojibake_risk");
  }
  return meta;
}

/**
 * Inspect deliverable file container/magic bytes without invoking a CAD engine.
 * Covers STEP, PDF, DWG (with version code), DXF (with header/codepage/extent diagnostics),
 * STL, PNG (pixel check), and native SolidWorks OLE2 formats.
 */
export async function inspectExportFile(filePath, { solidworksMajor = null } = {}) {
  const absPath = resolve(filePath);
  const ext = extname(absPath).toLowerCase();
  const info = await stat(absPath);
  if (info.size <= 0) {
    return { path: absPath, format: ext || "unknown", bytes: 0, ok: false, reason: "EMPTY_FILE" };
  }
  if (ext === ".png") {
    const png = await checkPngHasContent(absPath);
    return { path: absPath, format: "png", bytes: info.size, ...png };
  }

  const buf = await readFile(absPath);
  if (ext === ".step" || ext === ".stp") {
    const ok = buf.subarray(0, 64).toString("latin1").trimStart().startsWith("ISO-10303-21;");
    return { path: absPath, format: "step", bytes: buf.length, ok, ...(ok ? {} : { reason: "INVALID_STEP_HEADER" }) };
  }
  if (ext === ".pdf") {
    const ok = buf.subarray(0, 16).toString("latin1").startsWith("%PDF-");
    return { path: absPath, format: "pdf", bytes: buf.length, ok, ...(ok ? {} : { reason: "INVALID_PDF_HEADER" }) };
  }
  if (ext === ".dwg") {
    const verCode = buf.subarray(0, 6).toString("latin1");
    const ok = verCode.startsWith("AC10");
    return {
      path: absPath,
      format: "dwg",
      bytes: buf.length,
      ok,
      ...(ok ? { version_code: verCode, dwg_release: DWG_VERSIONS[verCode] ?? "unknown" } : { reason: "INVALID_DWG_HEADER" }),
    };
  }
  if (ext === ".dxf") {
    if (buf.subarray(0, 32).toString("latin1").startsWith("AutoCAD Binary DXF")) {
      return { path: absPath, format: "dxf-binary", bytes: buf.length, ok: true };
    }
    const head = buf.subarray(0, 512).toString("utf8").replace(/^\uFEFF/, "").trimStart();
    const tail = buf.subarray(Math.max(0, buf.length - 128)).toString("latin1").trimEnd();
    const ok = (/^(?:0\r?\nSECTION|999\r?\n)/.test(head)) && tail.endsWith("EOF");
    const dxfMeta = ok ? inspectAsciiDxfMetadata(buf) : null;
    return {
      path: absPath,
      format: "dxf-ascii",
      bytes: buf.length,
      ok,
      ...(dxfMeta ? dxfMeta : {}),
      ...(ok ? {} : { reason: "INVALID_DXF_STRUCTURE" }),
    };
  }
  if (ext === ".stl") {
    const head = buf.subarray(0, 128).toString("latin1").trimStart();
    if (head.startsWith("solid") && buf.subarray(Math.max(0, buf.length - 256)).toString("latin1").includes("endsolid")) {
      return { path: absPath, format: "stl-ascii", bytes: buf.length, ok: true };
    }
    if (buf.length >= 84) {
      const triCount = buf.readUInt32LE(80);
      const expectedSize = 84 + triCount * 50;
      if (triCount > 0 && expectedSize === buf.length) {
        return { path: absPath, format: "stl-binary", bytes: buf.length, triangles: triCount, ok: true };
      }
    }
    return { path: absPath, format: "stl", bytes: buf.length, ok: false, reason: "INVALID_STL_CONTAINER" };
  }
  if (ext === ".sldprt" || ext === ".sldasm" || ext === ".slddrw") {
    if (buf.length >= 512 && buf.subarray(0, 8).equals(OLE2_SIGNATURE)) {
      const major = buf.readUInt16LE(26);
      const byteOrder = buf.readUInt16LE(28);
      const sectorShift = buf.readUInt16LE(30);
      const miniSectorShift = buf.readUInt16LE(32);
      const sectorSize = 1 << sectorShift;
      const valid = ((major === 3 && sectorShift === 9) || (major === 4 && sectorShift === 12))
        && byteOrder === 0xfffe
        && miniSectorShift === 6
        && buf.length >= 3 * sectorSize
        && buf.length % sectorSize === 0;
      return {
        path: absPath,
        format: ext.slice(1),
        container: "ole2-compound",
        bytes: buf.length,
        ok: valid,
        ...(valid ? {} : { reason: "MALFORMED_OLE2_COMPOUND_FILE" }),
      };
    }
    const majorNum = solidworksMajor == null ? null : Number(solidworksMajor);
    if (Number.isInteger(majorNum) && majorNum >= 34) {
      return {
        path: absPath,
        format: ext.slice(1),
        container: "modern-reopen-required",
        bytes: buf.length,
        ok: true,
        requires_live_reopen: true,
      };
    }
    return {
      path: absPath,
      format: ext.slice(1),
      bytes: buf.length,
      ok: false,
      reason: "UNEXPECTED_NATIVE_SIGNATURE",
    };
  }
  return { path: absPath, format: ext ? ext.slice(1) : "unknown", bytes: buf.length, ok: true, header_checked: false };
}
