#!/usr/bin/env node
'use strict';

// 梦境记录落盘与追加：把梦境原述与解析写入 ~/.storytelling/dreams/，生成 uuid 与 frontmatter，并记批次日志。
// 两种模式：
//   create（默认） 新建梦境文件 dreams/<日期>-<slug>.md
//   append         向已有梦境文件追加「后续回应」或「梦境解析」补充
//
// 用法:
//   node save.js --mode=create --input=<json文件|-> [--date=YYYY-MM-DD] [--force]
//   node save.js --mode=append --file=<路径或文件名> --input=<json文件|->
//
// create 输入 JSON：
//   {
//     "title": "梦境短标题",
//     "date": "2026-12-27",           // 可选，默认本地当天；--date 优先
//     "mood": "紧绷、荒诞、反抗",       // 可选，情绪底色
//     "people": ["某人"],              // 可选，梦中人物
//     "motifs": ["逃离系统"],          // 可选，核心意象/母题
//     "related_dreams": ["...md"],    // 可选，关联历史梦境文件名
//     "raw": "梦境原述（保留原话）",    // 必填
//     "analysis": "结合经历的解析",    // 可选
//     "reflection": "用户后续回应"     // 可选
//   }
//
// append 输入 JSON：
//   {
//     "section": "reflection",        // 可选: "reflection"(默认) | "analysis"
//     "label": "2026-12-27 补充",     // 可选小标题
//     "content": "追加的正文内容"       // 必填
//   }

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const {
  paths,
  ensureDir,
  parseArgs,
  slugify,
  formatLocalTimestamp,
  startBatch,
  finishBatch,
} = require('../../story-listen/scripts/storytelling');

function readInput(file) {
  const raw = file && file !== '-'
    ? fs.readFileSync(file, 'utf8')
    : fs.readFileSync(0, 'utf8');
  const data = JSON.parse(raw);
  if (typeof data !== 'object' || data === null) {
    throw new Error('输入 JSON 必须是对象');
  }
  return data;
}

