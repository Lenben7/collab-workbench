#!/usr/bin/env node
/**
 * collab-workbench · 工作台迁移与配置脚本(无第三方依赖,Node 18+)
 *
 *   node scripts/setup.mjs doctor   [--root DIR]
 *   node scripts/setup.mjs install  [--root DIR] [--force] [--with-jobs]
 *          [--api-key-env NAME] [--dsh-root DIR] [--dsh-exe FILE] [--dsh-cli-js FILE] [--codex-exe FILE]
 *   node scripts/setup.mjs configure [--root DIR] [同上路径参数]
 *   node scripts/setup.mjs sync     [--from DIR]
 *   node scripts/setup.mjs export   [--out FILE] [--from DIR] [--root DIR] [--with-jobs] [--include-archive]
 *   node scripts/setup.mjs config   show | set <key> <value>
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = path.join(SKILL_DIR, 'assets', 'workbench');
const ASSET_JOBS = path.join(SKILL_DIR, 'assets', 'jobs');
const ASSET_EXAMPLE = path.join(SKILL_DIR, 'assets', 'example');
const SKILL_CONFIG = path.join(SKILL_DIR, 'config.json');
const DEFAULT_ROOT = process.platform === 'win32'
  ? 'C:\\AI_Project\\collab'
  : path.join(os.homedir(), 'AI_Project', 'collab');
const DOC_FILES = ['AGENTS.md', 'README.md', 'SECURITY.md', 'CLAUDE.md'];
const CONFIG_KEYS = ['workbenchRoot', 'apiKeyEnv', 'dshRoot', 'dshExe', 'dshCliJs', 'codexExe'];
const BOOL_FLAGS = ['force', 'with-jobs', 'include-archive'];

const die = (msg) => { console.error(msg); process.exit(1); };
const ok = (v) => (v ? '✓' : '⚠');

function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { o._.push(a); continue; }
    const key = a.slice(2);
    if (BOOL_FLAGS.includes(key)) { o[key] = true; continue; }
    const v = argv[++i];
    if (v === undefined) die(`--${key} 后面缺少值`);
    o[key] = v;
  }
  return o;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function readSkillConfig() {
  const c = readJson(SKILL_CONFIG, {});
  return c && typeof c === 'object' && !Array.isArray(c) ? c : {};
}
function saveSkillConfig(cfg) {
  fs.mkdirSync(path.dirname(SKILL_CONFIG), { recursive: true });
  fs.writeFileSync(SKILL_CONFIG, JSON.stringify(cfg, null, 2) + '\n');
}

function resolveRoot(arg) {
  const cfg = readSkillConfig();
  const raw = String(arg || cfg.workbenchRoot || DEFAULT_ROOT);
  if (!path.isAbsolute(raw)) die(`工作台目录必须是绝对路径:${raw}`);
  return path.resolve(raw);
}

/** 安装位置防护:盘符根、系统目录、层级太浅都拒绝 */
function assertSafeRoot(root) {
  const parsed = path.parse(root);
  if (parsed.root === root) die(`不能直接使用盘符根目录:${root}`);
  const parts = root.slice(parsed.root.length).split(/[\\/]/).filter(Boolean);
  if (parts.length < 2) die(`目录层级太浅:${root};至少两级,例如 C:\\AI_Project\\collab`);
  if (process.platform === 'win32') {
    const lower = root.toLowerCase();
    for (const p of ['c:\\windows', 'c:\\program files', 'c:\\program files (x86)', 'c:\\programdata']) {
      if (lower === p || lower.startsWith(p + '\\')) die(`不能安装到系统目录:${root}`);
    }
    const home = String(process.env.USERPROFILE || '').toLowerCase();
    if (home && lower === home) die(`不能直接使用用户目录本身:${root}`);
  }
}

function countFiles(dir) {
  let n = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else n++;
    }
  };
  try { walk(dir); } catch { /* 忽略 */ }
  return n;
}
function countJobs(dir) {
  try {
    return fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, 'status.json'))).length;
  } catch { return 0; }
}

