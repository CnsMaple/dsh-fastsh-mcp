import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const EXE = join(ROOT, 'fastsh-windows-x86_64.exe')
let clientPromise
async function getClient() {
  if (!clientPromise) clientPromise = (async () => {
    const client = new Client({ name: 'dsh-fastsh-bridge', version: '0.1.0' }, { capabilities: {} })
    const transport = new StdioClientTransport({ command: EXE, args: ['mcp'] })
    await client.connect(transport)
    return client
  })()
  return clientPromise
}

async function callMcpDirect(name, args) {
  const client = await getClient()
  const result = await client.callTool({ name, arguments: args })
  if (result && result.isError === true) throw new Error(textOf({ result }))
  return textOf({ result })
}


const sessionsByJob = new Map()
const jobsBySession = new Map()

function textOf(outcome) {
  const result = outcome && typeof outcome === 'object' ? outcome.result ?? outcome : undefined
  if (!result || typeof result !== 'object') return ''
  if (Array.isArray(result.content)) return result.content.filter((c) => c && c.type === 'text').map((c) => String(c.text)).join('')
  if (typeof result.text === 'string') return result.text
  return ''
}

async function callMcp(_ctx, _agent, name, args, _exec) {
  const raw = name.startsWith('mcp__fastsh__') ? name.slice('mcp__fastsh__'.length) : name
  return callMcpDirect(raw, args)
}

function sessionId(text) {
  const m = String(text).match(/\bs(\d+)\b/)
  return m ? 's' + m[1] : undefined
}

function stripFooter(text) {
  const i = text.lastIndexOf('\n[')
  return i >= 0 ? text.slice(0, i) : text
}

function exitInfo(text) {
  const m = String(text).match(/\[[^\]]*\bexited\s+(-?\d+)\b[^\]]*\]/)
  return m ? Number(m[1]) : undefined
}

export const name = 'fastsh-session-bridge-v8'
export const inject = ['tools', 'jobs']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'fastsh_session',
    environment: 'independent',
    description: 'Manage fastsh MCP background sessions with DSH job UI: start, list, read, write, or kill.',
    parameters: {
      action: { type: 'string', required: true, description: 'start, list, read, write, or kill' },
      cmd: { type: 'string', description: 'Command to launch (required for start)' },
      cwd: { type: 'string', description: 'Absolute working directory (required for start)' },
      id: { type: 'string', description: 'Session id returned by start (required for read, write, kill)' },
      input: { type: 'string', description: 'Text to send to stdin for write' },
      wait_ms: { type: 'number', description: 'Milliseconds to wait for output (max 10000)' },
      wait_for: { type: 'string', description: 'Regex or port:<N> readiness condition' },
      timeout_ms: { type: 'number', description: 'Max wait milliseconds for readiness' },
      label: { type: 'string', description: 'Optional DSH job label' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args, exec) {
      const agent = exec.agent
      const owner = agent && agent.id
      const action = String(args.action || '')
      if (!['start', 'list', 'read', 'write', 'kill'].includes(action)) throw new Error('fastsh_session: invalid action ' + action)
      if (action === 'start') {
        if (typeof args.cmd !== 'string' || !args.cmd.trim()) throw new Error('fastsh_session: start requires cmd')
        if (typeof args.cwd !== 'string' || !args.cwd.trim()) throw new Error('fastsh_session: start requires absolute cwd')
        const raw = await callMcp(ctx, agent, 'mcp__fastsh__session', { action: 'start', cmd: args.cmd, cwd: args.cwd, ...args.wait_for ? { wait_for: args.wait_for } : {}, ...args.timeout_ms ? { timeout_ms: args.timeout_ms } : {} }, exec)
        const sid = sessionId(raw)
        if (!sid) throw new Error('fastsh_session: could not parse session id from: ' + raw)
        let resolveDone
        const done = new Promise((resolve) => { resolveDone = resolve })
        let cancelled = false
        let last = ''
        const jobId = ctx.jobs.start({
          kind: 'fastsh',
          label: args.label || args.cmd,
          owner,
          run(handle) {
            const poll = async () => {
              if (cancelled) return
              try {
                const out = await callMcp(ctx, agent, 'mcp__fastsh__session', { action: 'read', id: sid, wait_ms: 300 }, exec)
                const body = stripFooter(out)
                if (body.length > last.length) handle.append(body.slice(last.length))
                last = body
                const code = exitInfo(out)
                if (code !== undefined) { resolveDone({ status: code === 0 ? 'completed' : 'failed', detail: 'exit code: ' + code, exitCode: code }); return }
                setTimeout(poll, 300)
              } catch (error) {
                resolveDone({ status: 'failed', detail: String(error) })
              }
            }
            setTimeout(poll, 0)
            return { done, cancel() { cancelled = true; callMcp(ctx, agent, 'mcp__fastsh__session', { action: 'kill', id: sid }, exec).catch(() => {}); resolveDone({ status: 'killed', detail: 'killed by DSH' }) } }
          },
        })
        sessionsByJob.set(jobId, sid)
        jobsBySession.set(sid, jobId)
        return { text: raw + '\nDSH job: ' + jobId }
      }
      if (action === 'list') {
        let native = ''
        try { native = await callMcp(ctx, agent, 'mcp__fastsh__session', { action: 'list' }, exec) } catch (error) { native = '(fastsh list unavailable: ' + String(error) + ')' }
        const jobs = ctx.jobs.list(owner)
        const mapped = jobs.map((job) => job.id + ' · ' + job.kind + ' · ' + job.status + ' · ' + job.label).join('\n') || '(no jobs)'
        return { text: native + '\n\nDSH jobs:\n' + mapped }
      }
      const mcpArgs = { action }
      if (args.id) mcpArgs.id = args.id
      if (args.input !== undefined) mcpArgs.input = args.input
      if (args.wait_ms !== undefined) mcpArgs.wait_ms = args.wait_ms
      if (args.timeout_ms !== undefined) mcpArgs.timeout_ms = args.timeout_ms
      const text = await callMcp(ctx, agent, 'mcp__fastsh__session', mcpArgs, exec)
      if (action === 'kill' && args.id) {
        const jobId = jobsBySession.get(args.id)
        if (jobId) ctx.jobs.kill(jobId, owner, 'killed via fastsh_session')
      }
      return { text }
    },
  }))
}
apply.inject = inject
