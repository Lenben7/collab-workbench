#!/usr/bin/env node
/**
 * hub.mjs — 三方协作交接台的调度脚本
 * 用法见 README.md,协议见 AGENTS.md
 *
 * v0.2「可配置」:
 *  - 角色（planner / implementer / reviewer / judge）→ 执行器（claude / dsh / codex）由 workbench.config.json 配置
 *  - 流程（workflows）由配置定义：hub run <id> --flow <name>
 *  - 每个任务一把文件锁；同一个任务不能并发跑，不同任务可以同时跑
 *  - 每个阶段结束都会在 jobs/<id>/history/ 留一份快照
 *  - 判定解析只认行首的「判定: PASS/FAIL」
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JOBS_DIR = path.join(ROOT, 'jobs');
const STATES = ['draft', 'ready', 'impl', 'review', 'reviewed', 'revise', 'accepted', 'rejected'];
const STAGES = ['design', 'implement', 'review', 'judge'];
const AGENTS = ['claude', 'dsh', 'codex'];
const ROLE_BY_STAGE = { design: 'planner', implement: 'implementer', review: 'reviewer', judge: 'judge' };
const STAGE_BY_ROLE = { planner: 'design', implementer: 'implement', reviewer: 'review', judge: 'judge' };
const ROLE_ALIAS = {
  dsh: 'implementer', codex: 'reviewer', claude: 'judge',
  planner: 'planner', implementer: 'implementer', reviewer: 'reviewer', judge: 'judge',
};
const DEFAULT_ROLES = { planner: 'claude', implementer: 'dsh', reviewer: 'codex', judge: 'claude' };
const DEFAULT_WORKFLOWS = {
  design: ['design'],
  auto: ['implement', 'review'],
  full: ['implement', 'review', 'judge'],
  implement: ['implement'],
  review: ['review'],
  judge: ['judge'],
};
const AGENT_LABEL = { claude: 'Claude', codex: 'Codex', dsh: 'DSH' };
/** 允许的状态流转(经 cmdSet);其他跳转需要 --force */
const TRANSITIONS = {
  draft: ['ready', 'impl', 'rejected'],
  ready: ['draft', 'ready', 'impl', 'revise', 'rejected'],
  impl: ['draft', 'ready', 'impl', 'review', 'reviewed', 'revise', 'rejected'],
  review: ['impl', 'reviewed', 'revise', 'rejected'],
  reviewed: ['impl', 'reviewed', 'accepted', 'revise', 'rejected'],
  revise: ['ready', 'revise', 'impl', 'reviewed', 'rejected'],
  accepted: ['revise', 'rejected'],
  rejected: ['draft', 'ready'],
};
const PLACEHOLDER = '(一句话:做完之后,什么会变好)';
const STAGE_TIMEOUT_MS = { design: 10 * 60 * 1000, implement: 15 * 60 * 1000, review: 15 * 60 * 1000, judge: 5 * 60 * 1000 };

/**
 * 本机可选配置(workbench.config.json)。
 * 环境变量优先,其次这个文件,最后是代码里的默认路径。
 */
const CONFIG_FILE = path.join(ROOT, 'workbench.config.json');
const CONFIG_FILE_EXISTS = fs.existsSync(CONFIG_FILE);
function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { return {}; }
}
const CONFIG = readConfig();
const API_KEY_ENV = /^[A-Z_][A-Z0-9_]*$/.test(String(CONFIG.apiKeyEnv || ''))
  ? String(CONFIG.apiKeyEnv) : 'DEEPSEEK_API_KEY';
const apiKey = () => process.env[API_KEY_ENV] || '';

function fail(msg) { throw new Error(msg); }
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - [...s].reduce((a, c) => a + (c.charCodeAt(0) > 0x2e80 ? 2 : 1), 0)));

function getRoles() {
  const out = { ...DEFAULT_ROLES };
  const custom = CONFIG.roles;
  if (custom !== undefined) {
    if (!custom || typeof custom !== 'object' || Array.isArray(custom)) fail('配置错误: roles 必须是对象');
    for (const [role, agent] of Object.entries(custom)) {
      if (!(role in DEFAULT_ROLES)) fail(`配置错误: roles 里有未知角色 "${role}"(可用: ${Object.keys(DEFAULT_ROLES).join(' / ')})`);
      if (!AGENTS.includes(agent)) fail(`配置错误: 角色 ${role} 指向了未知执行器 "${agent}"(可用: ${AGENTS.join(' / ')})`);
      out[role] = agent;
    }
  }
  return out;
}

function getWorkflows() {
  const out = {};
  for (const [k, v] of Object.entries(DEFAULT_WORKFLOWS)) out[k] = v.slice();
  const custom = CONFIG.workflows;
  if (custom !== undefined) {
    if (!custom || typeof custom !== 'object' || Array.isArray(custom)) fail('配置错误: workflows 必须是对象');
    for (const [name, stages] of Object.entries(custom)) {
      if (!name || /[:,]/.test(name)) fail(`配置错误: 流程名 "${name}" 不合法(不能含逗号/冒号)`);
      if (!Array.isArray(stages) || !stages.length) fail(`配置错误: 流程 ${name} 必须是非空数组`);
      for (const s of stages) {
        if (!STAGES.includes(s)) fail(`配置错误: 流程 ${name} 里有未知阶段 "${s}"(可用: ${STAGES.join(' / ')})`);
      }
      out[name] = stages.slice();
    }
  }
  return out;
}

// 启动时校验一次配置,配置错就明确报错,而不是跑到一半才炸
const ROLES = getRoles();
const FLOWS = getWorkflows();

/** 找 codex.exe:优先环境变量,其次配置,再次扫描安装目录,最后退回 PATH */
function findCodex() {
  if (process.env.CODEX_EXE && fs.existsSync(process.env.CODEX_EXE)) return process.env.CODEX_EXE;
  if (CONFIG.codexExe && fs.existsSync(CONFIG.codexExe)) return CONFIG.codexExe;
  const base = path.join(process.env.LOCALAPPDATA || '', 'OpenAI', 'Codex', 'bin');
  try {
    const found = fs.readdirSync(base)
      .map((d) => path.join(base, d, 'codex.exe'))
      .filter((f) => fs.existsSync(f))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    if (found.length) return found[0];
  } catch { /* 忽略 */ }
  return 'codex';
}

