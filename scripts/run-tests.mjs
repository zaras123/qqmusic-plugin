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
  // node-karin may retain host timers/watchers. Like test-listening-status.mjs,
  // let the test runner exit only after all assertions and cleanup hooks finish.
  const args = suite === 'test.mjs' ? [suite] : ['--test', '--test-force-exit', suite]
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' })
  if (result.error || result.signal || result.status !== 0) {
    console.error(`FAILED: ${suite}`, result.error?.message || result.signal || result.status)
    process.exit(1)
  }
}
console.log(`\nPASS: ${suites.length} JavaScript suites (serial).`)
