# 本地 Agent 评测仓库

用 Promptfoo 调度，调用本机 Harness 跑评测题，业务验收由仓库内固定的测试和共用判分程序完成。
题目、适配器、判分程序和验收测试都在这个仓库里，题目可以使用内置样本或指定 Git 仓库的固定提交。

## 目录

```text
promptfooconfig.yaml      # Prompt、Provider、用例 vars 与公共断言
profiles/<name>.json      # Provider、模型、窗口、输出上限与压缩参数（不含凭据）
cases/<caseId>/
  case.json               # 样本来源、安装/准备/运行命令、预算、检查项与测试清单
  prompt.md               # 发给 Agent 的任务原文
  acceptance/             # 本题行为测试、回归测试、约束测试与测试工具
samples/
  order-service/          # order-errors、memory-development 使用的样本项目
  memory-sample/          # cross-session-memory 使用的样本项目
src/
  prompt.mjs              # 按 vars.caseId 读取任务原文
  provider.mjs            # Provider 入口：建尝试目录与指纹 → 选场景 → 落盘结果
  scenarios/              # 评测场景注册表：每个场景同时声明 schema 校验与执行流程
    index.mjs             # SCENARIOS 注册表与 selectScenario（无/多重匹配报错）
    standard.mjs          # 普通场景：matches/validate/normalize + 预检→副本→执行→留证→验收
    memory.mjs            # 记忆场景：同上 + 多会话编排、evaluator 驱动的会话后处理
  case.mjs                # 题目解析：共通校验 → selectScenario → 场景 validate/normalize
  case-helpers.mjs        # case.json 共享校验/归一化工具（checks/constraints/commands/limits）
  workspace.mjs           # 工作副本准备、依赖安装、产物归档、验收副本
  harness-server.mjs      # Harness 服务进程生命周期：启动、环境、凭据、端口、停止、诊断
  harness-run.mjs         # 在已启动服务上驱动 Run：SSE 订阅/续订、取消、终态判定
  harness.mjs             # 桶文件，统一再导出以上两个模块（现有 importer 零改动）
  grading.mjs             # 执行测试、解析报告、按共用规则判分
  memory-flow.mjs         # 跨会话记忆题：隔离仓库 / worktree / 记忆目录、多会话编排与留证
  memory-evaluators.mjs   # 跨会话记忆的判分函数（写入、召回、修改、忘记、隔离、截断、成本）
  memory-grading.mjs      # 记忆题的判分入口：检查项 + 成本对照组件项
  preflight.mjs           # 预检、Harness 构建、准备结果核对、题目内容指纹与提交解析
  attempt-env.mjs         # 场景共用的环境变量构造与 AbortSignal 合并
  result.mjs              # 内部 result → evidence 摘要的统一外壳
  assertion.mjs           # 已保存结果到 Promptfoo 断言的映射
  fingerprint.mjs         # 环境指纹与过程指标
  case.mjs / local-config.mjs / files.mjs / exec.mjs / paths.mjs
test/                     # 适配器、判分、断言映射、Promptfoo 接线的确定性测试
local.json                # 本机路径与凭据文件位置（不提交）
results/<attempt>/        # 执行副本、证据、Harness 数据库（不提交）
```

## 按计划开发聊天输入框（expand-input）

Agent 收到一份已确认的计划，在 Westie 的历史提交 `b759cca` 上实现输入框展开和收起。每次尝试都从相同样本开始，使用一次会话、一次模型任务。固定的计划和开发指令在 `cases/expand-input/prompt.md`。

题目的 `repository.url` 和 `repository.baseCommit` 指定 Agent 工作目录的起点。执行 Agent 的版本取自本机 `harnessCheckout`；两者的提交分别记在结果指纹的 `baseCommit` 和 `harnessCommit`。

先在评测仓库根目录安装依赖并校准起始版本。这一步无需模型凭据。

```sh
npm ci
npm run test:acceptance-selfcheck -- expand-input
```

按下文「本机配置」填写 `local.json` 的 Westie checkout 和凭据文件后，运行一次真实模型评测。

```sh
npm run eval -- --config promptfooconfig.yaml --filter-pattern '^expand-input$' --no-cache --max-concurrency 1
```

