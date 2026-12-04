---
name: solidcraft-3d
description: >
  多引擎参数化三维 CAD 建模、二维工程出图与跨格式重开验收技能：覆盖跨平台 SolidCraft 参数化建模（.sc / STEP / STL / 3MF / PNG）、Windows SolidWorks COM 装配/爆炸/GB 工程图（.SLDPRT / .SLDASM / .SLDDRW），以及本机 AutoCAD Headless (`accoreconsole.exe`) 2D 建筑/室内/机械/服装 CAD 出图与 DXF/DWG/PDF 转换验证（含 AAMA R12 圆弧降点、ANSI_936 防乱码及视觉图面审校）。
  强制执行接单确认清单、空白会话隔离、保存关闭重开验收与容器签名校验；缺少可用 CAD 后端或未确认关键规格时直接停机，不编造几何或工程结论。
---

# SolidCraft / SolidWorks / AutoCAD 多引擎 CAD 建模与工程验收

## 1. 引擎路由、环境预检与停机边界

1. **先做只读预检并按任务路由引擎**：
   - 运行 `node scripts/preflight.mjs --mode reference` 核对技能包与 `Node.js 20+`；联网或改动宿主机配置均不会自动发生。
   - **SolidCraft 后端（跨平台默认，单零件优先）**：适用参数化单零件建模、改参、`.sc` / `STEP` / `STL` / `3MF` / 无界面 `PNG` 预览。优先复用已连接 MCP，其次使用本机 `solidcraft-cli`（建议 `v0.44.1+`），可用 `--mode cli --backend solidcraft` 检查。
   - **Windows SolidWorks COM 后端（3D 装配工程全流程）**：仅当需要 `.SLDPRT` / `.SLDASM` / `.SLDDRW` 原生档案、多体配合装配（同心/重合/距离）、折合态静态干涉检验、原生爆炸视图与 BOM 拆解表、3D 派生 GB 第一角法工程图（主/俯/左/等轴/剖视/详图/气泡）及 `DWG` / `DXF` / `PDF` 输出时启用（详见 [SolidWorks COM 参考](references/solidworks-com.md)）；可用 `--mode cli --backend solidworks` 检查。
   - **AutoCAD Headless 后端（2D 详图、三视图剖视与跨软件 DXF 转换）**：当任务为纯 2D 建筑/室内节点图、楼梯详图、机械三视图与剖视图重绘、DWG↔DXF 版本转换（`AC1009/AC1015/AC1021`）或服装 CAD（富怡/AAMA）拆片转档时启用，配合本机 `accoreconsole.exe` 完成批量转型、矢量 PDF 打印及重开实体核验（详见 [AutoCAD 2D 与 DXF 参考](references/autocad-2d-dxf.md)）；可用 `--mode cli --backend autocad` 检查。
2. **空白会话隔离（严禁破坏用户当前工作文档）**：
   - 接入桌面端 SolidWorks 前，必须确认目标版本、COM 主版本及空白会话（已打开文档数为 `0`）；存在多个实例时通过 `SOLIDWORKS_TARGET_PID` 指定目标空实例，**严禁未经确认保存或关闭用户正在编辑的无关文档**。
3. **无后端立即停机**：
   - 若对应任务所需引擎（SolidCraft MCP/`solidcraft-cli` 或 Windows x64 SolidWorks COM 运行时）均不可用，立刻停止并明确报告缺失组件，**严禁**改用脚本伪造体积、截图或工程图输出。
4. **实证等级纪律**：
   - 任何建议与交付结论必须严格遵守 [能力清单](capabilities.yaml) 中的五级标注：**`PASS` / `SIMULATION PASS` / `EXPERIMENTAL` / `NOT VERIFIED` / `NOT SUPPORTED`**，不得把实验性或仿真级能力写成已全机实测通过。

---

## 2. 接单确认、作业隔离与增量检查点

