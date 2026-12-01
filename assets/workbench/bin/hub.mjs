#!/usr/bin/env node
/**
 * hub.mjs — 三方协作交接台的调度脚本
 * 用法见 README.md,协议见 AGENTS.md
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JOBS_DIR = path.join(ROOT, 'jobs');
const STATES = ['draft', 'ready', 'impl', 'review', 'reviewed', 'revise', 'accepted', 'rejected'];

/**
 * 本机可选配置(workbench.config.json,换设备时由 collab-workbench skill 写入)。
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

const die = (msg) => { console.error(msg); process.exit(1); };
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - [...s].reduce((a, c) => a + (c.charCodeAt(0) > 0x2e80 ? 2 : 1), 0)));

/** 找 codex.exe:优先环境变量,其次扫描安装目录,最后退回 PATH */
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

/** 找 DSH:优先环境变量,其次默认安装位置 */
function findDsh() {
  const root = process.env.DSH_ROOT
    || CONFIG.dshRoot
    || 'C:\\DSH';
  const exe = process.env.DSH_EXE || CONFIG.dshExe || path.join(root, 'DeepSeek Harness.exe');
  const cliJs = process.env.DSH_CLI_JS || CONFIG.dshCliJs
    || path.join(root, 'resources', 'app.asar', 'dsh', 'node_modules',
      '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
  // cli.js 在 app.asar 虚拟目录里,普通 Node 看不到,只有 Electron 能解析,
  // 所以只校验 exe 存在。
  return { exe, cliJs, ok: fs.existsSync(exe) };
}

function allJobIds() {
  if (!fs.existsSync(JOBS_DIR)) return [];
  return fs.readdirSync(JOBS_DIR)
    .filter((d) => fs.existsSync(path.join(JOBS_DIR, d, 'status.json')))
    .sort();
}

function resolveJob(arg) {
  if (!arg) die('缺少 job id。用 `node bin/hub.mjs list` 查看。');
  const ids = allJobIds();
  if (ids.includes(arg)) return arg;
  const hits = ids.filter((id) => id.includes(arg));
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) die(`"${arg}" 匹配到多个任务:\n  ${hits.join('\n  ')}`);
  die(`找不到任务:${arg}`);
}

function readStatus(id) {
  return JSON.parse(fs.readFileSync(path.join(JOBS_DIR, id, 'status.json'), 'utf8'));
}

function writeStatus(id, patch) {
  const p = path.join(JOBS_DIR, id, 'status.json');
  const s = { ...JSON.parse(fs.readFileSync(p, 'utf8')), ...patch, updated: new Date().toISOString() };
  fs.writeFileSync(p, JSON.stringify(s, null, 2) + '\n');
  return s;
}

function specTemplate(id, title, project) {
  return `# ${title}

- job: ${id}
- 状态: draft
- 编排: Claude
- 创建: ${new Date().toISOString().slice(0, 10)}${project ? `\n- 工作目录: ${project}` : ''}

## 目标
(一句话:做完之后,什么会变好)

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

// ---------------------------------------------------------------- 子命令

function cmdNew(args) {
  let project;
  const pi = args.indexOf('--project');
  if (pi >= 0) {
    const p = args[pi + 1];
    if (!p) die('--project 后面要跟目录路径');
    project = path.resolve(p);
    if (!fs.existsSync(project)) die(`目录不存在:${project}`);
    args = args.slice(0, pi).concat(args.slice(pi + 2));
  }
  const slug = args[0];
  if (!slug) die('用法: node bin/hub.mjs new <slug> [标题...] [--project <目录>]');
  if (!/^[a-z0-9-]+$/.test(slug)) die('slug 只能用小写字母、数字、短横线');
  const title = args.slice(1).join(' ') || slug;
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  let id = `${stamp}-${slug}`;
  let n = 2;
  while (fs.existsSync(path.join(JOBS_DIR, id))) id = `${stamp}-${slug}-${n++}`;

  const dir = path.join(JOBS_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({
    id, title, state: 'draft', owner: 'claude', attempts: 0,
    ...(project ? { project } : {}),
    created: new Date().toISOString(), updated: new Date().toISOString(),
  }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, '00-spec.md'), specTemplate(id, title, project));

  console.log(`已创建 ${id}`);
  console.log(`  规格: ${path.join(dir, '00-spec.md')}`);
  console.log('\n下一步:填完规格后执行');
  console.log(`  node bin/hub.mjs set ${id} ready --owner dsh`);
  console.log(`  node bin/hub.mjs prompt ${id} dsh    # 把输出粘给 DSH`);
}

