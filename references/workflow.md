# SolidCraft 执行参考与通用验证工具链

## 1. SolidCraft 运行方式与路径授权

- **原生 MCP 模式**：若当前 Agent 已挂载 SolidCraft MCP，先调用 `version` 确认版本与运行模式；查字段按需调 `describe_command`，强依赖序列使用带 `rollback: true` 的 `batch` 提交。
- **本地无界面 CLI 模式（stdio MCP）**：本机装有 `solidcraft-cli` 时，可用 `mcp --headless` 启动临时会话。包内 [mcp-client.mjs](../scripts/mcp-client.mjs) 已封装握手、`--param-check strict` 与 `--require-allow-path`，并支持 `allowPaths` 同时授权输入旧件目录与输出交付目录。
- **桌面联动模式**：如需用户在桌面端观察过程，必须提前确认桌面实例状态并备份原件；本包基准样本基于无界面（`headless`）模式实测。

---

## 2. 建模、改参与重开复验要点

1. **建参建模**：先 `parameters.change` 声明命名尺寸，再由草图与拉伸/切除特征引用参数表达式（如通孔厚度绑定 `plate_thickness`），顺序参考 [commands.json](../examples/two-hole-plate/commands.json)。
2. **既有模型排查与改参**：先 `inspect_design` 查看 `params` 与 `timeline`；有命名参数时优先 `set_parameter` 并核对 `recomputed` / `errors`，缺失参数时按 [SKILL.md](../SKILL.md) 征询补特征或重构。
3. **几何测量、防错位与 STEP 重编号**：
   - `measure` 检查 `body_count`、`closed`、`bbox`、`volume_mm3`，**同时核对孔心 `origin` 与 `bbox`，防止等净体积错位**；
   - `body_topology`（`faces: "cylinders"`）校对半径、圆心、轴向与贯通长度；
   - **实测提示**：参考 [verification-sample.json](../examples/two-hole-plate/verification-sample.json)，原生 `.sc` 圆柱面名如 `F4:side:c1`，导出 `.step` 重开后会变为 `F3:face:6`；**匹配逻辑必须按几何属性，严禁写死面名。**
4. **多版隔离保留**：配方 JSON、原生模型、交换文件、预览图与检验报告分开存放并记 SHA-256。

---

## 3. 随包工具链（Node.js 20+，零第三方 npm 依赖）

支持通过 `SOLIDCRAFT_TIMEOUT_MS` 调整单步调用超时（默认 `30000` ms）。

### 3.1 环境预检（`preflight.mjs`）与跨端安装（`install.mjs`）

```bash
# 1) 仅校验包体完整性与 Node.js（零副作用）
node ./scripts/preflight.mjs --mode reference

# 2) 按引擎检查本机环境（solidcraft | solidworks | all）
node ./scripts/preflight.mjs --mode cli --backend solidcraft --cli solidcraft-cli
node ./scripts/preflight.mjs --mode cli --backend solidworks
node ./scripts/preflight.mjs --mode cli --backend all --cli solidcraft-cli

# 3) 安全跨客户端安装（claude,codex,cursor,codebuddy,workbuddy,qwenworkcn,agents,all）
node ./scripts/install.mjs --dry-run
node ./scripts/install.mjs --target claude --dry-run
```

`install.mjs` 遇到已有目录或外部无关目录时默认拒绝退出，加 `--force-reinstall` 才会先重命名为 `.bak-<timestamp>` 备份后替换。

### 3.2 引擎健康自检：`smoke-test.mjs`（双孔板基准）

- **样件规格**：`60 × 40 mm` 矩形板、中线上对称双 `Ø8 mm` 通孔（中心距 `36 mm`），`6 mm → 8 mm` 改参；理论体积 `(60 × 40 − 2 × π × 4²) × 厚度`（尺寸容差 `±0.01 mm`，体积相对误差 `≤ 0.2%`）。
- **内置样本**：[commands.json](../examples/two-hole-plate/commands.json)、[plate-08.sc](../examples/two-hole-plate/plate-08.sc)、[plate-08.step](../examples/two-hole-plate/plate-08.step)、[plate-08.png](../examples/two-hole-plate/plate-08.png)、[verification-sample.json](../examples/two-hole-plate/verification-sample.json)。