/* ---------------- sync:现有工作台 → skill 快照 ---------------- */

function cmdSync(o) {
  const src = path.resolve(String(o.from || readSkillConfig().workbenchRoot || DEFAULT_ROOT));
  if (!fs.existsSync(path.join(src, 'bin', 'hub.mjs'))) {
    die(`不像工作台目录(缺 bin/hub.mjs):${src}\n用 --from 指定现有工作台`);
  }
  fs.rmSync(ASSETS, { recursive: true, force: true });
  fs.mkdirSync(ASSETS, { recursive: true });
  fs.cpSync(path.join(src, 'bin'), path.join(ASSETS, 'bin'), { recursive: true });
  for (const f of DOC_FILES) {
    const p = path.join(src, f);
    if (fs.existsSync(p)) fs.copyFileSync(p, path.join(ASSETS, f));
  }
  console.log(`已同步工作台代码到 skill:${ASSETS}`);
  console.log(`来源:${src}(${countFiles(ASSETS)} 个文件)`);
  console.log('提示:任务记录不在快照里,导出时加 --with-jobs 才会带上。');
}

/* ---------------- install:skill 快照 → 新设备 ---------------- */

function writeWorkbenchConfig(root, o) {
  const file = path.join(root, 'workbench.config.json');
  const cfg = readJson(file, {});
  const map = {
    apiKeyEnv: 'api-key-env',
    dshRoot: 'dsh-root',
    dshExe: 'dsh-exe',
    dshCliJs: 'dsh-cli-js',
    codexExe: 'codex-exe',
  };
  for (const [key, flag] of Object.entries(map)) {
    if (o[flag] !== undefined) cfg[key] = String(o[flag]).trim();
  }
  if (!cfg.apiKeyEnv) cfg.apiKeyEnv = 'DEEPSEEK_API_KEY';
  if (!/^[A-Z_][A-Z0-9_]*$/.test(cfg.apiKeyEnv)) die(`API key 变量名不合法:${cfg.apiKeyEnv}`);
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
  return cfg;
}

function copyJobs(srcDir, destDir, overwrite) {
  if (!fs.existsSync(srcDir)) return 'skill 里没有任务记录(导出时没加 --with-jobs)';
  fs.mkdirSync(destDir, { recursive: true });
  const ids = fs.readdirSync(srcDir).filter((d) => fs.existsSync(path.join(srcDir, d, 'status.json')));
  let copied = 0, skipped = 0;
  for (const id of ids) {
    const to = path.join(destDir, id);
    if (fs.existsSync(to) && !overwrite) { skipped++; continue; }
    fs.rmSync(to, { recursive: true, force: true });
    fs.cpSync(path.join(srcDir, id), to, { recursive: true });
    copied++;
  }
  return `任务记录 ${copied} 个${skipped ? `(已存在跳过 ${skipped} 个)` : ''}`;
}

function cmdInstall(o) {
  if (!fs.existsSync(path.join(ASSETS, 'bin', 'hub.mjs'))) {
    die('skill 里没有工作台快照。先在有工作台的设备上运行:node scripts/setup.mjs sync --from <工作台目录>');
  }
  const root = resolveRoot(o.root);
  assertSafeRoot(root);
  if (fs.existsSync(path.join(root, 'bin', 'hub.mjs')) && !o.force) {
    die(`目标已有工作台:${root}\n确认要覆盖代码和文档再加 --force(jobs 不会被删除)`);
  }
  fs.mkdirSync(root, { recursive: true });
  fs.cpSync(ASSETS, root, { recursive: true, force: true });
  if (fs.existsSync(ASSET_EXAMPLE)) {
    fs.cpSync(ASSET_EXAMPLE, path.join(root, 'example'), { recursive: true, force: true });
  }
  fs.mkdirSync(path.join(root, 'jobs'), { recursive: true });
  const wb = writeWorkbenchConfig(root, o);
  const jobsMsg = o['with-jobs']
    ? copyJobs(ASSET_JOBS, path.join(root, 'jobs'), !!o.force)
    : '未带任务记录(加 --with-jobs 可装上自带示例任务)';
  saveSkillConfig({ ...readSkillConfig(), workbenchRoot: root });

  console.log(`工作台已安装到:${root}`);
  console.log(`  API key 变量:${wb.apiKeyEnv}`);
  console.log(`  ${jobsMsg}`);
  console.log('');
  console.log('下一步:');
  console.log(`  1) 设置 API key(用户环境变量,新开终端生效):setx ${wb.apiKeyEnv} "sk-..."`);
  console.log(`  2) 体检:node "${path.join(SKILL_DIR, 'scripts', 'setup.mjs')}" doctor --root "${root}"`);
  console.log(`  3) 启动界面:双击 ${path.join(root, 'bin', 'studio.cmd')}`);
}

