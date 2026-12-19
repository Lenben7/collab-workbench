# collab-workbench

> [English](README.en.md) | 简体中文

> 让 Claude(策划/裁决)、DSH(实现)、Codex(审查)通过**文件交接**完成一个完整任务,
> 并附带一个只监听本机的可视化工作台。设计 → 实现 → 审查 → 裁决,全程留痕。

![工作台界面](docs/screenshot-board.png)

这是一个 **Claude Code skill**,同时也是一个完整的工作台发行包:

- `SKILL.md` + `scripts/setup.mjs` —— 让 Claude 帮你安装、迁移、体检
- `assets/workbench/` —— 工作台本体(hub 调度 + studio 界面 + 协议文档)
- `assets/jobs/20261201-sample-hello/` —— 一个可直接阅读的示例任务
- `assets/example/hello.mjs` —— 示例任务的交付物

工作台是纯 Node.js 文件 + 脚本,**没有 npm 依赖**,不需要构建。

---

## 它解决什么问题

多个 AI 协作时,最大的问题不是能力,而是**交接**:谁负责什么、做到哪了、下一步该谁、
为什么这样裁决。collab-workbench 把这些全部落成 `jobs/<id>/` 下的几个文件:

| 文件 | 谁写 | 内容 |
|---|---|---|
| `00-spec.md` | Claude(编排) | 目标、背景与约束、交付物、验收标准、明确不做的事、待确认 |
| `10-impl.md` | DSH(实现) | 改了哪些绝对路径、怎么验证、未完成/有疑虑的地方 |
| `20-review.md` | Codex(审查) | 第一行 `判定:PASS/FAIL`、逐条验收、问题清单 |
| `90-decision.md` | Claude / 人 | 接受 / 打回 / 放弃 + 理由 |
| `status.json` | 当前负责人 | 状态机、负责人、更新时间、尝试次数 |

状态机:

```
draft → ready → impl → review → reviewed → accepted
                    ↑                │
                    └──── revise ────┘
```

**铁律**:每个角色只写自己那一列的文件;交接必须自包含(对方看不到聊天记录,
所有上下文、绝对路径、验证方式都要写进文件);不放任何密钥。

完整协议见 [`assets/workbench/AGENTS.md`](assets/workbench/AGENTS.md)。

---

## 仓库结构

```
collab-workbench/
├── SKILL.md                    Claude Code skill 的入口说明
├── README.md                   中文说明
├── README.en.md                English README
├── LICENSE                     MIT
├── config.example.json         skill 默认配置示例
├── scripts/
│   └── setup.mjs               install / export / sync / doctor / configure
└── assets/
    ├── workbench/              工作台完整代码(安装时复制到目标目录)
    │   ├── AGENTS.md           三方协作协议
    │   ├── README.md           工作台自己的使用说明
    │   ├── SECURITY.md         沙箱、权限、密钥规范
    │   ├── CLAUDE.md           Claude Code 入口
    │   └── bin/
    │       ├── hub.mjs         调度:建任务、调 DSH / Codex / headless Claude
    │       ├── studio.mjs      本地界面服务(127.0.0.1)
    │       ├── ui.html         界面本体
    │       ├── board.mjs       任务看板生成器
    │       ├── hub.cmd         命令行入口
    │       └── studio.cmd      双击启动界面
    ├── example/
    │   └── hello.mjs           示例任务的交付物
    └── jobs/
        └── 20261201-sample-hello/   示例任务(规格/交付/审查/裁决/状态)
```

---

## 快速开始

### 环境要求

