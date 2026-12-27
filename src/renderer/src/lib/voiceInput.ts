import { encodeWav, resample, UtteranceDetector, type DetectorEvent } from '../../../shared/audio'

export interface VoiceInputEvents {
  /** The user started talking. */
  onSpeechStart(): void
  /** It was only a noise; nothing will follow. */
  onSpeechCancel(): void
  /** A finished sentence, as a 16 kHz WAV file ready for speech recognition. */
  onUtterance(wav: Uint8Array): void
  /** Microphone loudness, 0..1, many times a second. */
  onLevel(level: number): void
}

const STT_RATE = 16000

function describeMicError(error: unknown): string {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return '没有麦克风权限。请在 Windows 设置 → 隐私和安全性 → 麦克风 中，允许桌面应用访问麦克风。'
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return '没有找到麦克风，请检查是否已连接。'
  if (name === 'NotReadableError') return '麦克风被其他程序占用，或无法读取。'
  return `无法打开麦克风：${error instanceof Error ? error.message : String(error)}`
}

/** Listens to the microphone and reports each sentence the user says. */
export class VoiceInput {
  private context: AudioContext | null = null
  private stream: MediaStream | null = null
  private detector: UtteranceDetector | null = null
  private paused = false
  private stopped = false
  private readonly events: VoiceInputEvents

  constructor(events: VoiceInputEvents) {
    this.events = events
  }

  /** Opens the microphone. Rejects with a message for the user if that fails. */
  async start(): Promise<void> {
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
      })
    } catch (error) {
      throw new Error(describeMicError(error))
    }
    const context = new AudioContext()
    this.stream = stream
    this.context = context
    try {
      await context.audioWorklet.addModule(new URL('voice-worklet.js', document.baseURI).href)
      await context.resume()
    } catch (error) {
      this.stop()
      throw new Error(describeMicError(error))
    }
    if (this.stopped) return this.stop()

    this.detector = new UtteranceDetector(context.sampleRate)
    const capture = new AudioWorkletNode(context, 'capture')
    capture.port.onmessage = (message: MessageEvent<Float32Array>) => this.handle(message.data)
    context.createMediaStreamSource(stream).connect(capture)
    // The node writes nothing to its output; connecting it keeps it running.
    capture.connect(context.destination)
  }

  /** While paused the microphone is ignored (for example while the answer is read aloud). */
  setPaused(paused: boolean): void {
    if (paused === this.paused) return
    this.paused = paused
    this.detector?.reset()
    if (paused) this.events.onLevel(0)
  }

  /** Treats what has been said so far as a complete sentence. */
  finishNow(): void {
    for (const event of this.detector?.finish() ?? []) this.dispatch(event)
  }

  stop(): void {
    this.stopped = true
    this.stream?.getTracks().forEach((track) => track.stop())
    void this.context?.close().catch(() => {})
    this.stream = null
    this.context = null
    this.detector = null
  }

  private handle(block: Float32Array): void {
    if (this.paused || !this.detector) return
    const events = this.detector.push(block)
    this.events.onLevel(this.detector.level)
    for (const event of events) this.dispatch(event)
  }

  private dispatch(event: DetectorEvent): void {
    if (event.type === 'start') this.events.onSpeechStart()
    else if (event.type === 'cancel') this.events.onSpeechCancel()
    else if (this.context) {
      this.events.onUtterance(encodeWav(resample(event.samples, this.context.sampleRate, STT_RATE), STT_RATE))
    }
  }
}
