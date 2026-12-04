import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** Build deduplicated SolidCraft headless MCP CLI arguments with allow-path sandbox flags. */
export function buildMcpArgs(folder, allowPaths = []) {
  if (!folder || typeof folder !== "string" || !folder.trim()) {
    throw new Error("Missing allowed workspace folder");
  }
  if (!Array.isArray(allowPaths)) {
    throw new Error("allowPaths must be an array");
  }
  const uniquePaths = [];
  const seen = new Set();
  for (const candidate of [folder, ...allowPaths]) {
    if (typeof candidate !== "string" || !candidate.trim()) {
      throw new Error("Each allowPath must be a non-empty string");
    }
    if (!seen.has(candidate)) {
      seen.add(candidate);
      uniquePaths.push(candidate);
    }
  }
  const args = ["mcp", "--headless", "--compact", "--param-check", "strict"];
  for (const allowedDir of uniquePaths) {
    args.push("--allow-path", allowedDir);
  }
  args.push("--require-allow-path");
  return args;
}

/** Run an MCP operation against a short-lived SolidCraft headless stdio session. */
export async function withSolidCraft(cli, folder, operation, { timeoutMs = 30000, allowPaths = [] } = {}) {
  if (!cli || typeof cli !== "string" || !cli.trim()) {
    throw new Error("Missing SolidCraft CLI path or command");
  }
  if (typeof operation !== "function") {
    throw new Error("operation must be a function");
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error("timeoutMs must be a positive number");
  }

  const args = buildMcpArgs(folder, allowPaths);
  const proc = spawn(cli, args, {
    cwd: folder,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let id = 0;
  let stderr = "";
  const pending = new Map();
  proc.stderr.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-8000); });
  const lines = createInterface({ input: proc.stdout });

  function failAll(error) {
    if (pending.size === 0) return;
    for (const state of pending.values()) {
      clearTimeout(state.timeout);
      state.reject(error);
    }
    pending.clear();
  }

  proc.on("error", failAll);
  proc.on("exit", (code, signal) => failAll(new Error(`SolidCraft exited (${code}, ${signal}) ${stderr}`)));
  lines.on("line", line => {
    let response;
    try { response = JSON.parse(line); }
    catch { failAll(new Error(`Unexpected MCP response ${line.slice(0, 200)}`)); return; }
    const state = pending.get(response.id);
    if (!state) return;
    pending.delete(response.id);
    clearTimeout(state.timeout);
    if (response.error) state.reject(new Error(JSON.stringify(response.error)));
    else state.resolve(response.result);
  });
  lines.on("close", () => failAll(new Error(`SolidCraft stdout closed unexpectedly: ${stderr}`)));
  proc.stdin.on("error", failAll);

  function send(message) {
    if (proc.stdin.destroyed) throw new Error("SolidCraft stdin is closed");
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }

  function request(method, params) {
    const requestId = ++id;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error(`Timed out calling ${method} ${params.name ?? ""}: ${stderr}`));
      }, timeoutMs);
      pending.set(requestId, { resolve, reject, timeout });
      try {
        send({ id: requestId, method, params });
      } catch (error) {
        pending.delete(requestId);
        clearTimeout(timeout);
        reject(error);
      }
    });
  }

  try {
    await request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "solidcraft-skill-client", version: "1.2" },
    });
    send({ method: "notifications/initialized" });

    async function call(name, callArgs = {}) {
      const result = await request("tools/call", { name, arguments: callArgs });
      if (result.isError) throw new Error(`${name}: ${JSON.stringify(result.content).slice(0, 4500)}`);
      if (result.structuredContent !== undefined) return result.structuredContent;
      const content = result.content?.find(item => item.type === "text");
      if (content) {
        try { return JSON.parse(content.text); }
        catch { return content.text; }
      }
      return result;
    }

    return await operation(call);
  } finally {
    lines.close();
    if (!proc.stdin.destroyed) proc.stdin.end();
    if (!proc.killed && proc.exitCode === null) proc.kill();
  }
}