function cmdList() {
  const ids = allJobIds();
  if (!ids.length) { console.log('还没有任务。用 `node bin/hub.mjs new <slug> "标题"` 建一个。'); return; }
  console.log(`${pad('状态', 10)}${pad('负责人', 10)}${pad('尝试', 6)}id`);
  for (const id of ids) {
    const s = readStatus(id);
    const mark = s.decideBy === 'claude' ? '  ← 待 Claude 裁决' : '';
    console.log(`${pad(s.state, 10)}${pad(s.owner, 10)}${pad(String(s.attempts || 0), 6)}${id}${mark}`);
  }
}

function cmdShow(arg) {
  const id = resolveJob(arg);
  const dir = path.join(JOBS_DIR, id);
  const order = ['50-status.json', 'status.json', '00-spec.md', '10-impl.md', '20-review.md', '90-decision.md'];
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md') || f === 'status.json');
  files.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  for (const f of files) {
    console.log(`\n${'='.repeat(60)}\n# ${f}\n${'='.repeat(60)}`);
    console.log(fs.readFileSync(path.join(dir, f), 'utf8').trimEnd());
  }
}

function cmdSet(args) {
  const [arg, state] = args;
  const oi = args.indexOf('--owner');
  const owner = oi >= 0 ? args[oi + 1] : undefined;
  if (!state || !STATES.includes(state)) die(`状态必须是: ${STATES.join(' / ')}`);
  const id = resolveJob(arg);
  const s = writeStatus(id, owner ? { state, owner } : { state });
  console.log(`${id} → ${s.state} (owner: ${s.owner})`);
}

/**
 * 写 90-decision.md 并改状态。
 * 接受 FAIL 结论时必须给理由 —— 人可以有最终决定权,但必须留下记录。
 * 返回 { state, verdict }。
 */
function applyDecision(id, action, reason, by, detail = '') {
  if (!['accept', 'revise', 'reject'].includes(action)) {
    die('动作必须是 accept / revise / reject');
  }
  const dir = path.join(JOBS_DIR, id);
  let verdict = 'UNKNOWN';
  const reviewPath = path.join(dir, '20-review.md');
  if (fs.existsSync(reviewPath)) {
    const text = fs.readFileSync(reviewPath, 'utf8');
    if (/判定[:：]\s*PASS/.test(text)) verdict = 'PASS';
    else if (/判定[:：]\s*FAIL/.test(text)) verdict = 'FAIL';
  }

  if (action === 'accept' && verdict === 'FAIL' && !reason) {
    die('[NEED_REASON] 审查结论是 FAIL,接受必须写明理由(--reason "…")');
  }

  const state = action === 'accept' ? 'accepted' : action === 'revise' ? 'revise' : 'rejected';
  const owner = action === 'revise' ? 'dsh' : 'claude';
  const verdictLabel = action === 'accept' ? '接受' : action === 'revise' ? '打回重修' : '放弃';

  const body = [
    '# 裁决', '',
    `- 决定:${verdictLabel}`,
    `- 时间:${new Date().toISOString()}`,
    `- 依据:Codex 判定 ${verdict}`,
    `- 裁决人:${by}${verdict === 'FAIL' && action === 'accept' ? ',覆盖审查结论' : ''}`,
    '', '## 理由', reason || '(未填写)', '',
  ];
  if (detail) body.push('## 详细依据', '', detail, '');
  body.push('');

  fs.writeFileSync(path.join(dir, '90-decision.md'), body.join('\n'));
  const s = writeStatus(id, { state, owner, decideBy: null });
  return { state: s.state, verdict };
}

function cmdDecide(args) {
  const id = resolveJob(args[0]);
  const action = args[1];
  if (!['accept', 'revise', 'reject'].includes(action)) {
    die('用法: node bin/hub.mjs decide <id> accept|revise|reject [--reason "…"]');
  }
  const ri = args.indexOf('--reason');
  const reason = ri >= 0 ? String(args[ri + 1] || '').trim() : '';
  const bi = args.indexOf('--by');
  const by = bi >= 0 ? String(args[bi + 1] || '').trim() || '命令行' : '命令行';

  const { state, verdict } = applyDecision(id, action, reason, by);
  console.log(`${id} → ${state}(判定 ${verdict}${reason ? ',已记录理由' : ''})`);
}

