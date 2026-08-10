import { Component, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, Navigate, useParams } from 'react-router'
import { getDemo } from '@/demos/registry'

class DemoErrorBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  override state = { error: null as string | null }

  static getDerivedStateFromError(err: unknown) {
    return { error: err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err) }
  }

  override componentDidCatch(err: unknown) {
    console.error(err)
  }

  override render() {
    if (this.state.error) {
      return (
        <pre className="m-6 max-w-3xl whitespace-pre-wrap rounded-xl border border-red-400/30 bg-red-950/40 p-4 text-xs text-red-200">
          {this.state.error}
        </pre>
      )
    }
    return this.props.children
  }
}

export default function DemoPage() {
  const { id } = useParams()
  const demo = getDemo(id)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [fatal, setFatal] = useState<string | null>(null)

  useEffect(() => {
    if (!demo || !canvasRef.current) return
    try {
      const handle = demo.create(canvasRef.current)
      return () => handle.dispose()
    } catch (e) {
      setFatal(e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e))
    }
  }, [demo])

  if (!demo) return <Navigate to="/" replace />
  if (fatal) {
    return (
      <pre className="m-6 max-w-3xl whitespace-pre-wrap rounded-xl border border-red-400/30 bg-red-950/40 p-4 text-xs text-red-200">
        {fatal}
      </pre>
    )
  }

  return (
    <DemoErrorBoundary>
      <div className="relative h-screen w-screen overflow-hidden bg-[#04121a]">
        <canvas ref={canvasRef} className="absolute inset-0 block h-full w-full" />

        {/* 顶部导航 */}
        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-4 p-5">
          <Link
            to="/"
            className="glass-panel pointer-events-auto shrink-0 rounded-full px-4 py-2 text-sm text-teal-50 transition hover:border-teal-300/40 hover:bg-teal-300/10"
          >
            ← 返回演示中心
          </Link>

          <aside className="glass-panel pointer-events-auto w-full max-w-sm rounded-2xl p-5 text-teal-50">
            <p className="text-[10px] tracking-[0.35em] text-teal-300/60">AQUAFX · LIVE</p>
            <h1 className="font-display mt-1.5 text-2xl font-bold">{demo.title}</h1>
            <p className="mt-1 text-xs text-teal-200/70">{demo.subtitle}</p>
            <ul className="mt-4 space-y-1.5 text-xs leading-relaxed text-teal-100/80">
              {demo.points.map((p) => (
                <li key={p} className="flex gap-2">
                  <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-teal-300/80" />
                  <span>{p}</span>
                </li>
              ))}
            </ul>
            <p className="mt-4 border-t border-white/10 pt-2.5 text-[11px] text-teal-200/50">
              拖动旋转 · 滚轮缩放 · AquaFX 实时渲染
            </p>
          </aside>
        </div>
      </div>
    </DemoErrorBoundary>
  )
}
