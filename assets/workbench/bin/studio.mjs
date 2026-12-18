#!/usr/bin/env node
/**
 * studio.mjs — 新建工作区的可视化界面
 *
 * 本地起一个只监听 127.0.0.1 的小服务,浏览器打开一个表单:
 * 选目录 → 登记协作说明 → 可选建第一个任务。底层调 hub.mjs,不重复实现逻辑。
 *
 * 用法:双击 bin\studio.cmd,或 node bin/studio.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HUB = path.join(ROOT, 'bin', 'hub.mjs');
const JOBS_DIR = path.join(ROOT, 'jobs');
const TOKEN = crypto.randomBytes(18).toString('hex');

/**
 * 调 hub.mjs 并收集输出。
 * 不用管道(stdout:'pipe'):在某些沙箱/受限环境里匿名管道会 EPERM,
 * 改成临时文件接 stdout/stderr,语义与 encoding:'utf8' 相同。
 */
const runHub = (args) => {
  const tmp = fs.mkdtempSync(path.join(ROOT, '.runhub-'));
  const outFile = path.join(tmp, 'stdout');
  const errFile = path.join(tmp, 'stderr');
  let outFd = null;
  let errFd = null;
  try {
    outFd = fs.openSync(outFile, 'w');
    errFd = fs.openSync(errFile, 'w');
    const r = spawnSync(process.execPath, [HUB, ...args], {
      cwd: ROOT,
      stdio: ['ignore', outFd, errFd],
    });
    fs.closeSync(outFd); outFd = null;
    fs.closeSync(errFd); errFd = null;
    return {
      status: r.status,
      stdout: fs.readFileSync(outFile, 'utf8'),
      stderr: fs.readFileSync(errFile, 'utf8'),
      error: r.error,
    };
  } finally {
    if (outFd !== null) { try { fs.closeSync(outFd); } catch { /* 忽略 */ } }
    if (errFd !== null) { try { fs.closeSync(errFd); } catch { /* 忽略 */ } }
    // 成功、失败、抛异常都要清掉临时目录;文件已关闭,必要时由 rmSync 重试
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch (err) {
      console.error(`[studio] 清理临时目录失败:${tmp}: ${err.message}`);
    }
  }
};

/** 从用户环境变量读密钥(窗口是旧的话进程里可能没有) */
function userEnv(name) {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) return '';
  try {
    const r = spawnSync('powershell', ['-NoProfile', '-Command',
      `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [Environment]::GetEnvironmentVariable('${name}','User')`],
      { encoding: 'utf8' });
    return (r.stdout || '').trim();
  } catch { return ''; }
}

// 本机配置(workbench.config.json):换设备时由 collab-workbench skill 写入
const CONFIG_PATH = path.join(ROOT, 'workbench.config.json');
let CONFIG = {};
try { CONFIG = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { /* 没有配置 */ }
const KEY_ENV = /^[A-Z_][A-Z0-9_]*$/.test(String(CONFIG.apiKeyEnv || ''))
  ? String(CONFIG.apiKeyEnv) : 'DEEPSEEK_API_KEY';
const API_KEY = process.env[KEY_ENV] || userEnv(KEY_ENV);
const PLACEHOLDER = '(一句话:做完之后,什么会变好)';
const ROLE_DEFAULTS = { planner: 'claude', implementer: 'dsh', reviewer: 'codex', judge: 'claude' };
const FLOW_DEFAULTS = {
  design: ['design'],
  auto: ['implement', 'review'],
  full: ['implement', 'review', 'judge'],
  implement: ['implement'],
  review: ['review'],
  judge: ['judge'],
};
const AGENT_IDS = ['claude', 'dsh', 'codex'];
const STAGE_IDS = ['design', 'implement', 'review', 'judge'];
const ROLE_KEYS = Object.keys(ROLE_DEFAULTS);

function effectiveRoles(cfg = CONFIG) {
  const out = { ...ROLE_DEFAULTS };
  const custom = cfg && cfg.roles;
  if (custom && typeof custom === 'object' && !Array.isArray(custom)) {
    for (const k of ROLE_KEYS) {
      if (typeof custom[k] === 'string' && AGENT_IDS.includes(custom[k])) out[k] = custom[k];
    }
  }
  return out;
}
function effectiveFlows(cfg = CONFIG) {
  const out = {};
  for (const [k, v] of Object.entries(FLOW_DEFAULTS)) out[k] = v.slice();
  const custom = cfg && cfg.workflows;
  if (custom && typeof custom === 'object' && !Array.isArray(custom)) {
    for (const [name, stages] of Object.entries(custom)) {
      if (!/^[a-zA-Z0-9_-]{1,40}$/.test(name)) continue;
      if (Array.isArray(stages) && stages.length && stages.every((s) => STAGE_IDS.includes(s))) out[name] = stages.slice();
    }
  }
  return out;
}
let ROLES = effectiveRoles();
const agentLabel = (a) => ({ claude: 'Claude', codex: 'Codex', dsh: 'DSH' }[a] || a);

/** 保存界面里改的角色与流程到 workbench.config.json(保留其它字段) */
function saveSettings(body) {
  if (!body || typeof body !== 'object') throw new Error('请求体必须是 JSON 对象');
  const rolesIn = body.roles;
  if (!rolesIn || typeof rolesIn !== 'object' || Array.isArray(rolesIn)) throw new Error('roles 必须是对象');
  for (const k of Object.keys(rolesIn)) {
    if (!(k in ROLE_DEFAULTS)) throw new Error(`未知角色: ${k}`);
  }
  const roles = {};
  for (const k of ROLE_KEYS) {
    const v = rolesIn[k];
    if (!AGENT_IDS.includes(v)) throw new Error(`角色 ${k} 必须是 ${AGENT_IDS.join(' / ')}`);
    roles[k] = v;
  }
  const flows = {};
  const wfIn = body.workflows === undefined ? {} : body.workflows;
  if (!wfIn || typeof wfIn !== 'object' || Array.isArray(wfIn)) throw new Error('workflows 必须是对象');
  const entries = Object.entries(wfIn);
  if (entries.length > 50) throw new Error('流程数量太多(最多 50 个)');
  for (const [name, stages] of entries) {
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(name)) throw new Error(`流程名 "${name}" 只能用字母、数字、短横线、下划线(最多 40 字)`);
    if (!Array.isArray(stages) || !stages.length || !stages.every((s) => STAGE_IDS.includes(s))) {
      throw new Error(`流程 ${name} 只能包含阶段: ${STAGE_IDS.join(' / ')}`);
    }
    flows[name] = stages.slice();
  }
  const next = { ...CONFIG, roles, workflows: flows };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2) + '\n');
  CONFIG = next;
  ROLES = effectiveRoles();
  return { roles: ROLES, flows: effectiveFlows() };
}
// 每个任务单独一条"正在跑"的记录:不同任务可以同时执行,同一任务不能重复跑
const runningJobs = new Set();