function yamlScalar(value) {
  const s = String(value).replace(/\r?\n/g, ' ').trim();
  if (/[:#"'[\]{},&*?|>!%@`]|^\s|\s$/.test(s)) {
    return JSON.stringify(s);
  }
  return s;
}

function pushListField(lines, key, list) {
  if (!Array.isArray(list)) return;
  const cleaned = list.map((x) => String(x).trim()).filter(Boolean);
  if (cleaned.length === 0) return;
  lines.push(`${key}:`);
  for (const item of cleaned) {
    lines.push(`  - ${yamlScalar(item)}`);
  }
}

function resolveDreamFile(fileArg) {
  if (!fileArg) {
    console.error('append 模式需要 --file=<路径或文件名>');
    process.exit(1);
  }
  if (path.isAbsolute(fileArg) || fs.existsSync(fileArg)) {
    return path.resolve(fileArg);
  }
  return path.join(paths.dreams, fileArg);
}

function updateFrontmatterTimestamp(text, isoNow) {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return text;
  let fm = m[1];
  if (/^updated_at\s*:/m.test(fm)) {
    fm = fm.replace(/^updated_at\s*:.*$/m, `updated_at: ${isoNow}`);
  } else {
    fm = `${fm}\nupdated_at: ${isoNow}`;
  }
  return `---\n${fm}\n---${text.slice(m[0].length)}`;
}

function appendToSection(text, heading, block) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|\\n)${escaped}\\n`);
  const match = re.exec(text);
  if (!match) {
    return `${text.trimEnd()}\n\n${heading}\n\n${block}\n`;
  }
  const sectionStart = match.index + match[0].length;
  const rest = text.slice(sectionStart);
  const nextHeading = rest.search(/\n## /);
  if (nextHeading === -1) {
    return `${text.trimEnd()}\n\n${block}\n`;
  }
  const insertAt = sectionStart + nextHeading;
  return `${text.slice(0, insertAt).trimEnd()}\n\n${block}\n${text.slice(insertAt)}`;
}

function handleCreate(options) {
  const data = readInput(options.input);
  const title = String(data.title || '').trim();
  const raw = String(data.raw || '').trim();
  if (!title) {
    console.error('create 模式需要非空 title');
    process.exit(1);
  }
  if (!raw) {
    console.error('create 模式需要非空 raw（梦境原述）');
    process.exit(1);
  }

  const localToday = formatLocalTimestamp(new Date()).slice(0, 10);
  const date = String(options.date || data.date || localToday).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    console.error('date 需要 YYYY-MM-DD 格式');
    process.exit(1);
  }

  const batch = startBatch('dreaming');
  const uuid = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  const fm = [
    '---',
    'type: dream',
    `uuid: ${uuid}`,
    `date: ${date}`,
    `title: ${yamlScalar(title)}`,
  ];
  if (data.mood && String(data.mood).trim()) {
    fm.push(`mood: ${yamlScalar(data.mood)}`);
  }
  pushListField(fm, 'people', data.people);
  pushListField(fm, 'motifs', data.motifs);
  pushListField(fm, 'related_dreams', data.related_dreams);
  fm.push(`created_at: ${nowIso}`);
  fm.push(`updated_at: ${nowIso}`);
  fm.push('---');

  const sections = [
    `# ${title}`,
    `## 梦境原述\n\n${raw}`,
  ];
  if (data.analysis && String(data.analysis).trim()) {
    sections.push(`## 梦境解析\n\n${String(data.analysis).trim()}`);
  }
  if (data.reflection && String(data.reflection).trim()) {
    sections.push(`## 后续回应\n\n${String(data.reflection).trim()}`);
  }

  const slug = slugify(title);
  const fileName = `${date}-${slug}.md`;
  const file = path.join(paths.dreams, fileName);
  ensureDir(paths.dreams);

  const existed = fs.existsSync(file);
  if (existed && !options.force) {
    console.error(`已存在同名梦境文件，不覆盖：${file}（如需覆盖请显式传 --force）`);
    process.exit(1);
  }

  fs.writeFileSync(file, `${fm.join('\n')}\n\n${sections.join('\n\n')}\n`, 'utf8');
  const action = existed ? 'updated' : 'created';
  batch.entries.push({ action, path: file, date, title, uuid });

  const logFile = finishBatch(batch, { [action]: 1, mode: 'create', date, title });
  console.log(JSON.stringify({ file, fileName, mode: 'create', action, uuid, date, log: logFile }, null, 2));
}

function handleAppend(options) {
  const file = resolveDreamFile(options.file);
  if (!fs.existsSync(file)) {
    console.error(`找不到目标梦境文件：${file}`);
    process.exit(1);
  }

  const data = readInput(options.input);
  const content = String(data.content || '').trim();
  if (!content) {
    console.error('append 模式需要非空 content');
    process.exit(1);
  }

  const heading = data.section === 'analysis' ? '## 梦境解析' : '## 后续回应';
  const label = data.label && String(data.label).trim();
  const block = label ? `### ${label}\n\n${content}` : content;

  const batch = startBatch('dreaming');
  const nowIso = new Date().toISOString();
  const original = fs.readFileSync(file, 'utf8');
  const updated = updateFrontmatterTimestamp(appendToSection(original, heading, block), nowIso);
  fs.writeFileSync(file, updated, 'utf8');

  batch.entries.push({ action: 'appended', path: file, section: data.section || 'reflection' });
  const logFile = finishBatch(batch, { appended: 1, mode: 'append', file: path.basename(file) });
  console.log(JSON.stringify({ file, mode: 'append', section: heading, log: logFile }, null, 2));
}

function main() {
  const options = parseArgs(process.argv);
  const mode = options.mode || 'create';
  if (mode === 'create') {
    handleCreate(options);
  } else if (mode === 'append') {
    handleAppend(options);
  } else {
    console.error('用法: node save.js --mode=create|append --input=<json文件|-> [--date=YYYY-MM-DD] [--file=<文件>] [--force]');
    process.exit(1);
  }
}

main();
