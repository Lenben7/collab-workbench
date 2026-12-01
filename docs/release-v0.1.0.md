# v0.1.0 发布说明

> 存这个文件是为了以后建 GitHub Release 时直接整段复制到描述框。
> tag 目前还没打，所以这里先用 `0.1.0` 占位。

## 三方 AI 文件交接工作台

Claude 编排与裁决、DSH 实现、Codex 审查，全部通过 `jobs/<id>/` 下的文件交接，
附带一个只监听本机的可视化工作台。设计 → 实现 → 审查 → 裁决，全程留痕。

![工作台](https://raw.githubusercontent.com/Lenben7/collab-workbench/main/docs/screenshot-board.png)

### 包含

- 文件交接协议与状态机（`00-spec.md` / `10-impl.md` / `20-review.md` / `90-decision.md` / `status.json`）
- `hub.mjs` 命令行（new / list / show / set / decide / delegate / judge / prompt / dsh / review / check）
- `studio` 本地界面：一键执行、实时日志、任务抽屉、裁决、归档（127.0.0.1 + 一次性令牌）
- `setup.mjs` 安装 / 迁移 / 体检（install / export / sync / doctor / configure）
- 示例任务 `20261201-sample-hello`
- 11 个 `hub.mjs` 黑盒测试 + Linux/Windows × Node 18/20/22 CI
- README 中英双语 + 界面截图

![任务抽屉](https://raw.githubusercontent.com/Lenben7/collab-workbench/main/docs/screenshot-drawer.png)

### 安全

- 工作台只监听本机，每个请求校验随机令牌
- `hub review` 用 read-only 沙箱，`hub dsh` 用 workspace-write
- 密钥只从环境变量读取，配置文件不入库

### 已知限制

- Windows 优先；DSH 沙箱内无法启动浏览器
- 三个 harness 可能同模型，互审独立性有限
- 单实例；任务记录是绝对路径，跨设备只适合查看

### 安装

```bash
git clone https://github.com/Lenben7/collab-workbench.git ~/.claude/skills/collab-workbench
node scripts/setup.mjs install --root "C:\AI_Project\collab" --with-jobs
node scripts/setup.mjs doctor
```
