// hub.mjs 黑盒测试:文件交接协议、状态机、裁决规则。
// 每个用例在临时目录里复制一份 hub.mjs,不碰真实 jobs/。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HUB_SRC = path.join(HERE, '..', 'assets', 'workbench', 'bin', 'hub.mjs');

/** 建一个只含 bin/hub.mjs 的临时工作台 */
function bench() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-'));
  fs.mkdirSync(path.join(tmp, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'jobs'), { recursive: true });
  const hub = path.join(tmp, 'bin', 'hub.mjs');
  fs.copyFileSync(HUB_SRC, hub);
  return { tmp, hub };
}

const run = (b, ...args) =>
  spawnSync(process.execPath, [b.hub, ...args], {
    encoding: 'utf8',
    cwd: b.tmp,
    env: { ...process.env, DEEPSEEK_API_KEY: '' },
  });

const ids = (b) => fs.readdirSync(path.join(b.tmp, 'jobs')).sort();
const st = (b, id) =>
  JSON.parse(fs.readFileSync(path.join(b.tmp, 'jobs', id, 'status.json'), 'utf8'));

test('new:创建 draft 任务,写 status.json 与规格', () => {
  const b = bench();
  const r = run(b, 'new', 'hello', '你好', '世界');
  assert.equal(r.status, 0, r.stderr);

  const list = ids(b);
  assert.equal(list.length, 1);
  assert.match(list[0], /^\d{8}-hello$/);

  const s = st(b, list[0]);
  assert.equal(s.state, 'draft');
  assert.equal(s.owner, 'claude');
  assert.equal(s.attempts, 0);
  assert.equal(s.title, '你好 世界');

  const spec = fs.readFileSync(path.join(b.tmp, 'jobs', list[0], '00-spec.md'), 'utf8');
  assert.ok(spec.includes('你好 世界'));
  assert.ok(spec.includes(list[0]));
});

test('new:同一天重复 slug 自动加 -2 后缀', () => {
  const b = bench();
  assert.equal(run(b, 'new', 'dup', 'A').status, 0);
  assert.equal(run(b, 'new', 'dup', 'B').status, 0);
  const list = ids(b);
  assert.equal(list.length, 2);
  assert.match(list[0], /^\d{8}-dup$/);
  assert.match(list[1], /^\d{8}-dup-2$/);
});

test('new:非法 slug、缺参数、不存在的 project 都退出非零', () => {
  const b = bench();
  assert.notEqual(run(b, 'new', 'Bad Slug').status, 0);
  assert.notEqual(run(b, 'new').status, 0);
  assert.notEqual(run(b, 'new', 'ok', 'T', '--project', path.join(b.tmp, 'nope')).status, 0);
});

test('new --project:记录绝对路径', () => {
  const b = bench();
  const proj = path.join(b.tmp, 'proj');
  fs.mkdirSync(proj);
  const r = run(b, 'new', 'p1', 'T', '--project', proj);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(st(b, ids(b)[0]).project, path.resolve(proj));
});

test('set:状态与负责人写回;非法状态拒绝', () => {
  const b = bench();
  run(b, 'new', 'flow', 'T');
  const id = ids(b)[0];

  const r = run(b, 'set', id, 'ready', '--owner', 'dsh');
  assert.equal(r.status, 0, r.stderr);
  const s = st(b, id);
  assert.equal(s.state, 'ready');
  assert.equal(s.owner, 'dsh');

  const bad = run(b, 'set', id, 'bogus');
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /状态必须是/);
});

test('id 片段能唯一定位;多义时拒绝', () => {
  const b = bench();
  run(b, 'new', 'alpha', 'A');
  run(b, 'new', 'alpine', 'B');
  run(b, 'new', 'beta', 'C');
  const list = ids(b);

  assert.equal(run(b, 'set', 'alpha', 'ready').status, 0);
  assert.equal(st(b, list[0]).state, 'ready');

  const amb = run(b, 'set', 'alp', 'ready');
  assert.notEqual(amb.status, 0);
  assert.match(amb.stderr, /匹配到多个任务/);

  assert.notEqual(run(b, 'set', 'zzz', 'ready').status, 0);
});

test('decide accept:落 90-decision.md 并接受', () => {
  const b = bench();
  run(b, 'new', 'd1', 'T');
  const id = ids(b)[0];

  const r = run(b, 'decide', id, 'accept', '--reason', '没问题');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(st(b, id).state, 'accepted');

  const d = fs.readFileSync(path.join(b.tmp, 'jobs', id, '90-decision.md'), 'utf8');
  assert.match(d, /接受/);
  assert.match(d, /没问题/);
});

