# pi agent

基于 [pi coding agent](https://github.com/earendil-works/pi-mono) 的个人定制仓库：一份装完即用的 pi 配置，含扩展、prompt 模板与 subagent profile。

## 安装

```bash
curl -fsSL https://raw.githubusercontent.com/caius-kong/pi-agent-public/main/bootstrap.sh | bash
```

这一条就够了，重跑即刷新。只在 macOS 上验证过。装完补凭据：`pi auth check --provider <p>`。

## 两个安装源

| 源 | URL | 与公开源的差别 |
|---|---|---|
| `public` | `https://github.com/caius-kong/pi-agent-public.git` | — |
| `private` | `git@github.com:caius-kong/pi-agent.git` | 多出 `agent/models.json`、`docs/`、`evals/` |

`--source auto`（默认）先用 `git ls-remote` 探测私有源：能访问就装私有源，否则装公开源。

公开源没有 `agent/models.json`，`settings.json` 里 `defaultProvider` 所指的 `custom` 因此没有定义：脚本回退到 `deepseek` 并打印一行原因。要解析 `custom`，装私有源或自带一份 `agent/models.json`。

已装过另一个源时重跑不报错：origin 改指过去，`agent/settings.json` 用新源的版本。工作区有未提交改动或未推送提交时脚本拒绝切换。

## 参数（可选）

```bash
curl -fsSL .../bootstrap.sh | bash -s -- --default-provider zai
```

管道调用时只有 `-s --` 之后的参数会传给脚本。

| 参数 | 作用 |
|---|---|
| `--source <auto\|private\|public>` | 装哪个源，默认 `auto` |
| `--default-provider <p>` | 配置该 provider 并设为默认；等价于只配这一个 |
| `--providers <a,b,...>` | `deepseek`、`zai`、`custom`，逗号分隔 |
| `--keys-file <path>` | `KEY=VALUE` 凭据文件，必须与 provider 参数同用 |
| `--hindsight-api-url <url>` / `--hindsight-token-file <path>` | 接入已部署的 Hindsight；HTTPS，或本机 loopback HTTP |
| `--rtk <install\|skip>` | 缺 rtk 二进制时是否跑官方 installer，默认 `install` |
| `--ponytail-mode <off\|lite\|full\|ultra\|skip>` | 写入 ponytail `defaultMode`，默认 `off` |

## 凭据

不给 provider 参数时完全不碰凭据。给了则按序解析：`~/.pi/agent/auth.json` 已有该 provider → `--keys-file` 条目 → 同名环境变量；都没有就跳过，若它正是默认 provider 则报错退出。

变量名 `DEEPSEEK_API_KEY`、`ZAI_API_KEY`、`OPENAI_API_KEY`（custom 用后者）、`HINDSIGHT_API_TOKEN`。凭据不进命令行参数。落盘 `~/.pi/agent/auth.json`（0600）、`~/.hindsight/coding-agent.json`（0600）。

## 已知约束

`agent/settings.json` 有本地改动时刷新会被 `git pull` 冲突拦截：先 `git -C ~/.pi checkout -- agent/settings.json` 再重跑。装了 Hindsight 后该文件必然有本地改动，重跑时要带上原来的 `--hindsight-api-url`，否则 Hindsight 扩展登记会丢。

## 仓库内容

`agent/extensions/` 自定义扩展 · `agent/prompts/` 工作流模板 · `agent/profiles/pi-subagents/` subagent 选型 · `agent/jobs/` 定时任务脚本与 prompt · `herdr-plugins/` Herdr 插件 · `AGENTS.md` 行为准则。

`paid.json` 是选型参考（按角色记推荐的 model × thinking），它引用的 provider 只在私有源的 `agent/models.json` 里定义，公开安装不要照它改 `settings.json`。

skills 不随仓库携带。公开的五个在 [public-skills](https://github.com/caius-kong/public-skills)：`skill-gate`、`agent-team`、`install-pi-on-remote`、`planner-executor-pipeline`、`open-github-repo`；其余保持私有。另可参考 [mattpocock/skills](https://github.com/mattpocock/skills)、[anthropics/skills](https://github.com/anthropics/skills)。

## 自定义 Extensions

| 扩展 | 功能 | 命令/配置 |
|---|---|---|
| **notify** | 会话真正静默后发一次系统通知（macOS/Linux/Herdr） | 需 `terminal-notifier` 权限 |
| **agent-goal** | 编辑器上方 widget 显示主代理当前目标 + 最后用户 prompt | `/agent-goal on\|off` |
| **auto-agent-loop** | Flash 总结会话状态，Jev 判断是否还有可自主执行的必要工作；有则续跑 | `/auto-agent-loop on\|off\|status` |
| **permission-gate** | hard-deny 底线 + YOLO 模式 + allowlist + git force-push 语义 | `/yolo`、`permission-gate.yolo`、`~/.pi/agent/permission-gate-allowlist.json` |
| **session-budget** | 会话成本硬上限（含 subagent） | `sessionBudget`、`/budget [usd\|off]` |
| **auto-compact** | context 超阈值时由模型选择安全检查点压缩并续跑；声明了 `cost.tiers` 的模型阈值自动压到涨价边界之下 | `/auto-compact [0-100\|off]`、`settings.json` 的 `auto-compact` 键 |
| **system-prompt-header** | footer 显示 system prompt 的估算 token 数（chars/4） | — |

各扩展的设计决策与验收细节见其目录下的 `README.md`；单文件扩展（`bookmark`、`git-checkpoint`、`protected-paths`、`rtk` 及 Herdr/Orca 集成）行为见文件头注释。

footer 那一行由各扩展 `ctx.ui.setStatus()` 按状态 key 字母序拼接，不换行，超宽从尾部截断——加新状态时 key 名就是唯一的排序手段。

## 测试

`node --test tests/*.test.mjs`；测试约定见 [AGENTS.md](./AGENTS.md)。

`tests/session-budget-fork*.test.mjs` 静态 import `agent/npm/node_modules/jiti`，而 `agent/npm/` 不随仓库携带：fresh clone 下这两个文件报 `ERR_MODULE_NOT_FOUND`，先跑一次 `./bootstrap.sh` 再跑测试即可。
