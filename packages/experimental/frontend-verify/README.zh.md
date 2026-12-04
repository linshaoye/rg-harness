---
description: "前端开发服务启动/停止与 HTTP 就绪验证服务。"
kind: "package-reference"
---

# @deepseek-ai/dsh-frontend-verify

## 摘要

`ctx.frontendVerify` 基于已声明项目启动前端开发服务，执行 HTTP 就绪探测，并在停止会话时返回有界输出尾部用于诊断。

## 使用此包

在 `project-catalog` 与 shell 执行器之后挂载：

```yaml
- id: project-catalog
  name: '@deepseek-ai/dsh-project-catalog'
- id: shell
  name: '@deepseek-ai/dsh-bash-local'
- id: frontend-verify
  name: '@deepseek-ai/dsh-frontend-verify'
```

核心 API：

- `start(request)`：启动一个开发服务会话。
- `probe(request)`：等待就绪或返回超时/退出证据；支持通过正则断言最近输出中的 console/network 错误特征。
- `verifyWithRepair(request)`：执行有界自动修复回合（`maxRepairRounds`）并返回明确的最终失败归因。
- `captureScreenshot(request)`：在该会话工作目录执行一次截图命令并返回产物路径。
- `stop(id)`：停止会话并返回最终进程状态。

## Model Experience

间接生效：由调用此服务并展示结果的工具或编排器向模型呈现。

#### KV Cache effect

无直接影响：该服务不注册模型可见的 schema 或提示文本。

## 已知限制与延期工作

- 当前截图依赖调用方提供 shell 命令执行，尚未内置 browser driver 原生截图编排。
- 会话 id 仅保存在当前进程内存中，重启后不保留。

