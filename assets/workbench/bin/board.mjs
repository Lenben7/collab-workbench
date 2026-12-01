#!/usr/bin/env node
/**
 * board.mjs — 生成任务看板 BOARD.md
 *
 * 只读 jobs/<id>/status.json,不修改任何任务文件,不联网,零外部依赖。
 * 用法: node bin/board.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JOBS_DIR = path.join(ROOT, 'jobs');
const OUT_FILE = path.join(ROOT, 'BOARD.md');

/** 状态排序:规格指定的顺序;未知状态排在最后。 */
const STATES = ['draft', 'ready', 'impl', 'review', 'reviewed', 'revise', 'accepted', 'rejected'];
const STATE_RANK = new Map(STATES.map((s, i) => [s, i]));

const normalizeState = (v) => (typeof v === 'string' && v.trim() ? v.trim() : 'unknown');
const rankOf = (state) => STATE_RANK.get(state) ?? STATES.length;
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** 把单元格内容转义成可以安全放进 Markdown 表格的文本。 */
function cell(value, fallback = '—') {
  const text = value === undefined || value === null ? '' : String(value);
  const cleaned = text.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
  return cleaned || fallback;
}

/** 本地时间 YYYY-MM-DD HH:mm:ss;无法解析时原样返回。 */
function formatTime(value) {
  if (typeof value !== 'string' || !value.trim()) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value.trim();
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ` +
    `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}

/**
 * 扫描 jobs/ 下所有 status.json。
 * 没有 status.json 的目录直接忽略;读取或解析失败的任务跳过并告警,不中断。
 */
function readJobs() {
  let entries;
  try {
    entries = fs.readdirSync(JOBS_DIR, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }

  const jobs = [];
  for (const ent of entries.slice().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (!ent.isDirectory()) continue;
    const id = ent.name;
    const statusFile = path.join(JOBS_DIR, id, 'status.json');

    let raw;
    try {
      raw = fs.readFileSync(statusFile, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') continue; // 没有 status.json 不算任务
      console.warn(`跳过 ${id}:读不到 status.json(${err.message})`);
      continue;
    }

    let status;
    try {
      status = JSON.parse(raw);
    } catch (err) {
      console.warn(`跳过 ${id}:status.json 解析失败(${err.message})`);
      continue;
    }

    if (!status || typeof status !== 'object' || Array.isArray(status)) {
      console.warn(`跳过 ${id}:status.json 不是对象`);
      continue;
    }

    jobs.push({ id, status });
  }

  jobs.sort((a, b) => rankOf(normalizeState(a.status.state)) - rankOf(normalizeState(b.status.state)) || byId(a, b));
  return jobs;
}

/** 顶部统计行,例如「共 2 个任务:accepted 1、reviewed 1」。 */
function summaryLine(jobs) {
  const counts = new Map();
  for (const { status } of jobs) {
    const state = normalizeState(status.state);
    counts.set(state, (counts.get(state) || 0) + 1);
  }

  const parts = [];
  for (const state of STATES) {
    if (counts.has(state)) {
      parts.push(`${state} ${counts.get(state)}`);
      counts.delete(state);
    }
  }
  // 规格未定义的状态:排在标准状态之后,按名称排序,仍然计入总数。
  for (const [state, n] of [...counts].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    parts.push(`${state} ${n}`);
  }

  return parts.length ? `共 ${jobs.length} 个任务:${parts.join('、')}` : `共 ${jobs.length} 个任务`;
}

function render(jobs) {
  const lines = [
    summaryLine(jobs),
    '',
    '| 状态 | 负责人 | 标题 | 更新时间 | job id |',
    '| --- | --- | --- | --- | --- |',
  ];

  for (const { id, status } of jobs) {
    const updated = formatTime(status.updated || status.created);
    lines.push('| ' + [
      cell(normalizeState(status.state)),
      cell(status.owner),
      cell(status.title, id),
      cell(updated),
      cell(id),
    ].join(' | ') + ' |');
  }

  return lines.join('\n') + '\n';
}

const jobs = readJobs();
fs.writeFileSync(OUT_FILE, render(jobs), 'utf8');
console.log(`看板已生成:${OUT_FILE}`);
console.log(summaryLine(jobs));
