# 飞书 → 智能体开发 GitLab 多项目 · 开发进度交接

> 更新时间：2026-12-01
> 目的：记录本次开发的进度、决策、环境问题与后续计划，供后续工具/会话继续开发。
> 所有产出目前均为**本地未提交文件**（`git status` 中为 untracked）。

---

## 1. 项目目标

通过飞书下达开发任务，驱动智能体跨多个 GitLab 项目（前端 / 应用后端 / 底层数据）检索代码、判断接口与 Dubbo 能力是否具备、协同开发，前端开发完成后自行用本地浏览器验证，最终以 draft MR 形式交付。

## 2. 已确认的需求决策

| 决策点 | 结论 |
|---|---|
| GitLab 仓库 | 自建 GitLab：`http://172.17.189.70`，三仓：`riil-insight/riil-insight-frontend`（React 前端）、`riil-insight/riil-insight-appserver`（Spring Boot 应用后端）、`riil-insight/riil-insight-mdc`（数据层，Dubbo **注解**方式） |
| 认证 | GitLab PAT（访问令牌），走 `credentialRef`，不进 config/日志/URL；`forge-gitlab` 因强依赖宿主 `glab` 登录被排除，需自建 REST 客户端（`gitlab-client`） |
| MR 策略 | 可创建（draft）MR，**禁止自动合并**（API 层面不暴露 merge） |
| 技术栈扩展 | 项目清单为 Config 数组，加项目 = 加配置；scanner 按 `contracts.kind` 路由可扩展 |
| 分支切换 | catalog 配置 `defaultBranch` 为基线；运行时经 `ctx.worktrees.create({ fetch: true, from: 'refs/remotes/origin/<branch>' })` 切换 |
| 模型切换 | 工具 `dev_set_model({scope: task|project, model})`：任务级经子代理 `agentOptions`，项目级写持久化设置 |
| 浏览器 | 本机 Chrome 可用；接受 Stagehand native 需要额外模型 key（其不支持 DeepSeek/baseURL 覆盖）；默认验证引擎建议 Playwright MCP / Stagehand launch 模式 |
| 后台页面 | Web Plugins 页设置卡片：配置每个项目使用的模型、默认分支、dev server 命令、白名单、修复次数上限等，写设置存储而非 profile 文件 |
| 飞书入口 | 推荐路线 A：`im-bundle`（卡片流式、白名单、/stop /status、durable receipts、im_send_file）；现有 `packages/experimental/feishu-bot` 为本地草稿原型，能力不足 |

## 3. 里程碑与状态

| 阶段 | 内容 | 状态 |
|---|---|---|
| M0 | 零代码组合 profile（`dev-projects.overlay.yml`） | ✅ 配置骨架已产出；**待实测**（需填飞书凭据等占位符） |
| M1 | `project-catalog` 多仓目录包 | 🟡 代码 + 测试已写完，**未验证**（环境问题，见 §5） |
| M1 | `gitlab-client`（PAT REST 客户端 + clone/fetch 脱敏） | 🟡 已实现 + 单测通过（本地 vitest）；待与 project-catalog / orchestrator 联调 |
| M1 | `tool-project-catalog`（project_list/resolve/search/checkout/info 工具） | 🟡 已实现 + 单测通过（本地 vitest）；待与真实 profile/agent 回路联调 |
| M2 | `contract-index`（HTTP/OpenAPI、`@RestController`、Dubbo 注解 scanner + `dsh-contracts.yaml` 覆写） | 🟡 已实现核心扫描 + 单测通过（本地 vitest）；待与 orchestrator/tool 层联调 |
| M3 | `dev-orchestrator`（DAG 编排）+ `tool-forge-writes`（mr_create draft/comment/status）+ `dev_set_model` | ✅ 三项核心已实现 + 单测通过（本地 vitest）；待与真实 profile/agent 回路联调 |
| M4 | `frontend-verify`（dev server 起停、就绪探测、console/网络断言、截图附件、有界修复） | ✅ 已实现可用版（start/probe/verifyWithRepair/stop + console/network 输出断言 + screenshot 命令产物路径 + 有界修复回合与失败归因 + 单测通过） |
| M5 | 加固：审批、白名单、幂等、超时/预算、coverage 100%、doc-sync/hygiene/build 门禁 + 后台配置页 | 🟡 已推进（orchestrator 已支持 policy 守卫：approval/allowProjects/idempotencyKey/maxRunMs，含并发幂等拒绝、执行步骤预算超时、`maxIdempotentResults` 缓存上限与 `idempotentStorePath` 最简持久化回放；tool-dev-orchestrator 已暴露对应参数；README Model Experience 门禁已恢复；剩余后台配置与真实环境联调） |

