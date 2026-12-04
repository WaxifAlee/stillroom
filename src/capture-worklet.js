class StillroomRecorder extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new Float32Array(4096)
    this.filled = 0
    this.stopped = false
    this.port.onmessage = () => {
      this.stopped = true
      this.flush()
      this.port.postMessage(null)
    }
  }

  flush() {
    if (!this.filled) return
    const samples = this.buffer.slice(0, this.filled)
    this.port.postMessage(samples, [samples.buffer])
    this.filled = 0
  }

  process(inputs) {
    if (this.stopped) return false
    const channel = inputs[0]?.[0]
    if (channel) {
      for (const sample of channel) {
        this.buffer[this.filled++] = sample
        if (this.filled === this.buffer.length) this.flush()
      }
    }
    return true
  }
}

registerProcessor('stillroom-recorder', StillroomRecorder)