/**
 * 杀掉整棵进程树:hub.mjs 还会派生 DSH / Codex,只杀直接子进程会留下孙进程。
 * 返回 true 只代表 taskkill 成功;失败会记录明确日志并回退 child.kill()。
 */
function killTree(pid, child) {
  if (!pid) return false;
  const fallback = (reason) => {
    console.error(`[studio] 杀进程树失败 pid=${pid}:${reason}`);
    if (child) {
      try {
        if (child.exitCode !== null || child.signalCode !== null) {
          console.error(`[studio] 子进程已自行退出,killTree 未终止进程树 pid=${pid}`);
        } else {
          child.kill();
          console.error(`[studio] 已回退 child.kill() 终止直接子进程 pid=${pid}(孙进程可能残留)`);
        }
      } catch (err) {
        console.error(`[studio] child.kill() 也失败 pid=${pid}: ${err.message}`);
      }
    }
    return false;
  };
  try {
    if (process.platform === 'win32') {
      // stdio:'ignore' 避免受限环境里再开管道失败;taskkill 的输出这里用不到
      const r = spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], {
        stdio: 'ignore',
        windowsHide: true,
      });
      if (r.status === 0) return true;
      return fallback(`taskkill 退出码 ${r.status}${r.error ? `,${r.error.message}` : ''}`);
    }
    try { process.kill(-pid, 'SIGKILL'); } catch { process.kill(pid, 'SIGKILL'); }
    return true;
  } catch (err) {
    return fallback(`调用异常:${err.message}`);
  }
}

const charCount = (s) => [...String(s)].length;

const PROTECTED_DIRS = [
  'C:\\Windows',
  'C:\\Program Files',
  'C:\\Program Files (x86)',
  'C:\\ProgramData',
  'C:\\$Recycle.Bin',
];

/**
 * 取路径的真实位置。目标不存在时,找最近存在的祖先做 realpath,再把剩余层级拼回去,
 * 这样 junction / 符号链接 / 8.3 短名都按解析后的真实路径判断。
 */