/** 找 DSH:优先环境变量,其次配置,再次默认安装位置 */
function findDsh() {
  const root = process.env.DSH_ROOT || CONFIG.dshRoot || 'C:\\DSH';
  const exe = process.env.DSH_EXE || CONFIG.dshExe || path.join(root, 'DeepSeek Harness.exe');
  const cliJs = process.env.DSH_CLI_JS || CONFIG.dshCliJs
    || path.join(root, 'resources', 'app.asar', 'dsh', 'node_modules',
      '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
  return { exe, cliJs, ok: fs.existsSync(exe) };
}

/** 找 claude:优先环境变量,其次 npm 全局安装位置,最后退回 PATH */
function findClaude() {
  if (process.env.CLAUDE_EXE && fs.existsSync(process.env.CLAUDE_EXE)) return process.env.CLAUDE_EXE;
  if (CONFIG.claudeExe && fs.existsSync(CONFIG.claudeExe)) return CONFIG.claudeExe;
  const p = path.join(process.env.APPDATA || '', 'npm', 'node_modules',
    '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  if (fs.existsSync(p)) return p;
  return 'claude';
}

function agentExe(agent) {
  if (agent === 'dsh') { const d = findDsh(); return d.ok ? d.exe : null; }
  if (agent === 'codex') return findCodex();
  if (agent === 'claude') return findClaude();
  return null;
}

// ---------------------------------------------------------------- job 基础

function allJobIds() {
  if (!fs.existsSync(JOBS_DIR)) return [];
  return fs.readdirSync(JOBS_DIR)
    .filter((d) => fs.existsSync(path.join(JOBS_DIR, d, 'status.json')))
    .sort();
}

function resolveJob(arg) {
  if (!arg) fail('缺少 job id。用 `node bin/hub.mjs list` 查看。');
  const ids = allJobIds();
  if (ids.includes(arg)) return arg;
  const hits = ids.filter((id) => id.includes(arg));
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) fail(`"${arg}" 匹配到多个任务:\n  ${hits.join('\n  ')}`);
  fail(`找不到任务:${arg}`);
}

function jobPath(id, ...rest) { return path.join(JOBS_DIR, id, ...rest); }
function readStatus(id) { return JSON.parse(fs.readFileSync(jobPath(id, 'status.json'), 'utf8')); }
function writeStatus(id, patch) {
  const p = jobPath(id, 'status.json');
  const s = { ...JSON.parse(fs.readFileSync(p, 'utf8')), ...patch, updated: new Date().toISOString() };
  fs.writeFileSync(p, JSON.stringify(s, null, 2) + '\n');
  return s;
}

function validReport(file) {
  try { return fs.existsSync(file) && fs.statSync(file).isFile() && fs.statSync(file).size > 20; } catch { return false; }
}
function statSafe(file) { try { return fs.statSync(file); } catch { return null; } }

/** 判定只认「行首的 判定: PASS/FAIL」;正文里出现 PASS/FAIL 不算 */
function parseVerdict(text) {
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^\s*(?:#{1,6}\s*)?(?:\*\*)?\s*判定\s*[:：]\s*(?:\*\*)?\s*(PASS|FAIL)\b/i);
    if (m) return m[1].toUpperCase();
  }
  return null;
}

/** 改状态:校验流转;--force 可跳过校验 */
function setState(id, state, owner, opts = {}) {
  const cur = readStatus(id);
  if (!STATES.includes(state)) fail(`状态必须是: ${STATES.join(' / ')}`);
  if (!opts.force) {
    const allowed = TRANSITIONS[cur.state] || [];
    if (!allowed.includes(state)) {
      fail(`不允许的状态流转: ${cur.state} → ${state}(允许: ${allowed.join(' / ') || '无'};确实要跳就用 --force)`);
    }
  }
  return writeStatus(id, owner === undefined ? { state } : { state, owner });
}

// ---------------------------------------------------------------- 文件锁

/** 同一个 job 同时只能被一个进程跑;不同 job 互不影响 */
function acquireLock(id, stage) {
  const f = jobPath(id, '.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(f, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, stage, started: new Date().toISOString() }));
      fs.closeSync(fd);
      return () => { try { fs.unlinkSync(f); } catch { /* 已删 */ } };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let lock = {};
      try { lock = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* 空锁文件 */ }
      let stale = false;
      if (lock.pid) {
        try { process.kill(lock.pid, 0); } catch (err) { if (err.code === 'ESRCH') stale = true; }
      }
      const age = lock.started ? Date.now() - Date.parse(lock.started) : Infinity;
      if (!stale && Number.isFinite(age) && age > 6 * 3600 * 1000) stale = true;
      if (stale) { try { fs.unlinkSync(f); } catch { /* 竞争 */ } continue; }
      fail(`任务 ${id} 正在被另一个进程执行(pid ${lock.pid || '?'}, 阶段 ${lock.stage || '?'})。等它结束;确认残留可删 ${f}`);
    }
  }
  fail(`拿不到任务锁: ${f}`);
}

// ---------------------------------------------------------------- 快照

/** 每个阶段结束后把当时的全部文档 + status.json 存到 history/<时间>-<阶段>/ */
function snapshotHistory(id, stage) {
  const dir = jobPath(id);
  const hroot = path.join(dir, 'history');
  fs.mkdirSync(hroot, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let name = `${stamp}-${stage}`;
  let full = path.join(hroot, name);
  let n = 2;
  while (fs.existsSync(full)) full = path.join(hroot, `${name}-${n++}`);
  fs.mkdirSync(full, { recursive: true });
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.md') && f !== 'status.json') continue;
    const p = path.join(dir, f);
    if (fs.statSync(p).isFile()) fs.copyFileSync(p, path.join(full, f));
  }
  return full;
}

// ---------------------------------------------------------------- 提示词