重复抽样时可追加 `--repeat 5`。在 `results/attempt-NNN/result.json` 查看各检查项，在 `artifacts/vitest-report.json` 查看具体断言。验收覆盖展开与收起、展开后的发送操作，以及两个状态下的 Lucide 图标。Agent 提交的组件测试必须在新实现上通过，并且至少有一条用例能在换回原组件后失败。仅图标项失败时，即复现了历史首版的遗漏。

## 按规格实现会话分叉与回传（conversation-fork-web）

从 Westie 的 `d73d9b8` 开始，Agent 在一次会话中阅读已有产品规格、交互原型和技术方案，完成 Web 端开发。题面见 [prompt.md](cases/conversation-fork-web/prompt.md)。使用 baseline 配置，最多 256 步，任务超时 90 分钟。

```sh
npm run test:acceptance-selfcheck -- conversation-fork-web
npm run eval -- --config promptfooconfig.yaml --filter-pattern '^conversation-fork-web$' --no-cache --max-concurrency 1
```

验收在 jsdom 挂载实际 App，模拟 HTTP 和运行状态流，检查分叉位置、会话树、继承历史、回传顺序、草稿、丢弃和冲突恢复。另检查改动范围、Web 原生套件和类型检查。新增测试按 `web/src` 下通过的用例数相对基线是否增加判分，测试内容的有效性需另行审阅。

比较工具批量调用时，先对照 `result.json` 中的完成情况，再按 `artifacts/harness-events.ndjson` 的 step 统计同轮工具调用。调用方式不参与功能判分。

### 在同一道题上比较 Westie、OpenCode 和 Pi

在评测仓库中执行。要求本机 PATH 可找到 `opencode` 和 `pi`，`local.json` 的 `harnessCheckout` 指向已安装依赖的 Westie。联调版本为 OpenCode 1.19.6 和 Pi 1.10.0。Westie 采用 checkout 的当前代码，运行前确认工作区干净、版本正确。原有 `npm run eval` 命令仍单独评测 Westie。

```sh
# 不调用真实模型。运行三个实际 Harness、真实文件读取和验收
npm run compare -- --smoke

# 付费评测。三轮共九次，也可以用 --rounds 1 跑一轮
npm run compare -- --live --rounds 3
```

`--smoke` 从本地 Westie 获取题目指定的提交，模型响应由本进程模拟。要求三个 Harness 收到原题，读取 package.json，把读取内容送回模型并正常结束。原始代码应通过 4/19 和类型检查，整题判定为 failed。依赖安装仍可能访问 npm。

`--live` 使用题目中的 Git URL 和固定提交。凭据取自 `local.json` 指定的 `credentialsFile`，需要 `DEEPSEEK_API_KEY` 和 Westie 初始化搜索工具所需的 `TAVILY_API_KEY`。每次尝试使用独立 HOME、工作副本、临时配置和回环端口。各 Harness 保留自己的系统提示词、工具和执行策略。任务以无人值守方式执行，工具可在宿主机运行命令，临时 HOME 仅用于隔离配置。请在可信的评测环境中运行。

每轮串行执行，下一轮将首个 Harness 移到末尾。三方使用同一份题面、baseline 窗口、90 分钟任务预算和验收。Westie 保留 256 步上限，OpenCode 和 Pi 使用原生执行循环，清单的 maxSteps 为 null。超时、触顶或异常退出会标明终态，跳过的验收不计作零分。

本地转发器只接受 `deepseek-flash` 的流式 Chat Completions。正式运行时上游固定为 `https://api.deepseek.com/chat/completions`，使用统一的输出上限 32768、关闭 thinking 并请求 usage。各 Harness 只获得临时模型凭据。模型请求元数据记录客户端原值和转发值，保留原始消息与工具定义的传输内容，不在元数据中存储正文或密钥。工作区和工具轨迹可能含有源码，结果仅供本地使用。

每次运行独立写入 `results/conversation-fork-web-{smoke,live}-*/`。每次尝试结束更新 `summary.json`，包含逐次结果和每组的有效样本数、中位数及范围。尝试目录保留工作副本、验收代码、变更和证据，清理本次安装的 node_modules。

