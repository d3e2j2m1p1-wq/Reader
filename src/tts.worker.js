import { KokoroTTS } from 'kokoro-js'

let tts = null
let currentVoice = 'af_heart'

self.addEventListener('message', async (e) => {
  const { type, payload } = e.data

  if (type === 'LOAD') {
    try {
      self.postMessage({ type: 'LOAD_PROGRESS', payload: { status: 'Downloading Kokoro model (~160MB, cached after first run)…', progress: 0 } })
      tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {
        dtype: 'q8',
        device: 'wasm',
        progress_callback: (info) => {
          if (info.status === 'progress') {
            self.postMessage({ type: 'LOAD_PROGRESS', payload: { status: `Downloading model… ${Math.round(info.progress ?? 0)}%`, progress: info.progress ?? 0 } })
          }
        },
      })
      const voices = tts.list_voices()
      self.postMessage({ type: 'LOADED', payload: { voices } })
    } catch (err) {
      self.postMessage({ type: 'ERROR', payload: { message: err.message } })
    }
    return
  }

  if (type === 'SET_VOICE') { currentVoice = payload.voice; return }

  if (type === 'SYNTHESIZE') {
    const { text, id, speed } = payload
    if (!tts) { self.postMessage({ type: 'SYNTH_ERROR', payload: { id, message: 'Model not loaded' } }); return }
    try {
      const audio = await tts.generate(text, { voice: currentVoice, speed: speed ?? 1.0 })
      const wav = audio.toWav()
      self.postMessage({ type: 'AUDIO', payload: { id, wav } }, [wav.buffer])
    } catch (err) {
      self.postMessage({ type: 'SYNTH_ERROR', payload: { id, message: err.message } })
    }
    return
  }
})
