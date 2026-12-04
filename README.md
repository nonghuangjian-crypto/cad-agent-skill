# CAD Agent Skill (`solidcraft-3d`)

> **面向 AI Coding Agent 的多引擎 CAD 工程交付与自动验收技能包**  
> 打通 **SolidCraft 参数化 3D** · **Windows SolidWorks COM 装配/爆炸/工程图** · **AutoCAD Headless 2D 出图与跨软件 DXF 换版** 三大工作流，把“能画出图”升级为“**重开无报错、容器签名验真、编码边界无隐患、图面可过审**”的工程级交付闭环。

适用于 **Claude Code / Cursor / Codex / Antigravity / CodeBuddy / WorkBuddy / QwenWork** 等支持 `SKILL.md` 规范的 AI Agent；全部校验、安装与预检脚本采用 **零第三方依赖 `Node.js 20+`** 编写。

---

## 为什么做这个 Skill？

AI 直接生成 CAD 脚本或工程图时，最容易在以下真实交付环节翻车：

1. **只看命令返回成功，不验证文件能不能重开**：STEP 导出后圆柱面 ID 重编号、SolidWorks COM 发生 `0xc0000005` 异常或容器损坏、渲染出全白/全黑废图。
2. **2D AutoCAD 无头脚本挂起或丢字**：`accoreconsole.exe` 打开 `.dxf` 退出缺少 `_Y` 挂起、脚本结尾缺换行、未跑 `ZOOM _E` 与 `ssget "_X"` 重开实体计数复核。
3. **DXF 编码与视口范围暗坑**：`$DWGCODEPAGE=ANSI_1252` 混入 GBK 中文导致乱码（如 `Ç°¿ãÆ¬`）、`$EXTMIN/$EXTMAX` 未初始化为 `1e+20` 导致下游软件缩放飞出视野。
4. **跨服装 CAD（富怡 Richpeace / AAMA R12）满屏黑点**：AutoCAD 离散后的密集 `70+` 折点直接进服装 CAD 会变成一圈锯齿黑方块，未做数学圆弧凸度（`bulge`）降点。
5. **图面与审图纪律失守**：剖视图内部交线未闭合（端点悬空）、标注压线、擅自脑补原题未出现的立体图或未注倒角/圆角、对客话术与内部分析混发。

本仓库将以上工程铁律与自动检查脚本直接固化为 Agent 可执行的标准工作流。

---

## 三引擎能力路由与实证等级

> 各项能力均采用五级实证分级（`PASS` / `SIMULATION_PASS` / `EXPERIMENTAL` / `NOT_VERIFIED` / `NOT_SUPPORTED`），禁止越级夸大，详见 [capabilities.yaml](capabilities.yaml)。

| 引擎后端 | 适用任务场景 | 核心产物 | 当前等级 | 详细规范 |
| :--- | :--- | :--- | :--- | :--- |
| **SolidCraft Headless / MCP** | 参数化单零件建模、改参、圆柱孔几何匹配、网格导出 | `.sc` / `.step` / `.stl` / `.3mf` / `.png` | `PASS`（基准件） | [workflow.md](references/workflow.md) |
| **AutoCAD Core Console (`accoreconsole.exe`)** | 建筑/室内节点图、楼梯详图、机械三视图/剖视图、`DWG ↔ DXF` 版本换版、矢量 PDF 打印 | `.dwg` (`AC1018`/`AC1021`) / `.dxf` (`AC1009`/`AC1015`) / `.pdf` | `PASS`（2D 批处理与重开校验）<br>`SIMULATION_PASS`（AAMA R12 服装转档） | [autocad-2d-dxf.md](references/autocad-2d-dxf.md) |
| **Windows SolidWorks COM** | 多件装配配合、折合态静态干涉、BOM 拆解表、原生爆炸视图、3D 派生国标工程图 | `.SLDPRT` / `.SLDASM` / `.SLDDRW` / `PDF` | `NOT_VERIFIED` / `EXPERIMENTAL`（`route-line`） | [solidworks-com.md](references/solidworks-com.md) |

---

## 核心工程门禁与自动化工具

| 脚本 / 模块 | 核心职责 |
| :--- | :--- |
| [scripts/preflight.mjs](scripts/preflight.mjs) | 只读环境预检：核对技能包完整性与 `Node.js 20+`，按 `--backend solidcraft\|solidworks\|autocad\|all` 探测本机 CLI、SolidWorks 注册表/GB 模板及 AutoCAD `accoreconsole.exe`，**不主动启动或关闭宿主软件**。 |
| [scripts/cad-utils.mjs](scripts/cad-utils.mjs) | 零依赖二进制验真：`checkPngHasContent()` 纯 zlib 解码拦截全白/全黑假图；`inspectExportFile()` 校验 `STEP`/`PDF`/`STL`/`OLE2`/`DWG` 精确版本码，并自动诊断 ASCII `.dxf` 的 `uninitialized_extents` 与 `codepage_mojibake_risk`。 |
| [scripts/verify-part.mjs](scripts/verify-part.mjs) | `.sc` / `.step` 独立新会话重开复核：输入文件 SHA-256 锁定、按几何属性（`origin/axis/radius/extent`）匹配圆柱孔、`--check-export` 容器体检与分项 scope 报告。 |
| [scripts/job-checkpoint.mjs](scripts/job-checkpoint.mjs) | 长任务隔离与增量恢复：基于规范化规格哈希生成 `job_id`，校验 `references/` 依赖 SHA-256，并在宿主崩溃/超时时安全封存 `partial` 检查点。 |
| [scripts/smoke-test.mjs](scripts/smoke-test.mjs) | `two-hole-plate` 端到端闭环体检（建模 → 改参 → STEP 导出 → PNG 渲染 → 双重重开复核）。 |
| [scripts/install.mjs](scripts/install.mjs) | 零覆盖跨端安全安装器（支持 `--dry-run` 与 `--force-reinstall`），绝不修改任何宿主 MCP 配置。 |

