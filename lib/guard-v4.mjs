import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const DEFAULT_POLICY_PATH = join(ROOT, 'policy.json')
const NON_ENGLISH = /[^\x00-\x7F]/
const ABS = /^(?:[A-Za-z]:[\\/]|[\\/])/
const DEFAULT_TYPES = ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert']

const DEFAULT = {
  version: 1,
  cwd: {
    required: true,
    absolute: true,
    missingMessage: 'fastsh MCP 调用必须显式传入目标 cwd（当前会话工作目录）。',
    absoluteMessage: 'fastsh MCP 的 cwd 必须是绝对路径（例如 D:\\repo）。'
  },
  shellMessage: '已禁用内置 shell 工具，请通过 fastsh MCP 执行命令。',
  sessionMessage: '后台任务请使用 fastsh_session 工具，以便 DSH jobs 显示和控制。',
  allowShellMarkers: ['# allow-shell', 'fastsh_allow_shell'],
  rules: {
    npm: { enabled: true, commands: ['npm'], message: 'use pnpm instead of npm' },
    pip: {
      enabled: true,
      commands: ['pip', 'pip3'],
      moduleCommands: [{ commands: ['python', 'python3', 'py'], argument: '-m pip' }],
      message: 'use uv instead of pip'
    },
    commit: {
      enabled: true,
      types: DEFAULT_TYPES,
      requireEnglish: true,
      message: 'Conventional Commits required',
      nonEnglishMessage: ' (non-English)',
      formatMessage: ' (bad format: '
    }
  }
}

function deepMerge(base, override) {
  if (override === null || typeof override !== 'object' || Array.isArray(override)) return override === undefined ? base : override
  const out = Array.isArray(base) ? [...base] : { ...base }
  for (const [key, value] of Object.entries(override)) {
    out[key] = value !== null && typeof value === 'object' && !Array.isArray(value) && out[key] !== null && typeof out[key] === 'object' && !Array.isArray(out[key]) ? deepMerge(out[key], value) : value
  }
  return out
}

function loadPolicy(policyPath) {
  try {
    const raw = JSON.parse(readFileSync(policyPath, 'utf8'))
    return deepMerge(DEFAULT, raw)
  } catch (error) {
    throw new Error('dsh-fastsh-mcp: policy 读取失败 (' + policyPath + '): ' + String(error))
  }
}

function baseName(token) {
  return String(token).replace(/^["']|["']$/g, '').replace(/^.*[\\/]/, '').replace(/\.(cmd|exe|ps1|bat)$/i, '').toLowerCase()
}

function gitCommitMessages(segment) {
  const tokens = segment.split(/\s+/)
  let i = 1
  while (i < tokens.length) {
    const t = tokens[i]
    if (t === '-C' || t === '-c' || t === '--git-dir' || t === '--work-tree' || t === '--namespace') { i += 2; continue }
    if (t.startsWith('-')) { i += 1; continue }
    break
  }
  if (baseName(tokens[i] || '') !== 'commit') return null
  const messages = []
  const re = /(^|\s)(?:-[A-Za-z]*m[A-Za-z]*|--message)(?:=|\s+)(?:"([^"]*)"|'([^']*)'|([^\s]+))/g
  let m
  while ((m = re.exec(segment)) !== null) messages.push(m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4])
  return messages
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function checkPolicy(command, policy) {
  const rules = policy.rules || {}
  for (const segment of command.split(/[\n;]|&&|\|\||\|/).map((s) => s.trim()).filter(Boolean)) {
    const s = segment.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, '').replace(/^(?:&\s+|call\s+|sudo\s+|env\s+)/i, '')
    const first = baseName(s.split(/\s+/)[0] || '')
    const npm = rules.npm
    if (npm && npm.enabled !== false && (npm.commands || []).some((c) => baseName(c) === first)) return npm.message
    const pip = rules.pip
    if (pip && pip.enabled !== false) {
      if ((pip.commands || []).some((c) => baseName(c) === first)) return pip.message
      for (const mod of pip.moduleCommands || []) {
        const names = (mod.commands || []).map((c) => baseName(c))
        if (names.includes(first) && new RegExp('\\s+-m\\s+' + escapeRegExp(mod.argument || '') + '\\b', 'i').test(s)) return pip.message
      }
    }
    const commit = rules.commit
    if (commit && commit.enabled !== false && first === 'git') {
      const messages = gitCommitMessages(s)
      if (messages && messages.length > 0) {
        if (commit.requireEnglish !== false && messages.some((msg) => NON_ENGLISH.test(msg))) return commit.message + (commit.nonEnglishMessage || '')
        const types = commit.types && commit.types.length > 0 ? commit.types : DEFAULT_TYPES
        const re = new RegExp('^(' + types.map(escapeRegExp).join('|') + ')(\\([^)\\r\\n]+\\))?!?: .+')
        if (!re.test(messages[0])) return commit.message + (commit.formatMessage || '') + messages[0]
      }
    }
  }
  return undefined
}

function commandsOf(args) {
  const out = []
  if (typeof args.cmd === 'string') out.push(args.cmd)
  if (typeof args.command === 'string') out.push(args.command)
  if (Array.isArray(args.cmds)) out.push(...args.cmds.filter((c) => typeof c === 'string'))
  if (Array.isArray(args.jobs)) out.push(...args.jobs.map((j) => j && j.cmd).filter((c) => typeof c === 'string'))
  return out
}

export const name = 'fastsh-mcp-guard-v4'
export const inject = ['tools']
export function apply(ctx, config = {}) {
  const policyPath = typeof config.policyPath === 'string' && config.policyPath.length > 0 ? config.policyPath : DEFAULT_POLICY_PATH
  ctx.tools.guard((exec) => {
    let policy
    try { policy = loadPolicy(policyPath) } catch (error) { return String(error.message || error) }
    const name = exec?.name
    if (name === 'bash' || name === 'pwsh') return policy.shellMessage
    if (name !== 'mcp__fastsh__run' && name !== 'mcp__fastsh__run_batch' && name !== 'mcp__fastsh__session' && name !== 'fastsh_session') return undefined
    const args = exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}
    const action = args.action
    const cwdConfig = policy.cwd || {}
    const needsCwd = cwdConfig.required !== false && (name !== 'mcp__fastsh__session' && name !== 'fastsh_session' || action === 'start' || action === undefined)
    if (needsCwd) {
      if (typeof args.cwd !== 'string' || !args.cwd.trim()) return cwdConfig.missingMessage
      if (cwdConfig.absolute !== false && !ABS.test(args.cwd.trim())) return cwdConfig.absoluteMessage
    }
    if (name === 'mcp__fastsh__session' && action !== 'list') return policy.sessionMessage
    const all = JSON.stringify(args).toLowerCase()
    for (const marker of policy.allowShellMarkers || []) if (all.includes(String(marker).toLowerCase())) return undefined
    for (const command of commandsOf(args)) {
      const reason = checkPolicy(command, policy)
      if (reason !== undefined) return reason
    }
    return undefined
  })
}
apply.inject = inject