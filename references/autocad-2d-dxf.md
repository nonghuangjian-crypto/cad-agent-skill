# AutoCAD Headless (2D DWG / DXF / PDF) 与跨软件 CAD 交换规范

适用于建筑节点详图、楼梯大样、机械三视图/剖视图以及跨服装 CAD（如富怡 Richpeace）DXF 转换与拆片交付任务。

---

## 1. AutoCAD `accoreconsole.exe` 无头执行铁律（防挂起）

调用本机 `accoreconsole.exe`（如 `"<AutoCAD安装目录>\accoreconsole.exe" /i <file> /s <scr> /l en-US`）时，严格遵守以下脚本规则，否则极易无限挂起或漏写文件：

1. **脚本结尾必须保留空行（Trailing Newline）**：确保最后一条命令被回车执行。
2. **区分 `_.QUIT` 与 `_.QUIT _Y`（最易踩坑）**：
   - 打开 `.dxf` 文件做只读检查/打印后未保存（`DBMOD > 0`）：必须用 **`_.QUIT`** 换行 **`_Y`**，否则控制台会一直等确认丢弃修改。
   - 执行过 `_.SAVEAS 2007 out.dwg` 后（`DBMOD` 已清零）：紧跟 **`_.QUIT`**（无需 `_Y`）即可秒退。
3. **版本导出标准组合**：
   - **AutoCAD 2007 DWG（高兼容性通用格式 `AC1021`）**：`_.ZOOM` → `_E` → `_.SAVEAS` → `2007` → `<out.dwg>`。
   - **AutoCAD 2000 DXF（标准中文 `AC1015` + `ANSI_936`）**：打开已保存的 `.dwg` 执行 `_.DXFOUT` → `<out.dxf>` → `V` → `2000` → `16`，由 AutoCAD 原生写入规范代码页与完整头边界。
   - **高清矢量 PDF**：`_.-PLOT` → `_Y` → `Model` → `AutoCAD PDF (High Quality Print).pc3` → `ISO full bleed A3 (420.00 x 297.00 MM)`（竖版用 `297.00 x 420.00`）→ `_M` → `_L`/`_P` → `_N` → 框选 `_W`（或范围 `_E`）→ 比例 `1:2` / `_F` → `_C` → `_Y` → `acad.ctb` → `_Y` → `_A` → `<out.pdf>` → `_N` → `_Y`。
4. **保存关闭重开实体计数核验**：
   - 导出 `.dwg` 后必须另启进程重新打开该 `.dwg` 执行 LISP：
     ```lisp
     (setq f (open "chk.txt" "w")) (write-line (strcat "COUNT=" (itoa (sslength (ssget "_X")))) f) (close f)
     _.QUIT
     ```
     核对实体总数 `COUNT` 与生成期完全一致。

---

## 2. DXF 中文乱码与视口边界排雷清单

1. **防乱码铁律（严禁 `ANSI_1252` 配中文）**：
   - 第三方脚本或 `ezdxf` 默认常将 `$DWGCODEPAGE` 设为 `ANSI_1252`，若文本实为 GBK 字节（如 `前裤片 ×2`），AutoCAD 会将其错解为西欧字符乱码（`Ç°¿ãÆ¬ ¡Á2`）。
   - **正确解法**：源头写 `AC1024` UTF-8 DXF 并声明 `STYLE CHINESE` 绑定本机 TrueType 字体（如 `simhei.ttf` / `SimHei`），再交由 AutoCAD 2025 通过 `_.DXFOUT V 2000 16` 转换为规范 `ANSI_936` `AC1015` DXF；`inspectExportFile()` 会自动报警 `codepage_mojibake_risk`。
2. **视口与边界范围锁定（禁留 `1e+20` 未初始化范围）**：
   - 所有脚本生成的 DXF 必须写入精确的 `$EXTMIN` / `$EXTMAX` 与 `$INSUNITS=4`（mm），并在 AutoCAD 中先执行 `_.ZOOM _E` 后再保存/出图；`inspectExportFile()` 会自动检测 `uninitialized_extents`。

---

## 3. 2D 工程图面与投影目检门禁（不可仅靠脚本数字替代）

所有 2D 图纸在导出矢量 `.pdf` 与高清白底/黑底 `.png` 后，**必须执行人工/视觉目检**以下四项：

1. **内部交线闭合检查**：剖视图中可见内部轮廓（如平直内壁与圆柱孔相交的竖向交线）必须在上下两端都与对应顶盖/底板边线闭合相连，严禁端点“悬空”留在空白区。
2. **文字避让检查**：尺寸数字、索引标注、材料引注不得压线、粘线或擦到外圆弧轮廓；发现轻微擦边应立即调整延伸量（`extend`）或缩放文字字号。
3. **视图严格对齐**：主/俯/左基本视图与 `A-A`、`B-B`、`C-C` 剖视图必须严格满足“长对正、高平齐、宽相等”，剖切符号箭头投影方向须按第一角法复核。
4. **忠实原题不脑补**：严禁擅自添加原题未出现的立体轴测图、未注圆角（如 `R5`）、未注倒角（如 `1×45°`）或猜测性尺寸。

---

## 4. 服装 CAD（富怡 Richpeace / AAMA R12）DXF 转换规范

1. **只保留纯衣片，剥离工程图纸框/表格/尺寸标注**：直接把带图框的 AutoCAD 结构图导入富怡会导致杂线、文字与节点泛滥。
2. **密集折线圆弧降点（防满屏黑方块）**：
   - AutoCAD 样条离散后的 `70+` 顶点多段线导入富怡后，每个折点都会显示成黑色方形控制点/放码点。
   - **标准做法**：仅保留裁片真角点与转折点（通常全片 `5~10` 个顶点），把光滑侧缝、内缝、袖窿/立裆曲线拟合为圆弧凸度（`VERTEX 42 bulge`，最大形状误差控制在 `≤ 1.0~1.2 mm` 内）。
3. **AAMA R12 双保险输出**：
   - **首选**：`AC1009 (R12)` + `BLOCK` 封装 + `Layer 1`（闭合 `POLYLINE` + `bulge`）、`Layer 8`（内部结构/虚线）、`Layer 15`（安全 ASCII 裁片名）。若目标富怡会自动生成居中的 `↔` 经向箭头，避免再塞入会被当成内部杂线的 `Layer 7` 线段。
   - **防 `bulge` 被拉直备选**：同时额外提供一份同一 `BLOCK` 内炸开成原生 `ARC + LINE` 实体的 `R12 DXF` 及纯模型空间 `R12 DXF`，供老版本或不同导入通道切换测试。