1. **接单先分离“已确认输入”与“待确认缺项”**
   - 写命令前先核对并锁定：单位（默认 `mm`）、建模基准、关键尺寸、材质/标准件规格、公差与表面/螺纹要求、图签字段（图号/标题）、装配与爆炸主方向，以及参考照片的可读尺寸与无标注盲区。
   - **缺乏依据的参数列为待确认清单**，绝不拿样例数值冒充正式工程输入，也不从模型运行结果反填理论预期值。
   - 先根据原始规格独立算出理论包围盒、开孔体积、坐标和装配配合边界，作为后续验收对照基准。

2. **作业指纹锁定与非破坏式检查点恢复（[job-checkpoint.mjs](scripts/job-checkpoint.mjs)）**
   - 长流程或多依赖任务在 `jobs/<job_id>/<run>/` 隔离目录运行：用规范化规格哈希锁定 `job_id`（同一 `job_id` 禁止静默更改参数），并将上游零件复制至 `references/` 后核对 SHA-256。
   - 若 SolidWorks COM 出现访问违规（如 `sldapiu.dll` `0xc0000005`）、RPC 断开或无界面引擎超时：立即将该轮次封存为 **`partial`**、保留 `native/evidence` 与日志、**不粗暴强杀用户共享桌面宿主**，待重新绑定空白会话后从最近通过哈希校验的检查点另起目录恢复。

3. **SolidCraft 参数化建模与改模铁律**
   - **对称基准与分层顺序**：优先以装配基准面或对称中心为原点，按「`parameters.change` 命名参数 → 主体轮廓 → 关键通孔/减料 → 局部加强 → 末尾非功能性倒角/圆角」构建；通孔深度、对称距等关联尺寸**必须绑定参数表达式**，严禁写死数字常量。
   - 连续依赖步骤放入带 `rollback: true` 的 `batch` 批量执行；查字段按需调 `describe_command`。
   - **修改既有 `.sc`**：先备份原件并记下 SHA-256，调用 `inspect_design` 查看 `params` 与 `timeline`；若未参数化，须征询后局部补特征或重构参数树。改模必须同时复核 `bbox` 与关键特征 `origin` 坐标，防范等净体积错位；局部几何/布尔问题最多尝试 **3 个候选方案**，超限即停止并保留最近有效副本。

4. **SolidWorks 装配、爆炸视图与 GB 工程图铁律**
   - 装配采用显式特征定位与原生配合（同心、重合、距离），多子装配任务保持完整依赖路径。
   - **三类力学与运动结果必须分项报告，严禁混为一谈**：① 折合态原生静态实体干涉校验；② 沿拆装路径的粗筛包围盒（AABB）检查；③ 故意保留的平面内/轴向剩余自由度。
   - 爆炸视图须记录原生爆炸步骤、气泡编号与 CSV 拆解表，并执行**爆炸态 ↔ 折合态**保存重开往返核验；`route-line`（爆炸路径线）按实测状态保持 `EXPERIMENTAL`，不计入核心通过项。
   - GB 第一角法工程图（`A4`/`A3`/`A2` 横式图框，匹配 `gb_*.drwdot` 与本机中文 BOM 模板）须复核主/俯/左/等轴/剖视/详图比例、关联尺寸及 BOM 行数与编号一致性；未验收特征（连续扫掠碰撞、动态运动仿真、复杂自由曲面/多页多级 BOM）严禁越界承诺。

---

## 3. 多格式重开与容器签名门禁（不可跳过）

仅凭命令行返回成功、当前会话内存状态，或仅看文件是否存在，**一律不算验收通过**：

