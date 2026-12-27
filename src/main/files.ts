import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { OpenedPdf, TreeNode } from '../shared/types'

const MAX_DEPTH = 8
const MAX_ENTRIES = 5000
const SKIP_DIRS = new Set(['node_modules', '$RECYCLE.BIN', 'System Volume Information'])

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

function isPdf(name: string): boolean {
  return name.toLowerCase().endsWith('.pdf')
}

/**
 * Lists the PDFs under a folder as a tree. Folders that contain no PDF at any
 * depth are left out so the sidebar only shows places worth opening.
 */
export async function readTree(root: string): Promise<TreeNode> {
  const budget = { left: MAX_ENTRIES }

  async function walk(dir: string, depth: number): Promise<TreeNode[]> {
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return [] // unreadable folder (permissions, removed drive)
    }
    const dirs: TreeNode[] = []
    const files: TreeNode[] = []
    for (const entry of entries) {
      if (budget.left <= 0) break
      if (entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || depth >= MAX_DEPTH) continue
        const children = await walk(full, depth + 1)
        if (children.length > 0) {
          dirs.push({ name: entry.name, path: full, type: 'dir', children })
        }
      } else if (entry.isFile() && isPdf(entry.name)) {
        budget.left--
        files.push({ name: entry.name, path: full, type: 'pdf' })
      }
    }
    dirs.sort((a, b) => collator.compare(a.name, b.name))
    files.sort((a, b) => collator.compare(a.name, b.name))
    return [...dirs, ...files]
  }

  return {
    name: path.basename(root) || root,
    path: root,
    type: 'dir',
    children: await walk(root, 0)
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file)
    return true
  } catch {
    return false
  }
}

/**
 * Copies PDFs into a folder ("upload"). A file that already lives in that
 * folder or one of its subfolders is left alone; a name clash gets a " (2)"
 * style suffix instead of overwriting anything.
 */
export async function importPdfs(sources: string[], destDir: string): Promise<string[]> {
  const imported: string[] = []
  for (const source of sources) {
    if (!isPdf(source)) continue
    // Already somewhere inside the folder (any depth): nothing to copy.
    if (path.resolve(source).toLowerCase().startsWith(path.resolve(destDir).toLowerCase() + path.sep)) {
      imported.push(source)
      continue
    }
    const { name, ext } = path.parse(source)
    let target = path.join(destDir, name + ext)
    for (let n = 2; await exists(target); n++) {
      target = path.join(destDir, `${name} (${n})${ext}`)
    }
    await fs.copyFile(source, target)
    imported.push(target)
  }
  return imported
}

/**
 * Reads a PDF and derives a stable id from its content, so notes, chat and
 * translations follow the paper even if the file is renamed or moved.
 */
export async function openPdf(file: string): Promise<OpenedPdf> {
  if (!isPdf(file)) throw new Error('只能打开 PDF 文件')
  const data = await fs.readFile(file)
  const hash = createHash('sha1')
  hash.update(String(data.length))
  hash.update(data.subarray(0, 512 * 1024))
  return { data, docId: hash.digest('hex'), name: path.basename(file), path: file }
}
