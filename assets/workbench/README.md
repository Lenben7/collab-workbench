# collab — 三个 AI 的交接台

默认分工:Claude 策划 → DSH 实现 → Codex 审查 → Claude 裁决(用 `workbench.config.json` 的 `roles` 可以换执行器)。

三个 AI 之间**没有实时通信**,靠的是这个目录里的文件。每个阶段由工作台(hub)推进状态并写 `status.json`,下一个接手的人去读。

> 安全规范(权限、沙箱、密钥)见 [SECURITY.md](SECURITY.md)。

我和 Codex 都有命令行入口,DSH 有 `headless` profile,所以整条链路现在可以全自动跑,不用手工粘贴。

---

## 你每次只需要做三件事

### 1. 让我开工
在你的项目工作区里正常跟我说话就行。要开新任务时我会:

```bash
node C:\AI_Project\collab\bin\hub.mjs new <slug> "任务标题"
```

填好 `00-spec.md` 后把状态推到 `ready`。

### 2. 让实现方实现(默认 DSH,两种方式)

**自动(推荐)** —— 一条命令,不用开 DSH 界面:

```bash
node C:\AI_Project\collab\bin\hub.mjs dsh <id>
```

它调用实现方(默认 DSH)自带的 `headless` profile:无界面跑一轮,读规格、写产物与 `10-impl.md`,然后退出;状态由 hub 推进。默认沙箱是 `workspace-write`,只能写当前目录和 `--add-dir` 列出的目录。

需要先设好 `DEEPSEEK_API_KEY`(见下面「一次性配置」)。

**手动** —— 生成提示词粘进 DSH 桌面版:

```bash
node C:\AI_Project\collab\bin\hub.mjs prompt <id> dsh
```

## 一次性配置

```cmd
setx DEEPSEEK_API_KEY "sk-..."
```

设完**新开一个终端**才生效。这个 key 只存在你自己的用户环境变量里,`collab` 目录里不存任何密钥。

DSH 的 CLI 入口默认在它的安装目录里,没进 PATH 时 hub 脚本会自动找。装在别处的话,
在 `workbench.config.json` 里写 `dshRoot`(或设 `DSH_ROOT` 环境变量)。

### 本机配置(可选)

工作台会读 `<collab 目录>\workbench.config.json`,用来记住这台机器的路径,换设备时尤其有用:

```json
{
  "apiKeyEnv": "DEEPSEEK_API_KEY",
  "dshRoot": "D:\\Tools\\DSH",
  "dshExe": "",
  "dshCliJs": "",
  "codexExe": ""
}
```

优先级:**环境变量 > workbench.config.json > 代码默认值**。
这个文件只放路径和变量名,**不要放密钥**。

还有几项可选(不写就是默认行为,v0.2 起支持):

```json
{
  "roles": {
    "planner": "claude",
    "implementer": "dsh",
    "reviewer": "codex",
    "judge": "claude"
  },
  "workflows": {
    "auto": ["implement", "review"],
    "full": ["implement", "review", "judge"],
    "quick": ["implement"]
  },
  "timeoutMs": 900000
}
```

- `roles` 把角色换给别的执行器(角色固定:planner / implementer / reviewer / judge;执行器:claude / dsh / codex)
- `workflows` 自定义具名流程(阶段固定:design / implement / review / judge,可以任意组合)
- 换角色和跑自定义流程的命令见下面「常用命令」

### 3. 让审查方审查(默认 Codex)
```bash
node C:\AI_Project\collab\bin\hub.mjs review <id>
```

脚本会自动调审查方(默认 `codex.exe`)跑一遍审查,把报告写进 `20-review.md`,并把状态推到 `reviewed`。

审查也可以在 Codex 桌面版里手动做 —— 用 `prompt <id> codex` 生成同样的提示词粘过去即可。

---

## 图形界面:双击就行

不想记命令,双击桌面上的 **「新建工作区」**(或 `bin\studio.cmd`):