test('decide:审查 FAIL 时接受必须给理由', () => {
  const b = bench();
  run(b, 'new', 'd2', 'T');
  const id = ids(b)[0];
  fs.writeFileSync(path.join(b.tmp, 'jobs', id, '20-review.md'), '判定:FAIL\n');

  const no = run(b, 'decide', id, 'accept');
  assert.notEqual(no.status, 0);
  assert.match(no.stderr, /NEED_REASON/);
  assert.equal(st(b, id).state, 'draft');

  const yes = run(b, 'decide', id, 'accept', '--reason', '已知问题可接受');
  assert.equal(yes.status, 0, yes.stderr);
  const d = fs.readFileSync(path.join(b.tmp, 'jobs', id, '90-decision.md'), 'utf8');
  assert.match(d, /覆盖审查结论/);
});

test('decide revise:状态为 revise,负责人回到 dsh', () => {
  const b = bench();
  run(b, 'new', 'd3', 'T');
  const id = ids(b)[0];

  const r = run(b, 'decide', id, 'revise', '--reason', '重做');
  assert.equal(r.status, 0, r.stderr);
  const s = st(b, id);
  assert.equal(s.state, 'revise');
  assert.equal(s.owner, 'dsh');
});

test('list / show 输出任务内容', () => {
  const b = bench();
  run(b, 'new', 'ls', '标题测试');
  const id = ids(b)[0];

  const l = run(b, 'list');
  assert.equal(l.status, 0);
  assert.match(l.stdout, /draft/);
  assert.ok(l.stdout.includes(id));

  const s = run(b, 'show', id);
  assert.equal(s.status, 0);
  assert.match(s.stdout, /00-spec\.md/);
  assert.ok(s.stdout.includes('标题测试'));
});

test('不存在的命令打印用法', () => {
  const b = bench();
  const r = run(b, 'help');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /hub\.mjs — 三方协作交接台/);
});

// ---------------------------------------------------------------- v0.2 可配置流程

function writeMockAgent(b) {
  const mock = path.join(b.tmp, 'mock-dsh.mjs');
  const src = [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "const prompt = process.argv[process.argv.length - 1] || '';",
    "const m = prompt.match(/读(?:规格|现有的规格草稿)\\s+([^\\r\\n]*?00-spec\\.md)/);",
    "if (!m) { console.error('mock: no spec path'); process.exit(2); }",
    "const spec = m[1];",
    "const dir = path.dirname(spec);",
    "if (prompt.includes('设计者')) {",
    "  fs.writeFileSync(spec, '# Mock任务\\n- job: mock\\n\\n## 目标\\n补全规格\\n\\n## 背景与约束\\n- mock\\n\\n## 交付物(写到绝对路径)\\n- mock.txt\\n\\n## 验收标准\\n1. 可行\\n\\n## 明确不做的事\\n-\\n\\n## 待确认\\n-\\n');",
    "  fs.appendFileSync(path.join(dir, 'mock-calls.log'), 'design\\n');",
    "} else if (prompt.includes('你是本任务的实现方')) {",
    "  fs.writeFileSync(path.join(dir, '10-impl.md'), '# 实现说明\\n\\n- 改了 mock 文件\\n- 验证: mock 通过\\n');",
    "  fs.appendFileSync(path.join(dir, 'mock-calls.log'), 'implement\\n');",
    "} else if (prompt.includes('你是本任务的审查方')) {",
    "  fs.appendFileSync(path.join(dir, 'mock-calls.log'), 'review\\n');",
    "  console.log('判定:PASS\\n\\n## 逐条验收\\n- [过] mock 通过\\n\\n## 问题清单\\n- 无\\n\\n## 需编排确认\\n- 无');",
    "} else if (prompt.includes('你是本任务的裁决方')) {",
    "  fs.appendFileSync(path.join(dir, 'mock-calls.log'), 'judge\\n');",
    "  console.log('DECISION: accept\\nREASON: mock 通过\\nDETAIL:\\nmock 细节');",
    "} else { console.error('mock: unknown role'); process.exit(3); }",
  ].join('\n');
  fs.writeFileSync(mock, src);
  return { ...b, env: { DSH_EXE: process.execPath, DSH_CLI_JS: mock, DEEPSEEK_API_KEY: 'test-key' } };
}

function runEnv(b, ...args) {
  return spawnSync(process.execPath, [b.hub, ...args], {
    encoding: 'utf8',
    cwd: b.tmp,
    env: { ...process.env, DEEPSEEK_API_KEY: '', ...(b.env || {}) },
  });
}

function writeRolesConfig(b, roles, workflows) {
  const cfg = { roles };
  if (workflows) cfg.workflows = workflows;
  fs.writeFileSync(path.join(b.tmp, 'workbench.config.json'), JSON.stringify(cfg));
}

