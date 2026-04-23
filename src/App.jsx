import { useState, useEffect, useRef, useCallback } from 'react'
import { parseFile, splitSentences } from './parser'
import { useWaveform } from './useWaveform'
import './App.css'

const VOICE_LABELS = {
  af_heart: 'Heart (US ♀)',
  af_bella: 'Bella (US ♀)',
  af_nicole: 'Nicole (US ♀)',
  af_sarah: 'Sarah (US ♀)',
  af_sky: 'Sky (US ♀)',
  am_adam: 'Adam (US ♂)',
  am_michael: 'Michael (US ♂)',
  bf_emma: 'Emma (UK ♀)',
  bf_isabella: 'Isabella (UK ♀)',
  bm_george: 'George (UK ♂)',
  bm_lewis: 'Lewis (UK ♂)',
  bm_fable: 'Fable (UK ♂)',
}

const W = { IDLE: 'idle', LOADING: 'loading', READY: 'ready', ERROR: 'error' }
const LOOKAHEAD = 2 // sentences to pre-synthesize ahead

export default function App() {
  // Refs
  const workerRef = useRef(null)
  const audioCtxRef = useRef(null)
  const analyserRef = useRef(null)
  const canvasRef = useRef(null)
  const isPlayingRef = useRef(false)
  const pendingSynthRef = useRef(new Map())
  const wavCacheRef = useRef(new Map())   // id -> Uint8Array (pre-synthesized)
  const sourceRef = useRef(null)
  const sentenceRefs = useRef([])
  const sentencesRef = useRef([])         // live copy for async loops

  // State
  const [workerState, setWorkerState] = useState(W.IDLE)
  const [loadProgress, setLoadProgress] = useState({ status: '', progress: 0 })
  const [availableVoices, setAvailableVoices] = useState(Object.keys(VOICE_LABELS))
  const [selectedVoice, setSelectedVoice] = useState('af_heart')
  const [speed, setSpeed] = useState(1.0)
  const [sentences, setSentences] = useState([])
  const [docName, setDocName] = useState('')
  const [currentIdx, setCurrentIdx] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [isSynthesizing, setIsSynthesizing] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [isDragging, setIsDragging] = useState(false)
  const [fontSize, setFontSize] = useState(1)      // multiplier: 0.85 – 1.4
  const [focusMode, setFocusMode] = useState(false)

  // Waveform hook
  useWaveform(analyserRef, canvasRef, isPlaying)

  // ── Worker ────────────────────────────────────────────────────────────────
  useEffect(() => {
    const worker = new Worker(new URL('./tts.worker.js', import.meta.url), { type: 'module' })
    workerRef.current = worker
    worker.addEventListener('message', (e) => {
      const { type, payload } = e.data
      if (type === 'LOAD_PROGRESS') setLoadProgress({ status: payload.status, progress: payload.progress ?? 0 })
      else if (type === 'LOADED') { setWorkerState(W.READY); if (payload.voices?.length) setAvailableVoices(payload.voices) }
      else if (type === 'ERROR') { setWorkerState(W.ERROR); setLoadProgress({ status: payload.message }) }
      else if (type === 'AUDIO' || type === 'SYNTH_ERROR') {
        const resolve = pendingSynthRef.current.get(payload.id)
        if (resolve) { pendingSynthRef.current.delete(payload.id); resolve(type === 'AUDIO' ? payload.wav : null) }
      }
    })
    return () => worker.terminate()
  }, [])

  const loadModel = useCallback(() => {
    setWorkerState(W.LOADING)
    setLoadProgress({ status: 'Starting…', progress: 0 })
    workerRef.current?.postMessage({ type: 'LOAD' })
  }, [])

  useEffect(() => {
    if (workerState === W.READY) workerRef.current?.postMessage({ type: 'SET_VOICE', payload: { voice: selectedVoice } })
  }, [selectedVoice, workerState])

  // ── Synth ─────────────────────────────────────────────────────────────────
  const synthesize = useCallback((text, id) => {
    // Return from cache if already done
    if (wavCacheRef.current.has(id)) return Promise.resolve(wavCacheRef.current.get(id))
    return new Promise((resolve) => {
      pendingSynthRef.current.set(id, (wav) => {
        if (wav) wavCacheRef.current.set(id, wav)
        resolve(wav)
      })
      workerRef.current?.postMessage({ type: 'SYNTHESIZE', payload: { text, id, speed } })
    })
  }, [speed])

  // Pre-synthesize N sentences ahead (fire and forget)
  const prefetch = useCallback((fromIdx) => {
    const sents = sentencesRef.current
    for (let i = fromIdx; i < Math.min(fromIdx + LOOKAHEAD, sents.length); i++) {
      const id = `s-${i}`
      if (!wavCacheRef.current.has(id) && !pendingSynthRef.current.has(id)) {
        synthesize(sents[i], id) // don't await
      }
    }
  }, [synthesize])

  // ── AudioContext + analyser ───────────────────────────────────────────────
  const getCtx = useCallback(() => {
    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      const ctx = new AudioContext()
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 2048
      analyser.connect(ctx.destination)
      audioCtxRef.current = ctx
      analyserRef.current = analyser
    }
    return { ctx: audioCtxRef.current, analyser: analyserRef.current }
  }, [])

  const playWav = useCallback((wav) => new Promise(async (resolve) => {
    try {
      const { ctx, analyser } = getCtx()
      const buf = await ctx.decodeAudioData(wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength))
      const src = ctx.createBufferSource()
      src.buffer = buf
      src.connect(analyser)
      sourceRef.current = src
      src.onended = resolve
      src.start()
    } catch { resolve() }
  }), [getCtx])

  // ── Play loop ─────────────────────────────────────────────────────────────
  const playFrom = useCallback(async (startIdx, sentList) => {
    isPlayingRef.current = true
    setIsPlaying(true)

    for (let i = startIdx; i < sentList.length; i++) {
      if (!isPlayingRef.current) break

      setCurrentIdx(i)
      sentenceRefs.current[i]?.scrollIntoView({ behavior: 'smooth', block: 'center' })

      // Kick off lookahead
      prefetch(i + 1)

      // If not cached, show synthesizing indicator
      const id = `s-${i}`
      const cached = wavCacheRef.current.has(id)
      if (!cached) setIsSynthesizing(true)

      const wav = await synthesize(sentList[i], id)
      setIsSynthesizing(false)

      if (!isPlayingRef.current) break
      if (wav) await playWav(wav)
    }

    if (isPlayingRef.current) {
      isPlayingRef.current = false
      setIsPlaying(false)
      setCurrentIdx(0)
    }
  }, [synthesize, playWav, prefetch])

  // ── Controls ──────────────────────────────────────────────────────────────
  const stopAll = useCallback(() => {
    isPlayingRef.current = false
    try { sourceRef.current?.stop() } catch {}
    setIsPlaying(false)
    setIsSynthesizing(false)
  }, [])

  const handlePlay = useCallback(() => {
    if (workerState !== W.READY || !sentences.length) return
    if (isPlaying) stopAll()
    else playFrom(currentIdx, sentences)
  }, [workerState, sentences, isPlaying, currentIdx, playFrom, stopAll])

  const handleStop = useCallback(() => { stopAll(); setCurrentIdx(0) }, [stopAll])

  const handleRewind = useCallback(() => {
    const was = isPlayingRef.current
    stopAll()
    const ni = Math.max(0, currentIdx - 3)
    setCurrentIdx(ni)
    if (was) setTimeout(() => playFrom(ni, sentences), 80)
  }, [currentIdx, sentences, playFrom, stopAll])

  const handleSkip = useCallback(() => {
    const was = isPlayingRef.current
    stopAll()
    const ni = Math.min(sentences.length - 1, currentIdx + 3)
    setCurrentIdx(ni)
    if (was) setTimeout(() => playFrom(ni, sentences), 80)
  }, [currentIdx, sentences, playFrom, stopAll])

  const handleSentenceClick = useCallback((idx) => {
    const was = isPlayingRef.current
    stopAll()
    setCurrentIdx(idx)
    if (was) setTimeout(() => playFrom(idx, sentences), 80)
  }, [sentences, playFrom, stopAll])

  // ── Document loading ──────────────────────────────────────────────────────
  const loadDocument = useCallback(async (file) => {
    stopAll()
    wavCacheRef.current.clear()
    setDocName(file.name)
    setSentences([])
    setCurrentIdx(0)
    try {
      const text = await parseFile(file)
      const parts = splitSentences(text)
      sentencesRef.current = parts
      setSentences(parts)
      sentenceRefs.current = new Array(parts.length)
      // Pre-warm first 3 sentences
      if (workerState === W.READY) setTimeout(() => prefetch(0), 200)
    } catch (err) { console.error(err) }
  }, [stopAll, workerState, prefetch])

  const loadPastedText = useCallback(() => {
    if (!pasteText.trim()) return
    stopAll()
    wavCacheRef.current.clear()
    setDocName('Pasted Text')
    const parts = splitSentences(pasteText.trim())
    sentencesRef.current = parts
    setSentences(parts)
    sentenceRefs.current = new Array(parts.length)
    setCurrentIdx(0)
    setPasteText('')
    if (workerState === W.READY) setTimeout(() => prefetch(0), 200)
  }, [pasteText, stopAll, workerState, prefetch])

  // ── Keyboard shortcuts ────────────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e) => {
      if (['TEXTAREA','INPUT'].includes(e.target.tagName)) return
      if (e.code === 'Space') { e.preventDefault(); handlePlay() }
      if (e.code === 'KeyS') handleStop()
      if (e.code === 'ArrowLeft') handleRewind()
      if (e.code === 'ArrowRight') handleSkip()
      if (e.code === 'KeyF') setFocusMode(f => !f)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [handlePlay, handleStop, handleRewind, handleSkip])

  const progress = sentences.length ? Math.round((currentIdx / sentences.length) * 100) : 0

  const fontSizeOptions = [
    { label: 'S', value: 0.85 },
    { label: 'M', value: 1.0 },
    { label: 'L', value: 1.15 },
    { label: 'XL', value: 1.35 },
  ]

  return (
    <div className={`app ${focusMode ? 'focus-mode' : ''}`}>
      <div className="grain" />

      <header className="header">
        <div className="logo">
          <span className="logo-r">R</span>eader
          <span className="logo-badge">Kokoro AI</span>
        </div>
        <div className="header-right">
          <button
            className={`focus-btn ${focusMode ? 'active' : ''}`}
            onClick={() => setFocusMode(f => !f)}
            title="Focus mode (F)"
          >
            {focusMode ? '✕ Focus' : '◎ Focus'}
          </button>
          <p className="tagline">Neural TTS · Runs in Your Browser · No Uploads</p>
        </div>
      </header>

      <main className="main">
        {/* ── Sidebar ── */}
        <aside className="sidebar">
          <section className="sidebar-section">
            <label className="section-label">Engine</label>
            {workerState === W.IDLE && (
              <button className="btn-load" onClick={loadModel}>
                <span>⚡</span> Load Kokoro Model
              </button>
            )}
            {workerState === W.LOADING && (
              <div className="load-status">
                <div className="load-bar-track">
                  <div className="load-bar-fill" style={{ width: `${loadProgress.progress}%` }} />
                </div>
                <p className="load-text">{loadProgress.status}</p>
              </div>
            )}
            {workerState === W.READY && (
              <div className="engine-ready"><span className="ready-dot" /> Kokoro 82M · Ready</div>
            )}
            {workerState === W.ERROR && (
              <div className="engine-error">
                <p>{loadProgress.status}</p>
                <button className="btn-retry" onClick={loadModel}>Retry</button>
              </div>
            )}
          </section>

          <section className="sidebar-section">
            <label className="section-label">Document</label>
            <div
              className={`drop-zone ${isDragging ? 'drag-over' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setIsDragging(true) }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => { e.preventDefault(); setIsDragging(false); const f = e.dataTransfer.files[0]; if (f) loadDocument(f) }}
              onClick={() => document.getElementById('file-in').click()}
            >
              <span className="drop-icon">📄</span>
              <p>Drop or click to browse</p>
              <span className="file-types">PDF · DOCX · TXT · HTML · MD</span>
              <input id="file-in" type="file" hidden accept=".pdf,.docx,.txt,.html,.htm,.md,.markdown"
                onChange={(e) => e.target.files[0] && loadDocument(e.target.files[0])} />
            </div>
          </section>

          <div className="or-divider"><span>or paste text</span></div>

          <section className="sidebar-section">
            <textarea className="paste-area" placeholder="Paste any text here…"
              value={pasteText} onChange={(e) => setPasteText(e.target.value)} rows={4} />
            <button className="btn-secondary" onClick={loadPastedText}>Load Text</button>
          </section>

          <section className="sidebar-section">
            <label className="section-label">Voice</label>
            <select className="voice-select" value={selectedVoice}
              onChange={(e) => setSelectedVoice(e.target.value)} disabled={workerState !== W.READY}>
              {availableVoices.map((v) => (
                <option key={v} value={v}>{VOICE_LABELS[v] || v}</option>
              ))}
            </select>
          </section>

          <section className="sidebar-section">
            <label className="section-label">Speed <span className="param-val">{speed.toFixed(1)}×</span></label>
            <input type="range" className="slider" min="0.5" max="2" step="0.1"
              value={speed} onChange={(e) => setSpeed(parseFloat(e.target.value))} />
          </section>

          <section className="sidebar-section">
            <label className="section-label">Text Size</label>
            <div className="font-size-btns">
              {fontSizeOptions.map(({ label, value }) => (
                <button key={label}
                  className={`fs-btn ${fontSize === value ? 'active' : ''}`}
                  onClick={() => setFontSize(value)}>{label}</button>
              ))}
            </div>
          </section>

          <div className="shortcuts-hint">
            <span>Space</span> play · <span>S</span> stop · <span>←→</span> skip · <span>F</span> focus
          </div>
        </aside>

        {/* ── Doc panel ── */}
        <div className="doc-panel">
          <div className="toolbar">
            <div className={`status-dot ${isSynthesizing ? 'synth' : isPlaying ? 'speaking' : ''}`} />
            <span className="doc-title">{docName || 'No document loaded'}</span>

            {/* Waveform */}
            <canvas ref={canvasRef} className="waveform-canvas" width={120} height={32} />

            <div className="controls">
              <button className="ctrl-btn" onClick={handleRewind} disabled={!sentences.length} title="Rewind 3 (←)">⏮</button>
              <button
                className={`ctrl-btn play-btn ${isPlaying ? 'active' : ''}`}
                onClick={handlePlay}
                disabled={workerState !== W.READY || !sentences.length}
                title="Play/Pause (Space)"
              >
                {isPlaying ? '⏸' : '▶'}
              </button>
              <button className="ctrl-btn" onClick={handleStop} disabled={!sentences.length} title="Stop (S)">■</button>
              <button className="ctrl-btn" onClick={handleSkip} disabled={!sentences.length} title="Skip 3 (→)">⏭</button>

              <div className="progress-wrap">
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${progress}%` }} />
                </div>
                <span className="progress-label">
                  {sentences.length ? `${currentIdx + 1} / ${sentences.length}` : '— / —'}
                </span>
              </div>
            </div>
          </div>

          <div className="content-area">
            {sentences.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon">🎧</div>
                <p>Load a document or paste text</p>
                <small>Load Kokoro model, then hit Play</small>
              </div>
            ) : (
              <div className="sentences" style={{ fontSize: `${fontSize}rem` }}>
                {sentences.map((s, i) => (
                  <span
                    key={i}
                    ref={(el) => (sentenceRefs.current[i] = el)}
                    className={`sentence ${i === currentIdx ? 'active' : ''} ${focusMode && i !== currentIdx ? 'dimmed' : ''}`}
                    onClick={() => handleSentenceClick(i)}
                  >
                    {s}{' '}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </main>

      <footer className="footer">
        <p>Powered by <strong>Kokoro-82M</strong> · Apache 2.0 · Runs 100% in your browser · No data uploaded</p>
      </footer>
    </div>
  )
}