/** 找 claude 可执行文件:优先环境变量,其次 npm 全局安装位置,最后退回 PATH */
function findClaude() {
  if (process.env.CLAUDE_EXE && fs.existsSync(process.env.CLAUDE_EXE)) return process.env.CLAUDE_EXE;
  const p = path.join(process.env.APPDATA || '', 'npm', 'node_modules',
    '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  if (fs.existsSync(p)) return p;
  return 'claude';
}

/**
 * 让 Claude 以 headless 方式独立裁决:只读规格/交付/审查,输出 DECISION/REASON/DETAIL,
 * 由 hub 自己写 90-decision.md 和状态。判决权仍在 Claude,但工作台能当场拿到结果。
 */
function cmdJudge(args) {
  const id = resolveJob(args[0]);
  const s = readStatus(id);
  if (s.state !== 'reviewed') {
    die(`只有 reviewed 状态才能裁决,当前是 ${s.state}(要重新审查用 node bin/hub.mjs review ${id})`);
  }

  const dir = path.join(JOBS_DIR, id);
  const spec = path.join(dir, '00-spec.md');
  const impl = path.join(dir, '10-impl.md');
  const review = path.join(dir, '20-review.md');
  for (const f of [spec, impl, review]) {
    if (!fs.existsSync(f)) die(`缺少 ${f},不能自动裁决`);
  }

  const claude = findClaude();
  const prompt = [
    '你是本任务的裁决方(编排角色)。工作协议在 ' + path.join(ROOT, 'AGENTS.md') + ',请先读完。',
    '',
    '任务:' + id,
    '1. 读规格 ' + spec,
    '2. 读交付说明 ' + impl + ',并实际打开其中列出的关键产物核对,不要只看描述',
    '3. 读审查报告 ' + review,
    '4. 对照规格的「验收标准」逐条判断是否真的满足,然后给出裁决',
    '',
    '只输出下面三部分,不要输出客套话或额外解释:',
    'DECISION: accept 或 revise 或 reject(accept=接受, revise=打回重修, reject=放弃)',
    'REASON: 一句话结论(如果审查结论是 FAIL 而你仍要 accept,这里必须说明理由)',
    'DETAIL:',
    '(可多行,写你的依据;不需要就留空)',
  ].join('\n');

  // --add-dir 是可变参数,会吞掉后面的位置参数;用 -- 结束选项,再放提示词
  const argv = ['-p', '--output-format', 'text', '--allowedTools', 'Read,Grep,Glob', '--add-dir', ROOT];
  if (s.project && fs.existsSync(s.project)) argv.push(s.project);
  argv.push('--', prompt);

  console.log(`Claude 自动裁决 ${id} ...\n`);
  const t0 = Date.now();
  const r = spawnSync(claude, argv, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 5 * 60 * 1000,
    windowsHide: true,
  });
  const secs = ((Date.now() - t0) / 1000).toFixed(1);

  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.error) die(`启动 Claude 失败:${r.error.message}\n可以设置 CLAUDE_EXE 指向 claude.exe`);
  if (r.status !== 0) die(`Claude 退出码 ${r.status},裁决未完成`);

  const out = String(r.stdout || '').trim();
  const dm = out.match(/DECISION\s*[:：]\s*(accept|revise|reject)/i);
  if (!dm) die('Claude 没有按格式给出 DECISION,任务状态未改动;可在 Claude 会话里人工裁决');
  const action = dm[1].toLowerCase();

  const rm = out.match(/REASON\s*[:：]\s*(.+)/);
  let reason = rm ? rm[1].trim() : '';
  const di = out.search(/\nDETAIL\s*[:：]/);
  const detail = di >= 0
    ? out.slice(di + 1).replace(/^DETAIL\s*[:：]\s*/, '').trim()
    : '';
  if (!reason && detail) reason = detail.split('\n')[0].trim();

  const res = applyDecision(id, action, reason, 'Claude(自动裁决)', detail);
  console.log(`\n裁决完成(${secs}s):${id} → ${res.state}(判定 ${res.verdict})`);
}

