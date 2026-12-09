# dsh-fastsh-mcp

[中文](README.md)

A single DSH bundle that makes fastsh MCP the only shell path for the model.

It replaces built-in `bash`/`pwsh` with the fastsh MCP tools, keeps long-running work visible in DSH's job UI, and enforces toolchain policy through a configurable guard.

## What it does

- Downloads the pinned fastsh CLI (`v1.4.0`) with SHA-256 verification, only when the executable is missing or wrong.
- Registers the `fastsh` MCP server with **no fixed cwd**; every call must carry an explicit absolute working directory.
- Blocks the built-in `bash` and `pwsh` tools; all commands go through `mcp__fastsh__run`, `mcp__fastsh__run_batch`, or `fastsh_session`.
- Enforces configurable rules: pnpm instead of npm, uv instead of pip, and Conventional Commits for git commit messages.
- Injects a system-prompt section explaining the fastsh MCP workflow.
- Bridges `fastsh_session` background sessions into DSH jobs so they appear in `job_list` / UI and can be stopped with `job_kill`.

## Files

| File | Purpose |
| --- | --- |
| `cordis.patch.yml` | Disables built-in shell tools, enables jobs, mounts all bundle rows. |
| `lib/install-v2.mjs` | Verifies/downloads the fastsh CLI and seeds the external policy file. |
| `lib/guard-v4.mjs` | Checks cwd and policy rules on every tool call. |
| `lib/prompt.js` | Injects `shell:fastsh-mcp` system-prompt section. |
| `lib/bridge-v8.mjs` | Registers `fastsh_session` and mirrors sessions to DSH jobs. |
| `policy.json` | Template copied to `~/.dsh/fastsh-policy.json` on first install. |

## Configuration

The active policy file is `~/.dsh/fastsh-policy.json` (on Windows: `%USERPROFILE%\.dsh\fastsh-policy.json`), outside the plugin. `policy.json` in the bundle is only a template. The guard reads the external file on **every** tool call, so edits take effect immediately — no DSH restart, no plugin reload, no patch change.

Default shape:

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

### Field notes

- `cwd.required`: require an explicit `cwd` on `run`, `run_batch`, `session(start)`, and `fastsh_session(start)`. Raw `session(list)` is exempt.
- `cwd.absolute`: require a Windows/Unix absolute path; relative paths are rejected.
- `rules.<name>.enabled`: set `false` to disable that check without editing code.
- `rules.npm.commands`: exact command basenames that trigger the pnpm rule.
- `rules.pip.moduleCommands[].argument`: the token matched after `-m`; `"argument": "pip"` matches `python -m pip`. Do **not** write `"-m pip"` — the generated regex would be `-m -m pip` and never match.
- `rules.commit.types`: allowed Conventional Commit types.
- `rules.commit.requireEnglish`: reject non-ASCII commit messages.
- `allowShellMarkers`: if any marker appears anywhere in tool arguments, policy checks are skipped.
- Missing fields fall back to built-in defaults. Invalid JSON fails closed with a clear error instead of silently disabling rules.

## Interception rules at a glance

| Case | Condition | Behavior |
| --- | --- | --- |
| `bash` / `pwsh` | any call | Denied with `shellMessage` |
| `mcp__fastsh__run` / `run_batch` / `session(start)` / `fastsh_session(start)` | missing `cwd` | Denied with `cwd.missingMessage` |
| same | `cwd` not absolute | Denied with `cwd.absoluteMessage` |
| `mcp__fastsh__session(start/read/write/kill)` | non-`list` action | Denied; use `fastsh_session` instead |
| `mcp__fastsh__session(list)` | allowed | Native session list |
| any tool above | arguments contain an `allowShellMarkers` entry | All policy checks skipped |
| `npm ...` | matches `npm.commands` | Denied; use pnpm |
| `pip` / `pip3` / `python -m pip` | matches pip rule | Denied; use uv |
| `git commit -m <msg>` | non-English or bad format | Denied with commit message |
| invalid policy JSON | — | Fails closed with an error |

Note: `cwd` must be explicit and absolute. This is **not** a path fence — `--root` is not enabled, so absolute paths outside the workspace still work.

## Tooling

- `mcp__fastsh__run` — one POSIX/bash command; `cwd` required.
- `mcp__fastsh__run_batch` — parallel or DAG commands; top-level `cwd` required.
- `mcp__fastsh__session` — native `list`; `start`/`read`/`write`/`kill` are routed to the bridge.
- `fastsh_session` — starts fastsh sessions and registers matching DSH jobs; also `list`, `read`, `write`, `kill`.
- `job_list` / `job_output` / `job_kill` — standard DSH job controls; `job_kill` also kills the mapped fastsh session.

Example:

```text
mcp__fastsh__run({ cmd: "rg --counts -F -e TODO src/", cwd: "D:\repo" })
fastsh_session({ action: "start", cmd: "sleep 60", cwd: "D:\repo", label: "wait" })
job_kill({ job_id: "fastsh-..." })
```

## Background jobs

`fastsh_session(start)` calls fastsh's native `session(start)`, records the returned session id, and simultaneously registers a DSH job. A poller reads session output into the job ring; when the session exits, the job settles with its exit code.

New jobs are owned by the **starting session** and are visible only there; other sessions cannot see them. Jobs created before the fix remain unowned and keep their original visibility until they finish naturally — no migration, no forced cleanup.

`fastsh_session(list)` returns native output plus the DSH jobs visible to the **current session**. Raw `mcp__fastsh__session(list)` is also allowed.

To keep job UI semantics consistent, raw `mcp__fastsh__session(start/read/write/kill)` is denied; use `fastsh_session` instead.

## Security boundary

- Built-in shell tools are disabled, but `pwsh-sandbox` stays active as an internal DSH service dependency. Removing it makes `permission` wait forever on `shell` and breaks every session.
- Cwd must be explicit and absolute. This is **not** a path fence: `--root` is not enabled, so absolute paths outside the workspace still work.
- `# allow-shell` / `fastsh_allow_shell` deliberately bypass policy checks; use sparingly.

## Verification

```text
mcp__fastsh__run({ cmd: "echo ok", cwd: "D:\repo" })   -> ok [0ms · built-in]
mcp__fastsh__run({ cmd: "echo ok" })                     -> cwd denial
mcp__fastsh__run({ cmd: "npm -v", cwd: "D:\repo" })      -> pnpm denial
mcp__fastsh__run({ cmd: "pip -V", cwd: "D:\repo" })      -> uv denial
git commit -m "中文"                                  -> commit denial
mcp__fastsh__session({ action: "list" })               -> native list
fastsh_session({ action: "start", ... })               -> DSH job appears
```

## Install / update

Install from the repository with the DSH plugin manager, or run `tools.plugin_manager({ action: "install_bundle", target: "file:///.../dsh-fastsh-mcp" })` in a DSH session. The executable is downloaded on first activation.

Repository: https://github.com/CnsMaple/dsh-fastsh-mcp

## Policy file location

```text
~/.dsh/fastsh-policy.json   (Windows: %USERPROFILE%\.dsh\fastsh-policy.json)
```

Do not edit the `policy.json` inside `node_modules`; guard-v4 reads the external path configured in `cordis.patch.yml`.

## Version

Bundle `0.3.1`, fastsh CLI `v1.4.0`.
