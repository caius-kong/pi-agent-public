---
description: 评估 subagents 的最佳 agent × model × thinking 组合（榜单分级 / 业界基准 / 基础能力指标 / 真实实测 / gateway 成本 → 角色推荐），不改配置，只询问是否同步到 paid profile
---

评估 `~/.pi/agent/profiles/pi-subagents/paid.json` 当前组合是否仍是最佳，并给出每个 subagent 角色的推荐 `model × 实际生效 thinking 档`。

**本模板只产出评估结论，不修改 `paid.json` / `settings.json`。** 需要落地时，按「交付」一节只问两个 y/n。

## 判定规则（违反任一条，结论作废）

1. **成本口径（决策只用 $/solved task，两个来源并列）**：取舍看 **本机 $/solved task** = 本机逐请求 token 构成 × 官方牌价 ÷ 同 harness 成功率，**并用第三方长程 $/solved task** 交叉验证（= 榜单 mean cost per task ÷ 同一榜单 solve rate）。两个来源背离 **>2×** 时必须两列并示并说明原因（典型原因：输出冗长、轮次差异）。分母缺失时退回 $/task 并标「未含失败成本」。gateway 实收（`x-litellm-key-spend`）作补充，与牌价背离 **>1.5×** 时两列并示。质量优势可以覆盖成本差，但必须在推荐表里写清「多花多少」。
   - **第三方成本基准只取真实编码 / agentic 任务场景的榜单**：Ramp SWE-Bench v2.1、VulcanBench、LHTB 2.0、GDPx、Stet。选榜看任务形态，不看样本量：任务要是真实编码工作（多文件、长会话、可执行验证），**排除单轮问答 / 对话类评测，以及以「综合智能」为口径的聚合榜**。
   - **任务规模对齐即可，不做精确换算**：本机真实工作会话的中位轮次在 30–80（排除 <10 轮的琐碎会话后 p50≈61，IQR 23–194），榜单任务落在同一量级就能用。
   - 没有榜单覆盖该规模 → 只写「仅本机数据」，不得用单轮榜单外推。候选不在任何允许榜单 → 第三方列写 `n/a`，不作否决依据。
   - **AA cost/task 不得作成本基准**：它把单轮问答项与 agentic 项按 25% 加权平均，会把模型间的成本差压窄甚至搞反。仅允许在同 index 版本内作相对 sanity check；与本地或榜单背离 **>2×** 时以本地与榜单为准并记录原因。
   - 成功率取第 2.2 节该角色最依赖能力对应的 harness 分数；无对应数据写 `n/a`，不得拿平均分当成功率。分母限制：A 级（Terminal-Bench、VulcanBench、Epoch MirrorCode、LHTB）可直接用；B 级（Ramp SWE-Bench v2.1、Stet）与 AA 自跑 eval（IFBench / AutomationBench-AA / AA-Briefcase / FrontierCode-AA / HLE-Diamond / CritPt / AA-Omniscience / GDP.pdf）可用，但依据强度降为「推算」并标 `n`；其余 2.2 harness 一律不可作分母。**同一组对比的 $/solved 必须取自同一 board 同一版本，不同 board 只并列不排序；分母非 A 级时，$/solved 只支持并列与否决，不支持排序。**
2. **业内基准必须带档位**：每个候选 × 每个候选 thinking 档都要有 AA 等第三方记录，写 `@thinking` + 来源 URL + benchmark harness 名称与版本。**AA 只公布 `max` 档时不得外推 `low`/`high`**；跨 harness（Terminal-Bench / Ramp SWE / VulcanBench …）只并列不排序；缺失写 `n/a`，不许估算。**总分不得替代分项基础能力**（第 2 节的推理 / 指令遵循 / 编码执行必须分开取数）。
   - **AA 的 cost/task 有两个口径，必须标明**：Intelligence Index（9 项综合）与 Coding Agent Index v2.1（3 项编码，FrontierCode-AA / TB 4.1 / SWE-Atlas-QnA）数值不同——同一 `sol@medium` 前者 $0.41、后者 $0.57（2026-12 数据）。写 `$x/task` 时必须带 `AA Intelligence Index vX` 或 `AA Coding Agent Index vY`，两口径不得混用、不得互相折算。
   - **AA 分数跨 index 版本不可比**：同一模型在 v4.3 与 v5.0.2 可差数分（DeepSeek V4.1 Flash 39.5 → 32.4）。引用必须带版本号，且只能同版本横向比。
   - 引用 AA 的 cost/task 时，不得用牌价 × 假设 token 反推或修正它；本机成本另按第 4 节逐请求 token 复算，两套数并列不合并。
   - 榜单先按第 2.1 节分级：A 级同 harness 内可排序，跨 harness 仍只并列；B/C 级只并列、不参与排序；已否决榜单不得引用。