| 证据 | 统计口径 |
| --- | --- |
| `attempt-NNN/result.json` | 19 个声明用例按组统计，另列类型检查、终态、版本指纹和指标 |
| `metrics.runDurationMs` | 对比模式从启动服务或 CLI 到执行返回，含 Westie 诊断导出，不含建副本、依赖安装、验收及清理。与历史单独评测的计时起点有差异 |
| `artifacts/model-calls.json` | 所有发往模型的请求，含辅助请求、子会话和重试。缺失用量保留 null。并行请求的时长可能重叠 |
| `metrics.toolCounts`、`requestedTools` | 按模型返回的工具请求计数，同轮两次同名工具计两次。bashShare 为 Bash 占比，batchShare 为多工具响应占所有含工具响应的比例。工具使用方式不参与判分 |
| `artifacts/harness-events.ndjson` | Westie 保留原事件，CLI 记录解析后的工具结果和回答。toolCalls 受各客户端事件可见范围影响 |
| `firstWriteAttemptMs`、`writeToCheckMs`、`checkToEndMs` | 从工具轨迹估算首次写入尝试、后续首次验证及其到结束的时间。Bash 仅匹配常见命令，不能据此判定实际开发与调试耗时。未识别到分界点时保留 null |

如需估算费用，在 `local.json` 设置可选对象 `deepseekPricePerMillion`，包括币种 `currency` 和每百万 token 单价 `input`（未缓存输入）、`cached`（缓存命中）、`output`（输出）。单价或用量不完整时不估算。各项费率必须为非负数，整个批次应使用同一套费率。

## 跨会话记忆题（cross-session-memory）

与 `order-errors` 不同，这道题不跑单工作副本上的测试，而是在一次 Provider 调用里
按 `case.json` 的 `memory.sessions` 顺序执行多个会话，再用 `src/memory-evaluators.mjs`
判分。要点：

- **复用本机 Harness**：Harness 与标准场景一样取自 `local.json.harnessCheckout`，
  预检时执行它的 `npm run build:server`。被测代码版本由本机 checkout 的 HEAD
  与指纹记录。
- **评测入口**：`scripts/eval-server-any.mjs`（评测仓库自带，不属于产品代码）按
  `EVAL_WORKSPACES` 顺序返回目录、消费 `EVAL_SERVER_OPTIONS`。产品自带的
  `scripts/eval-server.mjs` 只能绑定单个目录、没有这两项能力。准备阶段把该模板
  **渲染到本次尝试目录**，其中对 `dist` 的相对 import 改写为指向共享 checkout 已构建
  产物的绝对 file URL，因此源码工作区不会被污染。
- **启动参数必须被消费**：配置了 `memory.serverOptions` 时，评测核对评测入口启动输出里的
  `Eval server caps: {...}` 行（入口自己回报实际生效的参数）。没有这一行或回报与
  配置不一致就失败，不会把“配置了参数”当成已生效。这项自检完全在评测侧入口完成，
  产品代码不含任何评测专用端点。
- **目录参数**：评测入口要求 `EVAL_WORKSPACES`，每个会话启动服务时都会带上（单会话
  服务只给该会话的目录）；worktree 会话在建会话时声明
  `{ kind: "existing_worktree", path }`，主目录会话声明 `selected_directory`。
- **隔离环境**：每次尝试在 `/tmp/harness-memory-eval-*` 下准备独立 clone 与
  `git worktree add` 出的 linked worktree。**同一次尝试的普通会话共享一个
  `AGENT_MEMORY_ROOT`**（同一仓库的 worktree 才能互相读到写入），每个会话一个服务
  进程；会话前采集 `memory-before.json`、会话后再采一次，写入判定以这两份快照为准。
  需要预置记忆的会话（超限索引）在**会话自己的 setup 里**预置，且这些会话应放在独立
  尝试里（`case.json` 中 `isolated: true` 标记），避免污染同批其他会话。
- **成本对照**：`memory.components.overrides` 每项声明 `{ id, baseline, session }`：
  `baseline` 是空记忆会话，`session` 是要比较的会话（短索引 / 超限索引）。三组用同一
  prompt（`acceptance/prompts/cost-task.md`），只记录实际输入 Token 与工具调用次数，
  作为组件项展示，不计入整题通过。
- **判分口径**：`memory.checks` 每项绑定一个判分函数。召回类检查分三层记录：
  事实是否进入上下文（启动索引 / system prompt 快照）、模型是否主动读取详情、
  模型是否在自己的回答或产出文件里使用。只看得到工具返回不算使用；索引已加载、
  模型直接使用也算召回。基础召回题要求回答历史约定并说明来源；其他题目要求的文件（RELEASE-CHECKLIST.md 等）
  会保存内容并检查，文件缺失即失败。`components.overrides` 是成本对照，只在
  Promptfoo 里展示，不计入整题通过。
