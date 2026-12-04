# SolidWorks COM 工程参考（Windows 后端工作流与检查点恢复）

本参考档定义在 Windows 环境下驱动原生 SolidWorks（`.SLDPRT` / `.SLDASM` / `.SLDDRW`）的会话隔离、装配配合、爆炸视图、国标（GB）第一角法工程图及故障恢复标准。

> 实证界限见 [capabilities.yaml](../capabilities.yaml)：SolidWorks COM 流程属于**本地商业 CAD 宿主联动能力**，所有产出均须在本机真实 SolidWorks 中完成保存、关闭与只读重开检查后才可标记交付通过。

---

## 1. 环境绑定与空白宿主隔离

可通过 `node ./scripts/preflight.mjs --mode cli --backend solidworks` 对下列条件执行只读探测（不自动启动、不关闭任何窗口）：

| 环境变量 / 运行条件 | 要求与约定 |
|---|---|
| 操作系统与桥接运行时 | Windows x64 + 64 位 `Windows PowerShell 5.1`（`-Sta` 单线程套间调用原生 COM）+ Windows x64 `Python 3.12+` |
| `SOLIDWORKS_REVISION_MAJOR` | COM 主版本号（如 `22` 对应 SolidWorks 2014，`34` 对应 SolidWorks 2026）；存在多个注册版本时必须显式指定 |
| `SOLIDWORKS_INSTALL_DIR` | 须同时包含 `SLDWORKS.exe` 与 `SolidWorks.Interop.sldworks.dll` 的绝对目录，与 `REVISION_MAJOR` 匹配 |
| `SOLIDWORKS_TARGET_PID` | 多开 SolidWorks 时指定目标空白实例的十进制 PID；目标实例启动或接入前 `Documents` 数必须为 `0` |
| GB 模板覆盖变量 | 默认读取 `%ProgramData%\SolidWorks\SolidWorks <major+1992>\templates` 下的 `gb_part.prtdot`、`gb_assembly.asmdot`、`gb_a4.drwdot`（及 `gb_a0..gb_a3.drwdot`）；可用 `SOLIDWORKS_PART_TEMPLATE`、`SOLIDWORKS_ASSEMBLY_TEMPLATE`、`SOLIDWORKS_DRAWING_TEMPLATE` 覆盖 |

**会话安全铁律**：
- 若检测到的 SolidWorks 实例中已打开任何文档，**直接停机提示 `open_documents` 阻塞**，由用户自行保存并关闭，或改用新的空白实例 PID；自动化脚本不得替用户丢弃未保存修改。
- 已知兼容性分层：
  - `COM 22.0.0 (2014 SP0)` 存在已知 `sldapiu.dll` 访问违规（`0xc0000005`）偶发风险，长任务必须配合检查点分段执行；
  - `COM 34+ (2026+)` 容器格式变化时不可仅靠 OLE2 文件头判断，须结合原生重开回读码核验（`EXPERIMENTAL`）；
  - 未实测的中间版本（如 `2024`）归类为 `NOT_VERIFIED`，使用前必先跑单零件烟雾建参-保存-关闭-重开闭环。

---

## 2. 接单清单、依赖锁与阶段门禁

### 2.1 接单阶段：先分离待确认项
在启动 COM 任务前先产出结构化确认摘要，**未确认的参数严禁静默填入作业**：
- **零件级**：单位（`mm`）、零点基准面、材料/密度、关键螺纹与表面标准、参考图来源与不可见尺寸盲区；
- **装配级**：参与件清单与相对路径、参考基准体、目标配合轴线/间距、预期保留自由度；
- **出图级**：图幅（`A4`/`A3`/`A2` 横式或 `auto`）、第一角法要求、是否含剖视/详图/中心标记、图签标题与图号、BOM 与中文模板要求。

### 2.2 作业结构与依赖 SHA-256 锁定
- 每个任务在独立运行目录下保存规范化输入快照，依赖零件/子装配按 `references/` 相对目录暂存并校验 SHA-256；装配图引用零件时保留嵌套相对引用。
- 相同 `job_id` 不可静默替换不同参数或几何描述（由 [job-checkpoint.mjs](../scripts/job-checkpoint.mjs) 自动拒绝），参数迭代须升版或另建运行目录。

