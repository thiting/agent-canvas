# Agent 可读可改协同画布（Agent Canvas）

一个基于 **React + TypeScript + DOM/SVG 自研画布** 的智能协同白板原型。支持画布基础创作、本地持久化、Agent 上下文智能感知与裁剪、标准化工具协议改写、大范围操作人工拦截以及一键撤销回滚。

---

## 一、 核心技术栈与第三方库声明

| 库 / 工具 | 用途说明 |
| --- | --- |
| `react` / `react-dom` | 页面 UI 与状态驱动渲染 |
| `vite` / `typescript` | 本地开发构建与强类型校验 |
| `tailwindcss` / `@tailwindcss/vite` | 基础页面样式排版 |
| `lucide-react` | 工具栏与面板图标 |
| `openai` | 官方 OpenAI SDK，用于对接 DeepSeek 及各类 OpenAI 兼容大模型接口 |

> **合规声明**：本项目**完全未使用** `tldraw`、`Excalidraw`、`react-flow`、`konva` 等第三方白板或流程图框架。画布的 DOM 节点渲染、SVG 箭头计算、拖拽移动、角标缩放、框选多选、数据存储、工具调用协议校验、Undo 快照与 Diff 日志均由本项目自主编写实现（见 `src/components/CanvasBoard.tsx` 与 `src/engine/`）。

---

## 二、 本地运行方式

1. **环境要求**：Node.js 22.x（测试脚本使用 `node:module` 的 `stripTypeScriptTypes`）。
2. 安装依赖：
   ```bash
   npm install
   ```
3. 启动开发服务器：
   ```bash
   npm run dev
   ```
4. 浏览器打开终端输出的地址（默认 `http://localhost:5173`）。
5. **配置大模型**：点击右侧面板右上角「设置（齿轮图标）」，可选择：
   - **DeepSeek**（默认 `https://api.deepseek.com` / `deepseek-chat`，填入你的 API Key 即可）
   - **自定义 OpenAI 兼容模型**（可切换通义千问、智谱等任意兼容供应商及模型名称）
   - **本地 Mock 演示模式**（零网络环境下可用，内置生成架构图、整理三层、解释选中与触发非法参数拦截测试）
6. **质量检查**：
   ```bash
   npm run lint
   npm run build
   npm test
   ```
   GitHub Actions 会在 push / PR 时执行同样的 `lint + build + test`。

---

## 三、 Agent 如何感知画布

感知逻辑实现在 `src/engine/canvasContext.ts` 中的 `buildCanvasContext()`：

1. **小画布全量感知（总元素数 ≤ 12）**：
   将当前全部节点（`id`、`type`、`x`、`y`、`width`、`height`、`text`、`fill`）、全部连线（`id`、`fromId`、`toId`、`label`）以及当前选中的 `selectedIds` 完整序列化发送给 Agent。
2. **大画布智能摘要与裁剪（总元素数 > 12）**：
   防止整张大图撑爆模型上下文，系统自动切换为**摘要裁剪模式**：
   - **全局摘要**：仅统计总元素数、各类型（图形/便签/文本/连线）数量，并附带部分被省略节点的预览 ID。
   - **聚焦细节**：仅携带以下高相关元素的完整信息：
     1. 当前选中的元素；
     2. 与选中元素有直接连线关系的上下游节点，以及空间距离最近的 4 个邻近节点；
     3. 根据用户提问内容进行**关键词相关性检索**命中的节点。
3. **引用高亮定位**：Agent 回复中引用或修改的节点 ID（如 `[n_ctx]`）会渲染为可点击徽章，点击即可在画布上高亮脉冲定位。

---

## 四、 Agent 工具调用协议（可替换 Runtime）

在 `src/runtime/agentRuntime.ts` 中定义了统一接口 `IAgentRuntime`，将真实模型实现（`OpenAICompatibleRuntime`）与离线兜底实现（`MockAgentRuntime`）解耦。

所有改画布动作均通过 `src/engine/canvasStore.ts` 中定义的 5 个工具完成，每个工具都包含严格入参校验：