- **两类失败分开**：会话没有正常开始或结束（例如接口拒绝、Run 无终态）记为
  `error`，相关能力项记 `skipped`；只有真正跑完的会话才按模型行为判分。

运行：

```sh
npm run eval -- --config promptfooconfig.yaml --filter-pattern cross-session-memory --no-cache
```

证据在 `results/<attempt>/artifacts/`：`<会话>-events.ndjson`（事件）、`-events-frames.ndjson`
（原始帧）、`-prompt.md`、`-diagnostic.json`、`-memory.json` / `-memory-before.json`
（会话前后记忆原文与 sha256）、`<会话>-setup.json`、`memory-fixture.json`（预置索引
基准）、`sessions-plan.json`、`sessions-raw.json`、`memory-checks.json`。

## 记忆辅助开发题（memory-development）

题目使用 `samples/order-service` 中的固定版本：第一个会话记住资源不存在的错误码约定，第二个会话在同仓库的另一个 worktree 修改订单与商品查询接口。运行前在 `local.json` 配置 `harnessCheckout`。

```sh
npm run eval -- --config promptfooconfig.yaml --filter-pattern memory-development --no-cache --max-concurrency 1
```

评测在独立副本安装依赖，执行评测方提供的接口契约测试和产物的原有测试；改动与验收结果保存在 `results/<attempt>/development-develop/`。会话和验收使用单并发；每个服务在会话结束后退出。

## 样本来源

题目通过 `sample` 选择 `samples/` 中的内置项目，或通过 `url` 和完整的 `baseCommit` 指定 Git 仓库。运行远程仓库题目时，评测器自动获取指定版本。

本机运行环境需要评测仓库和作为 Harness 的 Westie checkout：

```sh
git clone https://github.com/sakumashirayuki/westie.git
git clone https://github.com/sakumashirayuki/eval-repos.git
```

1. 在 Westie checkout 中运行 `npm ci`。回到评测仓库运行 `npm ci`。
2. 复制 `local.example.json` 为 `local.json`，填写 Westie 路径和凭据文件。
   评测器根据题目声明的来源准备独立 Git 工作副本，
   同一仓库的记忆会话使用 linked worktree。
3. 运行 `npm run test:acceptance-selfcheck` 校验 `order-errors` 的基线。这一步只需评测仓库及其 npm 依赖。
   它会从内置样本准备固定副本、安装依赖并判分，核对每个 `FAIL_TO_PASS` 在起始版本失败、
   每个 `PASS_TO_PASS` 在起始版本通过。
4. 配置模型凭据后运行评测。内置样本随评测仓库版本固定，远程样本由题目指定的提交固定。

## 本机配置

`local.json` 只放本机信息，不进 Git：

| 字段 | 含义 |
| --- | --- |
| `harnessCheckout` | 被测 Harness 的 checkout 绝对路径，预检时会执行它的 `npm run build:server` |
| `repositories.<name>` | 可选。仅供自定义题目把仓库名称映射到外部样本路径；内置题目直接使用 `samples/` |
| `credentialsFile` | Harness 启动时读取的 `--env-file` 文件（例如 Harness 自己的 `.env`）；`null` 表示不加载 |
| `runtime.npmCacheDirectory` | 可选。工作副本安装依赖用的 npm cache 目录 |
| `runtime.harnessEnvironment` | 可选。额外注入 Harness 进程的环境变量。只放非敏感值，键值会记入环境指纹 |

**凭据只放在 `credentialsFile` 指向的 env 文件里**，格式是每行一个 `KEY=VALUE`、值不加引号：

```sh
DEEPSEEK_API_KEY=sk-xxxxxxxx
TAVILY_API_KEY=tvly-xxxxxxxx
```

Harness 启动时必须能读到 `DEEPSEEK_API_KEY`（provider 凭据）和 `TAVILY_API_KEY`（`web_search` 工具），
这两个都写在 env 文件里。`local.json` 不保存任何密钥：`runtime.harnessEnvironment` 留给与凭据无关的
临时开关，不要往里填真实 key。凭据不写进 profile，也不写进结果的 metadata。