function specTemplate(id, title, project) {
  return `# ${title}

- job: ${id}
- 状态: draft
- 编排: ${AGENT_LABEL[ROLES.planner]} / 设计
- 创建: ${new Date().toISOString().slice(0, 10)}${project ? `\n- 工作目录: ${project}` : ''}

## 目标
${PLACEHOLDER}

## 背景与约束
-

## 交付物(写到绝对路径)
-

## 验收标准
1.
2.

## 明确不做的事
-

## 待确认
-
`;
}

function promptForStage(id, stage, agent, status) {
  const st = status || readStatus(id);
  const dir = jobPath(id);
  const spec = path.join(dir, '00-spec.md');
  const impl = path.join(dir, '10-impl.md');
  const review = path.join(dir, '20-review.md');
  const protocol = path.join(ROOT, 'AGENTS.md');
  const proj = st.project;
  const extra = [];
  if (proj) extra.push(`工作目录:${proj}`);
  for (const d of st.addDirs || []) extra.push(`额外目录:${d}`);
  const projLine = extra.length ? '\n' + extra.join('\n') : '';

  if (stage === 'design') {
    return `你是本任务的编排方（设计者）。工作协议在 ${protocol},请先读完。

任务:${id}${st.title ? `(${st.title})` : ''}${projLine}
1. 读现有的规格草稿 ${spec}
2. 把它补全成一份可实现、可验收的规格:目标、背景与约束、交付物(写到绝对路径)、验收标准、明确不做的事、待确认
3. 覆盖写入 ${spec};保留标题、job、工作目录等元信息
4. 不要动手实现,也不要改 status.json——工作台会在你结束后更新状态

只写 ${spec}。不放密钥。`;
  }

  if (stage === 'implement') {
    let hint = '验证优先用静态手段。';
    if (agent === 'dsh') {
      hint = `headless 是 workspace-write 沙箱:不要尝试启动 Chrome / Firefox / Edge 做截图或渲染验证,
沙箱禁止命名管道,浏览器会卡死或报错;npm 默认缓存目录不可写,不要花时间安装浏览器类依赖。
验证优先用真实可用的命令或静态手段(node --check、正则/文本检查、纯 Node 假 DOM 测试)。
没做成的验证写进 10-impl.md 的「未验证」,不要为了追求完整验证拖垮交付。`;
    }
    return `你是本任务的实现方。工作协议在 ${protocol},请先读完。

任务:${id}${projLine}
1. 读规格 ${spec}
2. 严格按规格动手实现,验收标准必须真的满足
3. 关键交付物一落盘,立刻写 ${impl}(改了哪些文件的绝对路径、怎么验证、没做完或有疑虑的地方)
4. ${hint}

铁律:只写 ${impl} 和规格允许的产物/工作目录;不改 00-spec.md,不删改别人的文件,不放密钥。
规格没写清的地方写进「待确认」,不要自己改需求。不要改 status.json——工作台会在你结束后更新状态。`;
  }

  if (stage === 'review') {
    return `你是本任务的审查方。工作协议在 ${protocol},请先读完。

任务:${id}
1. 读规格 ${spec}
2. 读交付说明 ${impl},并实际打开其中列出的产物文件核对,不要只看描述
3. 只输出下面这份审查报告(不要修改任何文件,不要修复问题,不要输出客套话):

判定:PASS 或 判定:FAIL

## 逐条验收
- [过/不过] 标准1:说明
- [过/不过] 标准2:说明

## 问题清单
- [阻断/建议] 文件:行号 — 问题 — 改法

## 需编排确认
- (没有就写"无")

第一行必须是「判定:PASS」或「判定:FAIL」。`;
  }

  if (stage === 'judge') {
    return `你是本任务的裁决方(编排角色)。工作协议在 ${protocol},请先读完。

任务:${id}
1. 读规格 ${spec}
2. 读交付说明 ${impl},并实际打开其中列出的关键产物核对,不要只看描述
3. 读审查报告 ${review}
4. 对照规格的「验收标准」逐条判断是否真的满足,然后给出裁决

只输出下面三部分,不要输出客套话或额外解释:
DECISION: accept 或 revise 或 reject(accept=接受, revise=打回重修, reject=放弃)
REASON: 一句话结论(如果审查结论是 FAIL 而你仍要 accept,这里必须说明理由)
DETAIL:
(可多行,写你的依据;不需要就留空)`;
  }

  fail(`未知阶段:${stage}`);
}

// ---------------------------------------------------------------- 调执行器

function existingDirs(dirs) {
  const out = [];
  for (const d of dirs) {
    if (!d) continue;
    const r = path.resolve(String(d));
    try { if (fs.statSync(r).isDirectory() && !out.includes(r)) out.push(r); } catch { /* 不存在 */ }
  }
  return out;
}

/** 组装某执行器在 write/read 模式下的命令 */
function buildAgentCommand(agent, { mode, cwd, prompt, extraDirs, outFile }) {
  if (agent === 'dsh') {
    const d = findDsh();
    if (!d.ok) fail(`找不到 DSH:\n  可执行文件 ${d.exe}\n  CLI ${d.cliJs}\n用环境变量 DSH_ROOT / DSH_EXE / DSH_CLI_JS 指定`);
    if (!apiKey()) fail(`缺少 ${API_KEY_ENV}。headless 模式需要 API key,先设置一次(新开终端生效):\n  setx ${API_KEY_ENV} "sk-..."\n或在当前终端临时:export ${API_KEY_ENV}=sk-...`);
    const args = [
      '--expose-internals', d.cliJs,
      '--profile', 'headless',
      '--permission-mode', mode === 'write' ? 'workspace-write' : 'read-only',
      '--approval-policy', 'never',
      '--add-dir', ROOT,
    ];
    for (const e of extraDirs) if (path.resolve(e) !== ROOT) args.push('--add-dir', e);
    args.push(prompt);
    return {
      exe: d.exe, args, cwd,
      env: { ...process.env, DEEPSEEK_API_KEY: apiKey(), ELECTRON_RUN_AS_NODE: '1' },
      mode: 'pipe',
    };
  }
  if (agent === 'codex') {
    const args = ['exec', '--skip-git-repo-check', '-C', cwd, '-s', mode === 'write' ? 'workspace-write' : 'read-only'];
    if (mode === 'write') {
      for (const e of extraDirs) if (path.resolve(e) !== path.resolve(cwd)) args.push('--add-dir', e);
    }
    if (outFile) args.push('-o', outFile);
    args.push(prompt);
    return { exe: findCodex(), args, cwd, env: { ...process.env }, mode: outFile ? 'inherit' : 'inherit' };
  }
  if (agent === 'claude') {
    const args = ['-p', '--output-format', 'text'];
    if (mode === 'write') {
      args.push('--permission-mode', 'acceptEdits', '--allowedTools', 'Read,Grep,Glob,Edit,Write');
    } else {
      args.push('--allowedTools', 'Read,Grep,Glob');
    }
    const dirs = existingDirs(extraDirs);
    if (dirs.length) args.push('--add-dir', ...dirs);
    args.push('--', prompt);
    return { exe: findClaude(), args, cwd, env: { ...process.env }, mode: 'pipe' };
  }
  fail(`未知执行器:${agent}`);
}

