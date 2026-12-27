// Runs on the audio thread: hands microphone samples to the page in blocks of
// 2048 (about 43 ms at 48 kHz). Loaded by src/renderer/src/lib/voiceInput.ts.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.block = new Float32Array(2048)
    this.filled = 0
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (channel) {
      let offset = 0
      while (offset < channel.length) {
        const count = Math.min(channel.length - offset, this.block.length - this.filled)
        this.block.set(channel.subarray(offset, offset + count), this.filled)
        this.filled += count
        offset += count
        if (this.filled === this.block.length) {
          this.port.postMessage(this.block)
          this.block = new Float32Array(2048)
          this.filled = 0
        }
      }
    }
    return true
  }
}

registerProcessor('capture', Capture)
