// Noise gate that runs on the audio thread, so it keeps working in background tabs.
// Sound louder than `threshold` (dBFS) opens the gate; it stays open for a short
// hold time after the voice drops, then fades out.

const HOLD_S = 0.35
const ATTACK_S = 0.005
const RELEASE_S = 0.08
const POST_EVERY_S = 0.05

class Gate extends AudioWorkletProcessor {
  constructor() {
    super()
    this.threshold = -56
    this.muted = false
    this.gain = 0
    this.hold = 0
    this.level = -100
    this.sinceTick = 0
    this.port.onmessage = ({data}) => {
      if (typeof data.threshold === 'number') this.threshold = data.threshold
      if (typeof data.muted === 'boolean') this.muted = data.muted
    }
  }

  process(inputs, outputs) {
    const input = inputs[0]?.[0]
    const out = outputs[0]
    const n = out[0].length

    let sum = 0
    if (input) for (let i = 0; i < n; i++) sum += input[i] * input[i]
    const rms = Math.sqrt(sum / n)
    const db = rms > 1e-6 ? 20 * Math.log10(rms) : -120
    // Fast rise, slow fall, so the meter is readable.
    this.level = db > this.level ? db : this.level + (db - this.level) * 0.08

    if (db > this.threshold) this.hold = HOLD_S * sampleRate
    else this.hold = Math.max(0, this.hold - n)

    const target = !this.muted && this.hold > 0 ? 1 : 0
    const up = 1 / (ATTACK_S * sampleRate)
    const down = 1 / (RELEASE_S * sampleRate)
    for (let i = 0; i < n; i++) {
      this.gain = target > this.gain ? Math.min(target, this.gain + up) : Math.max(target, this.gain - down)
      const s = input ? input[i] * this.gain : 0
      for (let c = 0; c < out.length; c++) out[c][i] = s
    }

    this.sinceTick += n
    if (this.sinceTick >= POST_EVERY_S * sampleRate) {
      this.sinceTick = 0
      this.port.postMessage({level: this.level, open: target === 1})
    }
    return true
  }
}

registerProcessor('gate', Gate)
