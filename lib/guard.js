const NPM = '本机 Node 包管理只用 pnpm（规则：Node/NPM 一律用 PNPM，全局工具也通过 pnpm 安装）。请改用 pnpm 的对应命令，例如 pnpm add / pnpm install / pnpm dlx。'
const PIP = '本机 Python 依赖只用 uv 管理（规则：Python 相关工具一律用 UV，依赖装在项目虚拟环境里）。请改用 uv pip install <pkg> 或 uv add <pkg>，不要用全局 pip。'
const COMMIT = 'git commit message 必须是英文，并符合 Conventional Commits 1.0.0：type(scope): subject，type 取 feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert，subject 用祈使语气、小写开头、结尾不加句号。'
const CONVENTIONAL = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^)\r\n]+\))?!?: .+/
const NON_ENGLISH = /[^\x00-\x7F]/
const ABS = /^(?:[A-Za-z]:[\\/]|[\\/])/

function baseName(token) {
  return token.replace(/^["']|["']$/g, '').replace(/^.*[\\/]/, '').replace(/\.(cmd|exe|ps1|bat)$/i, '').toLowerCase()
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
function checkPolicy(command) {
  for (const segment of command.split(/[\n;]|&&|\|\||\|/).map((s) => s.trim()).filter(Boolean)) {
    const s = segment.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, '').replace(/^(?:&\s+|call\s+|sudo\s+|env\s+)/i, '')
    const first = baseName(s.split(/\s+/)[0] || '')
    if (first === 'npm') return NPM
    if (first === 'pip' || first === 'pip3') return PIP
    if ((first === 'python' || first === 'python3' || first === 'py') && /^\S+\s+-m\s+pip\b/i.test(s)) return PIP
    if (first === 'git') {
      const messages = gitCommitMessages(s)
      if (messages && messages.length > 0) {
        if (messages.some((msg) => NON_ENGLISH.test(msg))) return COMMIT + ' 这次的消息含有非英文字符。'
        if (!CONVENTIONAL.test(messages[0])) return COMMIT + ' 这次的主题行不符合格式：' + messages[0]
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

export const name = 'fastsh-mcp-guard'
export const inject = ['tools']
export function apply(ctx) {
  ctx.tools.guard((exec) => {
    const name = exec?.name
    if (name === 'bash' || name === 'pwsh') return '已禁用内置 shell 工具，请通过 fastsh MCP 执行命令。'
    if (name !== 'mcp__fastsh__run' && name !== 'mcp__fastsh__run_batch' && name !== 'mcp__fastsh__session' && name !== 'fastsh_session') return undefined
    const args = exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}
    const action = args.action
    const needsCwd = name !== 'mcp__fastsh__session' && name !== 'fastsh_session' || action === 'start' || action === undefined
    if (needsCwd) {
      if (typeof args.cwd !== 'string' || !args.cwd.trim()) return 'fastsh MCP 调用必须显式传入目标 cwd（当前会话工作目录）。'
      if (!ABS.test(args.cwd.trim())) return 'fastsh MCP 的 cwd 必须是绝对路径（例如 D:\\repo）。'
    }
    if (name === 'mcp__fastsh__session') return '后台任务请使用 fastsh_session 工具，以便 DSH jobs 显示和控制。'
    const all = JSON.stringify(args).toLowerCase()
    if (all.includes('# allow-shell') || all.includes('fastsh_allow_shell')) return undefined
    for (const command of commandsOf(args)) {
      const reason = checkPolicy(command)
      if (reason !== undefined) return reason
    }
    return undefined
  })
}
apply.inject = inject