/* ---------------- configure:只改现有工作台的配置 ---------------- */

function cmdConfigure(o) {
  const root = resolveRoot(o.root);
  if (!fs.existsSync(path.join(root, 'bin', 'hub.mjs'))) die(`目标不是工作台(缺 bin/hub.mjs):${root}`);
  const cfg = writeWorkbenchConfig(root, o);
  saveSkillConfig({ ...readSkillConfig(), workbenchRoot: root });
  console.log(`已写入 ${path.join(root, 'workbench.config.json')}`);
  console.log(JSON.stringify(cfg, null, 2));
}

/* ---------------- export:打包成可携带的 zip ---------------- */

function copyJobsInto(packJobs, jobsSrc, includeArchive) {
  fs.mkdirSync(packJobs, { recursive: true });
  let n = 0;
  for (const id of fs.readdirSync(jobsSrc, { withFileTypes: true })) {
    if (!id.isDirectory()) continue;
    if (id.name === '_archive') {
      if (!includeArchive) continue;
      fs.cpSync(path.join(jobsSrc, id.name), path.join(packJobs, id.name), { recursive: true });
      n++;
      continue;
    }
    if (!fs.existsSync(path.join(jobsSrc, id.name, 'status.json'))) continue;
    fs.cpSync(path.join(jobsSrc, id.name), path.join(packJobs, id.name), { recursive: true });
    n++;
  }
  return n;
}

function zipDir(stage, out) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (process.platform === 'win32') {
    const q = (s) => `'${s.replace(/'/g, "''")}'`;
    const ps = `Compress-Archive -LiteralPath ${q(path.join(stage, 'collab-workbench'))} -DestinationPath ${q(out)} -Force`;
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8' });
    if (r.status !== 0) die(`打包失败:${(r.stderr || r.stdout || '').trim()}`);
    return;
  }
  const r = spawnSync('zip', ['-rq', out, 'collab-workbench'], { cwd: stage, encoding: 'utf8' });
  if (r.status !== 0) die('打包失败:需要 zip 命令,或手动复制导出的文件夹');
}