function realPathOf(abs) {
  let cur = abs;
  const tail = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(cur);
      return tail.length ? path.resolve(real, ...tail) : path.resolve(real);
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(abs);
      tail.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

/** 用于比较的规范化小写路径;存在时优先用真实路径,解析失败则退回字面路径 */
function comparable(p) {
  try { return path.resolve(fs.realpathSync.native(p)).toLowerCase(); }
  catch { return path.resolve(p).toLowerCase(); }
}

function isInside(target, dir) {
  return target === dir || target.startsWith(dir + path.sep);
}

/** 创建目录前的安全校验:拒绝根目录、系统目录、用户目录本身和过浅的目录 */
function isSafeDir(abs) {
  const raw = String(abs || '');
  // Windows 扩展路径前缀会绕过普通路径规范化,先拒绝
  if (/^\\\\[?.]\\/.test(raw)) {
    throw new Error(`不支持扩展路径前缀(\\\\?\\ 或 \\\\.\\):${raw}`);
  }
  if (!raw || !path.isAbsolute(raw)) {
    throw new Error('目录必须是绝对路径,例如 C:\\ai\\proj');
  }
  const resolved = path.resolve(raw);
  const real = realPathOf(resolved);
  const lower = resolved.toLowerCase();
  const lowerReal = real.toLowerCase();
  const root = path.parse(resolved).root;
  const realRoot = path.parse(real).root;
  if (lower === path.resolve(root).toLowerCase() || lowerReal === path.resolve(realRoot).toLowerCase()) {
    throw new Error(`不能直接使用盘符根目录:${raw};请选一个项目子目录`);
  }
  for (const p of PROTECTED_DIRS) {
    const pl = comparable(p);
    if (isInside(lower, pl) || isInside(lowerReal, pl)) {
      throw new Error(`不能在系统保护目录内创建:${raw}`);
    }
  }
  for (const [name, v] of [
    ['USERPROFILE', process.env.USERPROFILE],
    ['APPDATA', process.env.APPDATA],
    ['LOCALAPPDATA', process.env.LOCALAPPDATA],
  ]) {
    if (!v) continue;
    const vl = comparable(v);
    if (lower === vl || lowerReal === vl) {
      throw new Error(`不能使用用户目录本身(${name}):${raw};请选它下面的项目目录`);
    }
  }
  // 层级按真实路径算:指向盘根或一级目录的 junction 不能靠字面路径蒙混过关
  const parts = real.slice(realRoot.length).split(path.sep).filter(Boolean);
  if (parts.length < 2) {
    throw new Error(`目录层级太浅:${raw};至少要用两级目录(如 C:\\ai\\proj)`);
  }
  return true;
}

/** 校验用户填写的字段,超限时说明是哪一项、上限多少 */
function validateFields(body) {
  const slug = String(body.slug ?? '').trim();
  if (slug) {
    const n = charCount(slug);
    if (n > 40) throw new Error(`任务名(slug)最多 40 个字符,当前 ${n} 个`);
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(slug)) {
      throw new Error('任务名只能用小写字母、数字、短横线,且必须以小写字母或数字开头');
    }
  }
  const title = String(body.title ?? body.name ?? '').trim();
  const nt = charCount(title);
  if (nt > 80) throw new Error(`标题(title)最多 80 个字符,当前 ${nt} 个`);
  const goal = String(body.goal ?? '').trim();
  const ng = charCount(goal);
  if (ng > 500) throw new Error(`目标(goal)最多 500 个字符,当前 ${ng} 个`);
  const criteria = String(body.criteria ?? '');
  const nc = charCount(criteria);
  if (nc > 4000) throw new Error(`验收标准(criteria)最多 4000 个字符,当前 ${nc} 个`);
  for (const [key, label, limit] of [
    ['background', '背景与约束', 4000],
    ['deliverables', '交付物', 4000],
    ['outOfScope', '明确不做的事', 4000],
    ['toConfirm', '待确认', 4000],
  ]) {
    const n = charCount(String(body[key] ?? ''));
    if (n > limit) throw new Error(`${label}(${key})最多 ${limit} 个字符,当前 ${n} 个`);
  }
}

/** 报告必须真的写出来了才算数,空文件/只写几个字不能当交付 */
function validReport(file) {
  try {
    return fs.existsSync(file) && fs.statSync(file).isFile() && fs.statSync(file).size > 20;
  } catch { return false; }
}

/** 判定只认行首的「判定: PASS/FAIL」,正文里出现 PASS/FAIL 不算 */
function parseVerdict(text) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:#{1,6}\s*)?(?:\*\*)?\s*判定\s*[:：]\s*(?:\*\*)?\s*(PASS|FAIL)\b/i);
    if (m) return m[1].toUpperCase();
  }
  return null;
}

function jobList() {
  if (!fs.existsSync(JOBS_DIR)) return [];
  return fs.readdirSync(JOBS_DIR)
    .map((d) => {
      const f = path.join(JOBS_DIR, d, 'status.json');
      if (!fs.existsSync(f)) return null;
      let st;
      try { st = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
      // 列表里直接显示审查结论,免得点进去才知道 PASS 还是 FAIL
      try {
        const text = fs.readFileSync(path.join(JOBS_DIR, d, '20-review.md'), 'utf8');
        st.verdict = parseVerdict(text);
      } catch { st.verdict = null; }
      return st;
    })
    .filter(Boolean)
    .sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (c) => {
      if (settled) return;
      data += c;
      if (data.length > 1e6) { fail(new Error('请求过大')); req.destroy(); }
    });
    req.on('end', () => {
      if (settled) return;
      let body;
      try { body = data ? JSON.parse(data) : {}; } catch { return fail(new Error('JSON 格式错误')); }
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        return fail(new Error('请求体必须是 JSON 对象'));
      }
      settled = true;
      resolve(body);
    });
    req.on('error', (err) => fail(err));
  });
}

function pickDirectory() {
  const ps = [
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms | Out-Null',
    '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
    "$d.Description = '选择工作区目录(不存在也没关系,会新建)'",
    '$d.ShowNewFolderButton = $true',
    "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $d.SelectedPath }",
  ].join('\n');
  const r = spawnSync('powershell', ['-NoProfile', '-STA', '-Command', ps], { encoding: 'utf8' });
  return (r.stdout || '').trim();
}