1. **原生文件与交换模型新会话重开**：
   - **SolidCraft**：保存 `.sc` 与 `.step` 后在**新会话**分别 `open` 重开，核对实体数、`closed === true`、`bbox`、体积相对误差（参考容差：尺寸 `±0.01 mm`、体积 `≤ 0.2%`）、`timeline` 无报错及命名参数完整恢复；可通过 [verify-part.mjs](scripts/verify-part.mjs) 自动执行输入 SHA-256 锁定与重开复核。
   - **几何拓扑按属性匹配，禁按面名断言**：`.sc` 中的圆柱面名（如 `F4:side:c1`）在导出 `.step` 后会重编号（如 `F3:face:6`），校核孔洞**必须按 `origin`、`axis`、`radius`、`extent` 匹配**。
   - **SolidWorks**：原生 `.SLDPRT` / `.SLDASM` / `.SLDDRW` 须保存、关闭并只读重开核对几何体检查码（`bodyCheckCode == 0`）、配合/视图集合与文件字节哈希。
2. **网格导出边界（STL / 3MF）**：必须先通过原生模型全部几何与参数门禁再导出网格；网格重点检查闭合流形、非空与包络一致，不预期恢复参数树与解析圆柱面。
3. **跨格式容器与像素验真（支持 `--check-export` / `inspectExportFile`）**：
   - `.png`：文件头校验 + 零依赖像素解码拦截全白/全黑空白图，并须人工/视觉实看构图；对于非对称零件额外补出正/顶/侧多视角对比。
   - `.sldprt/.sldasm/.slddrw`：校验 OLE2 复合文档头（`\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1`）及扇区对齐（COM `34+` 容器例外时须结合原生重开回读）；
   - `.step`（`ISO-10303-21;`）、`.pdf`（`%PDF-`）、`.dwg`（`AC10` 精确到版本码如 `AC1021`）、`.dxf`（`SECTION` + 结尾 `EOF`，并自动检测 `$DWGCODEPAGE=ANSI_1252` 混入中文导致的乱码风险与 `$EXTMIN/$EXTMAX=1e+20` 未初始化范围问题）、`.stl`（ASCII `solid` 或二进制三角面字节长度匹配）。
4. **2D AutoCAD 图纸重开与视觉防缺陷门禁（详见 [AutoCAD 2D 与 DXF 参考](references/autocad-2d-dxf.md)）**：
   - `accoreconsole.exe` 打开 `.dxf` 退出须 `_.QUIT _Y`，执行 `_.SAVEAS` 后须 `_.QUIT`，且脚本末尾保留换行符防挂起；导出的 `.dwg` 须另启进程重开校验 `ssget "_X"` 实体数。
   - **矢量 PDF / 高清 PNG 必查**：字不压线/擦圆、剖视内部交线闭合并无悬空端点、不擅自脑补原题没有的立体图或倒角/圆角、服装 DXF 密集折点拟合圆弧凸度防满屏黑点。

---

## 4. 交付内容与核验范围报告

每次交付须清晰提供：
- **交付清单与哈希**：各格式产物路径、`references/` 相对依赖路径、输入输出 SHA-256 与运行 `job_state`/`result` 记录；
- **理论对照实测**：关键外形、孔径/孔距/原坐标、体积（SolidCraft）、配合/BOM/干涉/DOF 分项数据（SolidWorks），或 `accoreconsole.exe` 重开实体计数及 `$ACADVER`/`$DWGCODEPAGE`（AutoCAD）；
- **技术分析与对客话术物理隔离**：若需附带可直接发给客户的话术，必须放入独立引用或代码块并明确标注边界，避免操作者误将内部分析与对外回复混发；
- **明确区分验证范围**：`geometry_checks_passed`（脚本与重开几何检查）≠ `visual_review_passed`（人工看图与图面排版）≠ `engineering_approval`（制造公差带、螺纹标注、工艺评审与客户模板签章），并同步标明所用后端及对应能力实证等级。

具体参数与工具链命令见 [SolidCraft 执行参考](references/workflow.md)、[SolidWorks COM 参考](references/solidworks-com.md) 与 [AutoCAD 2D 与 DXF 参考](references/autocad-2d-dxf.md)。
