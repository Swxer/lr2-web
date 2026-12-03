#!/usr/bin/env node
/*
 * build-assets.mjs
 *
 * Turns the extracted LEGO Racers 2 data into a web-friendly catalog.
 *
 * The game's original files are never committed. This script reads
 * game-data/extracted (created by tools/extract-gtc.mjs) and writes a manifest
 * to public/game/manifest.json. Later stages will convert .MIP/.MD2/etc. here.
 *
 * Usage:
 *   node tools/build-assets.mjs [--verify]
 */

import { existsSync, readdirSync, statSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, relative, extname, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

const root = resolve(import.meta.dirname, '..')
const extractedDir = join(root, 'game-data', 'extracted')
const publicDir = join(root, 'public', 'game')
const verify = process.argv.includes('--verify')

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

if (!existsSync(join(extractedDir, '.GTC'))) {
  if (verify) {
    console.error('ERROR: no extracted data. Run `npm run assets` first.')
    process.exit(1)
  }
  console.log('Extracted data not found, running extractor...')
  execFileSync(process.execPath, [join(root, 'tools', 'extract-gtc.mjs')], {
    stdio: 'inherit',
  })
}

console.log(`Reading: ${extractedDir}`)
const absoluteFiles = walk(extractedDir).filter((p) => !p.endsWith('.GTC'))

const files = absoluteFiles.map((full) => {
  const rel = relative(extractedDir, full).replaceAll('\\', '/')
  const ext = extname(rel).toUpperCase()
  return { path: rel, size: statSync(full).size, ext }
})

const byExt = {}
let totalBytes = 0
for (const file of files) {
  totalBytes += file.size
  byExt[file.ext] = (byExt[file.ext] ?? 0) + 1
}

const sortedByExt = Object.fromEntries(
  Object.entries(byExt).sort((a, b) => b[1] - a[1]),
)

const manifest = {
  generatedAt: new Date().toISOString(),
  source: 'GAMEDATA.GTC',
  fileCount: files.length,
  totalBytes,
  byExt: sortedByExt,
  files: files.sort((a, b) => a.path.localeCompare(b.path)),
}

if (verify) {
  console.log(`Files: ${manifest.fileCount}`)
  console.log(`Size:  ${(manifest.totalBytes / 1024 / 1024).toFixed(2)} MiB`)
  console.log('Types:')
  for (const [ext, count] of Object.entries(sortedByExt)) {
    console.log(`  ${ext || '(none)'}: ${count}`)
  }
  process.exit(0)
}

mkdirSync(publicDir, { recursive: true })
writeFileSync(join(publicDir, 'manifest.json'), JSON.stringify(manifest, null, 2))

console.log(`Wrote: ${join(publicDir, 'manifest.json')}`)
console.log(`Files: ${manifest.fileCount}`)
console.log(`Size:  ${(manifest.totalBytes / 1024 / 1024).toFixed(2)} MiB`)
console.log(`Types: ${Object.keys(sortedByExt).length}`)
