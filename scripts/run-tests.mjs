// Run suites serially: several legacy suites temporarily edit and restore config.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const suites = ['test.mjs', ...fs.readdirSync(path.join(root, 'scripts'))
  .filter(name => /^test-.*\.mjs$/.test(name)).sort().map(name => `scripts/${name}`)]
for (const suite of suites) {
  console.log(`\n=== ${suite} ===`)
  const result = spawnSync(process.execPath, [suite], { cwd: root, stdio: 'inherit' })
  if (result.error || result.signal || result.status !== 0) {
    console.error(`FAILED: ${suite}`, result.error?.message || result.signal || result.status)
    process.exit(1)
  }
}
console.log(`\nPASS: ${suites.length} JavaScript suites (serial).`)