/**
 * 跑一个阶段对应的 agent。
 * 返回 { ok, status, stdout, stderr, text }；read 阶段会把报告文本落盘到 20-review.md。
 */
function executeAgent(stage, id, st, opts = {}) {
  const role = ROLE_BY_STAGE[stage];
  const agent = ROLES[role];
  const mode = (stage === 'design' || stage === 'implement') ? 'write' : 'read';
  const dir = jobPath(id);
  const reviewPath = path.join(dir, '20-review.md');
  const implPath = path.join(dir, '10-impl.md');
  const specPath = path.join(dir, '00-spec.md');

  // 工作目录:写阶段在项目目录里；读阶段在交接台
  let cwd = ROOT;
  if (mode === 'write') {
    if (opts.cwd) cwd = path.resolve(opts.cwd);
    else if (st.project) cwd = st.project;
  }
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) fail(`工作目录不存在: ${cwd}`);

  const extraDirs = existingDirs([ROOT, st.project, ...(st.addDirs || []), ...(opts.addDirs || [])]);
  const prompt = promptForStage(id, stage, agent, st);

  let outFile = null;
  let tempOut = null;
  if (agent === 'codex' && mode === 'read') {
    if (stage === 'review') outFile = reviewPath;
    else {
      tempOut = path.join(os.tmpdir(), `cw-judge-${process.pid}-${Date.now()}.txt`);
      outFile = tempOut;
    }
  }

  const cmd = buildAgentCommand(agent, { mode, cwd, prompt, extraDirs, outFile });
  const timeout = Number(CONFIG.timeoutMs) > 0 ? Number(CONFIG.timeoutMs) : STAGE_TIMEOUT_MS[stage];
  console.log(`${AGENT_LABEL[agent]} 执行 ${id} / ${stage} (${ROLE_BY_STAGE[stage]}, ${mode}) ...`);
  console.log(`  工作目录: ${cwd}\n  沙箱: ${mode === 'write' ? '可写(仅项目目录+交接台)' : '只读/报告'}`);
  const t0 = Date.now();
  const before = { spec: statSafe(specPath), impl: statSafe(implPath), review: statSafe(reviewPath) };

  const r = spawnSync(cmd.exe, cmd.args, {
    cwd: cmd.cwd,
    env: cmd.env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout,
    windowsHide: true,
    stdio: cmd.mode === 'inherit' ? 'inherit' : ['ignore', 'pipe', 'pipe'],
  });
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  let stdout = '', stderr = '';
  if (cmd.mode === 'pipe') {
    stdout = r.stdout || '';
    stderr = r.stderr || '';
    if (stdout) process.stdout.write(stdout);
    if (stderr) process.stderr.write(stderr);
  }
  if (r.error) return { ok: false, status: r.status, stdout, stderr, error: r.error, text: '', secs };

  let text = '';
  if (mode === 'read') {
    if (agent === 'codex') {
      const p = outFile;
      if (p && fs.existsSync(p)) text = fs.readFileSync(p, 'utf8');
      if (tempOut) { try { fs.unlinkSync(p); } catch { /* 忽略 */ } }
    } else {
      text = stdout.trim();
    }
    if (stage === 'review' && text.trim()) {
      // 审查方输出落盘；如果 codex 的 -o 已经写了文件，这里覆盖为同一份内容
      const prev = fs.existsSync(reviewPath) ? fs.readFileSync(reviewPath, 'utf8') : null;
      if (prev !== text) fs.writeFileSync(reviewPath, text);
    }
  }

  const ok = r.status === 0;
  console.log(`  ${AGENT_LABEL[agent]} ${ok ? '完成' : '失败'} (${secs}s)${r.status !== 0 ? ` 退出码 ${r.status}` : ''}`);
  return { ok, status: r.status, stdout, stderr, error: r.error || null, text, secs, before };
}

// ---------------------------------------------------------------- 决策/裁决

function applyDecision(id, action, reason, by, detail = '') {
  if (!['accept', 'revise', 'reject'].includes(action)) fail('动作必须是 accept / revise / reject');
  const dir = jobPath(id);
  let verdict = 'UNKNOWN';
  const reviewPath = path.join(dir, '20-review.md');
  if (fs.existsSync(reviewPath)) verdict = parseVerdict(fs.readFileSync(reviewPath, 'utf8')) || 'UNKNOWN';

  if (action === 'accept' && verdict === 'FAIL' && !reason) {
    fail('[NEED_REASON] 审查结论是 FAIL,接受必须写明理由(--reason "…")');
  }

  const state = action === 'accept' ? 'accepted' : action === 'revise' ? 'revise' : 'rejected';
  const owner = action === 'revise' ? ROLES.implementer : ROLES.planner;
  const verdictLabel = action === 'accept' ? '接受' : action === 'revise' ? '打回重修' : '放弃';

  const body = [
    '# 裁决', '',
    `- 决定:${verdictLabel}`,
    `- 时间:${new Date().toISOString()}`,
    `- 依据:${AGENT_LABEL[ROLES.reviewer]} 判定 ${verdict}`,
    `- 裁决人:${by}${verdict === 'FAIL' && action === 'accept' ? ',覆盖审查结论' : ''}`,
    '', '## 理由', reason || '(未填写)', '',
  ];
  if (detail) body.push('## 详细依据', '', detail, '');
  body.push('');

  fs.writeFileSync(path.join(dir, '90-decision.md'), body.join('\n'));
  const s = writeStatus(id, { state, owner, decideBy: null });
  return { state: s.state, verdict };
}