## 4. 已产出的文件清单

### 方案与配置

- `dev-projects.overlay.yml` — M0 profile overlay 模板（飞书 IM bundle、worktree、浏览器 provider、attachment/present 等；forge-* 已注释移除；含 `<占位符>` 待填）。

### `packages/experimental/project-catalog/`（M1，未验证）

| 文件 | 说明 |
|---|---|
| `src/types.ts` | 项目清单类型（id/layer/gitlab/localPath/dev/contracts/dependsOn/model 等） |
| `src/spec.ts` | Config schema 与校验（id 唯一、依赖无环、路径绝对等）、分支名断言 `assertBranchName` |
| `src/errors.ts` | `CatalogError`（HarnessError 派生） |
| `src/git.ts` | clone/fetch 参数构造（PAT 经 `http.extraHeader` 注入、输出脱敏） |
| `src/index.ts`（254 行） | 服务实现：`ctx.projectCatalog`：list/get/resolve/ensureCheckout/refresh/search/capabilities |
| `tests/spec.spec.ts` | Config 校验 / assertBranchName 测试 |
| `tests/service.spec.ts`（319 行） | 服务行为测试（临时目录 + 本地 git 远端 fixture 思路） |
| `locale/`、`cordis.patch.yml`、`package.json`、`tsconfig.json`、双语 `README.md` | 包骨架 |

**注意**：`project-catalog`/`gitlab-client`/`contract-index`/`dev-orchestrator`/`tool-forge-writes`/`tool-dev-set-model`/`frontend-verify` 的实验包注册与 host tsconfig references 已补齐；后续新增包继续按同样门禁补齐。

### `packages/experimental/frontend-verify/`（M4，最小闭环）

| 文件 | 说明 |
|---|---|
| `src/index.ts` | 服务实现：`ctx.frontendVerify.start/probe/verifyWithRepair/stop/captureScreenshot`，管理会话、就绪轮询、输出断言、修复回合与截图命令执行 |
| `src/types.ts` | start/probe/verifyWithRepair/stop/captureScreenshot 请求与结果类型 |
| `src/errors.ts` | `FrontendVerifyError`（HarnessError 派生） |
| `tests/service.spec.ts` | 核心行为测试（启动命令解析、就绪成功、请求失败超时、停止回收） |
| `cordis.patch.yml`、`package.json`、`tsconfig.json`、双语 `README.md` | 包骨架与实验包接入信息 |

## 5. 关键环境问题（重要，接手前必读）

**现象**：本机（Windows，D 盘新加卷）上 `node_modules` 内所有 pnpm junction（目录联接）在 CodeBuddy 沙箱进程内**无法穿越**——读/列举/junction 内文件一律 `UNKNOWN` 错误；新建 junction 可创建但同样无法穿越；`mklink /d` 符号链接无权限（EPERM）。初次 `pnpm install` 因沙箱网络限制长期卡死，被 kill 后留下**残缺的 store**，后续 `pnpm install --force` 失败并部分破坏 vitest 依赖树。

