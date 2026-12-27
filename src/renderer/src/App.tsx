import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  needsPaperText,
  providerPreset,
  providerReady,
  type ChatMessage,
  type DocState,
  type OpenedPdf,
  type Settings,
  type SettingsPatch,
  type TreeNode
} from '../../shared/types'
import { ChatPanel, type ChatAction } from './components/ChatPanel'
import {
  IconClose,
  IconLeft,
  IconMinus,
  IconPanelRight,
  IconPen,
  IconPlus,
  IconRight,
  IconSearch,
  IconSettings,
  IconSidebar,
  IconTranslate,
  IconWidth
} from './components/Icons'
import { activeTool, DEFAULT_INK_PREFS, InkBar, type InkPrefs } from './components/InkBar'
import { PdfViewerPane, type FindStatus, type PdfViewerHandle, type SelectionInfo } from './components/PdfViewer'
import { SettingsDialog } from './components/SettingsDialog'
import { Sidebar } from './components/Sidebar'
import { Splitter } from './components/Splitter'
import { TranslationPane } from './components/TranslationPane'
import type { OutlineItem } from './lib/pdf'

const api = window.api

/** Side column widths in pixels; the translation pane as a share of the reading area. */
interface Layout {
  sidebar: number
  right: number
  translation: number
}

const DEFAULT_LAYOUT: Layout = { sidebar: 240, right: 360, translation: 0.45 }

function loadLayout(): Layout {
  try {
    return { ...DEFAULT_LAYOUT, ...JSON.parse(localStorage.getItem('layout.v2') ?? '{}') }
  } catch {
    return DEFAULT_LAYOUT
  }
}

