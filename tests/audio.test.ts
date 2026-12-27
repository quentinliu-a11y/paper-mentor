import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodeWav, resample, UtteranceDetector, type DetectorEvent } from '../src/shared/audio.ts'

const RATE = 48000
const BLOCK = 2048

/** `seconds` of sound at the given loudness: a tone for "speech", faint hiss for "silence". */
function sound(seconds: number, amplitude: number): Float32Array {
  const out = new Float32Array(Math.round(seconds * RATE))
  for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * 220 * i) / RATE)
  return out
}

function join(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** Feeds audio to a detector in microphone-sized blocks and collects what it reports. */
function run(detector: UtteranceDetector, audio: Float32Array): DetectorEvent[] {
  const events: DetectorEvent[] = []
  for (let i = 0; i + BLOCK <= audio.length; i += BLOCK) events.push(...detector.push(audio.subarray(i, i + BLOCK)))
  return events
}

const SILENCE = 0.002
const VOICE = 0.2

test('reports one utterance for a sentence between silences, including its first syllable', () => {
  const detector = new UtteranceDetector(RATE)
  const events = run(detector, join(sound(1, SILENCE), sound(2, VOICE), sound(2.5, SILENCE)))
  assert.deepEqual(events.map((e) => e.type), ['start', 'end'])
  const end = events[1] as Extract<DetectorEvent, { type: 'end' }>
  const seconds = end.samples.length / RATE
  // 2 s of speech, the pre-roll before it and the 1.5 s pause that ended it.
  assert.ok(seconds > 3.5 && seconds < 4.3, `utterance was ${seconds.toFixed(2)} s`)
  // The speech must start within the pre-roll, not be cut at the front.
  const firstLoud = end.samples.findIndex((v) => Math.abs(v) > 0.1)
  assert.ok(firstLoud > 0 && firstLoud / RATE < 0.6, `speech starts at ${(firstLoud / RATE).toFixed(2)} s`)
})

test('a short pause inside a sentence does not split it', () => {
  const detector = new UtteranceDetector(RATE)
  const events = run(detector, join(sound(0.5, SILENCE), sound(1, VOICE), sound(0.8, SILENCE), sound(1, VOICE), sound(2, SILENCE)))
  assert.deepEqual(events.map((e) => e.type), ['start', 'end'])
})

test('a click is not an utterance', () => {
  const detector = new UtteranceDetector(RATE)
  const events = run(detector, join(sound(0.5, SILENCE), sound(0.18, VOICE), sound(2.5, SILENCE)))
  assert.deepEqual(events.map((e) => e.type), ['start', 'cancel'])
})

test('a steady noise stops counting as speech after a few seconds, and speech over it still counts', () => {
  const detector = new UtteranceDetector(RATE)
  // A fan starts up: constant, and louder than the quiet-room threshold.
  const hum = 0.02
  const startup = run(detector, sound(8, hum))
  assert.ok(startup.filter((e) => e.type === 'end').length <= 1, 'at most one false alarm while adapting')
  assert.deepEqual(run(detector, sound(8, hum)), [])
  const events = run(detector, join(sound(1.5, VOICE), sound(2.5, hum)))
  assert.deepEqual(events.map((e) => e.type), ['start', 'end'])
})

test('finish() ends the utterance at once; a very long one is cut off', () => {
  const detector = new UtteranceDetector(RATE, { maxLength: 3 })
  assert.deepEqual(run(detector, join(sound(0.5, SILENCE), sound(1, VOICE))).map((e) => e.type), ['start'])
  assert.deepEqual(detector.finish().map((e) => e.type), ['end'])
  assert.deepEqual(detector.finish(), [])
  assert.deepEqual(run(detector, sound(5, VOICE)).map((e) => e.type), ['start', 'end', 'start'])
})

test('resample averages down to 16 kHz and keeps the duration', () => {
  const out = resample(sound(1, 0.5), RATE, 16000)
  assert.equal(out.length, 16000)
  const peak = out.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
  assert.ok(peak > 0.45 && peak <= 0.5, `peak ${peak}`)
  assert.equal(resample(out, 16000, 16000), out)
})

test('encodeWav writes a valid 16-bit mono header and clamps samples', () => {
  const wav = encodeWav(new Float32Array([0, 0.5, -0.5, 2, -2]), 16000)
  const view = new DataView(wav.buffer)
  const tag = (offset: number): string => String.fromCharCode(...wav.subarray(offset, offset + 4))
  assert.equal(wav.length, 44 + 10)
  assert.deepEqual([tag(0), tag(8), tag(12), tag(36)], ['RIFF', 'WAVE', 'fmt ', 'data'])
  assert.equal(view.getUint32(4, true), wav.length - 8)
  assert.equal(view.getUint16(22, true), 1)
  assert.equal(view.getUint32(24, true), 16000)
  assert.equal(view.getUint16(34, true), 16)
  assert.equal(view.getUint32(40, true), 10)
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((i) => view.getInt16(44 + i * 2, true)),
    [0, 16384, -16384, 32767, -32768]
  )
})
