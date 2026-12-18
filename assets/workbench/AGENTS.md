# 三方协作协议(hub)

> 本目录是 Claude Code / DSH / Codex 三个 AI 之间的交接台。
> **任何 AI 进入本目录工作前,先读完本文件。** 最后更新:2026-12-18。

## 角色

| 角色 | 谁 | 负责 | 只写这个文件 |
|---|---|---|---|
| 编排 | Claude Code | 拆任务、写规格、定验收标准、最终裁决 | `00-spec.md`、`90-decision.md` |
| 实现 | DSH(DeepSeek Harness) | 按规格动手做,交付产物 | `10-impl.md` |
| 审查 | Codex | 对照规格挑错,给通过/不通过 | `20-review.md` |

上面的「谁」是**默认映射**,不是硬编码。`workbench.config.json` 里可以改:

```json
{
  "roles": {
    "planner": "claude",
    "implementer": "dsh",
    "reviewer": "codex",
    "judge": "claude"
  }
}
```

角色名固定为 `planner / implementer / reviewer / judge`,执行器可选 `claude / dsh / codex`。
下文按默认映射写,写「Claude / DSH / Codex」时请对应到实际承担该角色的执行器。
注意:给 `implementer` 换执行器要选能写文件的那个(`dsh` / `codex` 有沙箱;`claude` 写模式只有工具白名单,没有路径沙箱)。
`status.json` 由工作台(hub)在每个阶段成功后更新,AI 不要直接改它(手动跑时用 `hub set`)。

## 铁律

1. **只写自己那一列的文件。** 不改、不删别人的文件。要补充意见,写在自己的文件里。
2. **状态以 `status.json` 为准,但由工作台更新**:hub 跑完一个阶段会写 `state`、`owner`、`updated`(ISO 时间)、`attempts`;AI 只写自己的产物文件,不要改 `status.json`(手动执行用 `node bin/hub.mjs set ...`)。
3. **交接必须自包含。** 对方看不到你的聊天记录、看不到你的思考过程。所有必要上下文(目标、约束、文件绝对路径、验证方式)必须落在文件里。
4. **一律用绝对路径**(如 `C:\projects\demo\scripts\x.py`)。
5. **不放任何密钥**。token / appId / 密码读环境变量,不要写进本目录。
6. **不越权拍板。** 规格里没写的事,写进 `10-impl.md` 的「待确认」,或 `20-review.md` 的「需编排确认」,不要自己改需求。
7. **写规格限制写目录时,必须注明交接文件例外。** 否则「只能写 X 目录」会和「必须写 10-impl.md」自相矛盾,审查方会按字面判 FAIL(2026-12-01 已踩过)。

## 状态机

```
draft → ready → impl → review → reviewed → accepted
                    ↑                │
                    └──── revise ────┘
```

| state | 含义 | 接下来该谁 |
|---|---|---|
| `draft` | 正在写规格 | 编排方 |
| `ready` | 规格已定,等实现 | **实现方** |
| `impl` | 已交付,等审查 | **审查方** |
| `review` | 审查中 | 审查方 |
| `reviewed` | 审查完毕,等裁决 | **裁决方** |
| `revise` | 打回重修 | **实现方** |
| `accepted` | 通过,归档 | 人 |
| `rejected` | 放弃 | 人 |

## 每个角色开工前读什么、收工写什么

### 实现方(默认 DSH)
开工:`00-spec.md` → 然后干活
收工:写 `10-impl.md`,必须包含
- 改了/新增了**哪些文件的绝对路径**
- 怎么验证(命令、预期输出)
- 没做完的、有疑虑的、偏离规格的地方
工作台会自动把状态推进到 `impl`(owner = 审查方);**不要自己改 `status.json`**。

