# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与[语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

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
