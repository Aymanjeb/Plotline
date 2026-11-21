import { useEffect, useRef } from 'react'

type Props = {
  colors: string[] | null
  size: number // pixels per side in the data
  fallback?: string
  className?: string
  style?: React.CSSProperties
  flipY?: boolean
}

/** Crisp pixel art: draws an N×N color array onto a tiny canvas and lets CSS scale it up. */
export default function PixelArt({ colors, size, fallback = '#ffffff', className, style, flipY }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)
  const key = colors ? colors.join('') : fallback

  // Browsers smooth canvases inside 3D-transformed layers, so draw each pixel as a k×k square
  // (≈256px intrinsic) instead of relying on CSS upscaling.
  const k = Math.max(1, Math.ceil(256 / size))

  useEffect(() => {
    const c = ref.current
    if (!c) return
    const ctx = c.getContext('2d')!
    for (let i = 0; i < size * size; i++) {
      ctx.fillStyle = colors?.[i] ?? fallback
      const x = i % size
      const y = Math.floor(i / size)
      ctx.fillRect(x * k, (flipY ? size - 1 - y : y) * k, k, k)
    }
  }, [key, size, fallback, flipY, k]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <canvas ref={ref} width={size * k} height={size * k} className={className} style={{ imageRendering: 'pixelated', ...style }} />
  )
}

/** Nearest-neighbour resample (used to start a mural from the 10×10 door painting). */
export function resample(colors: string[], from: number, to: number): string[] {
  const out: string[] = []
  for (let y = 0; y < to; y++) {
    for (let x = 0; x < to; x++) {
      out.push(colors[Math.floor((y * from) / to) * from + Math.floor((x * from) / to)])
    }
  }
  return out
}