3. **实测准入**：必须配**未实现对照（stub = 0）** + 机械判分（pytest 断言 / 精确匹配，非主观评分）+ 每组合 ≥2 次重复。任务**饱和即判「无区分度」，不得据此胜出**。单轮探针预算上限 **1 USD**。
4. **thinking 按实际生效档**：`thinkingLevelMap` / gateway 钳制后的档才算数（例如 provider 把 `xhigh` 坍成 `max`、或对某档返回 400/502）。thinking 变更会改变 tokens/task，不能沿用旧档成本或只按单价推成本。
5. **角色分工**：按成本结构（in / cacheRead / cacheWrite / out 占比）、调用频率、下游返工影响分工；`worker` 与 `reviewer` 保持跨厂商家族；`oracle` 保留顶级模型兜底。
6. **单厂商 profile 不评估**：`ds.json` / `zai.json` 模型不可选，只需跟版本号。

## 要做的事

### 1. 业界基准表（智能 @thinking + per task cost）

列：`model` ｜ 版本/发布 ｜ **thinking 档（AA 实际公布的那档）** ｜ Intelligence Index（含版本号）｜ AA cost/task（标明 index 口径）｜ tokens/task ｜ 角色相关 benchmark（harness + 版本 + 分级 A/B/C）｜ 输出速度 ｜ 来源 URL。

优先取角色相关 benchmark（实现/审查类看 agentic/coding；检索类看长上下文与工具调用），不要只堆总分。

### 2. 基础能力指标（复杂任务推理 / 指令遵循 / 编码执行）

#### 2.1 榜单可信度分级（先分级，再取数）

| 级别 | 榜单 | 依据 | 使用限制 |
|---|---|---|---|
| **A 可复现** | Terminal-Bench 4.1（Laude Institute 官方 board）、Epoch AI MirrorCode（Epoch × METR）、VulcanBench（开源 harness，公开 trace + replay 命令）、Long-Horizon-Terminal-Bench（LHTB 2.0，77 任务，隐藏 verifier 重建评分）、LiveBench Long Agentic（月度轮换，自述 contamination-limited）、AA Coding Agent Index v2.1 | 隐藏测试或脚本机械判分、harness 与版本公开；第三方可重跑组件 harness（AA 聚合分以官方 board 为准） | 版本不可跨：TB 4.0 ≠ 4.1，VulcanBench v4 ≠ v5（官方声明不合并排名） |
| **B 私有任务** | Ramp SWE-Bench v2.1（500 个真实生产 PR）、GDPx v1.0（206 任务 / 11 域）、Stet（24 个已合并变更） | 任务真实、抗污染，但任务与判分不公开 | 只作方向性并列；判分是 LLM 评审（Ramp 对合并补丁、judge 模型未署名）或样本 <30，必须标 `n`，不参与排序 |
| **C 厂商自评** | CursorBench 4.1（Cursor 自控任务与 verifier）、各家 launch post 自报数 | 厂商同时是评测方与售卖方，无独立复现 | 仅在无 A/B 数据时作参考，单列并标 C |
| **已否决** | DeepSWE v1.1 | Epoch AI 复核判 "Flawed"（23/113 任务有缺陷）；独立复核 37/113（32.7%）测试或题面缺陷 | 不得引用其分数或排名 |

#### 2.2 分项取数

总分不替代分项：Intelligence Index 是 9 项加权平均，会把「会推理但守不住格式」和「格式完美但推不动多步」压成同一个数字。三项基础能力各自取数、各自下结论。

