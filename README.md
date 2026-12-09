# dsh-fastsh-mcp

[English](README.en.md)

一个 DSH bundle：让 fastsh MCP 成为模型唯一的 shell 通道。

它用 fastsh MCP 工具替换内置的 `bash` / `pwsh`，把长任务映射到 DSH 的 job UI，并通过可配置的 guard 执行工具链策略。

## 功能

- 仅在可执行文件缺失或校验失败时，下载并校验固定版本的 fastsh CLI（`v1.4.0`，SHA-256）。
- 注册 `fastsh` MCP 服务时**不固定 cwd**；每次调用都必须显式传入绝对工作目录。
- 禁用内置 `bash` / `pwsh`；命令统一走 `mcp__fastsh__run`、`mcp__fastsh__run_batch` 或 `fastsh_session`。
- 执行可配置规则：用 pnpm 代替 npm、用 uv 代替 pip、git commit 使用 Conventional Commits。
- 注入说明 fastsh MCP 工作流的系统提示词段落。
- 把 `fastsh_session` 后台会话桥接为 DSH job，可在 `job_list` / UI 中查看并用 `job_kill` 停止。

## 文件

| 文件 | 用途 |
| --- | --- |
| `cordis.patch.yml` | 禁用内置 shell 工具、启用 jobs、挂载 bundle 中的各个插件。 |
| `lib/install-v2.mjs` | 校验/下载 CLI，首次安装时生成外部策略文件。 |
| `lib/guard-v4.mjs` | 每次工具调用检查 cwd 与策略规则。 |
| `lib/prompt.js` | 注入 `shell:fastsh-mcp` 系统提示词段落。 |
| `lib/bridge-v8.mjs` | 注册 `fastsh_session`，并把会话映射为 DSH job。 |
| `policy.json` | 首次安装时复制到用户主目录的策略模板。 |

## 配置

生效的策略文件位于用户主目录：`~/.dsh/fastsh-policy.json`（Windows 下为 `%USERPROFILE%\.dsh\fastsh-policy.json`）。bundle 内的 `policy.json` 只是模板。guard 在**每次**工具调用时读取外部文件，修改后立即生效，无需重启 DSH、无需重载插件、无需改 patch。

默认结构：

```json
{
  "version": 1,
  "cwd": {
    "required": true,
    "absolute": true,
    "missingMessage": "...",
    "absoluteMessage": "..."
  },
  "shellMessage": "...",
  "sessionMessage": "...",
  "allowShellMarkers": ["# allow-shell", "fastsh_allow_shell"],
  "rules": {
    "npm": { "enabled": true, "commands": ["npm"], "message": "..." },
    "pip": {
      "enabled": true,
      "commands": ["pip", "pip3"],
      "moduleCommands": [{ "commands": ["python", "python3", "py"], "argument": "pip" }],
      "message": "..."
    },
    "commit": {
      "enabled": true,
      "types": ["feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore", "revert"],
      "requireEnglish": true,
      "message": "...",
      "nonEnglishMessage": " ...",
      "formatMessage": " ..."
    }
  }
}
```

### 字段说明

- `cwd.required`：`run`、`run_batch`、`session(start)` 必须显式传 `cwd`；原生 `session(list)` 豁免。
- `cwd.absolute`：`cwd` 必须是 Windows/Unix 绝对路径，相对路径会被拒绝。
- `rules.<name>.enabled`：设为 `false` 可单独关闭该规则，无需改代码。
- `rules.npm.commands`：触发 pnpm 规则的命令名（精确匹配 basename）。
- `rules.pip.moduleCommands[].argument`：跟在 `-m` 后面的命令名；`"argument": "pip"` 命中 `python -m pip`。不要写成 `"-m pip"`，否则正则会变成 `-m -m pip`，永远匹配不到。
- `rules.commit.types`：允许的 Conventional Commit 类型。
- `rules.commit.requireEnglish`：拒绝非 ASCII 提交信息。
- `allowShellMarkers`：任一标记出现在工具参数任意位置时，跳过全部策略检查。
- 缺失字段回退到内置默认值。策略 JSON 非法时**失败关闭**（明确报错，而不是静默禁用规则）。

## 拦截规则一览

