/**
 * Dry run against a COPY of the real workspace registry.
 *
 * Proves the repoint touches exactly one record, preserves every other field, and
 * produces a valid file — using the actual shape DSH wrote, not a synthetic one.
 *
 *   node test/dryrun.mjs
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const realHome = join(process.env.USERPROFILE ?? '', '.dsh')
const realRegistry = join(realHome, 'storages', 'workspace.json')

if (!existsSync(realRegistry)) {
  console.log('跳过：本机没有 workspace.json')
  process.exit(0)
}

const root = join(tmpdir(), `dsh-wi-dry-${process.pid}`)
const home = join(root, 'home')
mkdirSync(join(home, 'storages'), { recursive: true })
process.env.DSH_HOME = home

const copyPath = join(home, 'storages', 'workspace.json')
copyFileSync(realRegistry, copyPath)

const { repointRegistry } = await import('../index.js')

const before = JSON.parse(readFileSync(copyPath, 'utf8'))
const entries = Object.entries(before.tables.workspaces)
const [targetId, targetRecord] = entries[0]
const oldPath = targetRecord.path
const newPath = `${oldPath}__renamed_dryrun`

const results = []
const check = (label, ok, detail = '') => results.push({ label, ok, detail: ok ? '' : String(detail) })

check('真实注册表可解析', entries.length > 0, `${entries.length} 个工作区`)

const changed = repointRegistry(oldPath, newPath, targetRecord.sessionIds?.[0] ?? null)
const after = JSON.parse(readFileSync(copyPath, 'utf8'))

check('返回已修改', changed === true)

let touched = 0
let otherFieldsIntact = true
for (const [id, record] of Object.entries(after.tables.workspaces)) {
  const original = before.tables.workspaces[id]
  const keys = new Set([...Object.keys(original), ...Object.keys(record)])
  for (const key of keys) {
    if (key === 'path' && id === targetId) continue
    if (key === 'updatedAt' && id === targetId) continue
    const a = JSON.stringify(original[key])
    const b = JSON.stringify(record[key])
    if (a !== b) otherFieldsIntact = false
  }
  if (JSON.stringify(original) !== JSON.stringify(record)) touched++
}

check('只有一个工作区被改动', touched === 1, `touched=${touched}`)
check('其余字段逐字节保持一致', otherFieldsIntact)
check('目标路径已更新', after.tables.workspaces[targetId].path === newPath)
check('备份文件存在且是旧内容', (() => {
  try {
    const bak = JSON.parse(readFileSync(`${copyPath}.bak`, 'utf8'))
    return bak.tables.workspaces[targetId].path === oldPath
  } catch { return false }
})())
check('文件仍是合法 JSON 且结构完整', Boolean(after.tables?.workspaces && after.unit && after.global))

const passed = results.filter((r) => r.ok).length
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.label}${r.detail ? `  (${r.detail})` : ''}`)
console.log(`\n${passed}/${results.length} 通过`)
rmSync(root, { recursive: true, force: true })
process.exitCode = passed === results.length ? 0 : 1
