import { useEffect, useRef } from 'react'

/**
 * Draws a live waveform on a canvas element while audio is playing.
 * Pass the AudioContext analyser node and a ref to the canvas.
 */
export function useWaveform(analyserRef, canvasRef, isPlaying) {
  const rafRef = useRef(null)

  useEffect(() => {
    const analyser = analyserRef.current
    const canvas = canvasRef.current
    if (!analyser || !canvas) return

    const ctx = canvas.getContext('2d')
    const bufLen = analyser.frequencyBinCount
    const data = new Uint8Array(bufLen)

    const draw = () => {
      rafRef.current = requestAnimationFrame(draw)
      analyser.getByteTimeDomainData(data)

      const W = canvas.width
      const H = canvas.height
      ctx.clearRect(0, 0, W, H)

      // Subtle background
      ctx.fillStyle = 'rgba(237,227,208,0)'
      ctx.fillRect(0, 0, W, H)

      // Waveform line
      ctx.lineWidth = 1.5
      ctx.strokeStyle = 'rgba(184,85,50,0.7)'
      ctx.beginPath()

      const sliceW = W / bufLen
      let x = 0
      for (let i = 0; i < bufLen; i++) {
        const v = data[i] / 128.0
        const y = (v * H) / 2
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
        x += sliceW
      }
      ctx.lineTo(W, H / 2)
      ctx.stroke()
    }

    if (isPlaying) {
      draw()
    } else {
      // Draw flat line when idle
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.lineWidth = 1.5
      ctx.strokeStyle = 'rgba(184,85,50,0.2)'
      ctx.beginPath()
      ctx.moveTo(0, canvas.height / 2)
      ctx.lineTo(canvas.width, canvas.height / 2)
      ctx.stroke()
    }

    return () => { if (rafRef.current) cancelAnimationFrame(rafRef.current) }
  }, [isPlaying, analyserRef, canvasRef])
}