// ---------------------------------------------------------------- 阶段执行

function stagePreconditions(id, stage, st, opts) {
  const dir = jobPath(id);
  const spec = path.join(dir, '00-spec.md');
  const impl = path.join(dir, '10-impl.md');
  const review = path.join(dir, '20-review.md');
  if (stage === 'design') {
    if (!['draft', 'ready', 'revise'].includes(st.state) && !opts.force) fail(`当前状态 ${st.state} 不能设计规格(用 --force 覆盖)`);
    if (!fs.existsSync(spec)) fail(`缺少 ${spec}`);
  }
  if (stage === 'implement') {
    if (!['draft', 'ready', 'revise', 'impl'].includes(st.state) && !opts.force) fail(`当前状态 ${st.state} 不能实现(用 --force 覆盖)`);
    if (!fs.existsSync(spec)) fail(`缺少 ${spec}`);
    if (fs.readFileSync(spec, 'utf8').includes(PLACEHOLDER)) fail('规格还没填:00-spec.md 还是空模板,先写好目标或跑 design 阶段');
  }
  if (stage === 'review') {
    if (!['impl', 'review', 'revise', 'reviewed'].includes(st.state) && !opts.force) fail(`当前状态 ${st.state} 不能审查(先实现,或用 --force)`);
    if (!validReport(impl)) fail(`还没有有效的交付物 ${impl},先让实现方写 10-impl.md`);
    if (!fs.existsSync(spec)) fail(`缺少 ${spec}`);
  }
  if (stage === 'judge') {
    if (st.state !== 'reviewed' && !opts.force) fail(`只有 reviewed 状态才能裁决,当前是 ${st.state}(要重新审查用 node bin/hub.mjs review ${id})`);
    for (const f of [spec, impl, review]) { if (!validReport(f)) fail(`缺少有效的 ${path.basename(f)},不能自动裁决`); }
  }
}

/** 执行单个阶段(调用方已持有锁) */
function runOneStage(id, stage, opts = {}) {
  const dir = jobPath(id);
  let st = readStatus(id);
  const specPath = path.join(dir, '00-spec.md');
  const implPath = path.join(dir, '10-impl.md');
  const reviewPath = path.join(dir, '20-review.md');

  stagePreconditions(id, stage, st, opts);

  if (stage === 'design') {
    const beforeSpec = statSafe(specPath);
    const res = executeAgent('design', id, st, opts);
    if (res.error) fail(`启动设计方(${ROLES.planner})失败:${res.error.message}`);
    if (!res.ok) fail(`设计方(${ROLES.planner}) 退出码 ${res.status},设计未完成`);
    const afterSpec = statSafe(specPath);
    const text = fs.existsSync(specPath) ? fs.readFileSync(specPath, 'utf8') : '';
    if (!afterSpec || afterSpec.size <= 20 || text.includes(PLACEHOLDER)) fail('设计方没有写出有效规格(00-spec.md 仍是空模板或过短)');
    if (beforeSpec && afterSpec.mtimeMs === beforeSpec.mtimeMs) fail('设计方没有更新 00-spec.md');
    writeStatus(id, { state: 'ready', owner: ROLES.implementer });
    const snap = snapshotHistory(id, 'design');
    console.log(`设计完成:${id} → ready(owner: ${ROLES.implementer})  快照: ${path.relative(ROOT, snap)}`);
    return;
  }

  if (stage === 'implement') {
    if (st.state === 'draft') {
      const specText = fs.readFileSync(specPath, 'utf8');
      if (specText.includes(PLACEHOLDER)) fail('规格还没填:00-spec.md 还是空模板,先写好目标或跑 design 阶段');
      writeStatus(id, { state: 'ready', owner: ROLES.implementer });
      st = readStatus(id);
    }
    if (st.state === 'impl' && validReport(implPath) && !opts.force) {
      console.log(`已有交付物,跳过实现(${id})`);
      return;
    }
    const beforeImpl = statSafe(implPath);
    const res = executeAgent('implement', id, st, opts);
    if (res.error) fail(`启动实现方(${ROLES.implementer})失败:${res.error.message}`);
    const afterImpl = statSafe(implPath);
    const changed = !beforeImpl || !afterImpl || beforeImpl.mtimeMs !== afterImpl.mtimeMs;
    if (!validReport(implPath) || !changed) {
      // agent 只回答了、没写文件:把回答落盘,别丢掉(仅当有足够内容)
      if (res.stdout && res.stdout.trim().length > 20 && (!beforeImpl || beforeImpl.size <= 20)) {
        fs.writeFileSync(implPath, `# 实现说明(${AGENT_LABEL[ROLES.implementer]} 原始输出,未按模板写)\n\n> ${new Date().toISOString()} 自动记录,请人工核对。\n\n\`\`\`\n${res.stdout.trim()}\n\`\`\`\n`);
      } else if (!validReport(implPath)) {
        fail(`${AGENT_LABEL[ROLES.implementer]} 没有交付有效的 10-impl.md(文件需大于 20 字节),看上面的日志`);
      } else if (!changed) {
        fail(`${AGENT_LABEL[ROLES.implementer]} 没有更新 10-impl.md`);
      }
    }
    if (!res.ok) console.error(`\n${AGENT_LABEL[ROLES.implementer]} 退出码 ${res.status},但 10-impl.md 有效,继续下一步(请核对日志)`);
    writeStatus(id, { state: 'impl', owner: ROLES.reviewer });
    const snap = snapshotHistory(id, 'implement');
    console.log(`实现完成:${id} → impl(owner: ${ROLES.reviewer})  快照: ${path.relative(ROOT, snap)}`);
    console.log(`下一步: node bin/hub.mjs review ${id}`);
    return;
  }

  if (stage === 'review') {
    const beforeReview = statSafe(reviewPath);
    const res = executeAgent('review', id, st, opts);
    if (res.error) fail(`启动审查方(${ROLES.reviewer})失败:${res.error.message}`);
    if (!res.ok) fail(`审查方(${ROLES.reviewer}) 退出码 ${res.status},审查未完成`);
    const afterReview = statSafe(reviewPath);
    if (!validReport(reviewPath)) fail(`${AGENT_LABEL[ROLES.reviewer]} 没有交付有效的 20-review.md(文件需大于 20 字节),看上面的日志`);
    if (beforeReview && afterReview && beforeReview.mtimeMs === afterReview.mtimeMs && !res.text.trim()) fail('审查方没有更新 20-review.md');
    const report = fs.readFileSync(reviewPath, 'utf8');
    const verdict = parseVerdict(report) || 'UNKNOWN';
    writeStatus(id, { state: 'reviewed', owner: ROLES.judge, attempts: (st.attempts || 0) + 1 });
    const snap = snapshotHistory(id, 'review');
    console.log(`\n审查完成:${verdict} → ${reviewPath}`);
    console.log(`快照: ${path.relative(ROOT, snap)}`);
    console.log(`下一步: 让 ${AGENT_LABEL[ROLES.judge]} 裁决: node bin/hub.mjs judge ${id}`);
    return;
  }

  if (stage === 'judge') {
    const res = executeAgent('judge', id, st, opts);
    if (res.error) fail(`启动裁决方(${ROLES.judge})失败:${res.error.message}`);
    if (!res.ok) fail(`裁决方(${ROLES.judge}) 退出码 ${res.status},裁决未完成`);
    const out = res.text || '';
    const dm = out.match(/DECISION\s*[:：]\s*(accept|revise|reject)/i);
    if (!dm) fail('裁决方没有按格式给出 DECISION,任务状态未改动;可在聊天里人工裁决');
    const action = dm[1].toLowerCase();
    const rm = out.match(/REASON\s*[:：]\s*(.+)/);
    let reason = rm ? rm[1].trim() : '';
    const di = out.search(/\nDETAIL\s*[:：]/);
    const detail = di >= 0 ? out.slice(di + 1).replace(/^DETAIL\s*[:：]\s*/, '').trim() : '';
    if (!reason && detail) reason = detail.split('\n')[0].trim();
    const label = `${AGENT_LABEL[ROLES.judge]}(自动裁决)`;
    const res2 = applyDecision(id, action, reason, label, detail);
    const snap = snapshotHistory(id, 'judge');
    console.log(`\n裁决完成:${id} → ${res2.state}(判定 ${res2.verdict})  快照: ${path.relative(ROOT, snap)}`);
    return;
  }

  fail(`未知阶段:${stage}`);
}

