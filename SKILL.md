---
name: collab-workbench
description: 三方协作工作台(hub + studio 可视化界面,Claude/DSH/Codex 交接台)的迁移与配置。当用户要换设备带走工作台、导出/导入任务记录、在新电脑安装、配置 DSH/Codex/API key 路径、或给工作台做环境体检时使用。关键词:带走工作台、换电脑、迁移、导出、导入、安装工作台、collab hub。
---

# 三方协作工作台 · 迁移与配置

这个 skill 自带一份工作台快照(`assets/workbench/`)、一个示例任务
(`assets/jobs/20261201-sample-hello/`)和示例产物(`assets/example/hello.mjs`),
可以在新设备上一条命令还原,也可以把现有工作台(代码 + 可选本机任务)打包成一个 zip 带走。

更完整的说明见同目录 [README.md](README.md)。

工作台本体包括:

- `bin/hub.mjs` — 任务状态机、调用 DSH / Codex / headless Claude
- `bin/studio.mjs` + `bin/ui.html` — 本机可视化界面(只监听 127.0.0.1)
- `AGENTS.md` / `README.md` 等协议与说明
- `jobs/` — 任务记录(不含在代码快照里,按需携带)
- `workbench.config.json` — 本机配置(API key 变量名、DSH/Codex 路径)

所有命令都在本 skill 目录下执行(Claude 用 Bash 工具跑,Windows 是 Git Bash):

```bash
node scripts/setup.mjs <子命令>
```

## 场景一:把工作台带到新设备

1. **确认环境**:`node scripts/setup.mjs doctor`
   - 需要 Node 18+;工作台本身不需要装 npm 依赖。
2. **问用户装到哪**:默认 `C:\AI_Project\collab`,可用 `--root "D:\tools\collab"` 指定。
3. **安装**:
   ```bash
   node scripts/setup.mjs install --root "C:\AI_Project\collab" --with-jobs
   ```
   - `--with-jobs`:如果 zip 里带了任务记录,一并恢复到 `jobs/`
   - 目标已有工作台会拒绝;确认覆盖代码再加 `--force`(不会删 jobs)
   - 可用 `--api-key-env NAME`、`--dsh-root DIR`、`--dsh-exe FILE`、
     `--dsh-cli-js FILE`、`--codex-exe FILE` 同时写好本机配置
4. **API key 让用户自己设置**(不要把密钥写进文件、不要贴进聊天):
   ```bash
   setx DEEPSEEK_API_KEY "sk-..."    # 或 install 时 --api-key-env 指定的变量名
   ```
   设置后要新开终端才生效;Claude 当前进程可以临时 `export DEEPSEEK_API_KEY=...`。
5. **再体检**:`node scripts/setup.mjs doctor --root "..."`,确认 API key / DSH / Codex。
6. **启动**:让用户双击 `<root>\bin\studio.cmd`。

## 场景二:把当前设备的工作台打包带走

1. **先同步快照**(把最新代码进 skill):
   ```bash
   node scripts/setup.mjs sync --from "C:\AI_Project\collab"
   ```
2. **导出**(默认到桌面,文件名 `collab-workbench-YYYY-MM-DD.zip`):
   ```bash
   node scripts/setup.mjs export --with-jobs
   ```
   - 不加 `--with-jobs` 只带程序 + 自带示例任务,不带本机任务记录
   - `--include-archive` 连 `jobs/_archive` 一起带
   - `--out "D:\某处\collab.zip"` 指定输出
3. 新设备上:解压 → 把里面的 `collab-workbench` 文件夹复制到
   `%USERPROFILE%\.claude\skills\` → 重启 Claude Code → 运行本 skill 的 install。

## 配置说明

工作台启动时读取 `<root>/workbench.config.json`,优先级:**环境变量 > 配置文件 > 默认值**。

```json
{
  "apiKeyEnv": "DEEPSEEK_API_KEY",
  "dshRoot": "C:\\Work\\AIWorkStation\\DSH",
  "dshExe": "C:\\Work\\AIWorkStation\\DSH\\DeepSeek Harness.exe",
  "dshCliJs": "C:\\...\\dsh-desktop-host\\lib\\cli.js",
  "codexExe": "C:\\Users\\...\\OpenAI\\Codex\\bin\\...\\codex.exe"
}
```

可选配置(不写就是默认行为):`roles`(角色 → 执行器映射:planner / implementer / reviewer / judge
→ claude / dsh / codex)、`workflows`(具名流程 → design / implement / review / judge 阶段列表)、
`timeoutMs`(单阶段超时)。例如想让 Claude 做审查、Codex 做裁决:

```json
{
  "roles": { "reviewer": "claude", "judge": "codex" },
  "workflows": { "quick": ["implement"] }
}
```

流程用 `node <root>/bin/hub.mjs run <id> --flow <名字>` 执行;每个阶段结束会在
`jobs/<id>/history/<时间>-<阶段>/` 留快照。完整说明见工作台 README.md。

只改现有工作台的配置(不重新安装代码):

```bash
node scripts/setup.mjs configure --root "C:\AI_Project\collab" --dsh-root "D:\DSH"
```

skill 自身的默认配置(工作台目录等):

```bash
node scripts/setup.mjs config show
node scripts/setup.mjs config set workbenchRoot "D:\tools\collab"
```

## 注意

- **换设备的任务记录**:`status.json` 里的 `project` 是旧设备的绝对路径。新设备路径不同时,
  历史任务可以查看、不能直接一键重跑(会提示「工作目录已被删除」);重建任务或手动改路径即可。
- **DSH / Codex 是可选的**:没有它们仍可建任务、看记录、人工裁决;一键执行需要 DSH + API key,
  自动审查需要 Codex。
- **密钥只走环境变量**,`workbench.config.json` 只存「用哪个变量名」,不要存密钥本身。
- 旧版工作台的 `studio.mjs` / `hub.mjs` 已支持读取 `workbench.config.json`;更早的快照可能没有。
- 不要同时跑两个 studio 实例操作同一个 `jobs/` 目录。