1. 自动打开浏览器界面
2. 点「浏览...」选目录(不存在会自动创建)
3. 勾选「顺便创建第一个任务」,填任务名、标题、目标、背景与约束、交付物路径、
   验收标准、明确不做的事、待确认
4. 点「创建」——它替你跑完 `init` + `new --project`,并把上面填的六项规格写进 `00-spec.md`
5. 点「一键执行」——按默认流程(实现 → 审查)跑,日志实时滚动,最后给出 PASS / FAIL
   (想跑别的流程就点旁边的「按流程跑…」,从列表选一个流程,或临时填 `full` / `implement,review`)
6. 工具栏的「角色与流程」按钮可以改 4 个角色分别交给谁(claude / dsh / codex)、编辑具名流程,保存后写进
   `workbench.config.json`,下一次执行立即生效;任务抽屉多了「历史」标签,可以按阶段回看每次快照

审查结束后,任务列表会标出「审查 PASS / FAIL」。点「裁决」打开弹窗,先选**谁来裁决**:

- **我自己裁决**——填理由,点接受或退回,理由写进 `90-decision.md`。接受 FAIL 必须写理由,否则按钮是灰的。
- **交给裁决方自动裁决**——工作台当场调起 `roles.judge` 指定的执行器(默认 headless Claude,只读规格/交付/审查),过程在「执行面板」里滚动,结论(接受 / 打回 / 放弃)直接写进 `90-decision.md`;通常 30~90 秒。也可以在聊天里让编排方复核或覆盖。

两种方式都会留痕,不会出现"点一下就变已完成"的情况。

界面下方能看到所有任务和它们下一步该谁干。

> 规格没填完的任务会被拦下,不会白烧一轮 token。

### 追加任务

工作区建好以后再加任务,不用重新建工作区:

- **界面**:第二张卡片「追加任务到已有工作区」,下拉选工作区(会显示每个工作区已有几个任务),
  填任务名、标题、目标、背景与约束、交付物、验收标准、明确不做的事、待确认,点「创建任务」。
  建完同样有「一键执行」。
- **命令**:`node bin/hub.mjs new feat-y "任务标题" --project "D:\你的项目"`

下拉里没有你要的目录就选「其他目录…」手填;一个工作区可以挂任意多个任务。

### 任务面板还能做什么

| 操作 | 怎么做 |
|---|---|
| 看任务详情 | 点任务行,右侧抽屉里按「规格 / 交付 / 审查 / 裁决」四个标签翻 |
| 筛选 | 右上角「全部 / 进行中 / 待裁决 / 已结束」 |
| 只重跑审查 | `impl` 状态的任务,操作列点「审查」,不重复烧 DSH |
| 裁决 | 弹窗里选「我来裁决」或「交给 Claude」;理由写进 `90-decision.md` |
| 归档 | 已结束的任务点「归档」,移到 `jobs\_archive`,不会删除 |
| 直达某个任务 | 地址栏加 `#job=<id>`,刷新后自动打开 |
| 快捷键 | `Ctrl+Enter` 提交表单,`Esc` 关闭抽屉 |

执行日志可以复制、清空,也可以关掉自动滚动慢慢看。

执行过程中刷新或关掉浏览器页面**不会中断任务**:服务会继续在后台把实现和审查跑完,
状态写回磁盘后,重新打开界面就能看到结果。要真正中止,关掉那个黑色命令行窗口。

关掉那个黑色命令行窗口 = 停止服务。它只监听本机 127.0.0.1,外网访问不到。

## 新开工作区怎么接入

**交接台只有一个,不要每个项目复制一份。** 新项目接进来只要三步:

```bash
# 1. 登记:在该工作区生成/追加一小节协作说明(已有文件只追加,不覆盖)
node bin/hub.mjs init "D:\新项目"

# 2. 建任务时绑定工作目录
node bin/hub.mjs new feat-x "做某事" --project "D:\新项目"

# 3. 照常跑
node bin/hub.mjs dsh feat-x
node bin/hub.mjs review feat-x
```

