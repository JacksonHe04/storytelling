---
name: story-query
description: 维护 story-query（context-recall）本地实体召回系统：管理词典与实体、调检索范围与参数、忽略噪音词、解读检索观测日志与 token 成本、排查 hook 故障。当用户提到「加个实体/词条」「更新词典」「调检索」「检索结果不对/太多/太少」「看检索日志」「query 日志」「token 消耗」「hook 没生效」「context-recall」「story-query」，或想维护 ~/.storytelling 词典召回体系的任何部分时，使用本 skill。即使用户只是顺口提到某个实体想记录进词典，也应触发。此外，每当在对话中发现自动 recall context 的质量一般——注入内容与当前话题无关、命中了噪音、漏掉了应召回的实体、token 成本与价值不成比例——都必须使用本 skill，按其中的方法去优化配置（词典、ignoreTerms、参数、检索范围），而不是无视或口头抱怨。
---

# story-query：本地实体召回系统的维护

## 系统是什么

UserPromptSubmit hook 在锦诚每次提交 prompt 后、模型思考前，按**实体词典**做子串匹配，命中的实体经 ripgrep 在配置目录中定位来源文件，把「实体 summary + 来源文件指针」注入模型上下文，同时落盘观测日志。

设计动机：模型 Context 有限且对「本地有什么」不可见，靠词典（Term→Summary 索引）+ hook（每轮无脑执行）获得可控成本的主动记忆。索引知道什么存在，hook 负责按时唤醒，正文由模型按需读取。

数据流：`prompt → 词典匹配（含子串抑制、ignoreTerms 过滤）→ 会话去重（session 日志即状态：已注入过的实体不再检索）→ rg 逐词检索（限流）→ 提取文件指针 → additionalContext 注入 + log/query 落盘`。

## 注入形态：summary 直出 + 指针（2026-09-29 起）

每次命中注入两层：

1. **第一层 summary**：glossary 说明列，即实体摘要（是谁/什么 + 与锦诚的关系 + 当前状态）。这是第一信息源。
2. **第二层指针**：rg 定位到的本地文件 `path:line`（按文件去重，每实体最多 `maxPointersPerTerm` 个）。只标「这个实体在本地哪些文件出现过」，**不注入原始命中行切片**。

切片模式曾带来的问题（此设计是针对性修复）：

- **自我注入**：`.agents/native/` 存档的用户 prompt 被检索回来原样再注入；
- **重复副本**：California/Wiki 的 notion/lark 导出、biography.md 与其分部镜像互相重复；
- **低信噪比**：ASR 转写稿长行、文件名匹配（如「换机指南」）等噪音消耗大量 token。

实测对比（同一 prompt，实体「某人 + 某项目」）：切片模式 57 行 / 2370 token；指针模式 9 指针 / 343 token，信息密度更高。

配套范围收紧：不检索 `~/.agents/native/`、`native/`（自我注入）、`~/California/Wiki`（历史导出副本，非当前事实来源）、`recordings/`（ASR 原文噪音；细节由 MEMORY/biography/interviews 的指针间接覆盖）。

summary 的维护分工：**story-write 在更新 MEMORY.md 时同步维护 glossary 说明行**（见 story-write skill 第六步），锦诚手动兜底。MEMORY.md 是长期记忆，glossary 是它的唤醒层，一份数据两种形态。

## 系统地图

| 文件 | 角色 |
|------|------|
| `~/.agents/scripts/context-recall/context-recall.mjs` | hook 主体（唯一代码，2026-11-04 从 `~/.claude/scripts/` 迁入共享枢纽） |
| `~/.qoder-cn/settings.json` → hooks.UserPromptSubmit | **当前挂载点**（与 prompt-archive 的 save_prompt 并列，Qoder 每轮都会跑） |
| `~/.agents/bin/rg` | 独立 ripgrep（从 Qoder 内置版安装，hook 首选它，不再依赖 Claude Code） |
| `~/.storytelling/glossary.txt` | **实体词典**（主维护入口）：`名称<TAB>summary`，# 注释 |
| `~/.storytelling/settings.json` → `query` 对象 | 全部配置：目录、排除、词典清单、开关、限流参数 |
| `~/.storytelling/hotwords.txt` | ASR 热词（受 `includeHotwords` 开关复用为词典来源；note 为占位，理想状态应迁入 glossary 或由 story-write 补全） |
| `~/.storytelling/aliases.json` | 专名对照表（受 `includeAliases` 开关，取 confirmed.correct） |
| `~/.storytelling/log/query/<session_id>.json` | 观测日志 |
| `~/.storytelling/.agents/docs/260929/context-recall-hook.md` | 设计文档与迭代史 |

## 常见维护任务

### 添加/更新实体（最常见）

编辑 `glossary.txt`，下次提交即生效，无需重启：

```
某个名字	一句话说明：是谁／什么、和你什么关系、现在什么状态（事实以 MEMORY.md 为准）
sayless	~/Codes/sayless — 简历制作网站（sayless.inon.space）
```

判断标准：只记**值得唤醒**的实体——人、项目、地方、高频概念；泛词（自己的英文名、工具名）不该进（已进了的挪去 ignoreTerms）。summary 写清「是谁/什么 + 关系 + 当前状态」，一两句为佳；事实以 MEMORY.md 为准，不添加 MEMORY.md 之外的判断。涉及隐私的内容（感情、评价）先问用户要不要记、记到什么程度。

