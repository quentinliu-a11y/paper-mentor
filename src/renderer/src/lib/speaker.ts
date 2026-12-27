// Reads text aloud with the voices installed in Windows.

/** The installed voices. They load a moment after start-up, so this may have to wait for them. */
export function listVoices(): Promise<SpeechSynthesisVoice[]> {
  const now = speechSynthesis.getVoices()
  if (now.length) return Promise.resolve(now)
  return new Promise((resolve) => {
    const done = (): void => {
      window.clearTimeout(timer)
      speechSynthesis.removeEventListener('voiceschanged', done)
      resolve(speechSynthesis.getVoices())
    }
    const timer = window.setTimeout(done, 1500)
    speechSynthesis.addEventListener('voiceschanged', done)
  })
}

const isChinese = (voice: SpeechSynthesisVoice): boolean => /^zh/i.test(voice.lang)

/** The voice with this name, or else a Mandarin one (answers are in Chinese). */
export function pickVoice(voices: SpeechSynthesisVoice[], name: string): SpeechSynthesisVoice | null {
  return (
    voices.find((v) => v.name === name) ??
    voices.find((v) => /^zh[-_]CN/i.test(v.lang)) ??
    voices.find(isChinese) ??
    null
  )
}

export const hasChineseVoice = (voices: SpeechSynthesisVoice[]): boolean => voices.some(isChinese)

/** Speaks pieces of text one after another. */
export class Speaker {
  rate = 1
  voiceName = ''
  /** Called when everything queued has been spoken. */
  onIdle: (() => void) | null = null

  private queue: string[] = []
  // Held here until it ends: Chromium may drop an utterance nobody references and never report its end.
  private current: SpeechSynthesisUtterance | null = null

  constructor() {
    void listVoices() // start loading them
  }

  get busy(): boolean {
    return !!this.current || this.queue.length > 0
  }

  speak(text: string): void {
    if (!text.trim()) return
    this.queue.push(text)
    this.next()
  }

  /** Stops at once and forgets what was queued. */
  stop(): void {
    this.queue = []
    this.current = null
    speechSynthesis.cancel()
  }

  private next(): void {
    if (this.current) return
    const text = this.queue.shift()
    if (text === undefined) return
    const utterance = new SpeechSynthesisUtterance(text)
    const voice = pickVoice(speechSynthesis.getVoices(), this.voiceName)
    if (voice) utterance.voice = voice
    utterance.lang = voice?.lang ?? 'zh-CN'
    utterance.rate = this.rate
    const finished = (): void => {
      if (this.current !== utterance) return // stopped in the meantime
      this.current = null
      if (this.queue.length) this.next()
      else this.onIdle?.()
    }
    utterance.onend = finished
    utterance.onerror = finished
    this.current = utterance
    speechSynthesis.speak(utterance)
  }
}