### 审查方(默认 Codex)
开工:`00-spec.md` + `10-impl.md`,并**实际打开产物文件核对**
收工:输出审查报告(hub 会落盘到 `20-review.md`),必须包含
- 第一行:`判定:PASS` 或 `判定:FAIL`
- 逐条对照「验收标准」:哪条过、哪条不过
- 问题清单:严重度(阻断/建议)、`文件:行号`、问题、改法
工作台会自动把状态推进到 `reviewed`(owner = 裁决方);**不要自己改 `status.json`**。

### 编排 / 裁决方(默认 Claude)
开工:`status.json` 是 `reviewed` 的 job
收工:写 `90-decision.md`(接受 / 打回 + 理由),更新状态。命令:

```bash
node bin/hub.mjs decide <id> accept|revise|reject [--reason "…"]
```

**裁决必须留痕**:`decide` 会写 `90-decision.md`。审查结论是 FAIL 还想接受时,必须给 `--reason`,记录会被标为「覆盖审查结论」。

裁决权可以交给人,也可以交给裁决方(`roles.judge`):

```bash
node bin/hub.mjs delegate <id>    # 人把裁决权交给裁决方,状态停在 reviewed,status.json 标记 decideBy:<judge>
node bin/hub.mjs judge <id>       # 调裁决方只读裁决,按 DECISION/REASON 自动写 90-decision.md
node bin/hub.mjs list             # 看到「待 XX 裁决」标记后接手,用 decide 落结论
```

工作台里选择自动裁决时,会先跑 `delegate` 再跑 `judge`;结论由 hub 落盘,裁决人记为「<执行器>(自动裁决)」。聊天里的编排方仍可用 `decide` 复核或覆盖。

### 流程与历史(v0.2)

阶段固定四个: `design`(写/补全 `00-spec.md`) → `implement`(写 `10-impl.md`) →
`review`(写 `20-review.md`) → `judge`(写 `90-decision.md`)。流程是这些阶段的任意组合:

- 内置: `design`(design)、`auto` = implement→review,`full` = implement→review→judge,`implement`,`review`,`judge`
- 可在 `workbench.config.json` 的 `workflows` 里自定义,如 `"quick": ["implement"]`
- 命令行: `node bin/hub.mjs run <id> --flow <名字>`;也可以 `--flow implement,review` 临时指定
- 每个阶段会校验前置状态和产物;跑完会把当时的全部文档 + status 快照到
  `jobs/<id>/history/<时间>-<阶段>/`,`node bin/hub.mjs history <id>` 可列出来
- 同一个任务有 `.lock` 文件锁,不能并发跑;不同任务可以同时跑
- 手动 `hub set` 默认校验状态流转,确实要跳步加 `--force`

## 常用命令

```bash
node bin/hub.mjs list                     # 看所有任务和状态
node bin/hub.mjs show <id>                # 看某个任务的完整内容
node bin/hub.mjs run <id> --flow auto     # 按流程跑:implement → review
node bin/hub.mjs run <id> --flow full     # implement → review → judge
node bin/hub.mjs history <id>             # 看历史快照
node bin/hub.mjs prompt <id> implementer  # 生成给实现方的标准提示词(也认 dsh/codex/claude)
node bin/hub.mjs review <id>              # 跑审查阶段(执行器由 roles.reviewer 决定)
node bin/hub.mjs judge <id>               # 跑裁决阶段(执行器由 roles.judge 决定)
node bin/hub.mjs set <id> <state> --owner dsh [--force]
```

## 已知边界

- DSH 有 `headless` profile,可被 `node bin/hub.mjs dsh <id>` 无界面调用(需要 `DEEPSEEK_API_KEY`)。桌面版和 headless 共用 `~/.dsh` 下的会话与配置,但不要同时跑同一个 job。
- 三个 AI 之间没有实时通信,只有"写文件 → 对方读文件"。延迟取决于谁先去看。
- 默认三者都跑 DeepSeek 模型时,互审的独立性有限,高风险的结论仍需人确认(用 `roles` 换执行器/模型可改善)。
