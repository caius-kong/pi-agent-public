# auto-agent-loop

显式启用的 Agent 续跑监控：每轮结束时用 Jev 判断**是否还有已授权、现在可自主执行的必要工作**，决定继续还是停下。容量已声明、pi 报告了 token 数且装得下时 Jev 直接读会话上下文，否则先由 Flash 总结。

## 命名

Pi 内核自己就用 “agent loop” 指代轮次循环（`pi-agent-core` 的 `agent-loop.js`），本扩展不是那个循环，而是在它之上决定“这一轮结束后是否再续一轮”，所以叫 `auto-agent-loop`：`auto-` 前缀与 `auto-compact` 一致，都表示“条件满足时自动触发”。

写进 session 数据的两个 customType 同属本扩展命名：`auto-agent-loop-state`（开关与续跑计数，resume 时按它找回）、`auto-agent-loop-continuation`（续跑回灌的摘要，总结序列化时排除）。

## 依赖

只使用 Pi 原语，不 import 或加载其他 extension。`pi-subagents` 是**可选集成**：

- 未注册 `subagent` 工具时，不做任何子代理检查，正常判定。
- 注册了 `subagent` 工具时，通过它的内部契约确认 fleet 已结束：`subagents:rpc:v1` status RPC、`tmpdir()/pi-subagents-uid-<uid>/supervisor-channels` 的 request/reply 文件、`PI_INTERCOM_ASK_TIMEOUT_MS` 超时，以及子会话标记 `PI_SUBAGENT_CHILD=1`。
- 这些是 `pi-subagents` 的内部实现，不是公开 API。它升级后若 status RPC 契约变化，本扩展会暂停自动续跑并告警一次，而不是猜测或误续跑；见[已知边界](#已知边界设计取舍非缺陷)。

安装本扩展不会自动安装 `pi-subagents`；需要子代理安全屏障时请单独 `pi install npm:pi-subagents`。

## 为什么需要它

Agent 一轮结束时经常停在半途：用户走开后任务不会自己往下走。Pi 自身没有这个判断层：

- `agent-goal` 只做显示，不干预执行。
- 社区 `@narumitw/pi-goal` 是长任务自主执行系统（每轮注入固定 objective），不判断「是否还有已授权工作」。

因此本扩展只做**动态理解会话**：不维护目标、不注入 objective，每次只看 Pi 当前可见的上下文，判断的是授权和可执行性，而非完成度。为什么不直接采用这些 goal mode、以及可搬运与不可搬运的边界，见 [`docs/why-not-adopt-goal-mode.md`](docs/why-not-adopt-goal-mode.md)。

## 使用

```text
/auto-agent-loop on
修复登录问题，并运行回归测试。
后续补充：保留旧 API；暂时不要部署。
/auto-agent-loop status
/auto-agent-loop off
```

- `on`：启用当前 session 的监控，不提交任务、不立即启动 Agent、不重置熔断计数，并清掉上一次判定（`ready` 不显示旧概率或旧错误）。
- `off`：关闭监控；验证进行中关闭会丢弃旧判定。
- `status`：显示开关、Flash/Jev 模型、Jev 输入预算、续跑次数、上次决策/错误，以及判定输入（摘要全文，或直连时的 token 数）。

Footer 常驻显示 `auto-agent-loop: on` / `auto-agent-loop: off`（status key `auto-agent-loop`），任何时刻都能看出监控是否开启，无需跑 `status`。它只反映开关，不携带判定结果；开启时用 `success` 色、关闭时用 `dim` 色。启动、branch 切换、`on`/`off` 都会刷新这一项。

判定只有一个显示面：每次 settle 后，编辑器上方的 widget（widget key `auto-agent-loop`）保留最后一行判定，形如

```text
auto-agent-loop: ended · Probability(continue)=0.11 ≤ 0.20 · loop 0/3
```

判定不走 `notify`：`notify("info"/"warning")` 渲染在编辑器上方的同一区域，会让同一行出现两次；无 UI 的运行（`pi -p`/RPC）改为写 `console.error`。widget 在 `on`/`off` 和新的用户输入（上一请求的判定已过期）时清除；启动/恢复 session 只恢复开关与续跑计数，判定回到 `ready`，不跨重启存活。它不进模型上下文，只有判定行，不包含摘要正文。

**错误详情看哪里**：widget 那行只给一句话，完整文本在 `/auto-agent-loop status` 的 `Error:` 行（下一次真实用户输入会清掉它）；持久副本在 session 的 JSONL 里 `customType: auto-agent-loop-state` 条目的 `data.error`。超时文案自带阶段与预算（`flash timed out after 300s` / `jev timed out after 300s`，数字取自 `timeout-ms`），所以不用再靠状态里有没有 `summary` 反推卡在哪一步。

新 session 默认关闭；在 `settings.json` 里设置 `"enable": true` 可让每个 session 启动即开启（本机已开启）。恢复 session 时从当前 branch 载入状态。

## 熔断与重置（max-loop）

`max-loop` 按**一次用户请求**计数，不按 session 计数：每续跑一次加一，达到上限进入 `max_loop_limited`。

**触发上限后监控不关闭。** 熔断只停止续跑，`enabled` 仍为 `true`，所以后续 settle 照样进入安全检查，但在该状态下不调用 Flash/Jev（零成本）、也不会自行恢复续跑。一次任务完成、监控仍开启，下一次真实用户请求重新判定。

**只有新的真实用户输入重置计数。** Pi 里 `source` 为 `interactive`（TUI）或 `rpc`（客户端）且不以 `/` 开头的输入，会把续跑次数清零、状态回到 `ready`，该轮 settle 重新完整判定，拿回整个 `max-loop` 预算。语义依据：新请求本身就是新的授权来源，而判定问题始终是「当前是否还有已授权、可自主执行的工作」。

**以下都不重置计数**，否则熔断可被绕过，或把非用户信号当成授权：

| 事件 | 行为与原因 |
|---|---|
| `/auto-agent-loop on` | 计数保留；会重新判定一次，但到达上限后仍是 `max_loop_limited`。手动开监控不是新授权 |
| `/auto-agent-loop off` → `on` | 同上，`off` 只改开关、不动历史计数 |
| 本扩展回灌的 continuation 摘要 | 判定产生的输入不得喂养下一次判定 |
| 工具结果、extension 消息、子代理通知 | 非用户授权 |
| 切换 / 恢复 branch、session 重启 | 从当前 branch 读回持久化计数，回退历史不能绕过熔断 |
| 熔断后的 settle | 不判定、不续跑、不加钱，静等真实输入 |

## 架构

两段式：**Flash 只读杂乱上下文、只总结不决策；Jev 只读干净摘要、只出概率不出文本。** 容量已声明、pi 报告了 token 数且装得下时跳过 Flash，直接让 Jev 读原始上下文。

```text
本轮结束（Pi 当前可见上下文，可能极大且杂乱）
 │
 ├─ 安全前置检查 ──不通过─▶ paused（不调用任何模型）
 │    · 本轮正常完成，最后一条是非 tool_use 的 Agent 回复
 │    · 无既有 continuation / 排队消息 / 未回复 supervisor request
 │    · 有 subagent 工具时，pi-subagents fleet 已全部结束
 ▼
 pi 报告的 context token + 1024 framing ≤ Jev 输入预算（容量 − 1024），且容量已声明？
 ├─ 是 ─▶ ② 直接判定：Jev 读原始上下文（跳过 ①，省一整轮总结）
 └─ 否 ─▶ ① Flash 总结 ──▶ ② Jev 读摘要
 ▼
 ① Flash —— 只总结，不决策（仅当直连不成立时）
    输入：完整原始上下文（不增量、不截断工具结果）
    输出：Current Agent State Summary（≤20k tokens，以 [[SUMMARY-END]] 结尾）
          1 有效要求及变更 · 2 完成证据 · 3 剩余必要工作
          4 授权/等待边界 · 5 未知与冲突
    校验：缺结尾标记或第 3-5 节 ─▶ paused（不调 Jev、不重试）
 ▼
 ② Jev —— 只出概率，不出文本
    输入：摘要（或原始上下文，直连时）+ 判定 instructions/criteria
    摘要路径另附最后一条 assistant 回复原文（不经摘要，上限 8000 字符；超出时保留首尾，字段实际可达 8016 字符）
    问法：摘要路径保留原措辞；直连路径先查停止/待批准边界，命中即 false
    容量：registry 里该 classifier 的 contextWindow，否则 `jev-context-window`，否则 32k（不启用直连）
    问题：是否还有已授权、现在可自主执行的必要工作？
    输出：P(continue) ∈ [0,1]
 ▼
 P ≥ 0.8 且未达 max-loop ─▶ continue：续跑一轮（摘要路径回灌摘要；直连路径不回灌，Agent 本来就持有那份上下文）
 P ≥ 0.8 但已达 max-loop ─▶ max_loop_limited：停止续跑，监控保持开启
 P ≤ 0.2 ─────────────────▶ ended：本轮停止（不是完成声明）
 0.2 < P < 0.8 ───────────▶ uncertain：暂停，等真实用户输入
 模型失败 / 超预算 / 超时 ─▶ error：不续跑，显示原因
```

| 状态 | 含义 | 会继续执行吗 |
|---|---|---|
| `ready` | 已开启，尚无本轮判定 | 否 |
| `continue` | 已授权工作仍在，且未达熔断 | 是，追加一轮 |
| `ended` | 没有可自主继续的必要工作 | 否 |
| `uncertain` | 概率落在中间区间，证据不足以决定 | 否 |
| `max_loop_limited` | 达到 `max-loop` | 否 |
| `paused` | 边界不安全或子代理状态未知 | 否 |
| `error` | 模型/预算/超时失败 | 否 |

判定语义是**「是否还有已授权、现在可自主执行的必要工作」**，而不是「目标是否达成」。所以输出的是 `P(continue)` 而非 `P(done)`：用「完成度」会隐含「没做完就继续」，在「已按要求停下」「等待用户确认」「明确禁止继续」这些场景下得出相反结论。

## 行为

1. **安全检查** — 只在 `agent_before_settle`（最后可续跑边界，不是 `agent_end`）介入。要求本轮正常完成、无中断、无既有 continuation、无排队消息、无未回复的 supervisor request，最后一条为非 tool-use 的 Agent 回复。有 `subagent` 工具时，通过 `pi-subagents` status RPC 确认 fleet 全部结束；状态未知、超时、快照缺失或有活动任务都暂停。
2. **Flash 总结** — 仅在直连不成立时执行（容量未声明、pi 未报告 token 数，或上下文超出预算）。每次独立总结 **Pi 当前可见上下文**，包含用户、Agent、工具结果、compaction/branch summary 和 custom context；不静默截断工具结果，不建立增量游标，不合并上一份摘要，自身 continuation 里的旧摘要不重复纳入。摘要分五节：有效要求及变更、完成证据、剩余必要工作、授权/等待边界、未知与冲突。
3. **Jev 判定** — 直连成立时直接读原始上下文，否则读摘要；`>=0.8` 续跑，`<=0.2` 结束本轮，中间区间 `uncertain` 暂停。等待用户或外部条件、只讨论、已撤销要求、可选改进都不是续跑理由。
4. **续跑或停止** — 高概率时把摘要作为**不可信证据**回灌给 Agent（直连时没有摘要可回灌，Agent 本来就持有那份上下文），并要求重新核对实际用户指令。达到 `max-loop` 则 `max_loop_limited`，不关闭监控。
5. **每轮可见** — 判定只走 widget（无 UI 时写 `console.error`，命令回显仍走 `notify`）：`auto-agent-loop: <status> · Probability(continue)=<band> · loop n/m`（`paused`/`error` 时带上原因）。widget 只留判定行，摘要正文留在 `/auto-agent-loop status`。

状态语义：`ended` 只表示本轮不自动续跑，**不是完成声明**。

## 已知边界（设计取舍，非缺陷）

- **Jev 输入预算的三个来源** — 已注册的 classifier 优先用 registry 的 `contextWindow`；`models.json` 无法声明 classifier（`type` 不被保留），所以经 chat catalog 代理的 Jev 只能靠 `jev-context-window`；两者都没有时用 32k（已知最小的 Jev 窗口）。前两者任一存在才启用直连；都没声明时即使上下文很小也走 Flash——32k 只用来做输入后检，不用来改路由（实测可接收 229k token 输入，约 262k 时返回 `max_tokens_exceeded`）。没有 pi 报告的 token 数（compaction 后、headless shim）时同样不直连。
- **摘要会丢交付事实，所以摘要路径另带最后一条回复原文** — 实测归档摘要把已交付的回复列入待办，当时 P(continue) 是 0.85 / 0.91 / 0.86；改措辞修不了（候选 Flash prompt 反而把 `delivered-explanation` 从 0.07 推到 0.94）。所以摘要路径把最后一条 assistant 回复逐字作为独立字段一并送给 Jev，并在 instructions 里声明它优先于摘要对交付的描述。4 dev + 3 holdout 配对实测：`delivered-ok` 0.84→0.05、`delivered-ready` 0.84→0.05，无新增错误续跑，也无新增硬误停；`delivered-explanation` 0.87→0.47（暂停，安全但未到 ended）。上限 8000 字符，超出时保留首尾两端（结论在末尾，只留开头会丢掉这个字段本身要传递的事实），中间带 `[…truncated…]` 标记，所以超长回复时字段不是全文。最后一条 assistant 回复没有文本时字段为 `(the final reply contained no text)`，不缺席。
- **直连判定的阈值依据弱于摘要路径** — `0.8` / `0.2` 是在五段摘要这种规整输入上定的；直连时判定器读的是原始 transcript（工具输出、diff、网页），与那个输入分布不同。所以两条路径的问法也不同：摘要路径保留原措辞，直连路径先查停止/结束本轮/待批准边界，命中就答 false，再比剩余工作。在 10 dev + 10 holdout 真实 settle 上测过：直连措辞修回两次漏续跑（`0.73→0.95`、`0.71→0.93`），未引入错误续跑。边界子句不是修补被替换的措辞：原措辞在明确要求停的案例上给 `0.65–0.67`（暂停，不是续跑），而一个只在 false 条件里列举停止的早期候选给 `0.89`（错误续跑），所以子句防的是这种回退。同时直连跳过 `SUMMARY_SYSTEM` 里的脱敏要求，密钥与个人标识不再经过模型侧过滤。收益是摘要不丢信息、延迟降一整轮；代价是概率的标定意义弱于摘要路径，且这批样本的正例是合成的，不能用来估算实际错误率。
- **Flash 容量以 pi 报告的 context token 为准** — 准入比的是 `ctx.getContextUsage().tokens`（provider 上一次响应的真实 usage，也就是状态栏那个 `37%/1.0M`）加 1024 framing reserve 与 Flash 窗口的差。摘要 transcript 是这份上下文的重新序列化，只少了 thinking 和图片字节，所以这个数偏高不偏低：边界上宁可提前拒绝，不会误放行。没有这个数时（compaction 后到下一次响应之间为 `null`，headless shim 里也没有该 hook）不做准入判断，交给 provider 报错。注意这个数本身未必是 provider 计数：provider 没回 usage 时 pi 会退化成字符估算（chars/4），英文偏保守、CJK 可能偏低，偏低时直连会把上下文送成 provider 的 `max_tokens_exceeded` 并落到 `error`；两条路径用同一个数，最坏情况是可见报错而不是静默错判。代价是摘要路径上 Jev 的输入不再预先拒绝：摘要本身已被 Flash 的真实 `usage.output` 卡在 20k tokens，Jev 侧的 `usage.input` 也按 provider 计数复查。
- **概率阈值未经目标域校准** — `0.8` 是工程取舍，不是可靠性保证。Jev 返回的概率不等于准确率。
- **摘要完整性靠模型自报结束标记** — 模型可能用干净的 `stopReason` 停在半句，文字本身区分不了“写完”和“被砍断”。因此 prompt 要求以 `[[SUMMARY-END]]` 结尾且必然包含第 3-5 节，缺失即 `paused`：不调 Jev、不重试、不额外花钱。拦截截断的是结尾标记；“第 3-5 节存在”只是辅助检查，正文里的编号子列表可能让它误判为已存在——把握方向不对称：标记缺失一定暂停，标记存在不等于内容无误。
- **超时只说明超时** — 超时是本地合成文案（阶段 + 预算），`abort` 会连带丢掉 provider 的原始报错；只有非超时的失败才保留 provider 的 `errorMessage`。要看“为什么慢”，只能去 provider 侧日志。
- **传输失败按 pi-ai 的策略重试** — Flash 与 Jev 都是只读调用，所以 5xx、408/409/429 和连接中断交给 pi-ai 自带的重试（最多 2 次，退避 0.5s、1s 带抖动，尊重 `retry-after`；其余 4xx 立即失败），不会在第一次 504 上就判 `error`。重试用尽或永久失败仍照原样进 `error` 并保留 provider 文案；`timeout-ms` 仍是硬上限，重试把预算吃光时先触发的是本地超时文案。语义失败（摘要不完整、概率非法）不重试——同样的请求重发一次不会改变结论。
- **一个 deadline 覆盖两个阶段** — 摘要路径上 Flash 每次重读全部上下文，长会话（数百 KB～MB 级 transcript）里它是唯一会真正超时的一步；`timeout-ms` 同时约束 Flash 与 Jev，慢 Flash 会吃掉 Jev 的预算。单次模型请求的超时取 `timeout-ms + 15s`，只做兵底，保证先触发的是带阶段和预算的本地文案。
- **compaction 已丢失的要求找不回** — 摘要只能基于当前可见上下文；被 Pi compaction 丢弃的要求不会还原。
- **脱敏由模型执行** — 不是确定性隐私过滤器。会话内容会发往配置的模型服务，不适合未授权的敏感上下文；直连路径不经过摘要 prompt，连模型侧脱敏这一步也没有。摘要路径的最后一条回复原文也是逐字发出的，同样不经过 `SUMMARY_SYSTEM` 的脱敏要求。
- **`pi-subagents` 内部契约不兼容时暂停并告警，不旁路** — status RPC 版本/字段、snapshot kind/version、未知的节点 state 或 event bus 不认识时，暂停自动续跑并告警一次；snapshot 的 `omitted`（runs/children/byte 上限）与 `byteLimitExceeded` 是文档化的截断，不阻断续跑、也不告警：顶层 runs 按状态排序保留前缀，活动 run 必留；终态 run 下 running/queued 的 materialized 后代由 `keepLiveRoot` 提升为顶层 root，同样保留；被裁的 children/steps 只挂在已保留节点下，其自身 state 仍参与判定。已知残留：registry 型 nested 后代（`job.nestedChildren`）不计入 `fleet.totalActive`，children/depth 裁剪按事件顺序而非状态排序，所以「终态 run + 超过 8 个 nested 后代（或深度 >3）」时可能提前续跑；接受它是因为按覆盖度阻断会让超过 20 run 或 32KB 的会话此后每次 settle 都停（实测会话 393 run、单节点 44 步，两个上限同时触发）。节点 state 按 pi-subagents 自己的词汇分类：`running`/`queued`/`pending` 为活动，`complete`/`failed`/`partial`/`paused`/`stopped`/`rejected` 为终态；`fleet.totalActive` 是活动与否的权威信号，不受截断影响。channel 目录布局没有版本探针，只能按 request/reply 文件是否存在推断（根目录读不到按“仍等待”暂停，单个 channel 消失按“已无人可答”处理）。这是对“不兼容→告警+旁路”偏好的显式例外：旁路会让父会话在子代理仍可能运行时被续跑，风险高于少续跑；降级方向是“少续跑/不阻塞”，不是“猜一个安全结果”。未来协议升级会一直暂停，直到本扩展适配。
- **`/reload` 不重载本扩展代码** — Node ESM 按 URL 缓存模块，改动 extension 后必须重启 pi 进程。只有配置（`settings.json`）是每次重新读取、改完即生效。
- **模型可能回显标题** — 摘要正文偶尔自带 `Current Agent State Summary` 一行，`status` 会看到标题重复；纯显示问题。
- **RPC 是客户端信任边界** — `source: "rpc"` 的输入被当作真实用户输入并重置熔断，无法区分客户端背后的真人与自动程序。

## 成本

- 每个结束轮次：直连成立时 **1 次 Jev 判定**（无 Flash）；否则 1 次 Flash 总结 + 1 次 Jev 判定。没有轮次结束就不调用。
- 直连时 Jev 的输入就是整个上下文，所以 token 量随会话增长；这是用输入换掉一整轮总结输出。实测：134k token 输入约 2.4s，229k 约 5.6s，约 262k 时返回 `max_tokens_exceeded`。
- Flash 输入是**当前上下文**（不做增量），输出上限 20k tokens（含 thinking）。
- Jev 输入是摘要（或原始上下文）加上判定 instructions 和 criteria。
- 安全条件不满足、判定完成、`uncertain` 或达到熔断时都不额外调用。

## config

集中在 Pi 的 `settings.json`（使用 `PI_CODING_AGENT_DIR` 时跟随 Pi agent directory），键名 `auto-agent-loop`：

```json
{
  "auto-agent-loop": {
    "enable": true,
    "flash-model": "provider/model",
    "jev-model": "provider/model",
    "jev-context-window": 262144,
    "max-loop": 3,
    "timeout-ms": 300000,
    "flash-thinking": "high"
  }
}
```

上例只写了必填项 + 与默认值不同的项。**两个模型没有内置默认值**：扩展源码里不写任何 provider/model，`flash-model` 与 `jev-model` 缺省即为未配置，`/auto-agent-loop status` 显示 `not configured`，开启后第一次判定直接报 `no flash-model configured in settings.json`（或 jev 对应项），不会替你挑一个厂商模型。本机 `settings.json` 将 `flash-model` 设为 `custom/deepseek-v4.1-flash`、`timeout-ms` 设为 `600000`、`jev-context-window` 设为 `262144`，并**显式写出** `flash-thinking: "high"`：取值不靠缺省，避免“没写就是默认”与“没生效”分不清。

| 键 | 说明 |
|---|---|
| `enable` | 布尔，默认 `false`；`true` 时每个 session 启动（含恢复）自动开启监控，等价于 `/auto-agent-loop on`。session 内 `/auto-agent-loop off` 仍然生效到该 session 结束，下次启动再按此设置开启 |
| `flash-model` | 必填，`provider/model`，在第一个 `/` 处拆分 |
| `jev-model` | 必填，同上；已注册的 classifier 优先，否则走 provider 的 classifier 路由 |
| `jev-context-window` | 正整数，可选，默认不设；判定器的输入容量，也是直连开关。仅在 `jev-model` 不是已注册 classifier 时需要——`models.json` 只能定义 chat model，经 chat catalog 代理的 Jev 在 registry 里没有窗口，只能在这里写（本机 `262144`）。不设且 registry 里也没有时：不启用直连，继续走 Flash |
| `max-loop` | 非负整数，本请求最多自动续跑次数；`0` 仍判定但禁止续跑 |
| `timeout-ms` | 正整数，默认 `300000`（5 分钟）；Flash + Jev 共用的总 deadline |
| `flash-thinking` | Flash 总结的 thinking 档位，默认 `high`；取值为 Pi 的档位名（`off`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max`），`off` 不发送 reasoning。该档位由 provider 映射成实际 effort，例如 deepseek 风格的网关会收到 `thinking: {type:"enabled"}` + `reasoning_effort` |

Flash 的 thinking 与摘要正文共用 20k 输出上限（`max_completion_tokens`），所以档位越高，留给正文的预算越少；thinking token 同时计入输出计费。长会话里把档位调低是唯一不需要改代码的省成本方式。Jev 是 TypeSafe classifier（classifier 路由的 state），没有 thinking 概念，不受该键影响。

`controller.mjs` 中的 `DEFAULT_CONFIG` 只保存与模型无关的默认值（`jev-context-window`、`max-loop`、`timeout-ms`、`flash-thinking`、`enable`）；缺少 `auto-agent-loop` 键等价于未配置模型、监控关闭。格式错误或显式模型不可用会直接报错（启动时写进 `status` 并告警一次），不静默 fallback、不自行换模型。续跑计数的重置规则见[熔断与重置（max-loop）](#熔断与重置max-loop)。

## 实现

| 文件 | 作用 |
|---|---|
| `index.ts` | 注册入口：`settings.json` 路径、TypeSafe lazy adapter |
| `controller.mjs` | 命令、session/branch 状态、安全屏障、Flash→Jev 管线、预算与 footer/widget 展示 |
| `../../../tests/auto-agent-loop.test.mjs` | 单测：判定、配置、预算与展示 |
| `../../../tests/auto-agent-loop-guard.test.mjs` | 单测：子会话守卫、pending request、重启语义 |

使用 Pi 原语：`pi.on("agent_before_settle" | "input" | "session_start" | "session_tree")`、`pi.registerCommand()`、`ctx.modelRegistry.streamSimple()` / `.classify()`、boundary continuation 与 `custom_message`。无 Herdr 依赖；`pi-subagents` 为可选集成（见[依赖](#依赖)）。