---

## 快速开始

### 1. 克隆并检查包体

```bash
git clone https://github.com/nonghuangjian-crypto/cad-agent-skill.git
cd cad-agent-skill

# 仅核对技能包完整性与 Node.js 版本
node ./scripts/preflight.mjs --mode reference
```

### 2. 安装到你的 AI Agent 客户端

```bash
# 预览安装路径（不写入磁盘）
node ./scripts/install.mjs --dry-run

# 安装到指定客户端（可选: claude, codex, cursor, codebuddy, workbuddy, qwenworkcn, agents, all）
node ./scripts/install.mjs --target claude
```

### 3. 按需执行本机 CAD 后端只读预检

```bash
# 检查 SolidCraft CLI（如需真机握手可追加 --probe-mcp）
node ./scripts/preflight.mjs --mode cli --backend solidcraft --cli solidcraft-cli

# 检查 Windows SolidWorks COM 环境与国标模板
node ./scripts/preflight.mjs --mode cli --backend solidworks

# 检查本机 AutoCAD accoreconsole.exe
node ./scripts/preflight.mjs --mode cli --backend autocad

# 一次汇总检查全部后端
node ./scripts/preflight.mjs --mode cli --backend all --cli solidcraft-cli
```

### 4. 快速检测任意导出的 DWG / DXF / PDF / PNG

```bash
node --input-type=module -e '
import { inspectExportFile } from "./scripts/cad-utils.mjs";
console.log(await inspectExportFile("./examples/two-hole-plate/plate-08.png"));
console.log(await inspectExportFile("./examples/two-hole-plate/plate-08.step"));
'
```

---

## 内置基准示例：`two-hole-plate`

仓库自带完整 SolidCraft `v0.44.1` 实测闭环样本（详见 [examples/two-hole-plate/verification-sample.json](examples/two-hole-plate/verification-sample.json)）：

![双孔板基准模型预览](examples/two-hole-plate/plate-08.png)

- 建模命令配方：[examples/two-hole-plate/commands.json](examples/two-hole-plate/commands.json)
- 改参后原生模型：[examples/two-hole-plate/plate-08.sc](examples/two-hole-plate/plate-08.sc)
- 交换格式 STEP：[examples/two-hole-plate/plate-08.step](examples/two-hole-plate/plate-08.step)

---

## 仓库目录结构

```text
cad-agent-skill/
├── SKILL.md                                        # 多引擎路由总纲、接单门禁、铁律与重开验真规范
├── capabilities.yaml                               # 五级实证能力矩阵与运行边界清单
├── README.md                                       # 项目总览、架构对比与快速上手
├── references/
│   ├── workflow.md                                 # SolidCraft MCP/CLI、verify-part、job-checkpoint 与排查表
│   ├── solidworks-com.md                           # SolidWorks COM、PID 空白会话隔离、装配/爆炸/GB 图与故障恢复
│   └── autocad-2d-dxf.md                           # AutoCAD accoreconsole 2D 出图、防挂起、ANSI_936 防乱码与 AAMA R12 规范
├── scripts/
│   ├── install.mjs                                 # 零覆盖跨宿主安全安装器（支持 7 类常见客户端）
│   ├── preflight.mjs                               # 只读三后端预检（SolidCraft + SolidWorks + AutoCAD）
│   ├── mcp-client.mjs                              # 无界面 stdio MCP 客户端封装（多目录 --allow-path 授权）
│   ├── cad-utils.mjs                               # PNG 像素解码、DWG/DXF 头与乱码/范围检查、容器签名与几何匹配
│   ├── job-checkpoint.mjs                          # job_id 指纹锁定、references/ 依赖哈希暂存与 partial 检查点恢复
│   ├── smoke-test.mjs                              # SolidCraft 双孔板端到端建模/改参/STEP/重开体检
│   └── verify-part.mjs                             # 任意 .sc/.step 重开与多格式 --check-export 独立验收
└── examples/
    └── two-hole-plate/                             # 基准双孔板 .sc / .step / .png / 实测 JSON 样本
```

---

## 边界声明

- 本技能严格区分 `geometry_checks_passed`（脚本/重开几何检查）、`visual_review_passed`（人工看图与图面排版审校）与 `engineering_approval`（制造公差带、螺纹与工艺评审签章）。
- 超出范围的需求（如连续扫掠三维实体碰撞分析、动态运动仿真、PCB 布线、一般制造工艺签章）一律列为 `NOT_SUPPORTED`，详细说明见 [SKILL.md](SKILL.md) 与 [capabilities.yaml](capabilities.yaml)。