/**
 * 把裁决权交给 Claude:保持待裁决状态、打标记,并写一份「待办」裁决文件。
 * 没有这份文件,磁盘上看不出任务被委托过。
 */
function cmdDelegate(args) {
  const id = resolveJob(args[0]);
  const s = readStatus(id);
  if (s.state !== 'reviewed') die(`只有 reviewed 状态才能交给 Claude 裁决,当前是 ${s.state}`);

  const dir = path.join(JOBS_DIR, id);
  let verdict = 'UNKNOWN';
  const reviewPath = path.join(dir, '20-review.md');
  if (fs.existsSync(reviewPath)) {
    const text = fs.readFileSync(reviewPath, 'utf8');
    if (/判定[:：]\s*PASS/.test(text)) verdict = 'PASS';
    else if (/判定[:：]\s*FAIL/.test(text)) verdict = 'FAIL';
  }

  const body = [
    '# 裁决(待办)', '',
    '- 状态:等待 Claude 裁决',
    `- 委托时间:${new Date().toISOString()}`,
    `- 审查结论:${verdict}`,
    '- 委托人:人工(工作台)',
    '', '## 说明', '',
    '委托人把裁决权交给 Claude。',
    'Claude 用 `node bin/hub.mjs decide <id> accept|revise|reject --reason "…"` 落结论时,会覆盖本文件。',
    '',
  ].join('\n');

  fs.writeFileSync(path.join(dir, '90-decision.md'), body);
  writeStatus(id, { decideBy: 'claude' });
  console.log(`${id} 已委托给 Claude,待办写入 90-decision.md`);
}

function promptFor(id, agent) {
  const dir = path.join(JOBS_DIR, id);
  const proj = readStatus(id).project;
  const projectLine = proj ? `\n工作目录:${proj}(只能写这里和交接台目录)` : '';
  const spec = path.join(dir, '00-spec.md');
  const impl = path.join(dir, '10-impl.md');
  const review = path.join(dir, '20-review.md');
  const status = path.join(dir, 'status.json');
  const hub = path.join(ROOT, 'bin', 'hub.mjs');

  if (agent === 'dsh') {
    return `你是本任务的实现方。工作协议在 ${path.join(ROOT, 'AGENTS.md')},请先读完。

任务:${id}${projectLine}
1. 读规格 ${spec}
2. 严格按规格动手实现,验收标准必须真的满足
3. 关键交付物一落盘,立刻写 ${impl}(改了哪些文件的绝对路径、怎么验证、没做完或有疑虑的地方),
   并马上执行 node "${hub}" set ${id} impl --owner codex
   —— 先交付再深挖验证。不要把交付说明和状态更新留到最后:运行一旦被中断,任务会永远停在「待实现」。
4. 验证优先用静态手段:node --check、正则/文本检查、纯 Node 假 DOM 测试。

沙箱限制(headless 是 workspace-write):不要尝试启动 Chrome / Firefox / Edge 做截图或渲染验证,
沙箱禁止命名管道,浏览器会卡死或报错;npm 默认缓存目录不可写,不要花时间安装浏览器类依赖。
没做成的验证写进 10-impl.md 的「未验证」,不要为了追求完整验证拖垮交付。

铁律:只写 10-impl.md,不改 00-spec.md,不放密钥。规格没写清的地方写进「待确认」,不要自己改需求。`;
  }

  if (agent === 'codex') {
    return `你是本任务的审查方。工作协议在 ${path.join(ROOT, 'AGENTS.md')},请先读完。

任务:${id}
1. 读规格 ${spec} 和交付说明 ${impl}
2. 实际打开 10-impl.md 里列出的产物文件核对,不要只看描述
3. 写 ${review}:第一行「判定:PASS」或「判定:FAIL」;逐条对照验收标准给过/不过;问题清单写清严重度、文件:行号、问题、改法
4. 命令行更新状态:node "${hub}" set ${id} reviewed --owner claude

只写 20-review.md。`;
  }

  if (agent === 'claude') {
    return `你是编排方,现在裁决任务 ${id}。
读 ${spec} 和 ${review},判断是接受还是打回,写 ${path.join(dir, '90-decision.md')},然后:
  node "${hub}" set ${id} accepted     # 或 revise --owner dsh`;
  }

  die('agent 必须是 dsh / codex / claude');
}