绑定 `--project` 之后,DSH 的工作目录自动变成那个项目,沙箱也只允许写那里 + 交接台(写报告用)。不用再手写 `--add-dir`。

三条注意:

- 别人的工作区(比如另一个 AI 的工作目录)**不要 init**,只在交接台里记任务
- 新工作区里不放任何密钥
- 产物留在新工作区,交接记录留在 `collab\jobs`

## 常用命令

```bash
cd C:\AI_Project\collab
node bin/hub.mjs check                    # 环境自检:node / codex / 任务数
node bin/hub.mjs list                     # 所有任务和状态
node bin/hub.mjs show <id>                # 看某个任务的全部文件
node bin/hub.mjs prompt <id> dsh          # 给 DSH 的提示词
node bin/hub.mjs prompt <id> codex        # 给 Codex 的提示词
node bin/hub.mjs dsh <id>                 # 跑实现阶段(执行器由 roles.implementer 决定,默认 DSH)
node bin/hub.mjs review <id>              # 跑审查阶段(执行器由 roles.reviewer 决定,默认 Codex)
node bin/hub.mjs judge <id>               # 跑裁决阶段(执行器由 roles.judge 决定,默认 Claude)
node bin/hub.mjs run <id> --flow auto     # 按流程跑(auto=implement→review,full=再接 judge)
node bin/hub.mjs run <id> --flow quick    # 跑配置里自定义的流程;也可以用 implement,review 临时指定
node bin/hub.mjs history <id>             # 看每个阶段结束时的历史快照
node bin/hub.mjs set <id> ready --owner dsh [--force]
```

也可以直接 `bin\hub.cmd list`(双击或 CMD 里用)。

> 注:现在 `dsh / review / judge` 是三个阶段的快捷名,实际调哪个执行器由 `roles` 配置决定
> (默认还是 DSH 实现、Codex 审查、Claude 裁决)。`prompt` 也认 `implementer / reviewer / judge / planner`。

## 状态怎么读

```
draft → ready → impl → review → reviewed → accepted
                    ↑                │
                    └──── revise ────┘
```

`list` 里看「负责人」那一列就知道该把提示词发给谁。

流程(`run`)、文件锁与历史快照(v0.2):

- 阶段固定四个:`design`(写/补全 `00-spec.md`)、`implement`、`review`、`judge`;流程是它们的任意组合
- 内置流程 `design = design`、`auto = implement→review`、`full = implement→review→judge`;可在 `workflows` 里自定义
- 每次成功阶段结束,当时的全部文档 + `status.json` 会快照到 `jobs/<id>/history/<时间>-<阶段>/`
- 同一个任务有 `.lock` 文件锁,不能并发跑;不同任务可以同时跑
- 手动 `hub set` 默认校验状态流转,确实要跳步加 `--force`

## 换设备 / 备份

工作台是纯文件 + Node 脚本,把整个 `collab` 目录复制走就能用。推荐用配套的
`collab-workbench` skill 打包和安装(在 skill 目录下执行):

```bash
node scripts/setup.mjs export --with-jobs     # 打包:程序 + 任务记录
node scripts/setup.mjs install --root "D:\AI\collab" --with-jobs   # 新设备安装
node scripts/setup.mjs doctor                 # 新设备体检
```

- 不带 `--with-jobs` 只带程序(以及 skill 自带的示例任务)
- 任务记录里的「工作目录」是旧机器的绝对路径;新机器路径不同时只能查看,
  点执行会提示「工作目录已被删除」。要重跑就改 `status.json` 的 `project` 或重建任务
- 新设备上 DSH / Codex 的安装位置用 `workbench.config.json` 配置,不要改代码

## 给其他 Agent / 接手的人

