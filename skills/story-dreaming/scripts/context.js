#!/usr/bin/env node
'use strict';

// 解梦与记梦 context 汇总：读取 MEMORY、近期梦境记录与高频意象/人物、近期转写与访谈、传记大纲，
// 供 agent 在解梦前建立完整个人上下文与跨天梦境线索。脚本只做确定性汇总，洞察与解读由 agent 完成。
// 用法: node context.js [--days=30] [--limit=10]   （输出 JSON 到 stdout）

const fs = require('fs');
const path = require('path');

const { paths, parseArgs, parseFrontmatter } = require('../../story-listen/scripts/storytelling');

function normalizeList(val) {
  if (Array.isArray(val)) return val.map((v) => String(v).trim()).filter(Boolean);
  if (typeof val === 'string' && val.trim()) {
    return val.split(/[、,，]/).map((v) => v.trim()).filter(Boolean);
  }
  return [];
}

function collectFrequency(items, field) {
  const map = new Map();
  for (const item of items) {
    for (const raw of item[field] || []) {
      const key = String(raw).trim();
      if (!key) continue;
      if (!map.has(key)) map.set(key, { name: key, count: 0, dates: [] });
      const entry = map.get(key);
      entry.count += 1;
      if (item.date && !entry.dates.includes(item.date)) entry.dates.push(item.date);
    }
  }
  return Array.from(map.values())
    .map((x) => ({ ...x, dates: x.dates.sort((a, b) => b.localeCompare(a)) }))
    .sort((a, b) => b.count - a.count || (b.dates[0] || '').localeCompare(a.dates[0] || ''));
}

function main() {
  const options = parseArgs(process.argv);
  const days = Number(options.days) || 30;
  const limit = Number(options.limit) || 10;
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;

  // 既有梦境记录（用于跨天串线、识别重复意象与人物）
  const allDreams = [];
  if (fs.existsSync(paths.dreams)) {
    for (const entry of fs.readdirSync(paths.dreams).sort()) {
      if (!entry.endsWith('.md')) continue;
      const full = path.join(paths.dreams, entry);
      const fm = parseFrontmatter(fs.readFileSync(full, 'utf8'));
      if (!fm || fm.type !== 'dream') continue;
      allDreams.push({
        file: entry,
        path: full,
        uuid: fm.uuid || '',
        date: fm.date || entry.slice(0, 10),
        title: fm.title || entry.replace(/\.md$/, ''),
        mood: fm.mood || '',
        people: normalizeList(fm.people),
        motifs: normalizeList(fm.motifs),
        related_dreams: normalizeList(fm.related_dreams),
        created_at: fm.created_at || '',
      });
    }
    allDreams.sort((a, b) =>
      (b.date || '').localeCompare(a.date || '') ||
      (b.created_at || '').localeCompare(a.created_at || '') ||
      b.file.localeCompare(a.file)
    );
  }

  const recentDreams = allDreams.slice(0, limit);
  const recurringMotifs = collectFrequency(allDreams, 'motifs');
  const recurringPeople = collectFrequency(allDreams, 'people');

  // 传记大纲（按需深读对应章节，不要求全读）
  const sections = [];
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.md')) {
        const fm = parseFrontmatter(fs.readFileSync(full, 'utf8'));
        if (!fm) continue;
        sections.push({
          path: full,
          volume: fm.volume || '',
          year: fm.year || '',
          chapter: fm.chapter != null ? fm.chapter : '',
          section: Number(fm.section) || 0,
          title: fm.title || entry.name,
          period: fm.period || '',
        });
      }
    }
  }
  walk(paths.biography);

  // 近期已转写录音（了解近况）
  const recentTranscripts = [];
  if (fs.existsSync(paths.recordings)) {
    for (const entry of fs.readdirSync(paths.recordings, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const metaPath = path.join(paths.recordings, entry.name, 'meta.json');
      const transcriptPath = path.join(paths.recordings, entry.name, 'transcript.md');
      if (!fs.existsSync(metaPath) || !fs.existsSync(transcriptPath)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        const t = new Date(meta.created_at).getTime();
        if (!Number.isFinite(t) || t < cutoff) continue;
        recentTranscripts.push({
          uuid: meta.uuid,
          title: meta.title,
          date: meta.created_at,
          transcriptPath,
        });
      } catch {
        // 损坏的 meta 跳过
      }
    }
    recentTranscripts.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }

  // 近期访谈
  const recentInterviews = [];
  if (fs.existsSync(paths.interviews)) {
    for (const entry of fs.readdirSync(paths.interviews).sort()) {
      if (!entry.endsWith('.md')) continue;
      const full = path.join(paths.interviews, entry);
      const fm = parseFrontmatter(fs.readFileSync(full, 'utf8'));
      if (!fm || fm.type !== 'interview') continue;
      const t = new Date(fm.created_at || entry.slice(0, 10)).getTime();
      if (Number.isFinite(t) && t < cutoff) continue;
      recentInterviews.push({
        file: entry,
        path: full,
        mode: fm.mode || 'offline',
        uuid: fm.uuid || '',
        created_at: fm.created_at || '',
      });
    }
    recentInterviews.sort((a, b) => (b.created_at || b.file).localeCompare(a.created_at || a.file));
  }

  const memoryPath = path.join(paths.root, 'MEMORY.md');
  const result = {
    generated_at: new Date().toISOString(),
    window_days: days,
    dreams_dir: paths.dreams,
    memory: { path: memoryPath, exists: fs.existsSync(memoryPath) },
    recentDreams,
    recurringMotifs,
    recurringPeople,
    recentTranscripts,
    recentInterviews,
    biography: { section_count: sections.length, sections },
    stats: {
      total_dreams: allDreams.length,
      recent_dreams: recentDreams.length,
      recent_transcripts: recentTranscripts.length,
      recent_interviews: recentInterviews.length,
      biography_sections: sections.length,
    },
  };
  console.log(JSON.stringify(result, null, 2));
}

main();