**推论**：这是宿主沙箱过滤驱动对 reparse 点的系统级拦截（WMI 分离进程同样失败），非进程树问题；在用户的正常终端里 junction 应当正常。

**临时绕过方案（已建）**：

- `run-node24.cmd` — 以 node 24.22.3（nvm）运行脚本。
- `build-local.mjs` — 从 `.pnpm` store 把 vitest@4.1.11 及完整依赖闭包复制成**扁平真实目录树** `.vitest-local/node_modules/`（junction 自动物化为真实目录；幂等可重跑）。
- `copy-to-root.mjs` — 把 `.vitest-local/node_modules` 合并进根 `node_modules`（junction 条目替换为真实目录、缺失条目补齐、真实目录递归合并替换 junction 子项）。
- `vitest.project-catalog.local.ts` — 零导入的临时 vitest 配置：`@deepseek-ai/*` 手工 alias 到各包 `src/`（绕过 tsconfig-paths 插件），include 仅 project-catalog 测试。**仅限本地验证，勿提交**。
- 其他一次性脚本：`materialize.mjs`、`copy-real.mjs`、`fix-rollup.mjs`、`repair-links.ps1`、`repair-vitest.mjs`、`repair-install.ps1`、`run-detached.ps1`、`check-pnpm.ps1`、`list-dir.ps1`、`probe.mjs`、`closure.mjs` — 环境修复产物，环境恢复后可全部删除。

**当前测试状态**：`node run-node24.cmd node_modules\vitest\vitest.mjs run -c vitest.project-catalog.local.ts` 能启动 vitest 4.1.11、加载并 transform 两个测试文件，但 suite 在启动阶段失败：

- `spec.spec.ts:19` — `TypeError: Cannot read properties of undefined (reading 'config')`
- `service.spec.ts:187` — `Vitest failed to find the runner`（vitest 被当作直接导入、无 runner 状态）

**怀疑方向（未完成排查）**：worker 进程中测试文件的 `import 'vitest'` 解析到未注册 runner 全局状态的实例（Windows 盘符大小写/realpath 导致双实例，或 worker bootstrap 未先注册全局符号）。**下一步动作**：① 清 `node_modules/.vite`、`node_modules/.cache` 后重跑；② 若仍失败，写 `node --experimental-strip-types` + `node:test` 临时脚本直接验证 `spec.ts`/`git.ts` 核心逻辑绕开 vitest；③ 最彻底的解法是在正常终端跑一次 `pnpm install` 让 pnpm 重建 junction，然后删除所有临时脚本用仓库原生 `pnpm run test` 验证。

## 6. 架构要点（已定稿，勿偏离）

- 分层：飞书（入口/回执/审批）→ dev-orchestrator（DAG）→ project-catalog + contract-index（知识层）→ worktree/fs/grep/LSP/shell + gitlab-client（执行层）→ frontend-verify（验证层）→ draft MR × N + 飞书卡片（交付层）。
- 原则：飞书只做入口与回执；契约先行（先冻结接口签名再并行实现）；写操作停在 draft MR，合并人工审批；任务有界（超时/子代理数/修复次数/token 预算）。
- 仓库规范：只用 `pnpm dsh --profile <name>` 启动；注册走 `ctx.effect()` 返回 disposer；capability seam 三角色（Definition/Provider/Consumer）；配置 loud fail；`HarnessError` 结构化错误；实验包需登记 experimental README 与策略。

## 7. 待用户提供 / 确认

1. GitLab PAT 的存放方式（`$DSH_HOME/.credentials.yaml` + env 变量名）。
2. 数据层 Dubbo 版本与注册中心（影响 M2 scanner 细节）；前端 dev server 启动命令与端口约定。
3. 飞书 app 凭据、目标群 chat id、操作者白名单 user id（M0 实测必需）。
4. 本地 checkout 根目录（overlay 中 `cwd`/`localPath` 占位符）。
