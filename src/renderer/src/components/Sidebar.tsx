import { useMemo, useState } from 'react'
import type { TreeNode } from '../../../shared/types'
import type { OutlineItem } from '../lib/pdf'
import { IconChevron, IconFile, IconFolder, IconRefresh, IconUpload } from './Icons'

interface Props {
  tree: TreeNode | null
  recentFiles: string[]
  activePath: string | null
  outline: OutlineItem[]
  onPickFolder(): void
  onImport(): void
  onRefresh(): void
  onOpenFile(path: string): void
  onOutlineClick(dest: unknown): void
}

function baseName(file: string): string {
  return file.split(/[\\/]/).pop() ?? file
}

function flatten(node: TreeNode, out: TreeNode[] = []): TreeNode[] {
  for (const child of node.children ?? []) {
    if (child.type === 'pdf') out.push(child)
    else flatten(child, out)
  }
  return out
}

function FileRow({
  name,
  path,
  depth,
  active,
  onOpen
}: {
  name: string
  path: string
  depth: number
  active: boolean
  onOpen(path: string): void
}) {
  return (
    <button
      className={`tree-row file${active ? ' active' : ''}`}
      style={{ paddingLeft: 10 + depth * 14 }}
      title={path}
      onClick={() => onOpen(path)}
    >
      <span className="tree-icon">
        <IconFile />
      </span>
      <span className="tree-name">{name.replace(/\.pdf$/i, '')}</span>
    </button>
  )
}

function DirNode({
  node,
  depth,
  activePath,
  onOpenFile
}: {
  node: TreeNode
  depth: number
  activePath: string | null
  onOpenFile(path: string): void
}) {
  const [open, setOpen] = useState(depth < 1)
  return (
    <>
      <button className="tree-row dir" style={{ paddingLeft: 6 + depth * 14 }} onClick={() => setOpen(!open)}>
        <IconChevron open={open} />
        <span className="tree-icon">
          <IconFolder />
        </span>
        <span className="tree-name">{node.name}</span>
      </button>
      {open &&
        node.children?.map((child) =>
          child.type === 'dir' ? (
            <DirNode key={child.path} node={child} depth={depth + 1} activePath={activePath} onOpenFile={onOpenFile} />
          ) : (
            <FileRow
              key={child.path}
              name={child.name}
              path={child.path}
              depth={depth + 1}
              active={child.path === activePath}
              onOpen={onOpenFile}
            />
          )
        )}
    </>
  )
}

function OutlineNode({ item, depth, onClick }: { item: OutlineItem; depth: number; onClick(dest: unknown): void }) {
  const [open, setOpen] = useState(depth < 1)
  const hasChildren = item.items?.length > 0
  return (
    <>
      <div className="tree-row outline" style={{ paddingLeft: 6 + depth * 14 }}>
        <button
          className="outline-toggle"
          style={{ visibility: hasChildren ? 'visible' : 'hidden' }}
          onClick={() => setOpen(!open)}
          aria-label={open ? '收起' : '展开'}
        >
          <IconChevron open={open} />
        </button>
        <button className="outline-title" title={item.title} onClick={() => onClick(item.dest)}>
          {item.title}
        </button>
      </div>
      {open && hasChildren && item.items.map((child, i) => <OutlineNode key={i} item={child} depth={depth + 1} onClick={onClick} />)}
    </>
  )
}

export function Sidebar(props: Props) {
  const [tab, setTab] = useState<'files' | 'outline'>('files')
  const [filter, setFilter] = useState('')

  const matches = useMemo(() => {
    const query = filter.trim().toLowerCase()
    if (!query || !props.tree) return null
    return flatten(props.tree).filter((f) => f.name.toLowerCase().includes(query))
  }, [filter, props.tree])

  const hasFiles = (props.tree?.children?.length ?? 0) > 0

  return (
    <aside className="side-pane">
      <div className="sidebar-actions">
        <button className="btn" onClick={props.onPickFolder} title="选择一个存放论文的文件夹">
          <IconFolder />
          打开文件夹
        </button>
        <button className="btn primary" onClick={props.onImport} title="选择 PDF 文件导入（也可以直接把文件拖进窗口）">
          <IconUpload />
          导入 PDF
        </button>
      </div>

      <div className="tabs">
        <button className={tab === 'files' ? 'tab active' : 'tab'} onClick={() => setTab('files')}>
          文件
        </button>
        <button className={tab === 'outline' ? 'tab active' : 'tab'} onClick={() => setTab('outline')}>
          大纲
        </button>
      </div>

      {tab === 'files' ? (
        <div className="sidebar-body">
          {props.tree && (
            <div className="folder-head">
              <span className="folder-name" title={props.tree.path}>
                {props.tree.name}
              </span>
              <button className="icon-btn" onClick={props.onRefresh} title="刷新文件列表">
                <IconRefresh />
              </button>
            </div>
          )}
          {hasFiles && (
            <input
              className="filter"
              placeholder="筛选文件名…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          )}

          <div className="tree">
            {matches ? (
              matches.length ? (
                matches.map((f) => (
                  <FileRow
                    key={f.path}
                    name={f.name}
                    path={f.path}
                    depth={0}
                    active={f.path === props.activePath}
                    onOpen={props.onOpenFile}
                  />
                ))
              ) : (
                <p className="hint">没有匹配的文件</p>
              )
            ) : props.tree ? (
              hasFiles ? (
                props.tree.children!.map((child) =>
                  child.type === 'dir' ? (
                    <DirNode
                      key={child.path}
                      node={child}
                      depth={0}
                      activePath={props.activePath}
                      onOpenFile={props.onOpenFile}
                    />
                  ) : (
                    <FileRow
                      key={child.path}
                      name={child.name}
                      path={child.path}
                      depth={0}
                      active={child.path === props.activePath}
                      onOpen={props.onOpenFile}
                    />
                  )
                )
              ) : (
                <p className="hint">这个文件夹里还没有 PDF。点击"导入 PDF"，或把文件拖进窗口。</p>
              )
            ) : (
              <p className="hint">打开一个文件夹来管理论文，或直接导入 PDF 开始阅读。</p>
            )}

            {!matches && props.recentFiles.length > 0 && (
              <>
                <div className="section-label">最近打开</div>
                {props.recentFiles.slice(0, 8).map((file) => (
                  <FileRow
                    key={file}
                    name={baseName(file)}
                    path={file}
                    depth={0}
                    active={file === props.activePath}
                    onOpen={props.onOpenFile}
                  />
                ))}
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="sidebar-body">
          <div className="tree">
            {props.outline.length ? (
              props.outline.map((item, i) => (
                <OutlineNode key={i} item={item} depth={0} onClick={props.onOutlineClick} />
              ))
            ) : (
              <p className="hint">{props.activePath ? '这篇论文没有内置大纲。' : '打开论文后，这里显示它的章节大纲。'}</p>
            )}
          </div>
        </div>
      )}
    </aside>
  )
}