| 工具名称 | 核心功能 | 主要入参 | 成功返回 | 失败条件与错误码 |
| --- | --- | --- | --- | --- |
| `create_elements` | 新增图形/便签/文本节点 | `elements[]` (`type`, `x`, `y`, `text`, 可选 `id/width/height/fill`) | 新建元素 ID 列表 | `INVALID_ARGS` 参数非对象；`EMPTY_ARGS` 参数空；`INVALID_ITEM` 数组项非对象；`INVALID_TYPE` 类型非法；`DUPLICATE_ID` ID 重复；`INVALID_ID` ID 格式非法；`INVALID_COORDS` 坐标越界(`[0,4000]`)或非数字；`INVALID_SIZE` 宽高越界；`EMPTY_TEXT` 文本为空；`TEXT_TOO_LONG` 文本超长 |
| `update_elements` | 修改节点文字、位置、尺寸、样式或连线标签 | `updates[]` (`id`, 可选 `text/x/y/width/height/fill/label`) | 更新成功的元素 ID 列表 | `INVALID_ARGS`；`EMPTY_ARGS`；`INVALID_ITEM`；`NOT_FOUND` 目标 ID 不存在；`EMPTY_TEXT` 试图将文本改为空；`TEXT_TOO_LONG`；`INVALID_COORDS` / `INVALID_SIZE` |
| `delete_elements` | 删除元素并自动级联清理关联连线 | `ids[]` | 被删元素与关联连线 ID 列表 | `INVALID_ARGS`；`EMPTY_ARGS`；`NOT_FOUND` 任一 ID 不存在 |
| `connect_elements` | 在两节点间创建有向箭头连线 | `connections[]` (`fromId`, `toId`, 可选 `label/stroke`) | 新建连线 ID 列表 | `INVALID_ARGS`；`EMPTY_ARGS`；`INVALID_ITEM`；`NOT_FOUND` 起终点不存在；`SELF_EDGE` 禁止自连；`DUPLICATE_EDGE` 重复连线；`DUPLICATE_ID` / `INVALID_ID`；`TEXT_TOO_LONG` 标签超长 |
| `layout_elements` | 自动整理布局（分层/网格/横向流） | `mode` (`layers`/`grid`/`row`), 可选 `targetIds`, `groups` | 重排后的节点 ID 列表 | `INVALID_ARGS`；`INVALID_MODE`；`NOT_FOUND`；`EMPTY_TARGET` 无节点；`INVALID_GROUPS` groups 含 targetIds 之外的节点；`LAYOUT_OUT_OF_BOUNDS` 布局结果越界 |

> **参数约束补充**：自定义 ID 仅允许 1~64 位字母、数字、下划线或短横线；节点文本上限 4000 字符，连线 label 上限 200 字符。图形节点支持 `rect` / `pill` / `diamond` 三种 `shapeVariant`。

---

## 五、 人如何拦住错误改写（三层防护机制）

1. **工具参数硬性安检（原子保护）**：
   每次工具执行前都会经过 `executeToolCallsBatch` 严格校验。若 Agent 传回越界坐标（如 `x = -500`）、空白文本或重复 ID，工具立即失败并返回结构化错误，**画布状态不会被写坏，原有数据保持完整可用**。
2. **大范围删除与重排人工确认**：
   `checkNeedsHumanConfirmation` 会拦截高风险操作：
   - 一次删除 `>= 3` 个元素，或删除数量 `>= 2` 且占画布总节点 30% 以上；
   - 一次重排 `>= 4` 个节点的布局。
   命中规则时挂起修改，在对话区弹出黄色确认卡片并高亮受影响元素，用户可点击**「拦截取消」**直接拒绝。若同一轮前面已经有成功的工具调用，这些调用也会一起挂起；确认后从当前画布统一重放，避免“前面的创建丢失、后面的布局找不到 ID”。
3. **Diff 审计日志与一键撤销（Undo）**：
   每次 Agent 成功改写画布，都会在 `localStorage` 中持久化保存修改前的完整快照 `beforeSnapshot` 与变更摘要 `diff`。右上角**「撤销 AI」**按钮可一键将画布回滚到改写前状态，刷新页面后记录依然保留。持久化读取会过滤损坏数据；写入失败（如 localStorage 配额满）会退化为当前会话内存状态，不会让页面崩溃。

---

## 六、 建议演示流程（供录制视频参考）

1. **基础画布操作**：新建图形、便签、文本并连线，拖拽移动、缩放大小、双击改字，**刷新页面**验证数据与日志持久化。
2. **空白生成结构图**：清空画布，发送「从空白生成一张三层架构流程图」，展示 AI 连续调用 `create_elements` 与 `connect_elements` 实时绘图。
3. **选中分析与整理**：点击顶部「杂乱流程样例」，框选一组节点提问「这组流程在干什么」，再发送「整理成三层」，展示大范围重排的**人工确认拦截弹窗**与确认后的分层结果，然后演示**「撤销 AI」**回滚。
4. **大图上下文裁剪**：点击「大图裁剪样例(18元素)」，观察感知策略条自动切换为「大图摘要裁剪」，结合关键词提问验证裁剪感知。
5. **错误拦截保护**：点击快捷指令「测试非法拦截」，展示非法坐标/空文本/重复 ID 被拦截报错且画布依然可正常使用。