注意：hotwords/aliases 里的词若值得唤醒，应把真正的 summary 写进 glossary（同名条目 glossary 优先），否则注入的只是「(ASR 热词，个人专名)」占位。

### 忽略低信息量词

维护人员手动加进 `query.ignoreTerms` 数组（大小写不敏感）。适用场景：词必须留在 hotwords.txt 供 ASR 转写识别，但作为检索词是纯噪音（如 `Jackson`、`Agent`、`Claude`）。典型信号：命中了大量无关文件指针、消耗配额却零价值。

### 调整参数（settings.json 的 query 对象）

| 参数 | 默认 | 语义 |
|------|------|------|
| `directories` / `cwdDirectories` | — | 全局检索目录 / 相对当前项目 cwd 的目录 |
| `exclude` | node_modules、recordings、音视频图片等 | glob 排除（脚本另有硬排除：settings.json、词典自身、log/**） |
| `maxPointersPerTerm` | 5 | 单实体最多注入的来源文件指针数，超限标记 truncated 并折叠 |
| `maxOutputChars` | 4000 | 注入文本硬上限 |
| `rgTimeoutMs` | 2000 | 单次 rg 超时 |

（已废弃：`maxMatchesPerFile`、`maxMatchesPerTerm`——切片时代的参数，指针模式不再需要；单文件向 rg 请求行数由脚本内 `RG_MAX_COUNT_PER_FILE` 常量限定。）

调参依据看日志：单实体注入 ≈ 100-200 token（summary + 指针），成本大头在 summary 长度与指针数量。异常膨胀先查 summary 是否过长，再降 `maxPointersPerTerm`。

### 解读观测日志

`log/query/<session_id>.json`：`queries[]` 每条含 `ts`、`prompt`、`hits[{term, note, truncated, seen_before, pointers}]`、`terms_total`（激活词条数）、`pointers_total`（指针总数）、`injected_chars`、`injected_tokens_est`。token 为启发式估算（CJK≈1 token/字、其余≈4 字符/token）。仅命中才落盘；`log/**` 已被硬排除（glob 用 `**/log/**` 形式 + Node 侧按路径过滤兜底——rg 带斜杠的 glob 相对工作目录锚定，普通 `log/**` 在 hook 的 cwd 下会失配），日志不会被再次检索进上下文。该文件同时是**会话去重的状态源**：删除它等于重置该会话的去重记忆。

### 故障排查

- **注入没出现**：`settings.json` 的 hook 改动通常要新会话才生效（Qoder 与 Claude Code 都是）；先确认 `~/.qoder-cn/settings.json` 的 `hooks.UserPromptSubmit` 里还挂着 `context-recall.mjs`。
- **零命中但应该命中**：查 glossary 行格式（必须是 TAB 分隔）、词是否进了 `ignoreTerms`、是否被子串抑制吃掉（短词 ⊂ 长词时弃短）。
- **summary 是占位文本**（如「(ASR 热词，个人专名)」或「背景待补全」）：该实体来自 hotwords/aliases 而非 glossary，补一行 glossary 条目或等 story-write 同步。
- **rg 不可用**：探测顺序 `CONTEXT_RECALL_RG` → `~/.agents/bin/rg` → Homebrew/usr-local → `CLAUDE_CODE_EXECPATH` → `which claude` → nvm 扫描。首选是共享枢纽里的独立二进制；全失败时注入「未能定位 ripgrep」提示。
- **脚本报错**：一切异常静默 exit 0（hook 永不阻塞对话），排查需手动 pipe-test。

## 修改脚本后必须验证

改动 `context-recall.mjs` 后跑 pipe-test（合成 hook 的 stdin JSON）：

```bash
echo '{"session_id":"test","prompt":"某个词条","cwd":"/Users/jackson"}' \
  | node ~/.agents/scripts/context-recall/context-recall.mjs | jq -r .hookSpecificOutput.additionalContext
```

确认：命中词条与 summary 正确、指针数 ≤ 上限、指针不含 native/Wiki/recordings/log、日志文件正常落盘。测试完删除测试日志文件。

## 设计决策（改动前先理解为什么）

- **词典驱动而非 NER**：中文无空格无法分词；反向设计——脚本只做「已知实体 × prompt」子串匹配，往词典加一行即扩词表，零代码改动。
- **summary+指针而非切片（2026-09-29）**：切片是「检索结果的原始投影」，把噪音、副本、自我注入一并带进上下文；summary 是「人机共同维护的知识」，指针保留「按需深读」的通路。代价是 summary 需要维护——由 story-write 随 MEMORY.md 同步，见上。
- **日志与注入对称**：日志只存实际注入内容（pointer 而非切片）。历史上曾因泛词命中 505 行导致单文件 528 行/102K 的日志爆炸，此约束是防复发关键。
- **安全硬排除**：`settings.json` 含 API 密钥，脚本内置排除、不依赖配置。改脚本时不得移除。
- **只拿人说的话匹配（2026-11-04）**：脚本复用 prompt-archive 的 `cleanPrompt` 先剥掉 `<system-reminder>`、浏览器上下文、斜杠命令块等 harness 注入，再进子串匹配；否则会话标题、工作区名、技能目录里的实体名会被误触发。检索源指向 `~/.qoder-cn/memory`（当前记忆主体），不再读 Claude Code 的旧存档。