function loadInkPrefs(): InkPrefs {
  try {
    return { ...DEFAULT_INK_PREFS, ...JSON.parse(localStorage.getItem('ink') ?? '{}') }
  } catch {
    return DEFAULT_INK_PREFS
  }
}

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [tree, setTree] = useState<TreeNode | null>(null)

  // The open paper and what is remembered about it.
  const [pdf, setPdf] = useState<OpenedPdf | null>(null)
  const [saved, setSaved] = useState<DocState | null>(null)
  const [translations, setTranslations] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState('')
  const [outline, setOutline] = useState<OutlineItem[]>([])
  const [page, setPage] = useState(1)
  const [pageInput, setPageInput] = useState('1')
  const [pageCount, setPageCount] = useState(0)
  const [scale, setScale] = useState(1)

  // Interface state.
  const [layout, setLayout] = useState(loadLayout)
  const [showSidebar, setShowSidebar] = useState(true)
  const [showRight, setShowRight] = useState(true)
  const [rightTab, setRightTab] = useState<'chat' | 'notes'>('chat')
  const [showSettings, setShowSettings] = useState(false)
  const [selection, setSelection] = useState<SelectionInfo | null>(null)
  const [chatAction, setChatAction] = useState<ChatAction | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findStatus, setFindStatus] = useState<FindStatus>({ current: 0, total: 0, notFound: false })
  const [toast, setToast] = useState<string | null>(null)
  const [dropping, setDropping] = useState(false)

  // Handwriting on the PDF.
  const [inkOn, setInkOn] = useState(false)
  const [inkPrefs, setInkPrefs] = useState(loadInkPrefs)
  const [inkHistory, setInkHistory] = useState({ canUndo: false, canRedo: false })
  const inkTool = useMemo(() => activeTool(inkPrefs), [inkPrefs])
  const onInkHistory = useCallback((canUndo: boolean, canRedo: boolean) => setInkHistory({ canUndo, canRedo }), [])
  useEffect(() => {
    localStorage.setItem('ink', JSON.stringify(inkPrefs))
  }, [inkPrefs])

  const viewer = useRef<PdfViewerHandle>(null)
  const findInput = useRef<HTMLInputElement>(null)
  const reading = useRef<HTMLDivElement>(null)
  const pdfRef = useRef<OpenedPdf | null>(null)
  pdfRef.current = pdf
  const settingsRef = useRef<Settings | null>(null)
  settingsRef.current = settings
  const translationsRef = useRef(translations)
  translationsRef.current = translations
  const notesRef = useRef(notes)
  notesRef.current = notes

  const notify = useCallback((message: string) => setToast(message), [])
  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    localStorage.setItem('layout.v2', JSON.stringify(layout))
  }, [layout])

  // ---- settings and the folder tree -------------------------------------

  const loadTree = useCallback(
    async (folder: string | null) => {
      if (!folder) return setTree(null)
      try {
        setTree(await api.readTree(folder))
      } catch {
        setTree(null)
        notify('无法读取文件夹，可能已被移动或删除。')
      }
    },
    [notify]
  )

  useEffect(() => {
    void api.getSettings().then((s) => {
      setSettings(s)
      void loadTree(s.lastFolder)
    })
  }, [loadTree])

  const updateSettings = useCallback(async (patch: SettingsPatch) => {
    setSettings(await api.saveSettings(patch))
  }, [])

  const pickFolder = async (): Promise<void> => {
    const folder = await api.pickFolder()
    if (!folder) return
    await updateSettings({ lastFolder: folder })
    await loadTree(folder)
  }

  // ---- notes: saved shortly after typing, and before switching papers ----

  const pendingNotes = useRef<{ docId: string; timer: number } | null>(null)
  const flushNotes = useCallback(() => {
    const pending = pendingNotes.current
    if (!pending) return
    window.clearTimeout(pending.timer)
    pendingNotes.current = null
    void api.saveDocState(pending.docId, { notes: notesRef.current })
  }, [])

  const changeNotes = useCallback(
    (next: string) => {
      const current = pdfRef.current
      if (!current) return
      notesRef.current = next
      setNotes(next)
      if (pendingNotes.current) window.clearTimeout(pendingNotes.current.timer)
      pendingNotes.current = { docId: current.docId, timer: window.setTimeout(flushNotes, 600) }
    },
    [flushNotes]
  )

  const appendNote = useCallback(
    (text: string) => {
      const existing = notesRef.current.trimEnd()
      changeNotes((existing ? existing + '\n\n' : '') + text.trim() + '\n')
      notify('已加入笔记')
    },
    [changeNotes, notify]
  )

  useEffect(() => {
    window.addEventListener('beforeunload', flushNotes)
    return () => window.removeEventListener('beforeunload', flushNotes)
  }, [flushNotes])

  // ---- opening papers ----------------------------------------------------

  const openFile = useCallback(
    async (file: string) => {
      if (file === pdfRef.current?.path) return
      try {
        flushNotes()
        const opened = await api.openPdf(file)
        const state = await api.getDocState(opened.docId)
        notesRef.current = state.notes
        setSaved(state)
        setTranslations(state.translations)
        setNotes(state.notes)
        setOutline([])
        setPage(state.lastPage)
        setPageInput(String(state.lastPage))
        setPageCount(0)
        setSelection(null)
        setFindOpen(false)
        setPdf(opened)
        document.title = `${opened.name.replace(/\.pdf$/i, '')} — Paper Mentor`
        setSettings(await api.getSettings()) // picks up the "recent files" change
      } catch (error) {
        notify(`打不开这个文件：${error instanceof Error ? error.message : String(error)}`)
      }
    },
    [flushNotes, notify]
  )

  /** "Upload": copy PDFs into the open folder (if any) and open the first. */
  const importFiles = useCallback(
    async (paths: string[]) => {
      const pdfs = paths.filter((p) => /\.pdf$/i.test(p))
      if (!pdfs.length) return notify('只支持 PDF 文件。')
      const folder = settingsRef.current?.lastFolder ?? null
      let targets = pdfs
      try {
        if (folder) {
          targets = await api.importPdfs(pdfs, folder)
          await loadTree(folder)
          notify(`已导入 ${targets.length} 个文件到当前文件夹`)
        }
        if (targets[0]) await openFile(targets[0])
      } catch (error) {
        notify(`导入失败：${error instanceof Error ? error.message : String(error)}`)
      }
    },
    [loadTree, notify, openFile]
  )

  const pickAndImport = useCallback(async () => {
    const files = await api.pickPdfs()
    if (files.length) await importFiles(files)
  }, [importFiles])

  useEffect(() => {
    const hasFiles = (e: DragEvent): boolean => !!e.dataTransfer?.types.includes('Files')
    const over = (e: DragEvent): void => {
      if (!hasFiles(e)) return
      e.preventDefault()
      setDropping(true)
    }
    const leave = (e: DragEvent): void => {
      if (!e.relatedTarget) setDropping(false)
    }
    const drop = (e: DragEvent): void => {
      if (!hasFiles(e)) return
      e.preventDefault()
      setDropping(false)
      void importFiles(Array.from(e.dataTransfer!.files).map((f) => api.pathForFile(f)))
    }
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [importFiles])

  // ---- reading position --------------------------------------------------

  const onPageChange = useCallback((next: number) => {
    setPage(next)
    setPageInput(String(next))
  }, [])

  const docId = pdf?.docId
  useEffect(() => {
    if (!docId || pageCount === 0) return
    const timer = window.setTimeout(() => void api.saveDocState(docId, { lastPage: page }), 800)
    return () => window.clearTimeout(timer)
  }, [docId, page, pageCount])

  const goToPage = (value: string): void => {
    const target = Number.parseInt(value, 10)
    if (Number.isFinite(target)) viewer.current?.goToPage(clamp(target, 1, pageCount || 1))
    else setPageInput(String(page))
  }

  // ---- translations and chat --------------------------------------------

  const onTranslated = useCallback((target: number, text: string) => {
    const current = pdfRef.current
    if (!current) return
    const next = { ...translationsRef.current, [target]: text }
    translationsRef.current = next
    setTranslations(next)
    void api.saveDocState(current.docId, { translations: next })
  }, [])

  const onChatChange = useCallback((chat: ChatMessage[]) => {
    const current = pdfRef.current
    if (current) void api.saveDocState(current.docId, { chat })
  }, [])

  const getParagraphs = useCallback((target: number) => viewer.current?.getParagraphs(target) ?? Promise.resolve([]), [])
  const getFullText = useCallback(() => viewer.current?.getFullText() ?? Promise.resolve(''), [])

  const askAboutSelection = (kind: ChatAction['kind']): void => {
    if (!selection) return
    setShowRight(true)
    setRightTab('chat')
    setChatAction({ kind, text: selection.text, page: selection.page, nonce: Date.now() })
    setSelection(null)
  }

  // ---- find in paper -----------------------------------------------------

  useEffect(() => {
    if (!findOpen) return
    const timer = window.setTimeout(() => {
      if (findQuery.trim()) viewer.current?.find(findQuery)
      else viewer.current?.clearFind()
    }, 220)
    return () => window.clearTimeout(timer)
  }, [findOpen, findQuery])

  const closeFind = useCallback(() => {
    setFindOpen(false)
    setFindQuery('')
    viewer.current?.clearFind()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey && e.key.toLowerCase() === 'f' && pdfRef.current) {
        e.preventDefault()
        setFindOpen(true)
        window.setTimeout(() => findInput.current?.select(), 0)
      } else if (e.ctrlKey && e.key.toLowerCase() === 'o') {
        e.preventDefault()
        void pickAndImport()
      } else if (e.key === 'Escape') {
        setSelection(null)
        closeFind()
        setInkOn(false)
      } else if (inkOn && e.ctrlKey && !isTyping(e.target)) {
        const key = e.key.toLowerCase()
        if (key === 'z' && !e.shiftKey) {
          e.preventDefault()
          viewer.current?.undoInk()
        } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
          e.preventDefault()
          viewer.current?.redoInk()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [closeFind, inkOn, pickAndImport])

  // ---- render ------------------------------------------------------------

  if (!settings) return null

  const chatReady = providerReady(settings)
  const translateReady = settings.translateEngine === 'deepl' ? settings.deeplKeySet : chatReady
  const modelLabel = `${providerPreset(settings.provider).label.split('（')[0]} · ${settings.providers[settings.provider].model}`
  const showTranslation = settings.showTranslation
  const title = pdf?.name.replace(/\.pdf$/i, '') ?? ''
  const resize = (key: keyof Layout, delta: number, min: number, max: number): void =>
    setLayout((l) => ({ ...l, [key]: clamp(l[key] + delta, min, max) }))

  return (
    <div className="app">
      {showSidebar && (
        <>
          <div style={{ width: layout.sidebar }} className="col">
            <Sidebar
              tree={tree}
              recentFiles={settings.recentFiles}
              activePath={pdf?.path ?? null}
              outline={outline}
              onPickFolder={() => void pickFolder()}
              onImport={() => void pickAndImport()}
              onRefresh={() => void loadTree(settings.lastFolder)}
              onOpenFile={(file) => void openFile(file)}
              onOutlineClick={(dest) => viewer.current?.goToDest(dest)}
            />
          </div>
          <Splitter onDrag={(d) => resize('sidebar', d, 180, 480)} />
        </>
      )}

      <main className="center">
        <div className="toolbar">
          <button
            className={`icon-btn${showSidebar ? ' on' : ''}`}
            onClick={() => setShowSidebar(!showSidebar)}
            title="显示或隐藏文件栏"
          >
            <IconSidebar />
          </button>
          <span className="doc-title" title={pdf?.path}>
            {title || 'Paper Mentor'}
          </span>
          <span className="spacer" />

          {pdf && pageCount > 0 && (
            <>
              <div className="group">
                <button className="icon-btn" onClick={() => viewer.current?.goToPage(page - 1)} disabled={page <= 1} title="上一页">
                  <IconLeft />
                </button>
                <input
                  className="page-input"
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                  onBlur={(e) => goToPage(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && goToPage(e.currentTarget.value)}
                  aria-label="页码"
                />
                <span className="muted">/ {pageCount}</span>
                <button
                  className="icon-btn"
                  onClick={() => viewer.current?.goToPage(page + 1)}
                  disabled={page >= pageCount}
                  title="下一页"
                >
                  <IconRight />
                </button>
              </div>
              <div className="group">
                <button className="icon-btn" onClick={() => viewer.current?.zoomOut()} title="缩小（Ctrl + 滚轮）">
                  <IconMinus />
                </button>
                <span className="zoom">{Math.round(scale * 100)}%</span>
                <button className="icon-btn" onClick={() => viewer.current?.zoomIn()} title="放大（Ctrl + 滚轮）">
                  <IconPlus />
                </button>
                <button className="icon-btn" onClick={() => viewer.current?.fitWidth()} title="适合宽度">
                  <IconWidth />
                </button>
              </div>
              {findOpen ? (
                <div className="find">
                  <input
                    ref={findInput}
                    value={findQuery}
                    placeholder="在论文中查找"
                    autoFocus
                    onChange={(e) => setFindQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && findQuery.trim()) {
                        viewer.current?.find(findQuery, e.shiftKey ? 'previous' : 'next')
                      }
                    }}
                  />
                  <span className={`find-count${findStatus.notFound ? ' none' : ''}`}>
                    {!findQuery.trim()
                      ? ''
                      : findStatus.notFound
                        ? '无结果'
                        : findStatus.total
                          ? `${findStatus.current}/${findStatus.total}`
                          : '…'}
                  </span>
                  <button className="icon-btn" onClick={closeFind} title="关闭查找">
                    <IconClose />
                  </button>
                </div>
              ) : (
                <button className="icon-btn" onClick={() => setFindOpen(true)} title="查找（Ctrl+F）">
                  <IconSearch />
                </button>
              )}
              <button
                className={`icon-btn${inkOn ? ' on' : ''}`}
                onClick={() => {
                  setInkOn(!inkOn)
                  setSelection(null)
                }}
                title="手写：用笔或鼠标在论文上写字"
              >
                <IconPen />
              </button>
            </>
          )}

          <div className="group">
            <button
              className={`icon-btn${showTranslation ? ' on' : ''}`}
              onClick={() => void updateSettings({ showTranslation: !showTranslation })}
              title="显示或隐藏中文译文"
            >
              <IconTranslate />
            </button>
            <button
              className={`icon-btn${showRight ? ' on' : ''}`}
              onClick={() => setShowRight(!showRight)}
              title="显示或隐藏 AI 栏"
            >
              <IconPanelRight />
            </button>
            <button className="icon-btn" onClick={() => setShowSettings(true)} title="设置">
              <IconSettings />
            </button>
          </div>
        </div>

        <div className="reading" ref={reading}>
          <div className="reading-pdf">
            <PdfViewerPane
              ref={viewer}
              file={pdf}
              initialPage={saved?.lastPage ?? 1}
              cleanCopy={settings.cleanCopy}
              inkEnabled={inkOn && !!pdf}
              inkTool={inkTool}
              onInkHistory={onInkHistory}
              onLoaded={(count, items) => {
                setPageCount(count)
                setOutline(items)
              }}
              onError={(message) => notify(`PDF 加载失败：${message}`)}
              onPageChange={onPageChange}
              onScaleChange={setScale}
              onSelection={setSelection}
              onFindStatus={setFindStatus}
            />
            {inkOn && pdf && pageCount > 0 && (
              <InkBar
                prefs={inkPrefs}
                canUndo={inkHistory.canUndo}
                canRedo={inkHistory.canRedo}
                onChange={setInkPrefs}
                onUndo={() => viewer.current?.undoInk()}
                onRedo={() => viewer.current?.redoInk()}
                onClearPage={() => viewer.current?.clearInkOnPage(page)}
                onDone={() => setInkOn(false)}
              />
            )}
            {!pdf && (
              <div className="welcome">
                <h1>Paper Mentor</h1>
                <p>把 PDF 拖到这里，或者</p>
                <div className="welcome-actions">
                  <button className="btn primary" onClick={() => void pickAndImport()}>
                    导入 PDF
                  </button>
                  <button className="btn" onClick={() => void pickFolder()}>
                    打开文件夹
                  </button>
                </div>
              </div>
            )}
          </div>
          {showTranslation && (
            <>
              <Splitter
                onDrag={(d) => resize('translation', -d / (reading.current?.clientWidth || 1000), 0.2, 0.75)}
              />
              <div style={{ width: `${layout.translation * 100}%` }} className="col">
                <TranslationPane
                  key={pdf?.docId ?? 'none'}
                  page={page}
                  pageCount={pdf ? pageCount : 0}
                  translations={translations}
                  ready={translateReady}
                  autoTranslate={settings.autoTranslate}
                  getParagraphs={getParagraphs}
                  onTranslated={onTranslated}
                  onAutoTranslateChange={(on) => void updateSettings({ autoTranslate: on })}
                  onOpenSettings={() => setShowSettings(true)}
                />
              </div>
            </>
          )}
        </div>
      </main>

      {showRight && <Splitter onDrag={(d) => resize('right', -d, 280, 720)} />}
      <div style={{ width: layout.right, display: showRight ? undefined : 'none' }} className="col right">
        <div className="tabs">
          <button className={rightTab === 'chat' ? 'tab active' : 'tab'} onClick={() => setRightTab('chat')}>
            AI 提问
          </button>
          <button className={rightTab === 'notes' ? 'tab active' : 'tab'} onClick={() => setRightTab('notes')}>
            笔记
          </button>
        </div>
        {pdf && saved ? (
          <>
            <div className="right-body" style={{ display: rightTab === 'chat' ? undefined : 'none' }}>
              <ChatPanel
                key={pdf.docId}
                pdfPath={pdf.path}
                title={title}
                initialChat={saved.chat}
                ready={chatReady}
                sendPaperText={needsPaperText(settings)}
                modelLabel={modelLabel}
                voice={settings.voice}
                currentPage={page}
                action={chatAction}
                getFullText={getFullText}
                onChatChange={onChatChange}
                onSaveNote={appendNote}
                onOpenSettings={() => setShowSettings(true)}
              />
            </div>
            <div className="right-body" style={{ display: rightTab === 'notes' ? undefined : 'none' }}>
              <textarea
                className="notes"
                value={notes}
                placeholder={'这篇论文的阅读笔记，会自动保存。\n\n在 PDF 中选中文字后点"摘录"，或在 AI 回答下点"存入笔记"，内容会追加到这里。'}
                onChange={(e) => changeNotes(e.target.value)}
              />
            </div>
          </>
        ) : (
          <div className="right-body">
            <p className="hint center">打开一篇论文后，可以在这里向 AI 提问、记笔记。</p>
          </div>
        )}
      </div>

      {selection && (
        <div
          className="selection-bar"
          style={{
            left: clamp(selection.x - 120, 8, window.innerWidth - 300),
            top: clamp(selection.y + 8, 8, window.innerHeight - 48)
          }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            onClick={() => {
              void navigator.clipboard.writeText(selection.text)
              notify('已复制')
              setSelection(null)
            }}
          >
            复制
          </button>
          <button onClick={() => askAboutSelection('ask')}>提问</button>
          <button onClick={() => askAboutSelection('explain')}>解释</button>
          <button onClick={() => askAboutSelection('translate')}>翻译</button>
          <button
            onClick={() => {
              appendNote(`> ${selection.text.replace(/\n+/g, '\n> ')}\n> —— 第 ${selection.page} 页`)
              setSelection(null)
            }}
          >
            摘录
          </button>
        </div>
      )}

      {dropping && <div className="drop-overlay">松开鼠标，导入 PDF</div>}
      {toast && <div className="toast">{toast}</div>}
      {showSettings && (
        <SettingsDialog settings={settings} onSave={updateSettings} onClose={() => setShowSettings(false)} />
      )}
    </div>
  )
}