| 场景 | 条件 | 行为 |
| --- | --- | --- |
| `bash` / `pwsh` | 任意调用 | 拒绝，返回 `shellMessage` |
| `mcp__fastsh__run` / `run_batch` / `session(start)` / `fastsh_session(start)` | 缺少 `cwd` | 拒绝，返回 `cwd.missingMessage` |
| 同上 | `cwd` 不是绝对路径 | 拒绝，返回 `cwd.absoluteMessage` |
| `mcp__fastsh__session(start/read/write/kill)` | 非 `list` 动作 | 拒绝，提示改用 `fastsh_session` |
| `mcp__fastsh__session(list)` | 允许 | 返回原生会话列表 |
| 上述任意工具 | 参数含 `allowShellMarkers` 之一 | 跳过策略检查 |
| `npm ...` | 命中 `npm.commands` | 拒绝，提示改用 pnpm |
| `pip` / `pip3` / `python -m pip` | 命中 pip 规则 | 拒绝，提示改用 uv |
| `git commit -m <msg>` | 非英文或格式不符 | 拒绝，返回 commit 相关提示 |
| 策略文件 JSON 非法 | — | 失败关闭并报错 |

注意：`cwd` 必须是显式绝对路径，但这**不是路径围栏**——未启用 `--root`，工作区以外的绝对路径仍然可用。

## 工具

- `mcp__fastsh__run` — 单条 POSIX/bash 命令，必须传 `cwd`。
- `mcp__fastsh__run_batch` — 并行或 DAG 命令，顶层必须传 `cwd`。
- `mcp__fastsh__session` — 原生 `list`；`start/read/write/kill` 走桥接工具。
- `fastsh_session` — 启动 fastsh 会话并注册对应 DSH job；也支持 `list`、`read`、`write`、`kill`。
- `job_list` / `job_output` / `job_kill` — 标准 DSH job 控制；`job_kill` 同时终止映射的 fastsh 会话。

示例：

```text
mcp__fastsh__run({ cmd: "rg --counts -F -e TODO src/", cwd: "D:\repo" })
fastsh_session({ action: "start", cmd: "sleep 60", cwd: "D:\repo", label: "wait" })
job_kill({ job_id: "fastsh-..." })
```

## 后台任务

`fastsh_session(start)` 调用 fastsh 原生 `session(start)`，记录返回的会话 id，并同时注册一个 DSH job。轮询器把会话输出写入 job 的输出环；会话退出时 job 以退出码结算。

新任务以**发起它的会话**为 owner，只在该会话可见；跨会话不可见。修复前创建的无主任务保持原有可见性直到自然结束，不做迁移、不强制清理。

`fastsh_session(list)` 返回原生列表，加上**当前会话可见**的 DSH job 视图。原生 `mcp__fastsh__session(list)` 仍然允许。

为保持 job UI 语义一致，原生 `mcp__fastsh__session(start/read/write/kill)` 被拒绝，请使用 `fastsh_session`。

## 安全边界

- 内置 shell 工具被禁用，但 `pwsh-sandbox` 作为 DSH 内部服务依赖保留。移除它会让 `permission` 永远等待 `shell`，并破坏所有会话。
- `cwd` 必须显式且绝对；这不是路径围栏，工作区外的绝对路径仍可用。
- `# allow-shell` / `fastsh_allow_shell` 会刻意跳过策略检查，请谨慎使用。

## 验证

```text
mcp__fastsh__run({ cmd: "echo ok", cwd: "D:\repo" })   -> ok [0ms · built-in]
mcp__fastsh__run({ cmd: "echo ok" })                     -> 缺少 cwd 被拒绝
mcp__fastsh__run({ cmd: "npm -v", cwd: "D:\repo" })      -> pnpm 规则拒绝
mcp__fastsh__run({ cmd: "pip -V", cwd: "D:\repo" })      -> uv 规则拒绝
git commit -m "中文"                                  -> commit 规则拒绝
mcp__fastsh__session({ action: "list" })               -> 原生列表
fastsh_session({ action: "start", ... })               -> 出现 DSH job
```

## 安装 / 更新

通过 DSH 插件管理器从仓库安装，或在 DSH 会话里执行 `tools.plugin_manager({ action: "install_bundle", target: "file:///.../dsh-fastsh-mcp" })`。可执行文件会在首次激活时下载。

仓库：https://github.com/CnsMaple/dsh-fastsh-mcp

## 策略文件位置

```text
~/.dsh/fastsh-policy.json   (Windows: %USERPROFILE%\.dsh\fastsh-policy.json)
```

不要编辑 `node_modules` 里的 `policy.json`；guard-v4 读取的是 `cordis.patch.yml` 中配置的外部路径。

## 版本

Bundle `0.3.1`，fastsh CLI `v1.4.0`。
