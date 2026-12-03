#!/usr/bin/env node
/*
 * extract-gtc.mjs
 *
 * Extracts Attention To Detail (ATD) .GTC archives, as used by LEGO Racers 2
 * and Drome Racers.
 *
 * This is a JavaScript port of UNGTC by JrMasterModelBuilder:
 *   https://github.com/JrMasterModelBuilder/UNGTC
 *   Copyright (C) 2013 JrMasterModelBuilder
 *
 * UNGTC is free software: you can redistribute it and/or modify it under the
 * terms of the GNU General Public License as published by the Free Software
 * Foundation, either version 3 of the License, or (at your option) any later
 * version. This port is distributed under the same terms. See LICENSE-UNGTC.
 *
 * Usage:
 *   node tools/extract-gtc.mjs [sourceDir] [outputDir]
 *
 * Defaults:
 *   sourceDir = game-data/install
 *   outputDir = game-data/extracted
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const UNCOMPRESSED_BLOCK_SIZE = 131072
const FILELIST_ENTRY_SIZE = 136
const PATH_SIZE = 128

/**
 * @param {Buffer} buffer
 * @param {number} offset
 */
function u32le(buffer, offset) {
  return buffer.readUInt32LE(offset)
}

/**
 * Detects the COMPRESS.INF layout version.
 * @param {Buffer} compress
 * @returns {1 | 2 | 0}
 */
function detectFormatVersion(compress) {
  const same = (a, b) => {
    for (let i = 0; i < 4; i++) {
      if (compress[a + i] !== compress[b + i]) return false
    }
    return true
  }

  if (compress.length === 12 || (compress.length >= 16 && same(8, 12))) return 2
  if (compress.length === 20 || (compress.length >= 24 && same(8, 20))) return 1
  return 0
}

/**
 * @param {Buffer} compress
 * @param {number} entrySize
 */
function readCompressBlocks(compress, entrySize) {
  const count = Math.floor(compress.length / entrySize)
  const blocks = new Array(count)
  for (let i = 0; i < count; i++) {
    const at = i * entrySize
    blocks[i] = {
      offset: u32le(compress, at),
      packedSize: u32le(compress, at + 4),
      slotSize: u32le(compress, at + 8),
    }
  }
  return blocks
}

/**
 * @param {Buffer} filelist
 */
function readFileEntries(filelist) {
  const count = Math.floor(filelist.length / FILELIST_ENTRY_SIZE)
  const entries = new Array(count)
  for (let i = 0; i < count; i++) {
    const at = i * FILELIST_ENTRY_SIZE
    let end = at
    while (end < at + PATH_SIZE && filelist[end] !== 0) end++
    entries[i] = {
      path: filelist.toString('latin1', at, end),
      offset: u32le(filelist, at + PATH_SIZE),
      size: u32le(filelist, at + PATH_SIZE + 4),
    }
  }
  return entries
}

/**
 * Decompresses the whole archive into one flat buffer.
 * @param {Buffer} gtc
 * @param {{offset:number, packedSize:number, slotSize:number}[]} blocks
 */
function decompress(gtc, blocks) {
  const output = Buffer.alloc(blocks.length * UNCOMPRESSED_BLOCK_SIZE)

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    const endOfBlock = block.offset + block.slotSize
    let outPos = i * UNCOMPRESSED_BLOCK_SIZE
    let inPos = endOfBlock - block.packedSize

    if (block.slotSize === UNCOMPRESSED_BLOCK_SIZE) {
      gtc.copy(output, outPos, inPos, inPos + block.slotSize)
      continue
    }

    let backRef = false
    let single = 0
    let backRefSize = 0
    let backRefJump = 0

    do {
      if (inPos + 4 > gtc.length) break
      const command = u32le(gtc, inPos)
      inPos += 4

      for (let j = 0; j < 32 && inPos < endOfBlock && outPos < output.length; j++) {
        const bit = (command >>> j) & 1

        if (backRef) {
          if (single) {
            if (bit) backRefSize += single
            single--
            if (single === 0) {
              for (let k = 0; k < backRefSize && outPos < output.length; k++) {
                output[outPos] = output[outPos + backRefJump]
                outPos++
              }
              backRef = false
            }
          } else if (bit) {
            backRefSize = gtc[inPos] & 0x07
            backRefJump =
              -8192 + (((gtc[inPos] & 0xf8) >> 3) | (gtc[inPos + 1] << 5))
            inPos += 2

            if (!backRefSize) {
              backRefSize = gtc[inPos] & 0x7f
              if (gtc[inPos] & 0x80) backRefJump -= 8192
              inPos++
              if (!backRefSize) {
                backRefSize = gtc[inPos] | (gtc[inPos + 1] << 8)
                inPos += 2
              } else {
                backRefSize += 2
              }
            } else {
              backRefSize += 2
            }

            for (let k = 0; k < backRefSize && outPos < output.length; k++) {
              output[outPos] = output[outPos + backRefJump]
              outPos++
            }
            backRef = false
          } else {
            single = 2
            backRefSize = 2
            backRefJump = -256 + gtc[inPos]
            inPos++
          }
        } else if (bit) {
          backRef = true
          single = 0
        } else {
          output[outPos] = gtc[inPos]
          outPos++
          inPos++
        }
      }
    } while (inPos < endOfBlock)
  }

  return output
}

function main() {
  const sourceDir = resolve(process.argv[2] ?? 'game-data/install')
  const outputDir = resolve(process.argv[3] ?? 'game-data/extracted')

  const compressPath = join(sourceDir, 'COMPRESS.INF')
  const filelistPath = join(sourceDir, 'FILELIST.INF')
  const gtcPath = join(sourceDir, 'GAMEDATA.GTC')

  for (const path of [compressPath, filelistPath, gtcPath]) {
    if (!existsSync(path)) {
      console.error(`ERROR: missing ${path}`)
      process.exit(1)
    }
  }

  console.log(`Source: ${sourceDir}`)
  const compress = readFileSync(compressPath)
  const filelist = readFileSync(filelistPath)
  const gtc = readFileSync(gtcPath)

  const version = detectFormatVersion(compress)
  if (!version) {
    console.error('ERROR: could not detect COMPRESS.INF format version')
    process.exit(1)
  }
  const entrySize = version === 1 ? 20 : 12
  console.log(`Format: version ${version} (${entrySize}-byte index entries)`)

  const blocks = readCompressBlocks(compress, entrySize)
  const entries = readFileEntries(filelist)
  console.log(`Blocks: ${blocks.length}`)
  console.log(`Files:  ${entries.length}`)

  console.log('Decompressing...')
  const data = decompress(gtc, blocks)
  console.log(`Decompressed: ${(data.length / 1024 / 1024).toFixed(2)} MiB`)

  if (existsSync(outputDir)) {
    console.log(`Clearing existing output: ${outputDir}`)
    rmSync(outputDir, { recursive: true, force: true })
  }
  mkdirSync(outputDir, { recursive: true })

  let written = 0
  for (const entry of entries) {
    const target = join(outputDir, entry.path.replaceAll('\\', '/'))
    mkdirSync(dirname(target), { recursive: true })
    const end = Math.min(entry.offset + entry.size, data.length)
    writeFileSync(target, data.subarray(entry.offset, end))
    written++
  }

  writeFileSync(join(outputDir, '.GTC'), `version=${version};\n`)
  console.log(`Done: wrote ${written} files to ${outputDir}`)
}

main()
