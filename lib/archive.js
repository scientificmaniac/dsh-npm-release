import { list } from 'tar'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { scanForLeaks } from './leak-check.js'

export const sha512 = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64')

// 仅读取条目，不解压到文件系统。校验时按内容哈希比较，能识别同名同长度改动。
export async function inspectArchive(input, { scan = false, signal, maxSize = 256 * 1024 * 1024 } = {}) {
  const files = new Map()
  const findings = []
  let size = 0
  let manifest
  let invalid
  const parser = list({ strict: true, onReadEntry(entry) {
    const file = entry.path.slice('package/'.length)
    if (entry.type === 'Directory') return
    if (!entry.path.startsWith('package/') || !file || /(^|\/)\.\.?(\/|$)|\\|^\/|^[a-z]:/i.test(file)
      || !['File', 'OldFile', 'ContiguousFile'].includes(entry.type) || files.has(file)) {
      invalid = 'Unsafe or duplicate tar entry'
      return
    }
    size += entry.size
    if (size > maxSize || files.size >= 100000) {
      invalid = 'Uncompressed data exceeds limit'
      parser.abort(new Error(invalid))
      return
    }
    const hash = createHash('sha256')
    const chunks = []
    files.set(file, null)
    entry.on('data', data => {
      hash.update(data)
      if (scan || file === 'package.json') chunks.push(data)
    })
    entry.on('end', () => {
      files.set(file, hash.digest('hex'))
      if (!chunks.length) return
      const data = Buffer.concat(chunks)
      if (file === 'package.json') {
        try { manifest = JSON.parse(data.toString()) } catch { invalid = 'Invalid package.json' }
      }
      if (scan) findings.push(...scanForLeaks([{ path: file, content: data.includes(0) ? '' : data.toString('utf8') }]).findings)
    })
  } })
  await pipeline(Buffer.isBuffer(input) ? Readable.from([input]) : createReadStream(input), parser, { signal })
  if (invalid || !manifest) throw new Error(invalid ?? 'Missing package.json in tarball')
  return { files, manifest, findings }
}

export function diffFiles(local, remote) {
  const missing = [], extra = [], changed = []
  for (const [file, digest] of local) {
    if (!remote.has(file)) missing.push(file)
    else if (remote.get(file) !== digest) changed.push(file)
  }
  for (const file of remote.keys()) if (!local.has(file)) extra.push(file)
  return { missing, extra, changed }
}
