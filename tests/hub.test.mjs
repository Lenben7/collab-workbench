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
