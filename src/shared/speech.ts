// Turns a Markdown answer into text that sounds right when read aloud, and
// cuts a streaming answer into sentences so reading can start before the
// answer is complete.

export const TABLE_NOTE = '这里有一个表格，请看屏幕。'
export const CODE_NOTE = '这里有一段代码，请看屏幕。'
const FORMULA_NOTE = '公式请看屏幕。'

const isTableLine = (line: string): boolean => /^\s*\|/.test(line)
const endsSentence = (text: string): boolean => /[。！？!?.，,；;：:、…]$/.test(text)

/** A short formula such as $d_k$ or $n = 6$ can be read out; anything longer cannot. */
function inlineMath(body: string): string {
  const simple = /^[A-Za-z0-9\s_{}^=+\-*/.,()<>]{1,24}$/.test(body)
  return simple ? body.replace(/[_{}^]/g, '') : '公式'
}

function inline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/[^\s)）]+/g, '链接')
    .replace(/<[^>\n]+>/g, '')
    .replace(/(\*\*|__|~~)/g, '')
    .replace(/\*/g, '')
    .replace(/`/g, '')
}

/** Markdown to plain text for a speech synthesiser. */
export function speakable(markdown: string): string {
  const text = markdown
    .replace(/```[\s\S]*?(```|$)/g, `\n${CODE_NOTE}\n`)
    .replace(/\$\$[\s\S]*?(\$\$|$)/g, `\n${FORMULA_NOTE}\n`)
    .replace(/\\\[[\s\S]*?(\\\]|$)/g, `\n${FORMULA_NOTE}\n`)
    .replace(/\\\((.+?)\\\)/g, (_m, body: string) => inlineMath(body))
    .replace(/\$([^$\n]+)\$/g, (_m, body: string) => inlineMath(body))

  const spoken: string[] = []
  let inTable = false
  for (const raw of text.split('\n')) {
    if (isTableLine(raw)) {
      if (!inTable) spoken.push(TABLE_NOTE)
      inTable = true
      continue
    }
    inTable = false
    let line = raw.trim()
    if (!line || /^([-*_]\s*){3,}$/.test(line)) continue // blank, or a horizontal rule
    line = line
      .replace(/^>+\s*/, '')
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^(\d+)[.)]\s+/, '$1、')
    line = inline(line).replace(/\s+/g, ' ').trim()
    if (!line) continue
    // Headings and list items have no full stop; give the voice a place to pause.
    spoken.push(endsSentence(line) ? line : line + '。')
  }
  return spoken.join(' ')
}

/**
 * The last position after `from` where `full` can be cut so that everything
 * before the cut is whole sentences, with no code block, formula or table row
 * left half open. Returns `from` when there is no such position yet.
 */
function lastSafeCut(full: string, from: number): number {
  let cut = from
  let fence = false
  let display = false
  let math = false
  let table = isTableLine(full.slice(full.lastIndexOf('\n', from - 1) + 1, from + 200))

  for (let i = from; i < full.length; i++) {
    const c = full[i]
    if (c === '\n') {
      math = false
      if (!fence && !display) cut = i + 1
      table = isTableLine(full.slice(i + 1, i + 200))
      continue
    }
    if (full.startsWith('```', i)) {
      fence = !fence
      i += 2
      continue
    }
    if (fence) continue
    if (c === '$') {
      if (full[i + 1] === '$') {
        display = !display
        i++
      } else if (!display) {
        math = !math
      }
      continue
    }
    if (display || math || table) continue
    if ('。！？；!?…'.includes(c)) {
      cut = i + 1
    } else if (c === '.' && /\s/.test(full[i + 1] ?? '') && !/\d/.test(full[i - 1] ?? '')) {
      // "3.1" and "1. first item" are not sentence ends.
      cut = i + 1
    }
  }
  return cut
}

/** Feeds a growing answer to a speech synthesiser, a few sentences at a time. */
export class SpeechChunker {
  private consumed = 0
  private inTable = false

  /** `full` is the whole answer so far. Returns the newly completed sentences, ready to be spoken. */
  push(full: string): string[] {
    return this.take(full, lastSafeCut(full, this.consumed))
  }

  /** Call once the answer is complete, to get what is left. */
  flush(full: string): string[] {
    return this.take(full, full.length)
  }

  private take(full: string, cut: number): string[] {
    if (cut <= this.consumed) return []
    const piece = full.slice(this.consumed, cut)
    this.consumed = cut
    const lines = piece.split('\n')
    const lastLine = piece.endsWith('\n') ? lines.at(-2) : lines.at(-1)
    // A table arrives row by row; the rows after the first were announced already.
    if (this.inTable) while (lines.length && isTableLine(lines[0])) lines.shift()
    this.inTable = isTableLine(lastLine ?? '')
    const text = speakable(lines.join('\n'))
    return text ? [text] : []
  }
}