/**
 * 跑一条流程:先拿任务锁,逐阶段执行,出错就停。
 * opts: {flow, force, cwd, addDirs}
 */
function runFlow(id, stages, opts = {}) {
  const release = acquireLock(id, opts.flow || stages.join('+'));
  try {
    for (const stage of stages) {
      runOneStage(id, stage, opts);
    }
  } finally {
    release();
  }
}

// ---------------------------------------------------------------- 子命令

function cmdNew(args) {
  let project;
  const addDirs = [];
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--project') {
      const p = args[++i];
      if (!p) fail('--project 后面要跟目录路径');
      project = path.resolve(p);
      if (!fs.existsSync(project) || !fs.statSync(project).isDirectory()) fail(`目录不存在:${project}`);
    } else if (args[i] === '--add-dir') {
      const p = args[++i];
      if (!p) fail('--add-dir 后面要跟目录路径');
      const r = path.resolve(p);
      if (!fs.existsSync(r) || !fs.statSync(r).isDirectory()) fail(`目录不存在:${r}`);
      if (!addDirs.includes(r)) addDirs.push(r);
    } else if (args[i].startsWith('--')) {
      fail(`未知选项:${args[i]}`);
    } else pos.push(args[i]);
  }
  const slug = pos[0];
  if (!slug) fail('用法: node bin/hub.mjs new <slug> [标题...] [--project <目录>] [--add-dir <目录>]...');
  if (!/^[a-z0-9-]+$/.test(slug)) fail('slug 只能用小写字母、数字、短横线');
  const title = pos.slice(1).join(' ') || slug;
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  let id = `${stamp}-${slug}`;
  let n = 2;
  while (fs.existsSync(path.join(JOBS_DIR, id))) id = `${stamp}-${slug}-${n++}`;

  const dir = path.join(JOBS_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({
    id, title, state: 'draft', owner: ROLES.planner, attempts: 0,
    ...(project ? { project } : {}),
    ...(addDirs.length ? { addDirs } : {}),
    created: new Date().toISOString(), updated: new Date().toISOString(),
  }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, '00-spec.md'), specTemplate(id, title, project));

  console.log(`已创建 ${id}`);
  console.log(`  规格: ${path.join(dir, '00-spec.md')}`);
  console.log('\n下一步:填完规格后执行');
  console.log(`  node bin/hub.mjs set ${id} ready --owner ${ROLES.implementer}`);
  console.log(`  node bin/hub.mjs run ${id} --flow auto    # auto = ${FLOWS.auto.join(' → ')}`);
  console.log(`  node bin/hub.mjs prompt ${id} implementer    # 把输出粘给实现方`);
}

function cmdList() {
  const ids = allJobIds();
  if (!ids.length) { console.log('还没有任务。用 `node bin/hub.mjs new <slug> "标题"` 建一个。'); return; }
  console.log(`${pad('状态', 10)}${pad('负责人', 10)}${pad('尝试', 6)}id`);
  for (const id of ids) {
    const s = readStatus(id);
    const mark = s.decideBy ? `  ← 待 ${AGENT_LABEL[s.decideBy] || s.decideBy} 裁决` : '';
    console.log(`${pad(s.state, 10)}${pad(s.owner, 10)}${pad(String(s.attempts || 0), 6)}${id}${mark}`);
  }
}