/** 把界面里填的规格字段写进模板,替换掉占位符 */
function fillSpec(jobId, body = {}) {
  const f = path.join(JOBS_DIR, jobId, '00-spec.md');
  if (!fs.existsSync(f)) return '';
  let s = fs.readFileSync(f, 'utf8');
  const notes = [];
  const lines = (v) => String(v ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);

  const goal = String(body.goal ?? '').trim();
  if (goal && s.includes(PLACEHOLDER)) {
    s = s.replace(PLACEHOLDER, goal);
    notes.push('目标');
  }

  // 模板里这几节都用单个 "-" 占位;用户填了内容就换成列表
  const section = (heading, raw) => {
    const items = lines(raw);
    if (!items.length) return;
    const head = `## ${heading}\n-`;
    if (!s.includes(head)) return;
    s = s.replace(head, `## ${heading}\n${items.map((x) => `- ${x}`).join('\n')}`);
    notes.push(`${heading} ${items.length} 条`);
  };
  section('背景与约束', body.background);
  section('交付物(写到绝对路径)', body.deliverables);
  section('明确不做的事', body.outOfScope);
  section('待确认', body.toConfirm);

  const criteria = lines(body.criteria);
  if (criteria.length) {
    const block = criteria.map((x, i) => `${i + 1}. ${x.replace(/^\d+[.、]\s*/, '')}`).join('\n');
    const before = s;
    s = s.replace('## 验收标准\n1.\n2.\n', `## 验收标准\n${block}\n`);
    if (s !== before) notes.push(`验收标准 ${criteria.length} 条`);
  }

  if (notes.length) fs.writeFileSync(f, s);
  return notes.length ? `已写入:${notes.join('、')}` : '';
}

function create(body) {
  const dir = String(body.dir || '').trim();
  if (!dir) throw new Error('还没选目录');
  if (!path.isAbsolute(dir)) throw new Error('目录必须是绝对路径,例如 C:\\ai\\proj');
  const abs = path.resolve(dir);
  validateFields(body);
  isSafeDir(abs);
  const steps = [];

  const existed = fs.existsSync(abs);
  if (existed) {
    if (!fs.statSync(abs).isDirectory()) throw new Error(`目标路径不是目录:${abs}`);
  } else {
    const parent = path.dirname(abs);
    if (!fs.existsSync(parent)) {
      throw new Error(`父目录不存在:${parent};请先创建父目录,再重试`);
    }
    if (!fs.statSync(parent).isDirectory()) throw new Error(`父路径不是目录:${parent}`);
    fs.mkdirSync(abs);
  }
  steps.push({ name: existed ? '目录已存在' : '已创建目录', ok: true, out: abs });

  if (abs === ROOT) {
    steps.push({ name: '目录就是交接台,跳过登记', ok: true, out: '' });
  } else {
    const init = runHub(['init', abs]);
    steps.push({
      name: '登记协作说明',
      ok: init.status === 0,
      out: ((init.stdout || '') + (init.stderr || '')).trim(),
    });
  }

  let jobId = null;
  const slug = String(body.slug || '').trim();
  if (slug) {
    const title = String(body.title || '').trim() || String(body.name || '').trim() || slug;
    const r = runHub(['new', slug, title, '--project', abs]);
    const m = (r.stdout || '').match(/已创建 (\S+)/);
    jobId = m ? m[1] : null;
    steps.push({ name: '创建任务', ok: r.status === 0 && !!jobId, out: (r.stdout || '').trim() });
    if (jobId) {
      const filled = fillSpec(jobId, body);
      if (filled) steps.push({ name: '写入目标与验收标准', ok: true, out: filled });
    }
  }

  return { steps, jobId, dir: abs };
}

/** 把子进程输出按行推给浏览器 */
function streamChild(args, send, tag, timeoutMs = 15 * 60 * 1000) {
  return new Promise((resolve) => {
    // stdin 必须显式 ignore:codex 发现 stdin 是管道时会一直等输入
    const child = spawn(process.execPath, [HUB, ...args], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, DEEPSEEK_API_KEY: API_KEY },
    });
    const feed = (stream) => {
      let buf = '';
      stream.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).replace(/\r$/, '');
          buf = buf.slice(i + 1);
          if (line.trim()) send({ phase: 'log', step: tag, line });
        }
      });
      stream.on('end', () => { if (buf.trim()) send({ phase: 'log', step: tag, line: buf }); });
    };
    feed(child.stdout);
    feed(child.stderr);
    const killer = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      console.log(`[studio] ${tag} 超时(15 分钟),终止进程树 pid=${child.pid}`);
      const ok = killTree(child.pid, child);
      send({ phase: 'log', step: tag, line: ok
        ? '[studio] 子进程超时(15 分钟),已终止整棵进程树'
        : '[studio] 子进程超时(15 分钟),taskkill 失败,已尝试回退 child.kill()(见控制台日志)' });
    }, timeoutMs);
    const finish = (code) => {
      clearTimeout(killer);
      resolve(code);
    };
    child.on('close', (code) => finish(code));
    child.on('error', () => finish(-1));
  });
}

