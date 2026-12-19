# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与[语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

- **界面中英文切换**：`assets/workbench/bin/ui.html` 顶栏右侧新增 `中文 / EN` 开关（选中状态记在 `localStorage` 的 `collab-ui-lang`，也可用 `?t=...&lang=en|zh` 临时指定）。首页看板、筛选、状态标签、操作按钮、新建工作区/追加任务/裁决/按流程跑/角色与流程/归档确认弹窗、任务抽屉与历史标签、toasts 以及已知的服务端 SSE/API 进度说明都会切换语言；任务标题、交接文档、日志内容和 AI 输出保持原文。

## [0.2.0] - 2026-12-18

### 主要变化：让协作流程可配置

- **角色与执行器解耦**：`workbench.config.json` 新增 `roles`
  (`planner / implementer / reviewer / judge` → `claude / dsh / codex`)；`dsh / review / judge`
  变成阶段快捷名，实际执行器由角色映射决定；`prompt` 支持角色名（兼容旧参数）。
- **流程可配**：新增 `hub run <id> --flow <名称>`；内置 `auto`(implement→review)、
  `full`(implement→review→judge)、`implement`、`review`、`judge`，也可以在
  `workbench.config.json` 的 `workflows` 里自定义，或 `--flow implement,review` 临时指定。
  另新增 `design` 阶段（planner 补全 `00-spec.md`）及内置流程 `design`。
- **历史快照**：每个阶段成功结束把当时的文档 + `status.json` 存到
  `jobs/<id>/history/<时间>-<阶段>/`，`hub history <id>` 查看。
- **并发**：同一任务用 `.lock` 文件锁，不同任务可以在 studio 里同时执行；
  任务支持 `--add-dir` 记录多个工作目录（`status.json` 的 `addDirs`）。
- **状态校验**：`hub set` 默认校验状态流转，`--force` 才允许跳步。
- **判定解析修正**：只认行首的 `判定: PASS/FAIL`（hub / studio / ui），
  FAIL 报告正文里出现 "判定:PASS" 不会再被误判为通过。
- **studio / 界面**：工具栏新增「角色与流程」设置弹窗（角色下拉 + 流程编辑，保存调用
  `/api/settings` 写回 `workbench.config.json`，同时新增 `/api/meta`）；「按流程跑…」改为弹窗
  选择流程或临时填阶段；任务抽屉新增「历史」标签（`/api/history`）查看每次阶段快照并按文件复制；
  `/api/run` 接受 `flow` 字段。
- **测试**：新增 roles 配置校验、流程执行（mock 执行器）、状态流转、判定锚定、文件锁等用例（11 → 18）。

### 兼容性说明

- 默认角色映射与原行为一致（Claude 设计/裁决、DSH 实现、Codex 审查），原命令保持可用。
- `decide` 仍允许人工/裁决方直接落结论（不受状态流转校验限制）；`hub set` 才校验。
- 给 `implementer` 换执行器时要选可覆写文件的执行器：`dsh` / `codex` 有沙箱，
  `claude` 写模式仅有工具白名单，没有路径沙箱。

## [0.1.0] - 2026-12-02

首个发布版本：一个用**文件交接**把 Claude / DSH / Codex 串起来的本地工作台。

### 主要能力

- **文件交接协议**：每个任务落在 `jobs/<id>/` 的固定文件里 ——
  `00-spec.md`（Claude 写）、`10-impl.md`（DSH 写）、`20-review.md`（Codex 写）、
  `90-decision.md`（Claude / 人写）、`status.json`（当前负责人写）。交接必须自包含，
  对方看不到聊天记录，所有上下文、绝对路径、验证方式都要落盘。
- **状态机**：`draft → ready → impl → review → reviewed → accepted`，
  `revise` 回环，`rejected` 终止；`attempts` 记录返工次数。
- **hub.mjs 命令行**：`new` / `init` / `list` / `show` / `set` / `decide` /
  `delegate` / `judge` / `prompt` / `dsh` / `review` / `check`。
  其中 `dsh` 调 DSH headless 实现，`review` 调 Codex 审查，`judge` 调 headless Claude 裁决。
- **studio 本地界面**（`bin\studio.cmd`）：新建工作区、追加任务、一键执行（DSH → Codex）、
  实时日志、人工或自动裁决、任务抽屉（规格 / 交付 / 审查 / 裁决）、归档到 `jobs/_archive`。
  只监听 `127.0.0.1`，每次启动生成一次性访问令牌；刷新或关闭页面不会中断后台任务。
- **安装与迁移**：`scripts/setup.mjs` 提供 `install` / `export` / `sync` / `doctor` /
  `configure`，用 `workbench.config.json` 适配不同机器上的 DSH / Codex 路径。
- **示例任务**：`assets/jobs/20261201-sample-hello/` 完整走完
  规格 → 实现 → 审查 → 裁决。

### 安全基线

- 工作台只监听本机，每个请求都校验随机令牌。
- `hub review` 使用 read-only 沙箱，`hub dsh` 使用 workspace-write；不提供
  `danger-full-access` 路径。
- 密钥只从环境变量读取（`DEEPSEEK_API_KEY` 等），`config.json` /
  `workbench.config.json` 不入库。

### 工程

- **零 npm 依赖**：Node 18+ 直接运行，无构建步骤。
- 新增 `tests/hub.test.mjs`：11 个黑盒用例，覆盖建任务与 id 规则、状态流转、
  id 模糊匹配、裁决规则（审查 FAIL 时接受必须写理由）、`list` / `show` 输出。
- 新增 GitHub Actions：Linux / Windows × Node 18 / 20 / 22，外加全部 `.mjs`
  的 `node --check` 语法检查。
- README（中 / 英）补充界面截图与测试章节。

### 已知限制

- Windows 优先：路径、沙箱、DSH 安装方式都按 Windows 写，其他平台需要自行适配。
- DSH 沙箱内无法启动浏览器，headless 环境验证请用 `node --check` 或纯 Node 测试。
- 三个 harness 可能跑同一个模型，互审独立性有限，高风险结论仍需人确认。
- 单实例：不要同时用两个 studio 操作同一个 `jobs` 目录。
- 任务记录保存的是绝对路径，换设备后适合查看和归档，不适合直接执行。

### 安装 / 升级

```bash
git clone https://github.com/Lenben7/collab-workbench.git ~/.claude/skills/collab-workbench
node scripts/setup.mjs install --root "C:\AI_Project\collab" --with-jobs
node scripts/setup.mjs doctor
```

[Unreleased]: https://github.com/Lenben7/collab-workbench/commits/main
[0.1.0]: https://github.com/Lenben7/collab-workbench/commits/main
