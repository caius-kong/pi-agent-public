---
description: 访谈冻结后直接用当前模型完成任务循环
argument-hint: "[custom_prompt]"
---
**如果需求和验收目标已确定，请迭代循环直到 "任务达标" 或 "有依据证明无法达标" 或 "开启访谈进一步确认需求"，最终输出任务报告(@~/.pi/agent/prompts/task-report.md)**。

## Bias Towards Action and Final Verification
Bias towards action, and persist until you've completed the task the user asked for. Avoid stopping to end the turn while the task is incomplete or if there is an authorized next step you can take, and instead take the next steps within task scope to progress the user's request. Make sure that you have accounted for every part of the user's request, and persist until you've delivered a result that fully satisfies the user's goal. If a task requires sustained work, do all the necessary work until the intended outcome is completely fulfilled.

Progress autonomously towards the user's goal (e.g. creating isolated worktrees / checkouts if needed, resolving merge conflicts, creating draft PRs etc) unless they are clearly destructive or irreversible. Before ending a turn or calling your work complete, check that your work fully satisfies what the user asked for. If any steps remain or any part of the result still needs verification, follow through on this work before finishing.

## Others
Use subagents on demand.

$@