function cmdPrompt(args) {
  const id = resolveJob(args[0]);
  console.log(promptFor(id, args[1]));
}

function cmdReview(args) {
  const id = resolveJob(args[0]);
  const dir = path.join(JOBS_DIR, id);
  const spec = path.join(dir, '00-spec.md');
  const impl = path.join(dir, '10-impl.md');
  if (!fs.existsSync(impl)) die(`还没有交付物 ${impl},先让实现方写 10-impl.md`);

  const codex = findCodex();
  const outFile = path.join(dir, '20-review.md');
  const prompt = `你是审查方。先读工作协议 AGENTS.md。

任务:${id}
1. 读规格 ${spec}
2. 读交付说明 ${impl},并实际打开其中列出的产物文件核对,不要只看描述
3. 输出审查结论,格式严格如下:

判定:PASS 或 判定:FAIL

## 逐条验收
- [过/不过] 标准1:说明
- [过/不过] 标准2:说明

## 问题清单
- [阻断/建议] 文件:行号 — 问题 — 改法

## 需编排确认
- (没有就写"无")

只输出上面这份报告。不要修改任何文件(包括修复问题),不要输出客套话。`;

  console.log(`调用 Codex 审查 ${id} ...\n`);
  const r = spawnSync(codex, [
    'exec', '--skip-git-repo-check', '-C', ROOT, '-s', 'read-only',
    '-o', outFile, prompt,
  ], { stdio: 'inherit' });

  if (r.error) die(`调用 Codex 失败:${r.error.message}\n可以在环境变量里设置 CODEX_EXE 指向 codex.exe`);
  if (r.status !== 0) die(`Codex 退出码 ${r.status},审查未完成`);

  if (!fs.existsSync(outFile)) die('Codex 跑完了但没产出 20-review.md');
  const report = fs.readFileSync(outFile, 'utf8');
  const pass = /判定[:：]\s*PASS/.test(report);
  writeStatus(id, { state: 'reviewed', owner: 'claude', attempts: (readStatus(id).attempts || 0) + 1 });
  console.log(`\n审查完成:${pass ? 'PASS' : 'FAIL'} → ${outFile}`);
  console.log('下一步:让 Claude 读 20-review.md 做裁决。');
}

function cmdDsh(args) {
  const id = resolveJob(args[0]);
  const dir = path.join(JOBS_DIR, id);
  const impl = path.join(dir, '10-impl.md');

  // 解析 --cwd 和 --add-dir;没指定就用任务里登记的工作目录
  const jobStatus = readStatus(id);
  let cwd = jobStatus.project || ROOT;
  const extraDirs = [];
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--cwd') { cwd = path.resolve(args[++i]); }
    else if (args[i] === '--add-dir') { extraDirs.push(path.resolve(args[++i])); }
  }
  if (!fs.existsSync(cwd)) die(`--cwd 目录不存在:${cwd}`);

  const dsh = findDsh();
  if (!dsh.ok) {
    die(`找不到 DSH:\n  可执行文件 ${dsh.exe}\n  CLI ${dsh.cliJs}\n` +
        '用环境变量 DSH_ROOT / DSH_EXE / DSH_CLI_JS 指定');
  }
  if (!apiKey()) {
    die(`缺少 ${API_KEY_ENV}。headless 模式需要 API key,先设置一次(新开终端生效):\n` +
        `  setx ${API_KEY_ENV} "sk-..."\n` +
        `或在当前终端临时:export ${API_KEY_ENV}=sk-...`);
  }

  const prompt = promptFor(id, 'dsh');
  const argv = [
    '--expose-internals', dsh.cliJs,
    '--profile', 'headless',
    '--permission-mode', 'workspace-write',
    '--approval-policy', 'never',
    '--add-dir', ROOT,
  ];
  for (const d of extraDirs) argv.push('--add-dir', d);
  argv.push(prompt);

  console.log(`DSH headless 执行 ${id}`);
  console.log(`  工作目录: ${cwd}`);
  console.log(`  沙箱: workspace-write(只能写工作目录和 add-dir 列出的目录)\n`);

  const t0 = Date.now();
  // 无论配置里用哪个变量名,DSH 子进程都统一拿 DEEPSEEK_API_KEY
  const r = spawnSync(dsh.exe, argv, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, DEEPSEEK_API_KEY: apiKey(), ELECTRON_RUN_AS_NODE: '1' },
    maxBuffer: 64 * 1024 * 1024,
  });
  const secs = ((Date.now() - t0) / 1000).toFixed(1);

  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.error) die(`启动 DSH 失败:${r.error.message}`);
  if (r.status !== 0) console.error(`\nDSH 退出码 ${r.status}`);

  if (fs.existsSync(impl)) {
    console.log(`\n完成(${secs}s):交付说明在 ${impl}`);
    console.log(`下一步: node bin/hub.mjs review ${id}`);
  } else {
    // 智能体只回答了、没写文件:把回答落盘,别丢掉
    fs.writeFileSync(impl, `# 实现说明(DSH headless 原始输出,未按模板写)\n\n` +
      `> ${new Date().toISOString()} 自动记录,请人工核对。\n\n\`\`\`\n${(r.stdout || '').trim()}\n\`\`\`\n`);
    console.log(`\nDSH 没有按模板写 10-impl.md,已把原始输出存入 ${impl}(${secs}s)`);
  }

  // 兜底:DSH 有时只交付文件、忘了执行 hub set,状态会一直停在 ready/revise,
  // 工作台看起来就像"做完了没更新"。只在 DSH 正常退出且交付说明真实存在时推进,
  // 避免把失败的运行也记成已交付。
  if (r.status === 0) {
    try {
      if (fs.statSync(impl).isFile() && fs.statSync(impl).size > 20) {
        const cur = readStatus(id);
        if (cur.state === 'draft' || cur.state === 'ready' || cur.state === 'revise') {
          writeStatus(id, { state: 'impl', owner: 'codex' });
          console.log(`\n状态兜底:${id} ${cur.state} → impl(owner: codex)`);
        }
      }
    } catch { /* 没有交付文件就不动状态 */ }
  }
}