| 能力 | 首选 harness（版本必须写） | 判分性质 | 看什么 | 已知缺口 |
|---|---|---|---|---|
| 复杂任务推理 | HLE-Diamond、AA-Omniscience v1.1（net + 幻觉率）、CritPt v2 Hard、GDP.pdf all-pass | 精确答案 / 门槛通过 | 多步链路、抗幻觉、跨文档一致性 | 多数模型只公布默认档；`low` 档普遍无记录 |
| 指令遵循 | IFBench（AA 自跑）、AutomationBench-AA、AA-Briefcase rubric pass | 约束命中（机械） | 字段集/顺序/枚举/禁用词/长度上限 | 新模型 IFBench 大量为 `n/a`，不得用总分或旧模型外推 |
| 编码执行 | Terminal-Bench 4.1、FrontierCode-AA 2.0、Ramp SWE-Bench v2.1、VulcanBench Frontier v4/v5、Epoch MirrorCode | 测试通过率（Ramp 为 LLM 评审对合并补丁） | 短程终端 agentic → 长程真实仓库；见 2.3 | 跨 harness 与跨版本不可换算；Ramp/GDPx 任务不公开；vendor 自报单列 |

列：`model@档` ｜ 能力 ｜ harness 名 + 版本 ｜ 分数 ｜ 该 eval 的 AA cost/task ｜ 输出 tok/task ｜ 来源 URL。AA 未公布该档 → `n/a`；同一能力下不同 harness **只并列不排序**（TB 与 FC-AA 测的不是同一件事）。

三项能力的作用边界（决定它们能支撑什么结论）：
- **复杂任务推理**：支撑 `oracle` / `plan` 的兜底与契约质量；对 `worker` 只在任务跨模块时才相关。
- **指令遵循**：支撑 `reviewer` 的结构化输出（行号 / 枚举 / JSON 字段）与 `worker` 是否守住 brief 边界。缺数据时用本地机械判分补，不要用 Index 代替。
- **编码执行**：支撑 `worker` 的落地能力，但**饱和任务上没有区分度**——本地满分只说明「不构成否决理由」，不构成选优理由。

缺档时的本地补测口径（机械判分，不与外部口径混用）：
- 指令遵循：单次调用产出受约束的结构化输出（字段集 + 顺序 + 枚举 + 禁用词 + 长度），逐条断言计分；对照 = 无约束散文输出。**对照不会得 0 分**（「无大写」「无禁用词」这类项对任何文本都默认成立），判别力按「候选 − 对照」读，不要拿绝对值当分数。
- 复杂任务推理 / 编码执行：只在外部缺同档数据且该角色真要换档时补测，必须带未实现对照（stub = 0）。
- 每组合 ≥2 次重复；全满分即判饱和、不得据此胜出；单轮预算 ≤1 USD。

#### 2.3 长程 vs 短程：cost/task 会与牌价背离

- 短程（TB 4.1、CursorBench 单任务 <20 min）：cost/task 大致跟随牌价比例。
- 长程（Ramp、GDPx、VulcanBench、LHTB、本机长会话）：cost/task 由 token 放大决定，牌价便宜的档可能每任务更贵——`gpt-6.1-terra@max` 牌价是 sol 的一半，但 Vals Terminal-Bench 4.0（旧版）每任务 $2.04 vs $1.72。
- **AA 会把成本差压窄甚至搞反**：同一对模型，AA Intelligence Index v5 上 deepseek@high $0.46 vs sol@medium $0.41（deepseek 更贵），Ramp SWE-Bench v2.1 上 deepseek@high $0.22 vs sol@high $1.05（deepseek 便宜 4.8 倍；两边档位不同，只示方向）。差异来自任务尺度：AA 均任务 3.6–8.4 min（9 项中 4 项单轮问答），Ramp 单任务 7.5–18.6 min、500 个真实生产 PR。
- 换档时必须同时取「该档分数」和「该档 cost/task」；不得用低档牌价 × 高档假设 token 推成本，也不得用短程榜单外推长程结论。
- 角色分工按长程口径判断（第 4 节）；外部榜单只用于排除明显不合格的候选。

### 3. 真实实测表（同任务、同 harness、同判分）

