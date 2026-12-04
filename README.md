# SolidCraft / SolidWorks / AutoCAD 多引擎 CAD Skill

适用于支持 `SKILL.md` 规范的 AI Agent（Claude Code、Cursor、Codex、Antigravity、CodeBuddy、WorkBuddy、QwenWork 等），提供从**参数化单零件建模**、**Windows 原生 SolidWorks 装配/爆炸/工程全流程**到 **AutoCAD Headless 2D 工程出图与跨软件 DXF/DWG/PDF 转换验收**的统一工程闭环。

> 各项能力的实证分级（`PASS` / `SIMULATION_PASS` / `EXPERIMENTAL` / `NOT_VERIFIED` / `NOT_SUPPORTED`）与前置要求，统一以 [capabilities.yaml](capabilities.yaml) 为准。

## 目录结构

```text
solidcraft-3d/
├── SKILL.md                                        # 多引擎路由总纲、接单门禁、铁律与重开验真规范
├── capabilities.yaml                               # 五级实证能力矩阵与运行边界清单
├── README.md                                       # 多后端前置条件、目录概览与快速上手
├── references/
│   ├── workflow.md                                 # SolidCraft MCP/CLI、verify-part、job-checkpoint 与排查表
│   ├── solidworks-com.md                           # SolidWorks COM、PID 空白会话隔离、装配/爆炸/GB 图与故障恢复
│   └── autocad-2d-dxf.md                           # AutoCAD accoreconsole 2D 出图、防挂起、ANSI_936 防乱码与 AAMA R12 规范
├── scripts/
│   ├── install.mjs                                 # 零覆盖跨宿主安全安装器（支持 7 类常见客户端）
│   ├── preflight.mjs                               # 只读三后端预检（SolidCraft CLI + SolidWorks 注册表/模板 + AutoCAD）
│   ├── mcp-client.mjs                              # 无界面 stdio MCP 客户端封装（多目录 --allow-path 授权）
│   ├── cad-utils.mjs                               # PNG 像素解码、DWG/DXF 头与乱码/范围检查、容器签名与圆柱几何匹配
│   ├── job-checkpoint.mjs                          # job_id 指纹锁定、references/ 依赖哈希暂存与 partial 检查点恢复
│   ├── smoke-test.mjs                              # SolidCraft 双孔板端到端建模/改参/STEP/重开体检
│   └── verify-part.mjs                             # 任意 .sc/.step 重开与多格式 --check-export 独立验收
└── examples/
    └── two-hole-plate/
        ├── commands.json                           # 双孔板参数化建模命令配方
        ├── plate-08.sc                             # 改参后 8mm 原生模型样例
        ├── plate-08.step                           # 导出 STEP 样例
        ├── plate-08.png                            # 等轴测预览图样例
        └── verification-sample.json                # SolidCraft v0.44.1 实测报告样本
```

## 前置依赖（按需配备）

- **基础脚本运行时**：`Node.js 20+`（零第三方 npm 依赖，运行全部预检、安装、校验与检查点脚本）
- **SolidCraft 后端（跨平台单零件）**：本机 `solidcraft-cli`（建议 [SolidCraft v0.44.1+](https://github.com/tangency-labs/solidcraft/releases/tag/v0.44.1)）或已连接的 SolidCraft MCP
- **Windows SolidWorks COM 后端（多体装配/爆炸/GB 出图，可选）**：Windows x64 + 已授权 SolidWorks（如 2014 COM 22.0.0 或 2026）+ 64 位 Windows PowerShell 5.1 (STA) + Python 3.12+ 与国标模板（`gb_part.prtdot`、`gb_assembly.asmdot`、`gb_a4.drwdot`）
- **AutoCAD Headless 后端（2D DWG/DXF/PDF 出图与换版，可选）**：本机已安装 AutoCAD（提供 `accoreconsole.exe`，可用 `AUTOCAD_CORE_CONSOLE` 指定路径）

## 快速上手

1. **安全安装 Skill（不修改任何宿主的 MCP 配置，遇无关目录直接拒绝）**：
   ```bash
   node ./scripts/install.mjs --dry-run
   node ./scripts/install.mjs --target claude
   # 也支持 workbuddy, qwenworkcn, cursor, codex, codebuddy, agents, all
   ```
2. **多后端只读环境预检**：
   ```bash
   # 仅校对包体与 Node.js
   node ./scripts/preflight.mjs --mode reference

   # 检查本机 SolidCraft CLI、SolidWorks COM 或 AutoCAD Core Console（不启动或关闭桌面 CAD）
   node ./scripts/preflight.mjs --mode cli --backend solidcraft --cli solidcraft-cli
   node ./scripts/preflight.mjs --mode cli --backend solidworks
   node ./scripts/preflight.mjs --mode cli --backend autocad
   node ./scripts/preflight.mjs --mode cli --backend all --cli solidcraft-cli
   ```
3. **SolidCraft 引擎自检与交付件独立复核**：详见 [references/workflow.md](references/workflow.md)（含 `smoke-test.mjs`、`verify-part.mjs --check-export` 与 `job-checkpoint.mjs`）。
4. **Windows SolidWorks COM 工程规范与恢复流程**：详见 [references/solidworks-com.md](references/solidworks-com.md)。
5. **AutoCAD 2D 出图与跨软件 DXF 转换规范**：详见 [references/autocad-2d-dxf.md](references/autocad-2d-dxf.md)。
