import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const EXE = join(ROOT, 'fastsh-windows-x86_64.exe')
const URL = 'https://github.com/QwinkleTee/fastsh/releases/download/v1.4.0/fastsh-windows-x86_64.exe'
const SHA256 = 'fa9edce7f6946e05301cb5daba04a4f16d31af7731a56f40cb0cf60e3a2b52ac'
const POLICY_TEMPLATE = join(ROOT, 'policy.json')
const POLICY_TARGET = join(homedir(), '.dsh', 'fastsh-policy.json')

async function verify(path) {
  const buf = await readFile(path)
  return createHash('sha256').update(buf).digest('hex') === SHA256
}

async function ensurePolicy() {
  if (existsSync(POLICY_TARGET)) return
  await mkdir(dirname(POLICY_TARGET), { recursive: true })
  await writeFile(POLICY_TARGET, await readFile(POLICY_TEMPLATE))
}

async function ensure() {
  if (existsSync(EXE) && await verify(EXE)) return
  const res = await fetch(URL)
  if (!res.ok) throw new Error('dsh-fastsh-mcp: download failed with HTTP ' + res.status)
  const buf = Buffer.from(await res.arrayBuffer())
  const hash = createHash('sha256').update(buf).digest('hex')
  if (hash !== SHA256) throw new Error('dsh-fastsh-mcp: SHA256 mismatch: ' + hash)
  await writeFile(EXE, buf)
}

export const name = 'fastsh-install'
export async function apply(ctx) {
  try {
    await ensure()
    await ensurePolicy()
    ctx.logger.info('dsh-fastsh-mcp: CLI and policy ready')
  } catch (error) {
    ctx.logger.warn('dsh-fastsh-mcp: CLI setup failed: ' + String(error))
  }
}
