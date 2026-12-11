---
description: 轻量级 plan-exec pipeline：oracle 审查方案是否满足原始需求/用户目标，确认后调度 worker 实施、reviewer 审查。方案确认后使用。
argument-hint: "[plan_or_custom_prompt]"
---

# Tasks:
流程：oracle 审方案 →（reject，含首轮最多审 3 次）改方案重审 ｜（confirm）worker 实施 → reviewer 审改动 →（可复现 HIGH）回 worker → 报告

1. 审方案：只把方案、原始需求/目标、相关路径、已知 HIGH 风险（含前轮）交给 oracle，一次审完，要它给出明确 confirm/reject。
   可阻断的只有三类：范围错误、需求未覆盖（含验收标准立不起必需结果）、HIGH 风险未处置。每条阻断项给证据 + 一句话要求达到的结果，不指定测试/脚本/实现；其余全记 notes。
   报 HIGH 前先算账：写清具体失败代价（谁受损、多大、能否事后纠正）和大致概率；代价只是几条 token、一个被搞糊涂的 agent 的返工、或看报告就能纠正，且没有不可恢复的副作用，记 notes。harness 本身没有的能力（如原子性、发送者身份、请求绑定）不算保障不可信，也不算 HIGH，也不豁免下一句的控制矛盾——方案写明残余风险和退让动作、且退让动作仍能满足必需结果即可。
   检查不是保障：能发现违规的检查（如"不可读"探测）不能让只读的部署变得不可读。控制之间互相矛盾、无法同时满足要求，按 HIGH 风险未处置处理。
   可执行 = 必需结果可验证 + 保障可信；缺清单、缺具体检查、缺实现选择都不算缺口。
2. 交接前自己复核一遍：任一 HIGH 保障仍有未解决的矛盾，oracle 说 confirm 也按 reject 处理，不要替方案裁定哪条压过哪条。无阻断项就按 confirm 处理；reject 只改符合阻断项的条款再送审，审查最多 3 次（首轮算一次），第 3 次仍不 confirm（含被复核否决）就停下来问我。同一个阻断项连续两轮被阻断，就停下来问我，不要再送第 3 轮。
3. confirm → 按需调度 worker 实施 MVP，notes 不阻塞交接；再调度 reviewer 审查实际改动（含测试接线与脚本）是否满足已确认方案与验收标准，不重审方案。HIGH 发现先复现再交回 worker，不可复现按假设处理；循环到没有可复现 HIGH。
4. 任务报告(@~/.pi/agent/prompts/task-report.md)

# Decision Escalation:
方案层面的分歧由 oracle 裁定，实现层面的分歧由 reviewer 裁定；仅在它们缺乏高置信度时才问我。

Additional instructions from the slash command invocation (custom prompt):

$@