---

## 3. 装配、爆炸视图与 GB 工程图核验项

### 3.1 多体装配：三项结果分开报告
1. **原生配合（Mates）**：记录顶层与各子装配的同心（Concentric）、重合（Coincident）、距离（Distance）配合总数及重建错误数（`0`）。
2. **折合态静态实体干涉**：在设计工作位执行实体级干涉检查，记录是否零干涉（`interferenceCount == 0`）。
3. **拆装粗筛与自由度说明（绝不混淆）**：
   - 沿显式轴线推进的包围盒检查（AABB）**仅作粗筛参考**，不可宣传为“全过程连续扫掠碰撞验证”；
   - 若机构为工位夹爪/滑块保留平面内或轴向运动自由度，须单列 `remaining_degrees_of_freedom` 解释为何刻意保留，不误判为欠约束报错。

### 3.2 原生爆炸视图与拆解交付
- 使用受支持轴向的原生爆炸步骤（如命名配置 `Exploded` / `Service Exploded`）建立可回读拆装视图；
- 同步生成零件级 **BOM 表格、自动气泡编号与 CSV 拆解清单**；
- 必须执行**爆炸态保存 → 关闭 → 只读重开 → 折叠回折合态检查 → 再次确认体积与静态零干涉**的往返验证；
- **边界提醒**：爆炸路径线（`route-line`）在 SolidWorks 重开后存在持久化丢失实测记录，保持标记为 **`EXPERIMENTAL`**，不得作为核心阻断或必达承诺。

### 3.3 GB 第一角法工程图（`SLDDRW` + `DWG/DXF/PDF`）
- 纸幅：优先 `A4`/`A3`/`A2` 横式国标图框，采用**第一角投影法**布置主视图、俯视图、左/侧视图及等轴测（或爆炸等轴测）；
- 按需叠加关联中心截面剖视（Section）、局部放大详图（Detail）、孔中心标记（Center Marks）与关联模型尺寸（厚度、关键孔径）；
- 同一作业按需要导出 `SLDDRW`、`PDF`（出图审查）、`DWG` 与 `DXF`，并用 [cad-utils.mjs](../scripts/cad-utils.mjs) / `verify-part.mjs --check-export` 核验输出容器签名与哈希；
- **已知边界**：一般未注公差与复杂螺纹引注、多级缩进 BOM、任意客户自定义模板多页排版及独立 CAD 软件反向可编辑性，须单独人工复审后方可用于制造发图。

---

## 4. 常见容器签名与崩溃检查点恢复

### 4.1 跨格式交付件基础核验（`inspectExportFile`）
- **OLE2 原生 CAD（`.sldprt` / `.sldasm` / `.slddrw`）**：检验 `D0 CF 11 E0 A1 B1 1A E1` 头、版本号 `(3, 9)` 或 `(4, 12)` 扇区对齐；`COM 34+` 非 OLE 新容器标记须依赖原生重开状态。
- **交换与图纸格式**：
  - `.step`：`ISO-10303-21;` 起始标记；
  - `.pdf`：`%PDF-` 起始标记；
  - `.dwg`：`AC10` 版本前缀；
  - `.dxf`：二进制 DXF 头或以 `0`/`999` + `SECTION` 开头并以 `EOF` 结尾；
  - `.stl`：二进制 80 字节头 + `4` 字节三角面片计数精确对齐 `84 + count * 50`，或 ASCII `solid` 格式。

### 4.2 `sldapiu.dll` 访问违规 / RPC 断连恢复步骤
1. 若运行超时或捕获异常断开，**立刻调用 `seal-fault`** 将该轮次标为 `partial`，完整保留 `stderr` 与已生成的已签名输出；
2. 禁止用强制杀进程方式破坏用户同机其他 SolidWorks 会话；由用户或监督检查确认宿主空闲后，重启或切换新的空白 `PID`；
3. 读取最近通过哈希校验的 `checkpoint`（如已完成配合折合态的 `.SLDASM`）及其 `checkpoint.json` SHA-256，在新的独立目录继续后续爆炸或出图阶段。