- **先读 `AGENTS.md`**,再读任务的 `00-spec.md`;只写自己角色的那个文件
- 交接必须自包含:对方看不到你的聊天记录,目标、约束、绝对路径、验证方式都要写进文件
- 状态以 `status.json` 为准,写完立刻更新 `state` / `owner` / `updated` / `attempts`
- 不越权改需求;规格没写清的地方写进「待确认」,不要自己拍板
- 规格里限制"只能写 X 目录"时,记得把交接文件(`10-impl.md`)列为例外

## 目录

```
collab/
├── AGENTS.md          协作协议 —— 三个 AI 都会读
├── CLAUDE.md          Claude Code 入口(导入 AGENTS.md)
├── SECURITY.md        安全规范(沙箱、权限、密钥)
├── BOARD.md           任务看板,由 bin/board.mjs 生成(可删,会重新生成)
├── workspaces.json    登记过的工作区(界面下拉用)
├── workbench.config.json  本机路径配置(可选,不存密钥)
├── bin/
│   ├── hub.mjs        调度脚本:建任务、调 DSH、调 Codex
│   ├── studio.mjs     本地界面服务(只监听 127.0.0.1)
│   ├── ui.html        界面本体,改样式只改这里
│   ├── board.mjs      看板生成器
│   └── studio.cmd     双击入口
└── jobs/<id>/
    ├── 00-spec.md     Claude 写:目标、约束、验收标准
    ├── 10-impl.md     DSH 写:改了哪些文件、怎么验证
    ├── 20-review.md   Codex 写:PASS/FAIL + 问题清单
    ├── 90-decision.md Claude 写:接受还是打回
    └── status.json    状态机
```

---

## 重要提醒

**这三个 harness 在本机跑的都是 DeepSeek 模型**(`~/.codex/config.toml` 里 `model = "deepseek-flash"`,provider 指向 api.deepseek.com)。所以"三方互审"的实际价值是**换一个上下文、换一套提示词重新看一遍**,不是换一个模型看。高风险的判断别只信它,人要看一眼。

**安全规则看 [SECURITY.md](SECURITY.md)** —— 大白话讲清楚每个 AI 能写哪些文件、哪些会被拦、密钥放哪。一句话版:默认 `hub review` 只读、`hub dsh` 只能写工作目录+交接台;换 `roles` 后权限跟着执行器走(见 SECURITY),`danger-full-access` 永远别用。

## 出问题时

| 现象 | 原因 | 处理 |
|---|---|---|
| `review` 报找不到 codex | 安装目录变了 | 设置环境变量 `CODEX_EXE` 指向 `codex.exe`,或在 `workbench.config.json` 里写 `codexExe` |
| `dsh` 报找不到 DeepSeek Harness.exe | 安装位置变了 | 在 `workbench.config.json` 里写 `dshRoot`,或设 `DSH_ROOT` |
| 换设备后点执行报「工作目录已被删除」 | 任务记录里是旧机器的绝对路径 | 查看历史即可;要重跑就改 `status.json` 的 `project` 或重建任务 |
| `review` 卡很久 | Codex 在跑,正常 | 等;单次通常几十秒到几分钟 |
| `dsh` 报 MISSING_CREDENTIAL | 没有 `DEEPSEEK_API_KEY` | `setx DEEPSEEK_API_KEY "sk-..."` 后新开终端 |
| `dsh` 报找不到 DeepSeek Harness.exe | 安装位置变了 | 设 `DSH_ROOT` 指向 `DSH` 目录 |
| `judge` 报找不到 claude | 全局安装位置变了 | 设 `CLAUDE_EXE` 指向 `claude.exe` |
| `judge` 说没给出 DECISION | 模型没按格式输出 | 任务仍是「待裁决」,用 `decide` 人工接手 |
| `dsh` 写不进目标目录 | 沙箱只允许工作目录 | 加 `--cwd <目标目录>` 或 `--add-dir <目录>` |
| DSH 看不到任务 | 它没读规格 | 把 `prompt <id> dsh` 的输出完整粘进去,别只发一句"看下任务" |
| 状态不对 | 运行中断 / 手动改错 | `node bin/hub.mjs set <id> <state> [--force]` 手动纠 |