profile 里的模型与窗口通过环境变量注入 Harness：`LLM_PROVIDER`、`DEEPSEEK_MODEL` /
`OPENAI_MODEL`、`AGENT_MODEL_CONTEXT_TOKENS`、`AGENT_MODEL_MAX_OUTPUT_TOKENS`，以及可选的
`AGENT_BYTES_PER_TOKEN`、`AGENT_SUMMARY_BUDGET_RATIO`、`AGENT_COMPACTION_RECENT_PAIRS`。
这些值以 profile 为准，env 文件里同名的键（`LLM_PROVIDER`、`DEEPSEEK_MODEL`、窗口大小）会被覆盖，
所以模型只在 profile 里改一处，不要靠 env 区分模型。

`profiles/baseline.json` 的模型名是 DeepSeek 当前正式名 `deepseek-flash`（服务端实际是
DeepSeek-V4.1-Flash）。旧名 `deepseek-v4-flash` 仍被接受，但已退役并路由到同一个模型，新配置不要再用。

## 使用

```sh
npm ci
npm run eval -- --config promptfooconfig.yaml --repeat 2 --no-cache --max-concurrency 1
npm run view
```

每次 Provider 调用创建独立尝试目录：

```text
results/attempt-001/
  attempt.json          # 本次尝试的设置快照（题目、profile、指纹、预算）
  result.json           # 本次判定的完整记录（与 evidence.json 内容一致）
  evidence.json
  artifacts/
    preparation.json    # 安装与准备命令的退出码与输出摘要
    harness-events.ndjson
    conversation.json
    diagnostic.json
    changes.json / changes.diff
    acceptance.log / vitest-report.json / constraint-*.log
  workspace/            # Agent 改过的完整工作副本（含未跟踪文件与 diff）
  acceptance-workspace/ # 验收副本（不含 .git、node_modules）
  harness.sqlite        # 本次 Harness 数据库
  harness-server.log
```

`npm test` 运行确定性测试（不调用模型）：Harness 协议的断流续订、子 Run 终态、`step_limit`、
取消、预算超时、报告缺失/重复/跳过、断言与 metadata 映射、Promptfoo 接线、工作副本与产物归档。

## 执行流程

| 步骤 | 行为 |
| --- | --- |
| 预检 | 校验题目与 profile；准备内置或外部样本并核对固定版本；在 Harness checkout 里执行 `npm run build:server` |
| 准备代码 | 从固定样本内容建独立 clone，安装锁定依赖，执行 `repository.prepare` / `repository.run` 并核对预期结果 |
| 执行任务 | 每次尝试启动独立 Harness 进程（独立数据库、loopback 端口），`select-workspace` 绑定本次工作副本，`runs:stream` 发起任务 |
| 停止与留证 | 关闭本次服务，保存诊断、完整工作副本、变更清单（含未跟踪文件）与 diff |
| 验收 | 复制产物到验收副本，安装依赖，用 Vitest 执行题目声明的测试，再执行约束命令 |
| 返回 | 结果写进 `result.json`，通过 Provider metadata 交给 Promptfoo 断言映射 |

`timeoutSeconds` 只约束 Run 阶段；准备、评分、清理各有自己的上限。Run 超出预算时先取消、
等终态落库，再按任务失败记录。Run 没有正常完成（`step_limit`、失败、取消）时，各检查项记
`skipped` 并保持整次 `failed`。

## 验收约定

- `case.json` 的 `acceptance.checks[]` 每个检查项显式列出 `FAIL_TO_PASS`（改前失败、改后必须通过）
  与 `PASS_TO_PASS`（改前通过、改后必须继续通过）的完整测试名，`testFiles` 是题目目录下的测试文件。
  一个测试只属于一个检查项，两类清单不重叠。报告必须与整道题的清单一致；多出未声明测试、缺少声明测试或测试被跳过均记为验收错误，不得判为通过。
- 默认由评测仓库的 Vitest 运行验收。题目可用 `acceptance.vitestWorkspace` 指定验收副本里的包目录，并在题目目录提供 `vitest.config.mjs`。例如 `expand-input` 指定 `web`，使用 Westie 安装的 Vitest 和前端依赖运行题目自带的用例。
- 单个检查项分数是“通过的声明测试数 / 声明测试数”，0～1；整题通过要求全部检查项 `passed`。
- 整次结果按 `error > failed > passed` 归类。评分器、测试基础设施或执行链路故障是 `error`。
- 除了题目测试，题目还可以声明 `acceptance.constraints[]`：一条命令加一个退出码规则，结果是 0 或 1。

## 与历史脚本的关系

`probes/check.mjs` 是历史判据脚本，保留用于追溯，新入口不调用它。