function runJob(res, jobId, mode = 'auto') {
  const wantDsh = mode !== 'review';
  const wantReview = mode !== 'dsh';
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  // 浏览器刷新/关页只代表看不到日志,不代表用户要取消任务。
  // 继续把实现和审查跑完、把状态写回磁盘,下次打开界面就能看到结果。
  let clientGone = false;
  let finished = false;
  const send = (o) => {
    if (clientGone || finished) return;
    try { res.write(`data: ${JSON.stringify(o)}\n\n`); } catch { clientGone = true; }
  };
  const done = () => {
    if (clientGone) return;
    try { res.end(); } catch { /* 已断开 */ }
  };

  const dir = path.join(JOBS_DIR, jobId);
  if (!/^[A-Za-z0-9._-]+$/.test(jobId) || !fs.existsSync(path.join(dir, 'status.json'))) {
    send({ phase: 'error', message: '找不到这个任务' }); return done();
  }
  if (runningJobs.has(jobId)) {
    send({ phase: 'error', message: `这个任务正在执行(${jobId}),等它结束` }); return done();
  }
  const specPath = path.join(dir, '00-spec.md');
  if (!fs.existsSync(specPath) || fs.readFileSync(specPath, 'utf8').includes(PLACEHOLDER)) {
    send({ phase: 'error', message: '规格还没填:00-spec.md 还是空模板,先写好目标和验收标准' }); return done();
  }

  let st;
  try { st = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8')); } catch {
    send({ phase: 'error', message: 'status.json 读取失败,无法执行' }); return done();
  }
  if (st.project) {
    // 不只看存在:指向普通文件、权限失败等都要当成"工作目录已被删除"
    let dirOk = false;
    try { dirOk = fs.statSync(st.project).isDirectory(); } catch { dirOk = false; }
    if (!dirOk) {
      send({ phase: 'error', message: `工作目录已被删除:${st.project}` }); return done();
    }
  }

  runningJobs.add(jobId);
  res.on('close', () => {
    if (finished) return;
    clientGone = true;
    console.log(`[studio] 客户端已断开:${jobId},任务继续在后台跑,完成后状态会写回磁盘`);
  });

  (async () => {
    try {
      if (st.state === 'draft') {
        const r = runHub(['set', jobId, 'ready', '--owner', 'dsh']);
        if (r.status !== 0) throw new Error(`改状态失败:${(r.stderr || '').trim() || '未知错误'}`);
      }

      const implPath = path.join(dir, '10-impl.md');
      const reviewPath = path.join(dir, '20-review.md');

      // 已经交付过(状态 impl)且文件有效,就直接进审查,不重复烧一轮
      const delivered = st.state === 'impl' && validReport(implPath);
      if (!wantDsh) {
        if (!validReport(implPath)) {
          send({ phase: 'error', message: '还没有有效的 10-impl.md,不能只重跑审查' });
          return;
        }
        send({ phase: 'step', step: 'skip', message: '只重跑审查,跳过实现' });
      } else if (delivered) {
        send({ phase: 'step', step: 'skip', message: '已有交付物,跳过 DSH,直接审查' });
      } else {
        send({ phase: 'step', step: 'dsh', message: `${agentLabel(ROLES.implementer)} 开始实现(通常 1~3 分钟)` });
        const c1 = await streamChild(['dsh', jobId], send, 'dsh');
        if (!validReport(implPath)) {
          if (fs.existsSync(implPath)) {
            try {
              fs.unlinkSync(implPath);
              console.log(`[studio] 删除无效交付物(不存在或 ≤20 字节):${implPath}`);
            } catch (err) {
              console.error(`[studio] 删除无效交付物失败:${implPath}: ${err.message}`);
            }
          }
          send({ phase: 'error', message: 'DSH 没有交付有效的 10-impl.md(文件需大于 20 字节),看上面的日志' });
          return;
        }
        if (c1 !== 0) {
          // 交付说明有效说明文件已经落盘,DSH 可能只是超时被终止或收尾出错。
          // 保留成果继续走审查,总比把做完的工作丢掉好。
          send({ phase: 'log', step: 'dsh', line: `[studio] DSH 退出码 ${c1},但 10-impl.md 有效,继续下一步(请核对日志)` });
        }
      }

      // 兜底:DSH 忘了执行 hub set 时,状态会停在 ready/revise,列表看起来像没更新。
      try {
        const cur = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8'));
        if (cur.state === 'draft' || cur.state === 'ready' || cur.state === 'revise') {
        const r = runHub(['set', jobId, 'impl', '--owner', ROLES.reviewer]);
          send({ phase: 'log', step: 'dsh', line: r.status === 0
            ? `[studio] 状态已补记为 impl(原 ${cur.state})`
            : `[studio] 状态补记失败:${(r.stderr || '').trim()}` });
        }
      } catch { /* 状态读不了就交给后面的审查结果 */ }

      if (!wantReview) {
        send({ phase: 'done', jobId, verdict: null, note: 'DSH 已交付,等待审查' });
        return;
      }

      // 记下审查前的状态:审查失败时要把 hub 可能写成的 reviewed 退回去
      let beforeReview = null;
      try { beforeReview = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8')); } catch { /* 忽略 */ }

      send({ phase: 'step', step: 'review', message: `${agentLabel(ROLES.reviewer)} 开始审查` });
      const c2 = await streamChild(['review', jobId], send, 'review');
      if (!validReport(reviewPath)) {
        let cur = null;
        try { cur = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8')); } catch { /* 忽略 */ }
        if (cur && cur.state === 'reviewed') {
          const targetState = beforeReview && beforeReview.state && beforeReview.state !== 'reviewed'
            ? beforeReview.state : 'impl';
          const targetOwner = (beforeReview && beforeReview.owner) || 'dsh';
          const r = runHub(['set', jobId, targetState, '--owner', targetOwner]);
          console.log(r.status === 0
            ? `[studio] 20-review.md 无效,状态已从 reviewed 恢复为 ${targetState}`
            : `[studio] 20-review.md 无效,恢复状态失败:${(r.stderr || '').trim()}`);
        }
        send({ phase: 'error', message: 'Codex 没有交付有效的 20-review.md(文件需大于 20 字节),看上面的日志' });
        return;
      }
      if (c2 !== 0) {
        send({ phase: 'error', message: `Codex 退出码 ${c2},审查未完成,看上面的日志` }); return;
      }

      const report = fs.readFileSync(reviewPath, 'utf8');
      const verdict = parseVerdict(report);
      send({ phase: 'done', jobId, verdict: verdict || 'UNKNOWN' });
    } catch (err) {
      send({ phase: 'error', message: err.message });
    } finally {
      finished = true;
      runningJobs.delete(jobId);
      done();
    }
  })();
}

/** 跑任意流程名(workbench.config.json 里的 workflows,或逗号分隔的阶段列表),结果通过 SSE 推给界面 */
function runFlowJob(res, jobId, flowName) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  let clientGone = false;
  let finished = false;
  const send = (o) => {
    if (clientGone || finished) return;
    try { res.write(`data: ${JSON.stringify(o)}\n\n`); } catch { clientGone = true; }
  };
  const done = () => {
    if (clientGone) return;
    try { res.end(); } catch { /* 已断开 */ }
  };
  const dir = path.join(JOBS_DIR, jobId);
  if (!/^[A-Za-z0-9._-]+$/.test(jobId) || !fs.existsSync(path.join(dir, 'status.json'))) {
    send({ phase: 'error', message: '找不到这个任务' }); return done();
  }
  if (!/^[a-zA-Z0-9_,-]+$/.test(flowName)) {
    send({ phase: 'error', message: '流程名不合法' }); return done();
  }
  if (runningJobs.has(jobId)) {
    send({ phase: 'error', message: `这个任务正在执行(${jobId}),等它结束` }); return done();
  }
  runningJobs.add(jobId);
  res.on('close', () => {
    if (finished) return;
    clientGone = true;
    console.log(`[studio] 客户端已断开:${jobId},流程继续在后台跑,完成后状态会写回磁盘`);
  });
  (async () => {
    try {
      send({ phase: 'step', step: 'run', message: `流程 ${flowName} 开始` });
      // 一条流程里可能串好几个 agent,给足 45 分钟;单阶段超时由 hub 自己控制
      const code = await streamChild(['run', jobId, '--flow', flowName], send, 'run', 45 * 60 * 1000);
      let st = {};
      try { st = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8')); } catch { /* 忽略 */ }
      let verdict = null;
      try { verdict = parseVerdict(fs.readFileSync(path.join(dir, '20-review.md'), 'utf8')); } catch { /* 忽略 */ }
      if (code !== 0) {
        send({ phase: 'error', message: `流程 ${flowName} 退出码 ${code},看上面的日志(当前状态 ${st.state || '?'})` });
        return;
      }
      if (st.state === 'accepted' || st.state === 'revise' || st.state === 'rejected') {
        send({ phase: 'done', jobId, decision: st.state, state: st.state, verdict, note: `流程 ${flowName} 完成` });
      } else {
        send({ phase: 'done', jobId, state: st.state || null, verdict, note: `流程 ${flowName} 完成` });
      }
    } catch (err) {
      send({ phase: 'error', message: err.message });
    } finally {
      finished = true;
      runningJobs.delete(jobId);
      done();
    }
  })();
}

/** 把裁决权交给裁决方(roles.judge),并真正调起它裁决;结果通过 SSE 推给界面 */
function runJudge(res, jobId) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  // 同 runJob:关页不等于取消,裁决继续跑完并写回 90-decision.md。
  let clientGone = false;
  let finished = false;
  const send = (o) => {
    if (clientGone || finished) return;
    try { res.write(`data: ${JSON.stringify(o)}\n\n`); } catch { clientGone = true; }
  };
  const done = () => {
    if (clientGone) return;
    try { res.end(); } catch { /* 已断开 */ }
  };

  const dir = path.join(JOBS_DIR, jobId);
  if (!/^[A-Za-z0-9._-]+$/.test(jobId) || !fs.existsSync(path.join(dir, 'status.json'))) {
    send({ phase: 'error', message: '找不到这个任务' }); return done();
  }
  if (runningJobs.has(jobId)) {
    send({ phase: 'error', message: `这个任务正在执行(${jobId}),等它结束` }); return done();
  }
  let st;
  try { st = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8')); } catch {
    send({ phase: 'error', message: 'status.json 读取失败,无法裁决' }); return done();
  }
  if (st.state !== 'reviewed') {
    send({ phase: 'error', message: `只有「待裁决」状态才能交给裁决方,当前是 ${st.state}` }); return done();
  }
  for (const f of ['00-spec.md', '10-impl.md', '20-review.md']) {
    if (!validReport(path.join(dir, f))) {
      send({ phase: 'error', message: `缺少有效的 ${f},不能自动裁决` }); return done();
    }
  }

  runningJobs.add(jobId);
  res.on('close', () => {
    if (finished) return;
    clientGone = true;
    console.log(`[studio] 客户端已断开:${jobId},裁决继续在后台跑,完成后结果会写回磁盘`);
  });

  (async () => {
    try {
      send({ phase: 'step', step: 'delegate', message: `已把裁决权交给 ${agentLabel(ROLES.judge)}` });
      const d = runHub(['delegate', jobId]);
      if (d.status !== 0) throw new Error((d.stderr || '').trim() || '标记委托失败');

      send({ phase: 'step', step: 'judge', message: `${agentLabel(ROLES.judge)} 正在裁决(通常 30~90 秒)` });
      const code = await streamChild(['judge', jobId], send, 'claude');
      if (code !== 0) {
        send({ phase: 'error', message: `${agentLabel(ROLES.judge)} 退出码 ${code},裁决未完成;任务仍是「待裁决」,可以手动 decide 或换配置重试` });
        return;
      }

      let after = {};
      try { after = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8')); } catch { /* 忽略 */ }
      const label = { accepted: '接受', revise: '打回重修', rejected: '放弃' }[after.state] || after.state;
      send({ phase: 'done', jobId, decision: after.state, verdict: null, note: `裁决:${label}` });
    } catch (err) {
      send({ phase: 'error', message: err.message });
    } finally {
      finished = true;
      runningJobs.delete(jobId);
      done();
    }
  })();
}

function json(res, code, obj) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': buf.length,
    'cache-control': 'no-store',
  });
  res.end(buf);
}

