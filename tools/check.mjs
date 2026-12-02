/**
 * Pre-publish checks for dsh-workspace-identity.
 *
 * Guards against two mistakes that are easy to make and hard to notice:
 *   - a UTF-8 BOM sneaking in (breaks some tooling and diffs)
 *   - mojibake from editing Chinese text with the wrong encoding
 *
 *   node tools/check.mjs
 */

import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const TEXT_FILES = ['README.md', 'CHANGELOG.md', 'index.js', 'test/run.mjs', 'package.json', 'cordis.patch.yml']

const problems = []

for (const file of TEXT_FILES) {
  let buffer
  try {
    buffer = readFileSync(file)
  } catch {
    problems.push(`${file}: 读取失败`)
    continue
  }

  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    problems.push(`${file}: 含 UTF-8 BOM`)
  }

  const text = buffer.toString('utf8')
  if (text.includes('\uFFFD')) problems.push(`${file}: 含替换字符（解码失败）`)

  // Classic GBK-decoded-UTF-8 mojibake markers.
  const mojibake = /锟斤拷|鎵|鍜|銆€|璇诲彇|锛|涓€/
  if (mojibake.test(text)) problems.push(`${file}: 疑似中文乱码`)
}

try {
  execFileSync(process.execPath, ['--check', 'index.js'], { stdio: 'pipe' })
} catch {
  problems.push('index.js: 语法错误')
}

// README 的版本徽章必须跟 package.json 一致：发版时最容易忘的就是这一处。
const pkgVersion = JSON.parse(readFileSync('package.json', 'utf8')).version
const readme = readFileSync('README.md', 'utf8')
const badgeVersion = /version-(\d+\.\d+\.\d+)-/.exec(readme)?.[1]
if (!badgeVersion) {
  problems.push('README.md: 未找到 version 徽章')
} else if (badgeVersion !== pkgVersion) {
  problems.push(`README.md: 版本徽章 ${badgeVersion} 与 package.json ${pkgVersion} 不一致`)
}

// CHANGELOG 必须有当前版本条目，避免发版后更新记录停在旧版本。
const changelog = readFileSync('CHANGELOG.md', 'utf8')
const versionHeading = new RegExp(`^## \\[${pkgVersion.replace(/\./g, '\\.')}\\]`, 'm')
if (!versionHeading.test(changelog)) {
  problems.push(`CHANGELOG.md: 缺少 ${pkgVersion} 的条目`)
}

if (problems.length) {
  console.error('检查未通过：')
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}

console.log(`✓ 文档与语法检查通过（${TEXT_FILES.length} 个文件）`)
console.log(`✓ 版本一致性：README 徽章 = package.json = ${pkgVersion}`)
