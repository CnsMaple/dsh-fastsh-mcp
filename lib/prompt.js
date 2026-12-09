const SECTION = 'shell:fastsh-mcp'

export const name = 'fastsh-prompt'
export const inject = ['systemPrompt']
export function apply(ctx) {
  ctx.systemPrompt.section({
    name: SECTION,
    order: 1000,
    text: 'All shell commands use fastsh MCP. Always pass an explicit absolute cwd for every fastsh MCP call, using the current session workspace. Use mcp__fastsh__run_batch for independent commands and mcp__fastsh__session(start/read/write/kill) plus fastsh_session (start/read/write/kill/list) for background tasks shown in DSH jobs.',
  })
}
apply.inject = inject