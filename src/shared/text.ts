// Text clean-up shared by "copy from PDF" and "page text for translation".
//
// PDF text comes out one visual line at a time, with words hyphenated across
// line ends. Translators (DeepL, an LLM) treat every line break as a sentence
// boundary, so the lines of a paragraph have to be joined back together first.

const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/

function joinLines(lines: string[]): string {
  let out = ''
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (!out) {
      out = line
      continue
    }
    const prev = out[out.length - 1]
    const next = line[0]
    if (prev === '-' && /[a-z]/.test(next) && /[A-Za-z]-$/.test(out)) {
      // "transfor-" + "mer" -> "transformer"
      out = out.slice(0, -1) + line
    } else if (CJK.test(prev) && CJK.test(next)) {
      out += line
    } else {
      out += ' ' + line
    }
  }
  return out.replace(/[ \t\u00a0]{2,}/g, ' ')
}

/**
 * Joins the lines of each paragraph into one line. Paragraphs are separated
 * by blank lines and stay separated.
 */
export function reflowText(text: string): string {
  return splitParagraphs(text).join('\n\n')
}

/** Same as reflowText, but returns the paragraphs as an array. */
export function splitParagraphs(text: string): string[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n+/)
    .map((p) => joinLines(p.split('\n')))
    .filter((p) => p.length > 0)
}

export interface TextItemLike {
  str: string
  hasEOL?: boolean
  /** pdf.js transform matrix; [4] is x and [5] is the baseline y. */
  transform?: number[]
  height?: number
}

/**
 * Rebuilds the text of a page from pdf.js text items, inserting a blank line
 * wherever the vertical gap between two lines is clearly larger than a normal
 * line step (a new paragraph, heading or column).
 */
export function pageItemsToText(items: TextItemLike[]): string {
  let out = ''
  let lastY: number | null = null
  let lastHeight = 0
  let atLineStart = true

  for (const item of items) {
    const y = item.transform ? item.transform[5] : null
    const height = item.height || lastHeight || 10

    if (atLineStart && out && y !== null && lastY !== null) {
      const gap = Math.abs(lastY - y)
      // A normal line step is ~1.2x the font height. Larger steps, or a jump
      // back up the page (next column), start a new paragraph.
      if (gap > Math.max(height, lastHeight) * 1.9 || y > lastY + height) {
        out += '\n'
      }
    }

    if (item.str) {
      out += item.str
      atLineStart = false
      if (y !== null) {
        lastY = y
        lastHeight = height
      }
    }
    if (item.hasEOL) {
      out += '\n'
      atLineStart = true
    }
  }
  return out
}
