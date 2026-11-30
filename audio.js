// Microphone pipeline (mic -> noise gate -> outgoing track) and remote playback.

export const DB_FLOOR = -80
const SPEAK_DB = -50

// iOS ignores <audio>.volume, so there every remote plays through Web Audio instead.
const elementVolumeWorks = (() => {
  try {
    const a = new Audio()
    a.volume = 0.5
    return a.volume === 0.5
  } catch {
    return false
  }
})()

const levelOf = (analyser, buf) => {
  analyser.getFloatTimeDomainData(buf)
  let sum = 0
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i]
  const rms = Math.sqrt(sum / buf.length)
  return rms > 1e-6 ? 20 * Math.log10(rms) : -120
}

const constraints = deviceId => ({
  audio: {
    ...(deviceId ? {deviceId: {exact: deviceId}} : {}),
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true
  }
})

export class Mic {
  static async create(ctx, deviceId) {
    const mic = new Mic(ctx)
    await mic.useDevice(deviceId)
    await mic.buildGate()
    return mic
  }

  constructor(ctx) {
    this.ctx = ctx
    this.level = -120
    this.open = false
    this.muted = false
    this.threshold = -56
    this.dest = ctx.createMediaStreamDestination()
    this.out = this.dest.stream
    this.track = this.out.getAudioTracks()[0]
    this.input = ctx.createGain()
  }

  async buildGate() {
    try {
      await this.ctx.audioWorklet.addModule(new URL('./gate.js', import.meta.url))
      this.gate = new AudioWorkletNode(this.ctx, 'gate', {outputChannelCount: [1]})
      this.gate.port.onmessage = ({data}) => {
        this.level = data.level
        this.open = data.open
      }
      this.gate.port.postMessage({threshold: this.threshold, muted: this.muted})
      this.input.connect(this.gate).connect(this.dest)
    } catch (err) {
      // No AudioWorklet: send the mic as-is and measure it on the main thread.
      console.warn('voicechat: noise gate unavailable', err)
      this.gate = null
      this.analyser = this.ctx.createAnalyser()
      this.analyser.fftSize = 1024
      this.buf = new Float32Array(this.analyser.fftSize)
      this.input.connect(this.analyser)
      this.input.connect(this.dest)
    }
  }

  async useDevice(deviceId) {
    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints(deviceId))
    } catch (err) {
      if (!deviceId) throw err
      stream = await navigator.mediaDevices.getUserMedia(constraints())
    }
    this.src?.disconnect()
    this.raw?.getTracks().forEach(t => t.stop())
    this.raw = stream
    this.src = this.ctx.createMediaStreamSource(stream)
    this.src.connect(this.input)
    this.deviceId = stream.getAudioTracks()[0]?.getSettings?.().deviceId || deviceId || ''
    return this.deviceId
  }

  setThreshold(db) {
    this.threshold = db
    this.gate?.port.postMessage({threshold: db})
  }

  setMuted(muted) {
    this.muted = muted
    this.track.enabled = !muted
    this.gate?.port.postMessage({muted})
  }

  // Called once per animation frame for the UI.
  poll() {
    if (!this.gate) {
      this.level = levelOf(this.analyser, this.buf)
      this.open = !this.muted
    }
  }

  get speaking() {
    if (this.muted || !this.open) return false
    return this.threshold > DB_FLOOR || this.level > SPEAK_DB
  }

  stop() {
    this.raw?.getTracks().forEach(t => t.stop())
    this.track.stop()
    this.src?.disconnect()
    this.gate?.disconnect()
  }
}

export class Remote {
  constructor(ctx, stream) {
    // The element keeps the stream flowing (Chrome needs one) and is the
    // playback path for 0-100%, which keeps browser echo cancellation working.
    this.el = new Audio()
    this.el.autoplay = true
    this.el.srcObject = stream
    this.el.play().catch(() => {})

    this.src = ctx.createMediaStreamSource(stream)
    this.analyser = ctx.createAnalyser()
    this.analyser.fftSize = 1024
    this.buf = new Float32Array(this.analyser.fftSize)
    this.boost = ctx.createGain()
    this.boost.gain.value = 0
    this.src.connect(this.analyser)
    this.src.connect(this.boost).connect(ctx.destination)

    this.volume = 1
    this.muted = false
    this.apply()
  }

  set(volume, muted) {
    this.volume = volume
    this.muted = muted
    this.apply()
  }

  // Above 100% the element can't go louder, so playback switches to a Web Audio gain.
  apply() {
    const v = this.muted ? 0 : this.volume
    if (v <= 1 && elementVolumeWorks) {
      this.el.muted = v === 0
      this.el.volume = v
      this.boost.gain.value = 0
    } else {
      this.el.muted = true
      this.boost.gain.value = v
    }
  }

  get speaking() {
    return levelOf(this.analyser, this.buf) > SPEAK_DB
  }

  resume() {
    if (this.el.paused) this.el.play().catch(() => {})
  }

  destroy() {
    this.el.pause()
    this.el.srcObject = null
    this.src.disconnect()
    this.boost.disconnect()
  }
}
