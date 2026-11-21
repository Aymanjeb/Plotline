import { useEffect, useRef } from 'react'

type Kind = 'clear' | 'dust' | 'rain' | 'snow' | 'fog' | 'fireflies' | 'petals' | 'bubbles' | 'glitter'

type P = { x: number; y: number; vx: number; vy: number; r: number; a: number; t: number; c: string }

/** Full-size 2D particle overlay drawn in front of the room. Several kinds can be layered. */
export default function Weather({ kinds, hue }: { kinds: string[]; hue: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const key = kinds.join(',')

  useEffect(() => {
    const c = ref.current!
    const ctx = c.getContext('2d')!
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    let w = 0
    let h = 0
    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      w = c.clientWidth
      h = c.clientHeight
      c.width = w * dpr
      c.height = h * dpr
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(c)

    const counts: Record<Kind, number> = {
      clear: 0, dust: 40, rain: 160, snow: 110, fog: 9, fireflies: 28, petals: 34, bubbles: 30, glitter: 60,
    }
    const groups = (kinds as Kind[]).map((k) => ({ k, ps: [] as P[] }))
    const spawn = (k: Kind, anywhere: boolean): P => {
      const R = Math.random
      const y = anywhere ? R() * h : k === 'bubbles' ? h + 10 : -10
      switch (k) {
        case 'rain': return { x: R() * w * 1.2, y, vx: -1.2, vy: 9 + R() * 5, r: 1, a: 0.25 + R() * 0.3, t: 0, c: '180,200,255' }
        case 'snow': return { x: R() * w, y, vx: R() - 0.5, vy: 0.6 + R() * 1.1, r: 1 + R() * 2.2, a: 0.8, t: R() * 9, c: '255,255,255' }
        case 'fog': return { x: R() * w, y: R() * h, vx: 0.15 + R() * 0.25, vy: 0, r: 160 + R() * 160, a: 0.07, t: 0, c: '230,230,240' }
        case 'fireflies': return { x: R() * w, y: h * 0.3 + R() * h * 0.7, vx: 0, vy: 0, r: 2, a: 0, t: R() * 9, c: '255,236,140' }
        case 'petals': return { x: R() * w, y, vx: 0.4 + R() * 0.6, vy: 0.7 + R() * 0.8, r: 3 + R() * 3, a: 0.85, t: R() * 9, c: '255,170,200' }
        case 'bubbles': return { x: R() * w, y, vx: 0, vy: -(0.5 + R() * 1.2), r: 2 + R() * 5, a: 0.5, t: R() * 9, c: '200,240,255' }
        case 'glitter': return { x: R() * w, y: R() * h, vx: 0, vy: 0.2, r: 1 + R() * 1.5, a: 0, t: R() * 9, c: '255,215,120' }
        default: return { x: R() * w, y: R() * h, vx: (R() - 0.5) * 0.2, vy: (R() - 0.5) * 0.2, r: 0.8 + R() * 1.4, a: 0.35, t: R() * 9, c: `hsl(${hue},40%,85%)` }
      }
    }
    for (const g of groups) for (let i = 0; i < (reduced ? counts[g.k] / 3 : counts[g.k]); i++) g.ps.push(spawn(g.k, true))

    let raf = 0
    const frame = () => {
      ctx.clearRect(0, 0, w, h)
      for (const g of groups) {
        for (let i = 0; i < g.ps.length; i++) {
          const p = g.ps[i]
          p.t += 0.016
          p.x += p.vx + (g.k === 'snow' || g.k === 'petals' ? Math.sin(p.t) * 0.5 : 0)
          p.y += p.vy
          if (g.k === 'fireflies') {
            p.x += Math.sin(p.t * 0.7) * 0.6
            p.y += Math.cos(p.t * 0.5) * 0.4
            p.a = 0.5 + 0.5 * Math.sin(p.t * 2)
          }
          if (g.k === 'glitter') p.a = Math.max(0, Math.sin(p.t * 3)) ** 8
          const out = p.y > h + 20 || p.y < -30 || p.x > w + 400 || p.x < -400
          if (out) g.ps[i] = spawn(g.k, false)

          if (g.k === 'rain') {
            ctx.strokeStyle = `rgba(${p.c},${p.a})`
            ctx.lineWidth = 1
            ctx.beginPath()
            ctx.moveTo(p.x, p.y)
            ctx.lineTo(p.x + p.vx * 2, p.y + p.vy * 2)
            ctx.stroke()
          } else if (g.k === 'fog') {
            const grd = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r)
            grd.addColorStop(0, `rgba(${p.c},${p.a})`)
            grd.addColorStop(1, `rgba(${p.c},0)`)
            ctx.fillStyle = grd
            ctx.fillRect(p.x - p.r, p.y - p.r, p.r * 2, p.r * 2)
            if (p.x - p.r > w) p.x = -p.r
          } else if (g.k === 'fireflies' || g.k === 'glitter') {
            ctx.shadowBlur = 12
            ctx.shadowColor = `rgba(${p.c},${p.a})`
            ctx.fillStyle = `rgba(${p.c},${p.a})`
            ctx.beginPath()
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
            ctx.fill()
            ctx.shadowBlur = 0
          } else if (g.k === 'petals') {
            ctx.fillStyle = `rgba(${p.c},${p.a})`
            ctx.beginPath()
            ctx.ellipse(p.x, p.y, p.r, p.r / 2, p.t, 0, Math.PI * 2)
            ctx.fill()
          } else if (g.k === 'bubbles') {
            ctx.strokeStyle = `rgba(${p.c},${p.a})`
            ctx.beginPath()
            ctx.arc(p.x + Math.sin(p.t) * 3, p.y, p.r, 0, Math.PI * 2)
            ctx.stroke()
          } else {
            ctx.fillStyle = p.c.startsWith('hsl') ? p.c : `rgba(${p.c},${p.a})`
            ctx.globalAlpha = g.k === 'dust' ? p.a : 1
            ctx.beginPath()
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
            ctx.fill()
            ctx.globalAlpha = 1
          }
        }
      }
      raf = requestAnimationFrame(frame)
    }
    frame()
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [key, hue]) // eslint-disable-line react-hooks/exhaustive-deps

  return <canvas ref={ref} className="weather" />
}