async function handler(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const t = url.searchParams.get('t') || req.headers['x-hub-token'];

  if (url.pathname === '/') {
    const html = Buffer.from(PAGE, 'utf8');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(html);
  }

  if (t !== TOKEN) return json(res, 403, { ok: false, error: '令牌无效,请从启动窗口重新打开界面' });

  try {
    if (url.pathname === '/api/jobs' && req.method === 'GET') {
      return json(res, 200, { ok: true, jobs: jobList(), root: ROOT });
    }
    if (url.pathname === '/api/projects' && req.method === 'GET') {
      const seen = new Map();
      for (const j of jobList()) {
        if (!j.project) continue;
        seen.set(j.project, (seen.get(j.project) || 0) + 1);
      }
      try {
        const listed = JSON.parse(fs.readFileSync(path.join(ROOT, 'workspaces.json'), 'utf8'));
        if (Array.isArray(listed)) {
          for (const w of listed) {
            if (w && w.path && !seen.has(w.path)) seen.set(w.path, 0);
          }
        }
      } catch { /* 还没有登记表 */ }

      // 目录已经不存在的登记不再展示,免得下拉里全是死链
      const alive = new Map();
      for (const [p, n] of seen) {
        let ok = false;
        try { ok = fs.statSync(p).isDirectory(); } catch { ok = false; }
        if (ok) alive.set(p, n);
      }
      const projects = [...alive].map(([p, n]) => ({ path: p, count: n })).sort((a, b) => a.path.localeCompare(b.path));
      return json(res, 200, { ok: true, projects });
    }
    if (url.pathname === '/api/meta' && req.method === 'GET') {
      return json(res, 200, {
        ok: true,
        roles: ROLES,
        flows: effectiveFlows(),
        defaults: { roles: ROLE_DEFAULTS, flows: FLOW_DEFAULTS },
        agents: AGENT_IDS,
        stages: STAGE_IDS,
      });
    }
    if (url.pathname === '/api/settings' && req.method === 'POST') {
      const body = await readBody(req);
      const saved = saveSettings(body);
      return json(res, 200, { ok: true, ...saved });
    }
    if (url.pathname === '/api/pick' && req.method === 'POST') {
      const dir = pickDirectory();
      return json(res, 200, { ok: true, dir });
    }
    if (url.pathname === '/api/create' && req.method === 'POST') {
      const body = await readBody(req);
      return json(res, 200, { ok: true, ...create(body) });
    }
    if (url.pathname === '/api/run' && req.method === 'POST') {
      const body = await readBody(req);
      if (typeof body.flow === 'string' && body.flow) {
        return runFlowJob(res, String(body.jobId || ''), body.flow);
      }
      const mode = ['auto', 'dsh', 'review'].includes(body.mode) ? body.mode : 'auto';
      return runJob(res, String(body.jobId || ''), mode);
    }
    if (url.pathname === '/api/job' && req.method === 'GET') {
      const id = url.searchParams.get('id') || '';
      if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error('任务 id 不合法');
      const dir = path.join(JOBS_DIR, id);
      if (!fs.existsSync(path.join(dir, 'status.json'))) throw new Error('找不到这个任务');
      let status = null;
      try { status = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8')); } catch { /* 忽略 */ }
      const files = {};
      for (const [k, name] of [['spec', '00-spec.md'], ['impl', '10-impl.md'], ['review', '20-review.md'], ['decision', '90-decision.md']]) {
        const f = path.join(dir, name);
        if (!fs.existsSync(f)) { files[k] = null; continue; }
        const text = fs.readFileSync(f, 'utf8');
        files[k] = text.length > 30000 ? text.slice(0, 30000) + '\n\n…(已截断)' : text;
      }
      return json(res, 200, { ok: true, status, files });
    }
    if (url.pathname === '/api/history' && req.method === 'GET') {
      const id = url.searchParams.get('id') || '';
      if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error('任务 id 不合法');
      const hroot = path.join(JOBS_DIR, id, 'history');
      if (!fs.existsSync(path.join(JOBS_DIR, id, 'status.json'))) throw new Error('找不到这个任务');
      const snapshots = [];
      if (fs.existsSync(hroot)) {
        const names = fs.readdirSync(hroot, { withFileTypes: true })
          .filter((d) => d.isDirectory()).map((d) => d.name).sort();
        for (const name of names) {
          const sdir = path.join(hroot, name);
          const files = {};
          for (const [k, file] of [['spec', '00-spec.md'], ['impl', '10-impl.md'], ['review', '20-review.md'],
            ['decision', '90-decision.md'], ['status', 'status.json']]) {
            const f = path.join(sdir, file);
            if (!fs.existsSync(f)) continue;
            const text = fs.readFileSync(f, 'utf8');
            files[k] = text.length > 30000 ? text.slice(0, 30000) + '\n\n…(已截断)' : text;
          }
          const m = name.match(/-(design|implement|review|judge)(?:-\d+)?$/);
          snapshots.push({ name, stage: m ? m[1] : '', files });
        }
      }
      return json(res, 200, { ok: true, snapshots });
    }
    if (url.pathname === '/api/archive' && req.method === 'POST') {
      const body = await readBody(req);
      const id = String(body.jobId || '');
      if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error('任务 id 不合法');
      if (runningJobs.has(id)) throw new Error('这个任务正在执行,先等它结束');
      const from = path.join(JOBS_DIR, id);
      if (!fs.existsSync(from)) throw new Error('找不到这个任务');
      const trash = path.join(JOBS_DIR, '_archive');
      fs.mkdirSync(trash, { recursive: true });
      let target = path.join(trash, id);
      let n = 2;
      while (fs.existsSync(target)) target = path.join(trash, `${id}-${n++}`);
      fs.renameSync(from, target);
      return json(res, 200, { ok: true, to: target });
    }
    if (url.pathname === '/api/decide' && req.method === 'POST') {
      const body = await readBody(req);
      const id = String(body.jobId || '');
      const action = String(body.action || '');
      const reason = String(body.reason || '').trim();
      if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error('任务 id 不合法');
      if (!['accept', 'revise', 'reject'].includes(action)) throw new Error('动作只能是 accept / revise / reject');

      // 先看审查结论:接受 FAIL 必须写理由
      let verdict = 'UNKNOWN';
      try {
        const text = fs.readFileSync(path.join(JOBS_DIR, id, '20-review.md'), 'utf8');
        verdict = parseVerdict(text) || 'UNKNOWN';
      } catch { /* 没有审查报告 */ }
      if (action === 'accept' && verdict === 'FAIL' && !reason) {
        return json(res, 200, { ok: false, needReason: true, verdict, error: '审查结论是 FAIL,接受需要写明理由' });
      }

      const args = ['decide', id, action, '--by', '人工(工作台)'];
      if (reason) args.push('--reason', reason);
      const r = runHub(args);
      if (r.status !== 0) throw new Error((r.stderr || '').trim() || '裁决失败');
      return json(res, 200, { ok: true, verdict, out: (r.stdout || '').trim() });
    }
    if (url.pathname === '/api/judge' && req.method === 'POST') {
      const body = await readBody(req);
      return runJudge(res, String(body.jobId || ''));
    }
    if (url.pathname === '/api/delegate' && req.method === 'POST') {
      const body = await readBody(req);
      const id = String(body.jobId || '');
      if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error('任务 id 不合法');
      const r = runHub(['delegate', id]);
      if (r.status !== 0) throw new Error((r.stderr || '').trim() || '标记失败');
      return json(res, 200, { ok: true, out: (r.stdout || '').trim() });
    }
    // 注意:没有 /api/set 这类"直接改状态"的接口。
    // 所有裁决都必须走 /api/decide,以便留下 90-decision.md。
    return json(res, 404, { ok: false, error: '没有这个接口' });
  } catch (err) {
    return json(res, 400, { ok: false, error: err.message });
  }
}

const server = http.createServer((req, res) => {
  handler(req, res).catch((err) => {
    if (res.headersSent) { try { res.end(); } catch { /* 忽略 */ } return; }
    json(res, 500, { ok: false, error: err.message });
  });
});

server.listen(0, '127.0.0.1', () => {
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}/?t=${TOKEN}`;
  console.log('');
  console.log('  三方协作 · 新建工作区 · v0.2');
  console.log(`  界面地址: ${url}`);
  console.log('  关掉这个窗口就停止服务。');
  if (!API_KEY) {
    console.log(`  ⚠ 没有 ${KEY_ENV}:可以创建任务;使用 dsh 执行器时不可用(先在环境变量里设置后重启)`);
  }
  console.log('');
  if (!process.env.HUB_NO_BROWSER) {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
  }
});

const UI_FILE = path.join(ROOT, 'bin', 'ui.html');
const PAGE = fs.readFileSync(UI_FILE, 'utf8');

process.on('SIGINT', () => { server.close(); process.exit(0); });
