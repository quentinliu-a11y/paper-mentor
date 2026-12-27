// Microphone audio helpers for the voice conversation. Pure functions and
// state machines only, so they can be tested without a microphone.

export type DetectorEvent =
  /** The user started talking. */
  | { type: 'start' }
  /** What looked like speech was only a click or a cough. */
  | { type: 'cancel' }
  /** The user finished a sentence; `samples` holds all of it. */
  | { type: 'end'; samples: Float32Array }

export interface DetectorOptions {
  /** Seconds of silence that end an utterance. */
  endSilence?: number
  /** Seconds after which an utterance is cut off even without a pause. */
  maxLength?: number
  /** Seconds of actual voice an utterance needs to count. */
  minSpeech?: number
  /** Seconds of audio kept from before the start was noticed, so the first syllable is not lost. */
  preRoll?: number
}

const START_AFTER = 0.12 // seconds of continuous sound before it counts as a start

function rms(block: Float32Array): number {
  let sum = 0
  for (let i = 0; i < block.length; i++) sum += block[i] * block[i]
  return block.length ? Math.sqrt(sum / block.length) : 0
}

function concat(blocks: Float32Array[]): Float32Array {
  const out = new Float32Array(blocks.reduce((n, b) => n + b.length, 0))
  let offset = 0
  for (const block of blocks) {
    out.set(block, offset)
    offset += block.length
  }
  return out
}

/**
 * Splits a microphone stream into utterances by loudness. The background
 * noise level is taken to be the quietest the microphone has been lately:
 * it drops at once when the room goes quiet and creeps up under a steady
 * sound. Speech keeps dipping between words, so it does not raise the level,
 * while a fan that has just started stops counting as speech after a few
 * seconds.
 */
export class UtteranceDetector {
  /** Loudness of the latest block, 0..1, for a level meter. */
  level = 0

  private readonly endSilence: number
  private readonly maxLength: number
  private readonly minSpeech: number
  private readonly preRoll: number

  private noise = 0.004
  private speaking = false
  private loudRun = 0
  private quiet = 0
  private voiced = 0
  private length = 0
  private recorded: Float32Array[] = []
  private recent: Float32Array[] = []
  private recentLength = 0

  private readonly sampleRate: number

  constructor(sampleRate: number, options: DetectorOptions = {}) {
    this.sampleRate = sampleRate
    this.endSilence = options.endSilence ?? 1.5
    this.maxLength = options.maxLength ?? 60
    this.minSpeech = options.minSpeech ?? 0.3
    this.preRoll = options.preRoll ?? 0.4
  }

  push(block: Float32Array): DetectorEvent[] {
    const loudness = rms(block)
    const seconds = block.length / this.sampleRate
    this.level = Math.min(1, Math.sqrt(loudness / 0.25))
    if (loudness < this.noise) this.noise += (loudness - this.noise) * 0.3
    else this.noise = Math.min(loudness, this.noise * 2 ** (seconds / 3))
    this.noise = Math.min(0.05, Math.max(0.001, this.noise))
    const threshold = Math.max(0.012, this.noise * 3.2)

    if (!this.speaking) {
      const loud = loudness > threshold
      this.recent.push(block)
      this.recentLength += seconds
      while (this.recent.length > 1 && this.recentLength - this.recent[0].length / this.sampleRate >= this.preRoll + START_AFTER) {
        this.recentLength -= this.recent.shift()!.length / this.sampleRate
      }
      this.loudRun = loud ? this.loudRun + seconds : 0
      if (this.loudRun < START_AFTER) return []

      this.speaking = true
      this.recorded = this.recent
      this.length = this.recentLength
      this.voiced = this.loudRun
      this.quiet = 0
      this.recent = []
      this.recentLength = 0
      this.loudRun = 0
      return [{ type: 'start' }]
    }

    // Once talking, quieter sounds still count: sentences trail off.
    const loud = loudness > threshold * 0.6
    this.recorded.push(block)
    this.length += seconds
    if (loud) {
      this.voiced += seconds
      this.quiet = 0
    } else {
      this.quiet += seconds
    }
    return this.quiet >= this.endSilence || this.length >= this.maxLength ? this.close() : []
  }

  /** Ends the utterance in progress now, without waiting for a pause. */
  finish(): DetectorEvent[] {
    return this.speaking ? this.close() : []
  }

  /** Forgets any audio heard so far. */
  reset(): void {
    this.speaking = false
    this.recorded = []
    this.recent = []
    this.recentLength = 0
    this.loudRun = 0
    this.level = 0
  }

  private close(): DetectorEvent[] {
    const enough = this.voiced >= this.minSpeech
    const samples = enough ? concat(this.recorded) : null
    this.reset()
    return [samples ? { type: 'end', samples } : { type: 'cancel' }]
  }
}

/** Changes the sample rate. Good enough for speech: averages when going down, interpolates when going up. */
export function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to || samples.length === 0) return samples
  const ratio = from / to
  const out = new Float32Array(Math.floor(samples.length / ratio))
  for (let i = 0; i < out.length; i++) {
    if (ratio > 1) {
      const start = Math.floor(i * ratio)
      const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)))
      let sum = 0
      for (let j = start; j < end; j++) sum += samples[j]
      out[i] = sum / (end - start)
    } else {
      const position = i * ratio
      const left = Math.floor(position)
      const right = Math.min(samples.length - 1, left + 1)
      out[i] = samples[left] + (samples[right] - samples[left]) * (position - left)
    }
  }
  return out
}

/** Packs mono samples (-1..1) into a 16-bit PCM WAV file. */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true) // size of the format chunk
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // bytes per second
  view.setUint16(32, 2, true) // bytes per sample frame
  view.setUint16(34, 16, true) // bits per sample
  ascii(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(44 + i * 2, Math.round(clamped * (clamped < 0 ? 32768 : 32767)), true)
  }
  return bytes
}
