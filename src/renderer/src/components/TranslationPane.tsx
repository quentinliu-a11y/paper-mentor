import { useCallback, useEffect, useRef, useState } from 'react'
import { runAi } from '../lib/ai'
import { Markdown } from './Markdown'

interface Props {
  page: number
  pageCount: number
  /** Page number -> translated markdown, for the open paper. */
  translations: Record<string, string>
  /** False until the chosen translation engine has an API key. */
  ready: boolean
  autoTranslate: boolean
  getParagraphs(page: number): Promise<string[]>
  onTranslated(page: number, text: string): void
  onAutoTranslateChange(on: boolean): void
  onOpenSettings(): void
}

/**
 * Chinese translation of the page currently shown in the PDF viewer.
 * The parent gives this component a `key` per paper, so all state here
 * belongs to one paper and running work is cancelled when the paper changes.
 */
export function TranslationPane(props: Props) {
  const { page, pageCount, translations, ready, autoTranslate } = props
  const [live, setLive] = useState<{ page: number; text: string } | null>(null)
  const [errors, setErrors] = useState<Record<number, string>>({})
  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null)
  const cancelRef = useRef<(() => void) | null>(null)
  const batchStop = useRef(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  latest.current = props

  useEffect(
    () => () => {
      batchStop.current = true
      cancelRef.current?.()
    },
    []
  )

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 })
  }, [page])

  /** Translates one page. Resolves false if it failed or was stopped. */
  const translatePage = useCallback(async (target: number): Promise<boolean> => {
    const paragraphs = await latest.current.getParagraphs(target)
    if (!paragraphs.length) {
      setErrors((e) => ({ ...e, [target]: '这一页没有可提取的文字（可能是图片或扫描页）。' }))
      return true
    }
    setErrors(({ [target]: _cleared, ...rest }) => rest)
    setLive({ page: target, text: '' })

    let finished = false
    let frame = 0
    const run = runAi({ kind: 'translate', paragraphs }, (text) => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!finished) setLive({ page: target, text })
      })
    })
    cancelRef.current = run.cancel
    try {
      const { text, aborted } = await run.done
      if (aborted) return false
      if (!text.trim()) {
        setErrors((e) => ({ ...e, [target]: '翻译服务没有返回内容，请重试。' }))
        return false
      }
      latest.current.onTranslated(target, text)
      return true
    } catch (error) {
      setErrors((e) => ({ ...e, [target]: error instanceof Error ? error.message : String(error) }))
      return false
    } finally {
      finished = true
      cancelRef.current = null
      setLive(null)
    }
  }, [])

  const busy = live !== null

  const translateAll = async (): Promise<void> => {
    batchStop.current = false
    const todo: number[] = []
    for (let p = 1; p <= pageCount; p++) if (!latest.current.translations[p]) todo.push(p)
    setBatch({ done: 0, total: todo.length })
    for (let i = 0; i < todo.length; i++) {
      if (batchStop.current || !(await translatePage(todo[i]))) break
      setBatch({ done: i + 1, total: todo.length })
    }
    setBatch(null)
  }

  const stop = (): void => {
    batchStop.current = true
    cancelRef.current?.()
  }

  // Auto-translate: once the reader settles on a page that has no translation.
  const hasTranslation = !!translations[page]
  const hasError = !!errors[page]
  useEffect(() => {
    if (!autoTranslate || !ready || busy || hasTranslation || hasError || pageCount === 0) return
    const timer = window.setTimeout(() => void translatePage(page), 700)
    return () => window.clearTimeout(timer)
  }, [autoTranslate, ready, busy, hasTranslation, hasError, page, pageCount, translatePage])

  const translatedCount = Object.keys(translations).length
  const liveHere = live?.page === page ? live : null

  return (
    <section className="translation">
      <header className="pane-head">
        <span className="pane-title">
          译文
          {pageCount > 0 && <span className="muted"> · 第 {page} 页</span>}
        </span>
        <span className="spacer" />
        {pageCount > 0 && (
          <>
            <label className="check" title="翻到没有译文的页面时自动翻译">
              <input
                type="checkbox"
                checked={autoTranslate}
                onChange={(e) => props.onAutoTranslateChange(e.target.checked)}
              />
              自动翻译
            </label>
            {busy ? (
              <button className="btn small" onClick={stop}>
                停止
              </button>
            ) : (
              <button
                className="btn small"
                disabled={!ready || translatedCount >= pageCount}
                onClick={() => void translateAll()}
                title="依次翻译所有还没有译文的页面"
              >
                翻译全文
              </button>
            )}
          </>
        )}
      </header>

      {batch && (
        <div className="progress-note">
          正在翻译全文：{batch.done} / {batch.total} 页
        </div>
      )}

      <div className="translation-body" ref={bodyRef}>
        {pageCount === 0 ? (
          <p className="hint center">打开论文后，这里显示当前页的中文译文。</p>
        ) : liveHere ? (
          liveHere.text ? (
            <Markdown text={liveHere.text} />
          ) : (
            <p className="hint center">正在翻译第 {page} 页…</p>
          )
        ) : translations[page] ? (
          <>
            <Markdown text={translations[page]} />
            <div className="translation-foot">
              <button className="link" disabled={busy || !ready} onClick={() => void translatePage(page)}>
                重新翻译这一页
              </button>
            </div>
          </>
        ) : errors[page] ? (
          <div className="empty">
            <p className="error-text">{errors[page]}</p>
            <button className="btn" disabled={busy || !ready} onClick={() => void translatePage(page)}>
              重试
            </button>
          </div>
        ) : !ready ? (
          <div className="empty">
            <p>翻译需要先填写 API Key。</p>
            <button className="btn primary" onClick={props.onOpenSettings}>
              打开设置
            </button>
          </div>
        ) : (
          <div className="empty">
            <p>{live ? `正在翻译第 ${live.page} 页，完成后可以翻译这一页。` : '这一页还没有译文。'}</p>
            <button className="btn primary" disabled={busy} onClick={() => void translatePage(page)}>
              翻译这一页
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
