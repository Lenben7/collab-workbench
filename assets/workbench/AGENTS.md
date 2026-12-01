# 三方协作协议(hub)

> 本目录是 Claude Code / DSH / Codex 三个 AI 之间的交接台。
> **任何 AI 进入本目录工作前,先读完本文件。** 最后更新:2026-12-01。

## 角色

| 角色 | 谁 | 负责 | 只写这个文件 |
|---|---|---|---|
| 编排 | Claude Code | 拆任务、写规格、定验收标准、最终裁决 | `00-spec.md`、`90-decision.md`、`status.json` |
| 实现 | DSH(DeepSeek Harness) | 按规格动手做,交付产物 | `10-impl.md` |
| 审查 | Codex | 对照规格挑错,给通过/不通过 | `20-review.md` |

## 铁律

1. **只写自己那一列的文件。** 不改、不删别人的文件。要补充意见,写在自己的文件里。
2. **写完必须更新 `status.json`**:`state`、`owner`、`updated`(ISO 时间)、`attempts`。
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
| `draft` | Claude 正在写规格 | Claude |
| `ready` | 规格已定,等实现 | **DSH** |
| `impl` | DSH 已交付,等审查 | **Codex** |
| `review` | 审查中 | Codex |
| `reviewed` | 审查完毕,等裁决 | **Claude** |
| `revise` | 打回重修 | **DSH** |
| `accepted` | 通过,归档 | 人 |
| `rejected` | 放弃 | 人 |

## 每个角色开工前读什么、收工写什么

### DSH(实现)
开工:`00-spec.md` → 然后干活
收工:写 `10-impl.md`,必须包含
- 改了/新增了**哪些文件的绝对路径**
- 怎么验证(命令、预期输出)
- 没做完的、有疑虑的、偏离规格的地方
然后 `status.json` 改成 `{"state":"impl","owner":"codex"}`

### Codex(审查)
开工:`00-spec.md` + `10-impl.md`,并**实际打开产物文件核对**
收工:写 `20-review.md`,必须包含
- 第一行:`判定:PASS` 或 `判定:FAIL`
- 逐条对照「验收标准」:哪条过、哪条不过
- 问题清单:严重度(阻断/建议)、`文件:行号`、问题、改法
然后 `status.json` 改成 `{"state":"reviewed","owner":"claude"}`

### Claude(编排)
开工:`status.json` 是 `reviewed` 的 job
收工:写 `90-decision.md`(接受 / 打回 + 理由),更新状态。命令:

```bash
node bin/hub.mjs decide <id> accept|revise|reject [--reason "…"]
```

**裁决必须留痕**:`decide` 会写 `90-decision.md`。审查结论是 FAIL 还想接受时,必须给 `--reason`,记录会被标为「覆盖审查结论」。

裁决权可以交给人,也可以交给 Claude:

```bash
node bin/hub.mjs delegate <id>    # 人把裁决权交给 Claude,状态停在 reviewed,status.json 标记 decideBy:"claude"
node bin/hub.mjs judge <id>       # 调 headless Claude 只读裁决,按 DECISION/REASON 自动写 90-decision.md
node bin/hub.mjs list             # Claude 看到标记后接手,用 decide 落结论
```

工作台里选择「交给 Claude 自动裁决」时,会先跑 `delegate` 再跑 `judge`;结论由 hub 落盘,裁决人记为「Claude(自动裁决)」。聊天里的 Claude 仍可用 `decide` 复核或覆盖。

## 常用命令

```bash
node bin/hub.mjs list                     # 看所有任务和状态
node bin/hub.mjs show <id>                # 看某个任务的完整内容
node bin/hub.mjs prompt <id> dsh          # 生成给 DSH 的标准提示词
node bin/hub.mjs review <id>              # 自动调用 Codex 做审查,写 20-review.md
node bin/hub.mjs judge <id>               # 自动调用 Claude 裁决,写 90-decision.md
node bin/hub.mjs set <id> <state> --owner dsh
```

## 已知边界

- DSH 有 `headless` profile,可被 `node bin/hub.mjs dsh <id>` 无界面调用(需要 `DEEPSEEK_API_KEY`)。桌面版和 headless 共用 `~/.dsh` 下的会话与配置,但不要同时跑同一个 job。
- 三个 AI 之间没有实时通信,只有"写文件 → 对方读文件"。延迟取决于谁先去看。
- 本机三个 harness 目前都跑 DeepSeek 模型,互审的独立性有限,高风险的结论仍需人确认。