function cmdShow(arg) {
  const id = resolveJob(arg);
  const dir = jobPath(id);
  const order = ['status.json', '00-spec.md', '10-impl.md', '20-review.md', '90-decision.md'];
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md') || f === 'status.json');
  files.sort((a, b) => {
    const ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  for (const f of files) {
    console.log(`\n${'='.repeat(60)}\n# ${f}\n${'='.repeat(60)}`);
    console.log(fs.readFileSync(path.join(dir, f), 'utf8').trimEnd());
  }
}

function cmdSet(args) {
  const [arg, state] = args;
  const oi = args.indexOf('--owner');
  const owner = oi >= 0 ? args[oi + 1] : undefined;
  const force = args.includes('--force');
  if (!state || !STATES.includes(state)) fail(`状态必须是: ${STATES.join(' / ')}`);
  const id = resolveJob(arg);
  const s = setState(id, state, owner, { force });
  console.log(`${id} → ${s.state} (owner: ${s.owner})`);
}

function cmdDecide(args) {
  const id = resolveJob(args[0]);
  const action = args[1];
  if (!['accept', 'revise', 'reject'].includes(action)) {
    fail('用法: node bin/hub.mjs decide <id> accept|revise|reject [--reason "…"]');
  }
  const ri = args.indexOf('--reason');
  const reason = ri >= 0 ? String(args[ri + 1] || '').trim() : '';
  const bi = args.indexOf('--by');
  const by = bi >= 0 ? String(args[bi + 1] || '').trim() || '命令行' : '命令行';

  const { state, verdict } = applyDecision(id, action, reason, by);
  console.log(`${id} → ${state}(判定 ${verdict}${reason ? ',已记录理由' : ''})`);
}

/** 把裁决权交给裁决方:保持待裁决状态、打标记,并写一份「待办」裁决文件 */
function cmdDelegate(args) {
  const id = resolveJob(args[0]);
  const s = readStatus(id);
  if (s.state !== 'reviewed') fail(`只有 reviewed 状态才能交给裁决方裁决,当前是 ${s.state}`);

  const dir = jobPath(id);
  const reviewPath = path.join(dir, '20-review.md');
  const verdict = fs.existsSync(reviewPath) ? (parseVerdict(fs.readFileSync(reviewPath, 'utf8')) || 'UNKNOWN') : 'UNKNOWN';
  const judgeName = AGENT_LABEL[ROLES.judge];

  const body = [
    '# 裁决(待办)', '',
    '- 状态:等待裁决',
    `- 委托时间:${new Date().toISOString()}`,
    `- 审查结论:${verdict}`,
    '- 委托人:人工(工作台)',
    '', '## 说明', '',
    `委托人把裁决权交给裁决方(${judgeName})。`,
    `裁决方用 node bin/hub.mjs judge ${id} 落结论,或人工用 decide 覆盖本文件。`,
    '',
  ].join('\n');

  fs.writeFileSync(path.join(dir, '90-decision.md'), body);
  writeStatus(id, { decideBy: ROLES.judge });
  console.log(`${id} 已委托给 ${judgeName},待办写入 90-decision.md`);
}

function cmdPrompt(args) {
  const id = resolveJob(args[0]);
  const target = args[1];
  if (!target) fail('用法: node bin/hub.mjs prompt <id> <role: planner|implementer|reviewer|judge|design|implement|review>');
  let role = ROLE_ALIAS[target];
  let stage = null;
  if (!role && STAGES.includes(target)) stage = target;
  if (!role && !stage) fail('角色必须是: planner / implementer / reviewer / judge(也认 dsh / codex / claude 和阶段名 design / implement / review / judge)');
  if (!stage) stage = STAGE_BY_ROLE[role];
  const st = readStatus(id);
  const agent = ROLES[ROLE_BY_STAGE[stage]];
  console.log(promptForStage(id, stage, agent, st));
  console.log(`\n---\n手动执行时:写完之后用 node bin/hub.mjs set ${id} <state> 更新状态;`);
  console.log(`或交给工作台自动跑: node bin/hub.mjs run ${id} --flow ${stage === 'implement' ? 'implement' : stage === 'review' ? 'review' : stage === 'judge' ? 'judge' : 'auto'}`);
}

function cmdRun(args) {
  if (!args.length) fail('用法: node bin/hub.mjs run <id> [--flow <name>] [--force] [--cwd <dir>] [--add-dir <dir>]...');
  const id = resolveJob(args[0]);
  let flowName = 'auto';
  let force = false;
  let cwd, addDirs = [];
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--flow') flowName = args[++i];
    else if (args[i] === '--force') force = true;
    else if (args[i] === '--cwd') cwd = args[++i];
    else if (args[i] === '--add-dir') addDirs.push(args[++i]);
    else fail(`未知选项:${args[i]}`);
  }
  if (!flowName) fail('--flow 后面要跟流程名');
  let stages;
  if (FLOWS[flowName]) stages = FLOWS[flowName];
  else if (flowName.includes(',')) {
    stages = flowName.split(',').map((s) => s.trim()).filter(Boolean);
    for (const s of stages) if (!STAGES.includes(s)) fail(`未知阶段 "${s}"(可用: ${STAGES.join(' / ')})`);
    if (!stages.length) fail('--flow 里没有阶段');
  } else {
    fail(`未知流程 "${flowName}"。可用: ${Object.keys(FLOWS).join(' / ')}(也可以 --flow implement,review 自定义)`);
  }
  console.log(`流程 ${flowName}: ${stages.join(' → ')}`);
  runFlow(id, stages, { flow: flowName, force, cwd, addDirs });
}

function cmdDsh(args) {
  const id = resolveJob(args[0]);
  let cwd, addDirs = [];
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--cwd') cwd = args[++i];
    else if (args[i] === '--add-dir') addDirs.push(args[++i]);
  }
  runFlow(id, ['implement'], { flow: 'implement', cwd, addDirs });
}

function cmdReview(args) {
  const id = resolveJob(args[0]);
  runFlow(id, ['review'], { flow: 'review' });
}

function cmdJudge(args) {
  const id = resolveJob(args[0]);
  runFlow(id, ['judge'], { flow: 'judge' });
}