function fillSpec(b, id) {
  const p = path.join(b.tmp, 'jobs', id, '00-spec.md');
  const s = fs.readFileSync(p, 'utf8').replace('(一句话:做完之后,什么会变好)', '做一个 mock 功能');
  fs.writeFileSync(p, s);
}

test('roles:配置错误会明确报错', () => {
  const b = bench();
  writeRolesConfig(b, { reviewer: 'nobody' });
  const r = runEnv(b, 'list');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /配置错误/);
});

test('set:非法状态流转被拒,--force 可强制跳转', () => {
  const b = bench();
  runEnv(b, 'new', 'jump', 'T');
  const id = ids(b)[0];
  const bad = runEnv(b, 'set', id, 'accepted');
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /不允许的状态流转/);
  const ok = runEnv(b, 'set', id, 'accepted', '--force');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(st(b, id).state, 'accepted');
});

test('判定解析锚定行首:FAIL 报告里写「上一轮 判定:PASS」仍按 FAIL', () => {
  const b = bench();
  runEnv(b, 'new', 'anchor', 'T');
  const id = ids(b)[0];
  fs.writeFileSync(path.join(b.tmp, 'jobs', id, '20-review.md'),
    '判定:FAIL\n## 附注\n- 上一轮 判定:PASS 有误\n');
  const no = runEnv(b, 'decide', id, 'accept');
  assert.notEqual(no.status, 0);
  assert.match(no.stderr, /NEED_REASON/);
  const yes = runEnv(b, 'decide', id, 'accept', '--reason', '已评估风险');
  assert.equal(yes.status, 0, yes.stderr);
});

test('run:自定义 roles + 配置流程,用同一个 mock 跑完 design→implement→review→judge', () => {
  const b = writeMockAgent(bench());
  writeRolesConfig(b, { planner: 'dsh', implementer: 'dsh', reviewer: 'dsh', judge: 'dsh' });
  runEnv(b, 'new', 'flow', '流程测试');
  const id = ids(b)[0];
  const r = runEnv(b, 'run', id, '--flow', 'design,implement,review,judge');
  assert.equal(r.status, 0, r.stderr);
  const s = st(b, id);
  assert.equal(s.state, 'accepted');
  assert.equal(s.owner, 'dsh');
  assert.equal(s.attempts, 1);
  assert.match(fs.readFileSync(path.join(b.tmp, 'jobs', id, '20-review.md'), 'utf8'), /^判定:PASS/);
  assert.ok(fs.existsSync(path.join(b.tmp, 'jobs', id, '90-decision.md')));
  const calls = fs.readFileSync(path.join(b.tmp, 'jobs', id, 'mock-calls.log'), 'utf8').trim().split('\n');
  assert.deepEqual(calls, ['design', 'implement', 'review', 'judge']);
  const hist = fs.readdirSync(path.join(b.tmp, 'jobs', id, 'history')).sort();
  assert.equal(hist.length, 4);
  assert.ok(!fs.existsSync(path.join(b.tmp, 'jobs', id, '.lock')));
});

test('run:配置里的 workflows 生效,内置 auto 默认可用', () => {
  const b = writeMockAgent(bench());
  writeRolesConfig(b, { planner: 'dsh', implementer: 'dsh', reviewer: 'dsh', judge: 'dsh' },
    { quick: ['implement'] });
  runEnv(b, 'new', 'q1', 'T');
  const id = ids(b)[0];
  fillSpec(b, id);
  const r = runEnv(b, 'run', id, '--flow', 'quick');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(st(b, id).state, 'impl');
  assert.equal(st(b, id).owner, 'dsh');
  // 内置 auto 没被配置覆盖时仍然存在
  const r2 = runEnv(b, 'run', id, '--flow', 'auto');
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(st(b, id).state, 'reviewed');
});

test('lock:同一个任务被别的进程占着时拒绝执行', () => {
  const b = writeMockAgent(bench());
  writeRolesConfig(b, { planner: 'dsh', implementer: 'dsh', reviewer: 'dsh', judge: 'dsh' });
  runEnv(b, 'new', 'locked', 'T');
  const id = ids(b)[0];
  fillSpec(b, id);
  fs.writeFileSync(path.join(b.tmp, 'jobs', id, '.lock'),
    JSON.stringify({ pid: process.pid, stage: 'implement', started: new Date().toISOString() }));
  const r = runEnv(b, 'run', id, '--flow', 'implement');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /正在被另一个进程执行/);
  fs.unlinkSync(path.join(b.tmp, 'jobs', id, '.lock'));
});

test('prompt:认角色名,实现方提示词', () => {
  const b = bench();
  runEnv(b, 'new', 'p', 'T');
  const id = ids(b)[0];
  const r = runEnv(b, 'prompt', id, 'implementer');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /你是本任务的实现方/);
});