- **Node.js 18+**(不需要 npm install)
- 可选:[DSH / DeepSeek Harness](https://www.deepseek.com/)(自动实现)、
  [Codex CLI](https://github.com/openai/codex)(自动审查)、Claude Code(自动裁决)
- 没有 DSH / Codex 也能用:建任务、看记录、人工裁决都正常

### 方式 A:作为 Claude Code skill(推荐)

1. 把本仓库放到 Claude Code 的 skills 目录:

   ```bash
   git clone https://github.com/Lenben7/collab-workbench.git ~/.claude/skills/collab-workbench
   ```

   Windows 对应 `%USERPROFILE%\.claude\skills\collab-workbench`。

2. 重启 Claude Code,然后输入 `/collab-workbench`(或直接说"把工作台装到 D:\AI\collab")。

3. 按提示安装:

   ```bash
   node scripts/setup.mjs install --root "C:\AI_Project\collab" --with-jobs
   setx DEEPSEEK_API_KEY "sk-..."          # 自己设置,不要发给 AI
   node scripts/setup.mjs doctor
   ```

4. 双击 `<root>\bin\studio.cmd` 打开界面。

### 方式 B:手动安装

把 `assets/workbench/` 整个复制到任意目录(例如 `C:\AI_Project\collab`),
然后双击 `bin\studio.cmd`。命令行用法:

```bash
cd C:\AI_Project\collab
node bin/hub.mjs check
```

`assets/example/hello.mjs` 可以放到任意位置运行,用来确认 Node 环境正常。

---

## 测试

Node 18+ 自带测试运行器,不需要 npm install:

```bash
node --test tests/hub.test.mjs
```

覆盖 `hub.mjs` 的文件交接协议与调度逻辑:建任务与 id 规则、状态流转、id 模糊匹配、裁决规则
(审查 FAIL 时接受必须写理由)、`list` / `show` 输出,以及 v0.2 的 `roles` / `workflows` 配置校验、
`hub run` 流程执行(mock 执行器)、`hub set` 流转校验与 `--force`、文件锁、判定行首解析。
CI 在 Linux 和 Windows × Node 18/20/22
六个组合上跑同一套用例。

---

## 工作台怎么用

### 图形界面

![任务抽屉:规格 / 交付 / 审查 / 裁决 / 历史](docs/screenshot-drawer.png)

`bin\studio.cmd` 会在本机随机端口启动服务并打开浏览器(带一次性访问令牌):

- **新建工作区**:选目录 → 登记协作说明 → 可选创建第一个任务
- **追加任务**:挂到已有工作区下,填完整规格(背景、交付物、验收标准、不做的事、待确认)
- **一键执行**:按默认角色(DSH 实现 → Codex 审查)跑,日志实时滚动,最后显示 PASS / FAIL;用 `roles` 换过执行器就跟着变
- **按流程跑…**:弹窗里选一个流程(内置 `auto` / `full` / `implement` / `review` / `judge`,或配置里自定义的任意阶段组合),或临时填阶段组合
- **角色与流程**:工具栏按钮打开设置弹窗——改 4 个角色分别交给谁、编辑具名流程，保存写回 `workbench.config.json`，下一次执行立即生效
- **裁决**:人工裁决或交给配置的裁决方(默认 headless Claude);理由写进 `90-decision.md`
- **任务抽屉**:按「规格 / 交付 / 审查 / 裁决 / 历史」翻看全部文件；「历史」可按阶段回看每次快照并复制
- **归档**:移到 `jobs/_archive`,不会删除
- **中英文界面**:顶栏右侧有 `中文 / EN` 开关，选择会被记住，也可在地址后加 `&lang=en`（或 `zh`，放在 `?t=...` 之后）临时指定；界面外壳、状态标签、按钮、弹窗、提示和已知服务端进度说明随语言切换，任务标题、文档、日志和 AI 输出保持原文

执行过程中**刷新或关闭浏览器页面不会中断任务**:服务会在后台跑完并把状态写回磁盘;
要真正中止,关掉那个黑色命令行窗口。

### 命令行

```bash
node bin/hub.mjs check                 # 环境自检
node bin/hub.mjs list                  # 所有任务和状态
node bin/hub.mjs show <id>             # 看任务的全部文件
node bin/hub.mjs new <slug> "标题" --project "D:\项目" [--add-dir "D:\另一个目录"]
node bin/hub.mjs prompt <id> implementer  # 生成给实现方的提示词(也认 dsh / codex / claude)
node bin/hub.mjs run <id> --flow auto   # 按流程跑(auto=implement→review,full=再跟 judge)
node bin/hub.mjs run <id> --flow implement,review  # 也可以逗号临时指定阶段
node bin/hub.mjs history <id>           # 查看每个阶段结束时的历史快照
node bin/hub.mjs dsh <id>              # 跑实现阶段(执行器由 roles.implementer 决定,默认 DSH)
node bin/hub.mjs review <id>           # 跑审查阶段(执行器由 roles.reviewer 决定,默认 Codex)
node bin/hub.mjs judge <id>            # 跑裁决阶段(执行器由 roles.judge 决定,默认 Claude)
node bin/hub.mjs decide <id> accept|revise|reject [--reason "..."]
node bin/hub.mjs set <id> <state> --owner dsh [--force]
```

---

## 配置

工作台启动时读取 `<工作台目录>/workbench.config.json`:

```json
{
  "apiKeyEnv": "DEEPSEEK_API_KEY",
  "dshRoot": "D:\\Tools\\DSH",
  "dshExe": "",
  "dshCliJs": "",
  "codexExe": "",
  "claudeExe": "",
  "roles": {
    "planner": "claude",
    "implementer": "dsh",
    "reviewer": "codex",
    "judge": "claude"
  },
  "workflows": {
    "auto": ["implement", "review"],
    "full": ["implement", "review", "judge"]
  }
}
```

| 字段 | 作用 |
|---|---|
| `apiKeyEnv` | API key 用哪个环境变量名,默认 `DEEPSEEK_API_KEY` |
| `dshRoot` | DSH 安装目录,默认 `C:\DSH` |
| `dshExe` | 直接指定 `DeepSeek Harness.exe`,优先于 `dshRoot` |
| `dshCliJs` | DSH 的 `cli.js`,一般不用填 |
| `codexExe` | `codex.exe` 路径;不填会自动扫描安装目录和 PATH |
| `claudeExe` | `claude.exe` 路径;不填会自动找 npm 全局安装位置 / PATH |
| `roles` | 角色 → 执行器(角色固定:planner / implementer / reviewer / judge;执行器:claude / dsh / codex) |
| `workflows` | 具名流程 → 阶段列表(阶段固定:design / implement / review / judge,可任意组合) |
| `timeoutMs` | 可选的单阶段超时(毫秒) |

优先级:**环境变量 > `workbench.config.json` > 代码默认值**。

支持的环境变量:`DEEPSEEK_API_KEY`(或 `apiKeyEnv` 指定的名字)、`DSH_ROOT`、
`DSH_EXE`、`DSH_CLI_JS`、`CODEX_EXE`、`CLAUDE_EXE`、`HUB_NO_BROWSER`。

**v0.2 起的流程能力**:每个阶段成功结束会把当时的全部文档 + `status.json` 快照到
`jobs/<id>/history/<时间>-<阶段>/`;同一个任务有 `.lock` 文件锁不能并发跑,不同任务可以同时跑;
手动 `hub set` 默认校验状态流转,确实要跳步加 `--force`。

**多目录任务**:`hub new` 可以重复带 `--add-dir <目录>`,这些额外目录会记进 `status.json` 的
`addDirs`,后续 `design / implement / review / judge` 阶段都会看到。

> **密钥只放环境变量。** `workbench.config.json` 和本仓库都不存密钥。

---

## 示例任务

`assets/jobs/20261201-sample-hello/` 是一个完整走完流程的最小任务:

- 规格:实现 `greet(name)` 并跑通「规格 → 实现 → 审查 → 裁决」
- 交付:说明了改了哪些绝对路径、怎么验证、哪些边界规格没写清
- 审查:Codex 逐条对照验收标准,判定 PASS
- 裁决:接受,并留下裁决记录

用它来理解交接文件长什么样。安装时加 `--with-jobs` 会把这个示例一起装上。

---

## 迁移 / 备份

```bash
# 旧设备:打包(程序 + 自带示例;--with-jobs 再加本机任务)
node scripts/setup.mjs sync --from "C:\AI_Project\collab"
node scripts/setup.mjs export --with-jobs

# 新设备:安装 + 体检
node scripts/setup.mjs install --root "C:\AI_Project\collab" --with-jobs
node scripts/setup.mjs doctor
```

注意:任务记录里的「工作目录」是旧设备的绝对路径。路径不同时历史任务可以查看,
但点执行会提示「工作目录已被删除」;需要重跑就改 `status.json` 的 `project` 或重建任务。

---

## 安全

- 界面只监听 `127.0.0.1`,每次启动生成随机令牌,外网访问不到
- `hub review` 用 `read-only` 沙箱;`hub dsh` 用 `workspace-write`,只能写工作目录和交接台
- `danger-full-access` 永远不要用
- 仓库与工作台配置中**不包含任何密钥**;`config.json` / `workbench.config.json` 已被 `.gitignore`
- 详情见 [`assets/workbench/SECURITY.md`](assets/workbench/SECURITY.md)

---

## 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| `review` 找不到 codex | 安装位置不同 | 配 `codexExe` 或设 `CODEX_EXE` |
| `dsh` 找不到 DeepSeek Harness | 安装位置不同 | 配 `dshRoot` 或设 `DSH_ROOT` |
| `dsh` 报没有 API key | 环境变量未设置 | `setx DEEPSEEK_API_KEY "sk-..."` 后新开终端 |
| 任务做完了但状态没更新 | 运行被中断 / 手动执行后没推进 | 工作台会自动补记 `impl`;也可 `hub set <id> <state>` |
| 换设备后点执行报「工作目录已被删除」 | 记录里是旧机器路径 | 查看历史即可;重跑需改 `project` 或重建任务 |
| 界面打不开 | studio 窗口被关了 | 重新双击 `bin\studio.cmd` |

---

## 已知限制

- **Windows 优先**:路径、沙箱、DSH 安装方式都是按 Windows 写的;其他平台需要自己适配
- **DSH 沙箱里不能跑浏览器**:headless 环境禁止命名管道,Chrome / Firefox 无法启动,
  验证请用 `node --check`、文本检查或纯 Node 假 DOM 测试
- **三个 harness 可能跑同一个模型**:互审的独立性有限,高风险结论仍需人确认
- **并发**:同一任务有 `.lock` 文件锁,不会并发执行;但不要同时用两个 studio 操作同一个 `jobs` 目录(列表、归档等不是跨进程事务)
- 任务记录不适合跨设备直接执行(绝对路径),适合查看和归档

---

## 给 AI Agent

- 先读 `AGENTS.md`,再读任务的 `00-spec.md`
- 只写自己角色的文件:编排 `00-spec.md` / `90-decision.md`,实现 `10-impl.md`,
  审查 `20-review.md`;`status.json` 由当前负责人更新
- 交接必须自包含:目标、约束、绝对路径、验证命令与预期输出都要落盘
- 状态以 `status.json` 为准,写完立刻更新
- 规格没写清的地方写进「待确认」,不要自己改需求
- 限制"只能写某目录"时,记得把交接文件列为例外

---

## License

MIT,见 [LICENSE](LICENSE)。