function cmdExport(o) {
  if (o.from) cmdSync({ from: o.from });
  if (!fs.existsSync(path.join(ASSETS, 'bin', 'hub.mjs'))) die('skill 里没有工作台快照,先 sync');
  const root = resolveRoot(o.root);
  const stamp = new Date().toISOString().slice(0, 10);
  const out = path.resolve(String(o.out || path.join(os.homedir(), 'Desktop', `collab-workbench-${stamp}.zip`)));

  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-workbench-'));
  const pack = path.join(stage, 'collab-workbench');
  try {
    fs.mkdirSync(pack, { recursive: true });
    fs.copyFileSync(path.join(SKILL_DIR, 'SKILL.md'), path.join(pack, 'SKILL.md'));
    const readme = path.join(SKILL_DIR, 'README.md');
    if (fs.existsSync(readme)) fs.copyFileSync(readme, path.join(pack, 'README.md'));
    const example = path.join(SKILL_DIR, 'config.example.json');
    if (fs.existsSync(example)) fs.copyFileSync(example, path.join(pack, 'config.example.json'));
    fs.cpSync(path.join(SKILL_DIR, 'scripts'), path.join(pack, 'scripts'), { recursive: true });
    fs.cpSync(ASSETS, path.join(pack, 'assets', 'workbench'), { recursive: true });
    if (fs.existsSync(ASSET_EXAMPLE)) {
      fs.cpSync(ASSET_EXAMPLE, path.join(pack, 'assets', 'example'), { recursive: true });
    }

    // 自带示例任务永远带上;--with-jobs 再合并本机任务
    const packJobs = path.join(pack, 'assets', 'jobs');
    if (fs.existsSync(ASSET_JOBS)) fs.cpSync(ASSET_JOBS, packJobs, { recursive: true });
    let jobsN = countJobs(packJobs);
    if (o['with-jobs']) {
      if (!fs.existsSync(path.join(root, 'jobs'))) die(`工作台里没有 jobs 目录:${root}`);
      jobsN += copyJobsInto(packJobs, path.join(root, 'jobs'), !!o['include-archive']);
    }

    zipDir(stage, out);
    const size = (fs.statSync(out).size / 1024 / 1024).toFixed(2);
    console.log(`已导出:${out}(${size} MB)`);
    console.log(`  ${o['with-jobs'] ? `含示例 + 本机任务,共 ${jobsN} 个` : `含程序 + 自带示例任务 ${jobsN} 个`}`);
    console.log('');
    console.log('换设备:');
    console.log('  1) 把 zip 拷过去并解压');
    console.log('  2) 把里面的 collab-workbench 文件夹复制到 %USERPROFILE%\\.claude\\skills\\');
    console.log('  3) 重启 Claude Code,运行 /collab-workbench install --root "C:\\AI_Project\\collab"');
  } finally {
    fs.rmSync(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}

/* ---------------- doctor:环境体检 ---------------- */

function userEnv(name) {
  if (process.platform !== 'win32') return '';
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) return '';
  try {
    const r = spawnSync('powershell', ['-NoProfile', '-Command',
      `[Environment]::GetEnvironmentVariable('${name}','User')`], { encoding: 'utf8' });
    return (r.stdout || '').trim();
  } catch { return ''; }
}

function findDsh(wb) {
  const root = process.env.DSH_ROOT || wb.dshRoot || 'C:\\Work\\AIWorkStation\\DSH';
  const exe = process.env.DSH_EXE || wb.dshExe || path.join(root, 'DeepSeek Harness.exe');
  const cliJs = process.env.DSH_CLI_JS || wb.dshCliJs
    || path.join(root, 'resources', 'app.asar', 'dsh', 'node_modules',
      '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
  return { exe, cliJs, ok: fs.existsSync(exe) };
}

function findCodex(wb) {
  if (process.env.CODEX_EXE && fs.existsSync(process.env.CODEX_EXE)) return { path: process.env.CODEX_EXE, ok: true };
  if (wb.codexExe && fs.existsSync(wb.codexExe)) return { path: wb.codexExe, ok: true };
  const base = path.join(process.env.LOCALAPPDATA || '', 'OpenAI', 'Codex', 'bin');
  try {
    const found = fs.readdirSync(base)
      .map((d) => path.join(base, d, 'codex.exe'))
      .filter((f) => fs.existsSync(f))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    if (found.length) return { path: found[0], ok: true };
  } catch { /* 忽略 */ }
  const where = spawnSync('where', ['codex'], { encoding: 'utf8' });
  const first = (where.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
  return first ? { path: first, ok: true } : { path: 'codex(依赖 PATH)', ok: false };
}

function cmdDoctor(o) {
  const root = resolveRoot(o.root);
  const wb = readJson(path.join(root, 'workbench.config.json'), {});
  const keyEnv = wb.apiKeyEnv || 'DEEPSEEK_API_KEY';
  const major = Number(process.versions.node.split('.')[0]);
  const hasHub = fs.existsSync(path.join(root, 'bin', 'hub.mjs'));

  console.log('== collab-workbench 体检 ==');
  console.log(`${ok(major >= 18)} node        ${process.version}${major >= 18 ? '' : '(需要 18+)'}`);
  console.log(`${ok(true)} skill       ${SKILL_DIR}`);
  console.log(`${ok(hasHub)} 工作台      ${root}${hasHub ? '' : '(未安装)'}`);
  for (const f of ['bin/hub.mjs', 'bin/studio.mjs', 'bin/ui.html']) {
    const p = path.join(root, f);
    console.log(`${ok(fs.existsSync(p))} ${f.padEnd(15)}${p}`);
  }
  console.log(`  jobs        ${countJobs(path.join(root, 'jobs'))} 个`);
  console.log(`${ok(fs.existsSync(path.join(root, 'workbench.config.json')))} config      ${fs.existsSync(path.join(root, 'workbench.config.json')) ? 'workbench.config.json' : '无(用默认路径)'}`);

  const key = process.env[keyEnv] || userEnv(keyEnv);
  console.log(`${ok(key)} API key     ${keyEnv}${key ? ` 已设置(${key.length} 字符)` : ' 未设置'}`);
  const dsh = findDsh(wb);
  console.log(`${ok(dsh.ok)} dsh         ${dsh.ok ? dsh.exe : `没找到:${dsh.exe}`}`);
  const codex = findCodex(wb);
  console.log(`${ok(codex.ok)} codex       ${codex.path}`);

  if (!hasHub) {
    console.log('');
    console.log('这台设备还没装工作台:node scripts/setup.mjs install --root <目录>');
  } else if (!key || !dsh.ok) {
    console.log('');
    console.log('一键执行需要 API key 和 DSH;只建任务/看记录不受影响。');
  }
}

/* ---------------- config:skill 自身配置 ---------------- */

function cmdConfig(o) {
  const sub = o._[0];
  if (!sub || sub === 'show') {
    const cfg = readSkillConfig();
    const root = resolveRoot(cfg.workbenchRoot);
    console.log('skill 配置:', JSON.stringify(cfg, null, 2));
    console.log(`解析后的工作台目录:${root}${fs.existsSync(path.join(root, 'bin', 'hub.mjs')) ? '(已安装)' : '(未安装)'}`);
    const wb = path.join(root, 'workbench.config.json');
    if (fs.existsSync(wb)) console.log('workbench.config.json:\n' + fs.readFileSync(wb, 'utf8').trim());
    return;
  }
  if (sub === 'set') {
    const key = o._[1], value = o._[2];
    if (!CONFIG_KEYS.includes(key)) die(`可配置的键:${CONFIG_KEYS.join(' / ')}`);
    if (value === undefined) die('用法: config set <key> <value>');
    const cfg = readSkillConfig();
    cfg[key] = value;
    saveSkillConfig(cfg);
    console.log(`${key} = ${value}`);
    return;
  }
  die('用法: config show | config set <key> <value>');
}

/* ---------------- 入口 ---------------- */

const [cmd, ...rest] = process.argv.slice(2);
const o = parseArgs(rest);
switch (cmd) {
  case 'sync': cmdSync(o); break;
  case 'install': cmdInstall(o); break;
  case 'configure': cmdConfigure(o); break;
  case 'export': cmdExport(o); break;
  case 'doctor': cmdDoctor(o); break;
  case 'config': cmdConfig(o); break;
  default:
    console.log('用法: node scripts/setup.mjs <sync|install|configure|export|doctor|config>');
    console.log('  sync     [--from DIR]                 把现有工作台代码同步进 skill 快照');
    console.log('  install  [--root DIR] [--force] [--with-jobs] [路径参数]  在新设备安装');
    console.log('  configure [--root DIR] [路径参数]     只改 workbench.config.json');
    console.log('  export   [--out FILE] [--from DIR] [--with-jobs] [--include-archive]  打包带走');
    console.log('  doctor   [--root DIR]                 检查 node / 文件 / API key / DSH / Codex');
    console.log('  config   show | set <key> <value>     skill 自身默认配置');
    console.log(`\n路径参数:--api-key-env NAME --dsh-root DIR --dsh-exe FILE --dsh-cli-js FILE --codex-exe FILE`);
    process.exit(cmd ? 1 : 0);
}