```powershell
# Windows PowerShell（第二个参数须为新的空目录）
node .\scripts\smoke-test.mjs "C:\Tools\SolidCraft\solidcraft-cli.exe" "$env:TEMP\solidcraft-plate-check"
```

### 3.3 通用零件与多格式导出验真：`verify-part.mjs`

支持对 `.sc` / `.step` 执行新会话重开检验、输入 SHA-256 防篡改锁定，以及通过 `--check-export` 对附加导出件（`.pdf` / `.dwg` / `.dxf` / `.stl` / `.sldprt` / `.sldasm` / `.slddrw` / `.png`）做零依赖容器与文件头验证：

```bash
node ./scripts/verify-part.mjs solidcraft-cli ./out/part.sc \
  --step ./out/part.step \
  --preview ./out/part.png \
  --check-export ./out/drawing.pdf ./out/drawing.dxf \
  --spec ./out/expected.json \
  --report ./out/verify-report.json
```

`expected.json` 示例（按几何属性匹配，不使用面名；省略字段时执行基础闭合体检查）：

```json
{
  "units": "mm",
  "body_count": 1,
  "closed": true,
  "tolerances": { "dimensions_mm": 0.01, "volume_relative": 0.002 },
  "bbox": { "min": [-30, -20, 0], "max": [30, 20, 8] },
  "volume_mm3": 18395.752,
  "required_params": [{ "name": "plate_thickness", "value_mm": 8 }],
  "cylinders": [
    { "origin": [-18, 0, 0], "diameter_mm": 8, "axis": [0, 0, 1], "extent_length_mm": 8 },
    { "origin": [18, 0, 0], "diameter_mm": 8, "axis": [0, 0, 1], "extent_length_mm": 8 }
  ]
}
```

### 3.4 隔离作业指纹锁与检查点恢复：`job-checkpoint.mjs`

用于复杂分阶段 CAD 任务（含装配、出图或多步改模）防止参数漂移与宿主异常丢进度：

```bash
# 1) 创建带参数指纹锁与依赖 SHA-256 暂存的新运行目录
node ./scripts/job-checkpoint.mjs init --workspace ./jobs --job ./job-spec.json

# 2) 记录已通过重开与容器检查的阶段检查点
node ./scripts/job-checkpoint.mjs checkpoint --run ./jobs/<job_id>/run-... --stage reopen --artifact ./out/assy.sldasm

# 3) 若 CAD 宿主断连或发生访问违规，非破坏封存当前 run 为 partial
node ./scripts/job-checkpoint.mjs seal-fault --run ./jobs/<job_id>/run-... --reason "sldapiu.dll 0xc0000005"

# 4) 查看某次运行或 job 的当前状态与检查点链
node ./scripts/job-checkpoint.mjs inspect --run ./jobs/<job_id>/run-...
```

---

## 4. 高频报错与排查对照表

| 现象 / 报错线索 | 常见原因 | 排查与处理方式 |
|---|---|---|
| MCP 文件读写被拒绝 | 启用 `--require-allow-path` 后目录未加入 `--allow-path` | 传入绝对路径并在 `allowPaths` 补充输入/输出目录（或用 `verify-part.mjs` 自动授权） |
| `batch` 提交 `failed` | 命令字段与版本不匹配、草图未闭合或引用失效 | 检查失败步骤编号与 `rollback: true`；调 `describe_command` 核对字段 |
| 改参后孔未贯通或位置偏移 | 深度写死数字常量或草图未对称绑定 | 调 `inspect_design` 核对 `timeline` 与 `params`，改为引用参数表达式并同步核对 `bbox` 与孔 `origin` |
| `.sc` 通过但 `.step` 匹配失败 | 代码或断言仍按 `F4:side:c1` 等面名查找 | 改用 `matchCylindersGeometrically` 按 `origin`/`axis`/`radius`/`extent` 匹配 |
| `preview` 空白/纯色失败 | 无界面渲染异常产出全白/全黑图 | 排查渲染管线，并保持 `visual_review_passed: false` |
| SolidWorks `partial` 断连 | `sldapiu.dll` 访问违规或 RPC 超时 | 保留日志不强杀桌面端，核对空白 `PID` 后用 `job-checkpoint.mjs` 从最近已校验检查点恢复 |