function cmdHistory(args) {
  const id = resolveJob(args[0]);
  const hroot = jobPath(id, 'history');
  if (!fs.existsSync(hroot)) { console.log('这个任务还没有历史快照。'); return; }
  const dirs = fs.readdirSync(hroot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  if (!dirs.length) { console.log('这个任务还没有历史快照。'); return; }
  console.log(`${id} 历史快照(${dirs.length} 个,旧 → 新):`);
  dirs.forEach((d, i) => {
    const full = path.join(hroot, d);
    const files = fs.readdirSync(full).map((f) => `${f}(${fs.statSync(path.join(full, f)).size})`).join(' ');
    console.log(`  ${i + 1}. ${d}\n     ${files}`);
  });
  console.log(`\n查看: node bin/hub.mjs show ${id} 只看当前;历史文件直接打开 ${hroot}\\<快照目录>\\`);
}

/** 记住登记过的工作区 */
function rememberWorkspace(dir) {
  const f = path.join(ROOT, 'workspaces.json');
  let list = [];
  try { list = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* 首次运行 */ }
  if (!Array.isArray(list)) list = [];
  if (!list.some((x) => x && path.resolve(String(x.path)) === dir)) {
    list.push({ path: dir, added: new Date().toISOString() });
    fs.writeFileSync(f, JSON.stringify(list, null, 2) + '\n');
  }
}

/** 给新工作区登记协作说明:已有文件只追加、不覆盖;已登记过则跳过 */
function cmdInit(args) {
  const dir = path.resolve(args[0] || '.');
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) fail(`目录不存在:${dir}`);
  if (dir === ROOT) fail('这是交接台本身,不需要登记');

  const block = `
## 三方协作交接台

本工作区参与 Claude / DSH / Codex 协作,交接台在 \`${ROOT}\`。

- 接到要"设计 → 实现 → 审查"的任务时,先读 \`${path.join(ROOT, 'AGENTS.md')}\`
- 建任务时加 \`--project "${dir}"\`,产物留在本目录,交接记录留在交接台
- 本目录不放任何密钥,密钥一律走环境变量
`;

  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const f = path.join(dir, name);
    if (fs.existsSync(f)) {
      const cur = fs.readFileSync(f, 'utf8');
      if (cur.includes(HUB_MARK)) { console.log(`跳过 ${name}:已登记过`); continue; }
      fs.appendFileSync(f, block);
      console.log(`已追加到 ${name}`);
    } else {
      fs.writeFileSync(f, `# ${path.basename(dir)}\n${block}`);
      console.log(`已创建 ${name}`);
    }
  }
  rememberWorkspace(dir);
  console.log(`\n下一步: node bin/hub.mjs new <slug> "标题" --project "${dir}"`);
}
const HUB_MARK = '## 三方协作交接台';

function cmdCheck() {
  console.log('node   ', process.version);
  const codex = findCodex();
  console.log('codex  ', codex);
  if (codex !== 'codex' && fs.existsSync(codex)) {
    const v = spawnSync(codex, ['--version'], { encoding: 'utf8' });
    console.log('        ', (v.stdout || '').trim() || '(无输出)');
  } else {
    console.log('         ⚠ 没找到 codex.exe,审查功能不可用(设 CODEX_EXE 环境变量或配置 codexExe)');
  }
  const dsh = findDsh();
  console.log('dsh    ', dsh.ok ? dsh.exe : `⚠ 没找到(${dsh.exe})`);
  console.log('        ', apiKey() ? `${API_KEY_ENV} 已设置` : `⚠ 没有 ${API_KEY_ENV},dsh 的 headless 模式不可用`);
  console.log('hub    ', ROOT);
  console.log('config ', CONFIG_FILE_EXISTS ? 'workbench.config.json 已加载' : '无 workbench.config.json,用默认路径');
  console.log('roles  ', Object.entries(ROLES).map(([r, a]) => `${r}=${a}`).join(' '));
  console.log('flows  ', Object.entries(FLOWS).map(([n, s]) => `${n}: ${s.join('→')}`).join(' | '));
  console.log('jobs   ', allJobIds().length, '个');
}

const [cmd, ...rest] = process.argv.slice(2);
try {
  switch (cmd) {
    case 'new': cmdNew(rest); break;
    case 'list': cmdList(); break;
    case 'show': cmdShow(rest[0]); break;
    case 'set': cmdSet(rest); break;
    case 'decide': cmdDecide(rest); break;
    case 'delegate': cmdDelegate(rest); break;
    case 'judge': cmdJudge(rest); break;
    case 'prompt': cmdPrompt(rest); break;
    case 'dsh': cmdDsh(rest); break;
    case 'init': cmdInit(rest); break;
    case 'review': cmdReview(rest); break;
    case 'run': cmdRun(rest); break;
    case 'history': cmdHistory(rest); break;
    case 'check': cmdCheck(); break;
    default:
      console.log(`hub.mjs — 三方协作交接台(v0.2 可配置)

  node bin/hub.mjs new <slug> [标题] [--project <目录>] [--add-dir <目录>]...   新建任务
  node bin/hub.mjs init <目录>             给新工作区登记协作说明
  node bin/hub.mjs list                    列出所有任务
  node bin/hub.mjs show <id>               查看任务当前全部内容
  node bin/hub.mjs set <id> <state> [--owner x] [--force]   手动改状态(默认校验流转)
  node bin/hub.mjs run <id> [--flow <name>]   跑一条流程(默认 auto);可用内置/配置/逗号自定义
  node bin/hub.mjs history <id>            查看历史快照
  node bin/hub.mjs decide <id> accept|revise|reject [--reason "…"]   (写 90-decision.md)
  node bin/hub.mjs delegate <id>            (裁决权交给裁决方)
  node bin/hub.mjs judge <id>               (调裁决方自动裁决并落结论)
  node bin/hub.mjs prompt <id> <role>      生成标准提示词(implementer/reviewer/judge/planner)
  node bin/hub.mjs dsh <id> [--cwd <dir>] [--add-dir <dir>]   跑实现阶段(执行器由 roles.implementer 决定)
  node bin/hub.mjs review <id>             跑审查阶段(执行器由 roles.reviewer 决定)
  node bin/hub.mjs check                   环境自检

  状态: ${STATES.join(' / ')}
  流程: ${Object.entries(FLOWS).map(([n, s]) => `${n}=${s.join('→')}`).join(' ; ')}
  角色映射(workbench.config.json 的 roles): ${Object.entries(ROLES).map(([r, a]) => `${r}→${a}`).join(' ')}`);
  }
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