列：角色 ｜ `model@生效档` ｜ 任务与判分方式 ｜ 未实现对照得分 ｜ 重复次数与逐次得分 ｜ 延迟 ｜ 单次 **实收 $** 与 **牌价 $** ｜ 备注（饱和 / 不一致 / 失败原因）。

- 任务必须能区分：**全部满分就换任务或加断言**，不要拿饱和数据写推荐。
- 每个角色至少覆盖「当前配置」+「候选」，缺数据就空着并标 `未验证`。
- 探针脚本内部并行调用以减少测试时间；不要串行跑十几个组合。

### 4. 本机 $/task 与 $/solved task 复算

先用历史 subagent 逐请求 usage（`~/.pi/agent/sessions` 里 subagent 会话的 assistant usage，或 `subagent-artifacts/*_meta.json` 的 `usage`）统计**该角色真实 token 构成**：每请求 in / cacheRead / cacheWrite / out、p50/p90、>100K 与 >272K 占比、每任务请求数。

再统计本机会话的轮次中位数（轮次 = assistant 请求数）与支出集中度，用来判断哪些外部榜单的任务规模能对齐；成本通常集中在少数长会话上，不要按会话数加权。

两个成本指标都要算：
- **本机 $/task** = Σ(该角色逐请求 token × 候选模型牌价) ÷ run 数；没有该模型历史数据时，用同角色 token 形状 × 候选牌价估算，并标「推算」。
- **本机 $/solved task** = 本机 $/task ÷ 成功率（成功率来源见判定规则 1）。这是取舍依据。

列：agent ｜ 请求/任务 ｜ token 构成（in/cacheRead/cacheWrite/out）｜ **本机 $/task** ｜ **本机 $/solved task** ｜ **第三方长程 $/solved task**（榜单 + 版本 + 该榜每任务轮次或模型调用数）｜ 成功率来源（榜单 + 版本）｜ 实收 $/task ｜ 构成来源（历史 usage / 推算）。

- context tier 按**逐请求**判定（超阈值整请求跳档）；缺 token 构成时给假设或区间，**不要伪精确**。
- AA 的 cost/task 是外部 workload 估算，不是公司账单，两个口径不得混用。

### 5. 角色推荐表（基于 pi-subagents 已安装 agent 的职责范围）

先读已安装 agent 定义（`~/.pi/agent/npm/node_modules/pi-subagents/agents/*.md`）确认职责与默认 thinking。角色集 = 已安装 agent md ∪ `paid.json` 的 `agentOverrides` 键；override 键没有对应 agent md 时先报死配置，不为其推荐模型。

`worker`（唯一 writer）、`reviewer`（read-only 校验）、`scout`（压缩上下文侦察）、`researcher`（web 研究）、`oracle`（fork 上下文兜底）、`plan`（契约作者，须有本地 agent md）、`delegate`、`default`（`subagents.defaultModel` 槽，非 agent）。
外部 CLI agent（`claude-code` / `codex-exec` / `cursor-agent`）及其 `-writer` 变体与 `evidence-auditor` 各占一行写「不适用 + 原因（不吃 gateway 额度等）」。

列：agent ｜ 职责摘要（引 agent md）｜ **推荐 model@档** ｜ **本机 $/solved task**（无成功率数据时写 `$x/task（未含失败成本）`）｜ 该角色最依赖的基础能力（推理 / 指令遵循 / 编码执行，引第 2 节数据）｜ 依据强度（实测 / 外部基准 / 推算 / 未验证）｜ 备选与不选理由 ｜ 回访条件。

### 6. 未验证与回访

列出：没有同档数据、只跑过 1 次、成本靠假设、依赖上游可变项（路由/折扣/alias 变更）的项，以及每项的灰度方式（预算上限、样本数）与回访触发条件。

## 交付

- 结论写在会话里；需要留档时按「结论 + 依据强度」体例补一节（只写结论、来源、生效档、未验证项，不写过程）。
- **不动 `paid.json` / `settings.json`。** 最后只问两个问题：
  1. 是否把推荐结果同步到 paid profile？（y/n）
  2. 是否执行 `/subagents-load-profile paid`？（y/n）
- 同意同步后，才检查旧模型引用零残留，并单独确认是否 commit / push（push 必须显式批准）。

$@