const HUB_MARK = '## 三方协作交接台';

/** 记住登记过的工作区,没建任务也能在界面的下拉里选到 */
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
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) die(`目录不存在:${dir}`);
  if (dir === ROOT) die('这是交接台本身,不需要登记');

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

function cmdCheck() {
  console.log('node   ', process.version);
  const codex = findCodex();
  console.log('codex  ', codex);
  if (codex !== 'codex' && fs.existsSync(codex)) {
    const v = spawnSync(codex, ['--version'], { encoding: 'utf8' });
    console.log('        ', (v.stdout || '').trim() || '(无输出)');
  } else {
    console.log('         ⚠ 没找到 codex.exe,审查功能不可用(设 CODEX_EXE 环境变量)');
  }
  const dsh = findDsh();
  console.log('dsh    ', dsh.ok ? dsh.exe : `⚠ 没找到(${dsh.exe})`);
  console.log('        ', apiKey() ? `${API_KEY_ENV} 已设置` : `⚠ 没有 ${API_KEY_ENV},headless 模式不可用`);
  console.log('hub    ', ROOT);
  console.log('config ', CONFIG_FILE_EXISTS ? 'workbench.config.json 已加载' : '无 workbench.config.json,用默认路径');
  console.log('jobs   ', allJobIds().length, '个');
}

const [cmd, ...rest] = process.argv.slice(2);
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
  case 'check': cmdCheck(); break;
  default:
    console.log(`hub.mjs — 三方协作交接台

  node bin/hub.mjs new <slug> [标题] [--project <目录>]   新建任务
  node bin/hub.mjs init <目录>             给新工作区登记协作说明
  node bin/hub.mjs list                    列出所有任务
  node bin/hub.mjs show <id>               查看任务全部内容
  node bin/hub.mjs set <id> <state> [--owner x]
  node bin/hub.mjs decide <id> accept|revise|reject [--reason "…"]   (写 90-decision.md)
  node bin/hub.mjs delegate <id>            (裁决权交给 Claude,状态保持待裁决)
  node bin/hub.mjs judge <id>               (调 headless Claude 自动裁决并落结论)
  node bin/hub.mjs prompt <id> dsh|codex|claude   生成标准提示词
  node bin/hub.mjs dsh <id> [--cwd <dir>] [--add-dir <dir>]   调 DSH headless 实现
  node bin/hub.mjs review <id>             调用 Codex 审查
  node bin/hub.mjs check                   环境自检

状态: ${STATES.join(' / ')}`);
}
