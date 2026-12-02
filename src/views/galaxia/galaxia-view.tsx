import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Icon } from '@/components/icon'
import { StatusGlyph, StatusShape } from '@/components/status-glyph'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useNav } from '@/shell/nav'
import { noteId } from '@/shell/nav-ids'
import { glyphShape, statusLabel, typeLabel } from '@/vault/labels'
import { useVault } from '@/vault/vault-context'
import { useWorkspace } from '@/workspace/workspace-context'
import { ViewHeader } from '../common'
import { layoutGalaxy, positionsAt, SIZE, TILT, type Body, type Galaxy } from './layout'
import { mulberry32 } from './util'

// Galáxia: o vault como um disco de sistemas solares. O núcleo é o workspace; cada cliente é uma
// estrela com seu sistema (projetos orbitam o cliente, tasks orbitam o projeto). A animação é
// imperativa (um quadro = alguns setAttribute), então só zoom, pan e seleção passam pelo React.

const SPEEDS = [0.5, 1, 2] as const
const MARGIN = 1.1
const MIN_ZOOM = 0.6
const MAX_ZOOM = 14
/** Raio mínimo na tela (px): afastado, os corpos não somem, e o layout continua em unidades fixas. */
const MIN_PX = { center: 9, client: 6, project: 4.2, task: 3 } as const

const EMPTY_BOUNDS = { halfW: 70, halfH: 50 }

const orbitToolBtn =
  'h-8 shrink-0 border-0 bg-elevated hover:bg-panel focus-visible:relative focus-visible:z-10'
const orbitToolActive = 'bg-panel text-strong shadow-[inset_0_0_0_1px_var(--vy-strong)]'

interface Cam {
  k: number
  cx: number
  cy: number
}
interface Size {
  w: number
  h: number
}

const reducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** Altura do mundo visível no zoom 1: enquadra o disco inteiro. */
function fitHeight(b: Galaxy['bounds'], size: Size) {
  return Math.max(2 * b.halfH * MARGIN, (2 * b.halfW * MARGIN * size.h) / size.w)
}

function bodyLabel(b: Body) {
  const n = b.note
  if (!n) return 'Workspace'
  return `${n.code ? `${n.code} · ` : ''}${n.title}, ${typeLabel(n.type)}, ${statusLabel(n.status)}`
}

/** Núcleo: círculo vazado com mira e um anel pontilhado. */
function CoreMark({ r, s }: { r: number; s: number }) {
  return (
    <g fill="none" stroke="var(--vy-strong)" strokeWidth={s * 1.5}>
      <circle r={r} fill="var(--vy-bg)" />
      <path d={`M ${-r * 0.55} 0 H ${r * 0.55} M 0 ${-r * 0.55} V ${r * 0.55}`} strokeWidth={s} />
      <circle r={r * 1.45} strokeWidth={s} strokeDasharray={`${s} ${4 * s}`} opacity={0.7} />
    </g>
  )
}

/** Cliente: círculo vazado com ponto central e quatro marcas, como uma marca de topografia. */
function ClientMark({ r, s }: { r: number; s: number }) {
  const t = r * 0.42
  return (
    <g fill="none" stroke="var(--vy-strong)" strokeWidth={s * 1.4}>
      <circle r={r} fill="var(--vy-bg)" />
      <circle r={r * 0.2} fill="var(--vy-strong)" stroke="none" />
      <path
        d={`M 0 ${-r} V ${-r - t} M 0 ${r} V ${r + t} M ${-r} 0 H ${-r - t} M ${r} 0 H ${r + t}`}
        strokeWidth={s}
      />
    </g>
  )
}

/** Projeto: círculo vazado com linha do equador; o status é o traço (cheio, tracejado, meio…). */
function ProjectMark({ status, r, s }: { status: string | null; r: number; s: number }) {
  return (
    <g>
      <circle r={r + s} fill="var(--vy-bg)" />
      <path d={`M ${-r} 0 H ${r}`} stroke="var(--vy-faint)" strokeWidth={s} opacity={0.8} />
      <StatusShape status={status} cx={0} cy={0} r={r} sw={s * 1.6} />
    </g>
  )
}

/** Task: losango pequeno; o status é o preenchimento, como nos glifos do resto do app. */
function TaskMark({ status, r, s }: { status: string | null; r: number; s: number }) {
  const shape = glyphShape(status)
  const d = `M 0 ${-r} L ${r} 0 L 0 ${r} L ${-r} 0 Z`
  const w = s * 1.3
  const ink =
    shape === 'red'
      ? 'var(--vy-nasa)'
      : shape === 'ring' || shape === 'half' || shape === 'dashed'
        ? 'var(--vy-strong)'
        : 'var(--vy-faint)'
  if (shape === 'dot') return <circle r={r * 0.4} fill="var(--vy-faint)" />
  return (
    <g stroke={ink} strokeWidth={w} strokeLinejoin="miter">
      <path
        d={d}
        fill={shape === 'red' || shape === 'full-faint' ? ink : 'var(--vy-bg)'}
        strokeDasharray={shape === 'dashed' ? `${w * 1.5} ${w * 1.2}` : undefined}
      />
      {shape === 'half' && <path d={`M 0 ${-r} L ${-r} 0 L 0 ${r} Z`} fill={ink} stroke="none" />}
      {shape === 'struck' && <path d={`M ${-r * 1.2} ${r * 1.2} L ${r * 1.2} ${-r * 1.2}`} />}
    </g>
  )
}

export function GalaxiaView() {
  const { index } = useVault()
  const { active } = useWorkspace()
  const { open } = useNav()
  const [showClosed, setShowClosed] = useState(false)
  const galaxy = useMemo(
    () => (index ? layoutGalaxy(index, showClosed) : null),
    [index, showClosed],
  )

  const [playing, setPlaying] = useState(() => !reducedMotion())
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1)
  const [hovered, setHovered] = useState<number | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const [cam, setCam] = useState<Cam>({ k: 1, cx: 0, cy: 0 })
  const [size, setSize] = useState<Size>({ w: 800, h: 600 })

  const canvasRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const bodyEls = useRef<(SVGGElement | null)[]>([])
  const depthEls = useRef<(SVGGElement | null)[]>([])
  const labelEls = useRef<(SVGGElement | null)[]>([])
  const orbitEls = useRef<(SVGEllipseElement | null)[]>([])
  const tRef = useRef(0)
  /** relógio dos clientes: para enquanto há um sistema aberto, e retoma de onde parou */
  const cRef = useRef(0)
  const selectedRef = useRef<number | null>(null)
  const camRef = useRef(cam)
  const flight = useRef(0)
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const pos = useMemo(() => new Float64Array((galaxy?.bodies.length ?? 0) * 2), [galaxy])
  const depth = useMemo(() => new Float32Array(galaxy?.bodies.length ?? 0), [galaxy])

  useEffect(() => {
    camRef.current = cam
  }, [cam])
  useEffect(() => {
    selectedRef.current = selected
  }, [selected])
  useEffect(() => () => cancelAnimationFrame(flight.current), [])

  const place = useCallback(
    (t: number, tc: number) => {
      if (!galaxy) return
      positionsAt(galaxy, t, pos, depth, tc)
      galaxy.bodies.forEach((b, i) => {
        const at = `translate(${pos[i * 2]} ${pos[i * 2 + 1]})`
        bodyEls.current[i]?.setAttribute('transform', at)
        labelEls.current[i]?.setAttribute('transform', at)
        const d = depthEls.current[i]
        if (d && b.kind !== 'center' && b.kind !== 'client') {
          d.setAttribute('transform', `scale(${1 + 0.22 * depth[i]})`)
          d.setAttribute('opacity', String(0.74 + 0.26 * ((depth[i] + 1) / 2)))
        }
      })
      galaxy.orbits.forEach((o, j) => {
        const el = orbitEls.current[j]
        if (!el) return
        el.setAttribute('cx', String(pos[o.parent * 2]))
        el.setAttribute('cy', String(pos[o.parent * 2 + 1]))
      })
    },
    [galaxy, pos, depth],
  )

  // Apontar ou focar um corpo congela a órbita, senão o alvo foge do clique.
  const running = playing && hovered === null
  useEffect(() => {
    place(tRef.current, cRef.current)
    if (!running) return
    let raf = 0
    let last = performance.now()
    const frame = (now: number) => {
      const dt = ((now - last) / 1000) * speed
      tRef.current += dt
      if (selectedRef.current === null) cRef.current += dt
      last = now
      place(tRef.current, cRef.current)
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [place, running, speed])

  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) =>
      setSize({ w: Math.max(e.contentRect.width, 1), h: Math.max(e.contentRect.height, 1) }),
    )
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const bounds = galaxy?.bounds ?? EMPTY_BOUNDS
  const view = useMemo(() => {
    const h = fitHeight(bounds, size) / cam.k
    const w = (h * size.w) / size.h
    return { x: cam.cx - w / 2, y: cam.cy - h / 2, w, h, s: h / size.h }
  }, [cam, bounds, size])
  const s = view.s

  const flyTo = useCallback((to: Cam) => {
    cancelAnimationFrame(flight.current)
    if (reducedMotion()) {
      setCam(to)
      return
    }
    const from = camRef.current
    const t0 = performance.now()
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / 600)
      const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2
      setCam({
        k: from.k * Math.pow(to.k / from.k, e),
        cx: from.cx + (to.cx - from.cx) * e,
        cy: from.cy + (to.cy - from.cy) * e,
      })
      if (p < 1) flight.current = requestAnimationFrame(step)
    }
    flight.current = requestAnimationFrame(step)
  }, [])

  const fitAll = useCallback(() => {
    setSelected(null)
    flyTo({ k: 1, cx: 0, cy: 0 })
  }, [flyTo])

  const selectSystem = useCallback(
    (i: number) => {
      if (!galaxy) return
      const b = galaxy.bodies[i]
      // o cliente orbita o núcleo: a câmera vai para onde ele está agora (e ele para enquanto aberto)
      const cx = pos[i * 2]
      const cy = pos[i * 2 + 1]
      const needH = Math.max(
        2 * (b.ext * TILT + b.size * 2) * 1.25,
        (2 * b.ext * 1.25 * size.h) / size.w,
      )
      const k = Math.min(7, Math.max(MIN_ZOOM, fitHeight(galaxy.bounds, size) / needH))
      setSelected(i)
      flyTo({ k, cx, cy })
    },
    [galaxy, size, flyTo, pos],
  )

  const zoomAt = useCallback(
    (factor: number, px: number, py: number) => {
      cancelAnimationFrame(flight.current)
      setCam((c) => {
        const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, c.k * factor))
        const f = c.k / k
        // mantém o ponto sob o cursor parado: px, py em fração do canvas (0..1)
        const h0 = fitHeight(bounds, size) / c.k
        const w0 = (h0 * size.w) / size.h
        const wx = c.cx - w0 / 2 + px * w0
        const wy = c.cy - h0 / 2 + py * h0
        return { k, cx: wx + (c.cx - wx) * f, cy: wy + (c.cy - wy) * f }
      })
    },
    [bounds, size],
  )

  useEffect(() => {
    const el = svgRef.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      zoomAt(
        Math.exp(-e.deltaY * 0.0015),
        (e.clientX - r.left) / r.width,
        (e.clientY - r.top) / r.height,
      )
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [zoomAt, galaxy])

  const stars = useMemo(() => {
    const rnd = mulberry32(20260101)
    const R = Math.max(bounds.halfW, bounds.halfH * 1.4) * 3.4
    return Array.from({ length: 130 }, () => ({
      x: (rnd() * 2 - 1) * R,
      y: (rnd() * 2 - 1) * R * 0.8,
      r: 0.5 + rnd() * rnd() * 1.1,
      o: 0.12 + rnd() * 0.38,
    }))
  }, [bounds])

  const systems = useMemo(() => {
    if (!galaxy) return []
    return galaxy.bodies
      .map((b, i) => ({ b, i }))
      .filter(({ b }) => b.kind === 'client')
      .map(({ b, i }) => {
        const mine = galaxy.bodies.filter((x) => x.system === i)
        return {
          i,
          b,
          projects: mine.filter((x) => x.kind === 'project').length,
          tasks: mine.reduce(
            (n, x) => n + (x.kind === 'project' ? (x.progress?.total ?? 0) : 0),
            0,
          ),
          blocked: mine.filter((x) => x.kind === 'task' && x.note?.status === 'blocked').length,
        }
      })
  }, [galaxy])

  if (!galaxy || !active) return null
  const { bodies, orbits, counts } = galaxy
  const info = hovered !== null ? bodies[hovered] : null
  const sel = selected !== null ? systems.find((x) => x.i === selected) : undefined
  const blockedBy = new Map(systems.map((x) => [x.i, x.blocked]))

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.key === 'p' || e.key === 'P') && !e.metaKey && !e.ctrlKey) {
      e.preventDefault()
      setPlaying((v) => !v)
    } else if (e.key === 'Escape' && selected !== null) {
      fitAll()
    }
  }
  const look = (b: Body, i: number) => {
    const interactive = b.kind !== 'center'
    const r = Math.max(b.size, MIN_PX[b.kind] * s)
    const dim = selected !== null && b.kind !== 'center' && b.system !== selected
    const inSystem = selected !== null && b.system === selected
    const showLabel =
      i === hovered ||
      b.kind === 'center' ||
      b.kind === 'client' ||
      (!dim &&
        ((b.kind === 'project' && b.size / s >= (inSystem ? 2.6 : 24)) ||
          (b.kind === 'task' && b.size / s >= 22)))
    const label =
      b.kind === 'center'
        ? active.repo
        : b.kind === 'client'
          ? b.note!.title
          : b.kind === 'project' && b.progress && b.progress.total > 0
            ? `${b.note!.code ?? b.note!.title}  ${b.progress.done}/${b.progress.total}`
            : (b.note!.code ?? b.note!.title)
    return { interactive, r, dim, showLabel, label }
  }
  const openBody = (b: Body) => b.note && open(noteId(b.note.path))
  const activate = (b: Body, i: number) => (b.kind === 'client' ? selectSystem(i) : openBody(b))

  return (
    <div className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)]" onKeyDown={onKey}>
      <div className="grid gap-3 px-4 pt-6 pb-3 sm:px-10 sm:pt-[30px]">
        <ViewHeader
          meta={[
            'Galáxia',
            `${counts.clients} clientes`,
            `${counts.projects} projetos`,
            `${counts.tasks} tasks`,
          ]}
          title="Galáxia do vault"
        />
        <div
          className="flex min-h-8 w-full flex-wrap items-stretch divide-x divide-line border border-line sm:flex-nowrap"
          role="toolbar"
          aria-label="Controles da órbita"
        >
          <Button
            className={cn(orbitToolBtn, 'gap-1.5 px-3')}
            onClick={() => setPlaying((v) => !v)}
            aria-pressed={!playing}
            data-testid="galaxy-toggle"
          >
            <Icon name={playing ? 'pause' : 'play'} size={14} />
            {playing ? 'Pausar' : 'Retomar'}
          </Button>
          {SPEEDS.map((v) => (
            <Button
              key={v}
              className={cn(
                orbitToolBtn,
                'min-w-9 px-2.5 tabular-nums',
                speed === v ? orbitToolActive : 'text-secondary',
              )}
              aria-pressed={speed === v}
              aria-label={`Velocidade ${v}×`}
              onClick={() => setSpeed(v)}
            >
              {v}×
            </Button>
          ))}
          <Button
            className={cn(
              orbitToolBtn,
              'gap-1.5 px-3',
              showClosed ? orbitToolActive : 'text-secondary',
            )}
            aria-pressed={showClosed}
            onClick={() => setShowClosed((v) => !v)}
            data-testid="galaxy-closed"
            title="Tasks concluídas viram o arco de progresso do projeto; mostre-as como bolinhas se quiser"
          >
            <Icon name={showClosed ? 'eye' : 'eye-off'} size={14} />
            Concluídas
          </Button>
          <Button
            className={orbitToolBtn}
            size="icon"
            aria-label="Afastar"
            onClick={() => zoomAt(1 / 1.5, 0.5, 0.5)}
          >
            <Icon name="zoom-out" />
          </Button>
          <Button
            className={orbitToolBtn}
            size="icon"
            aria-label="Aproximar"
            onClick={() => zoomAt(1.5, 0.5, 0.5)}
          >
            <Icon name="zoom-in" />
          </Button>
          <Button className={orbitToolBtn} size="icon" aria-label="Enquadrar tudo" onClick={fitAll}>
            <Icon name="fit" />
          </Button>
          <span
            className="flex min-w-0 flex-1 basis-full items-center px-3 py-1.5 text-small text-faint sm:basis-auto sm:justify-end sm:py-0"
            role="status"
          >
            {playing ? (running ? 'Em órbita' : 'Congelada ao apontar') : 'Pausada'} · P pausa
          </span>
        </div>
      </div>

      <div ref={canvasRef} className="relative min-h-0 overflow-hidden border-t bg-bg">
        <svg
          ref={svgRef}
          viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
          className="absolute inset-0 size-full cursor-grab touch-none select-none"
          role="group"
          aria-label="Galáxia do vault: clientes, projetos e tasks em órbita"
          data-testid="galaxy"
          onPointerDown={(e) => {
            if ((e.target as Element).closest('[data-body]')) return
            cancelAnimationFrame(flight.current)
            drag.current = { x: e.clientX, y: e.clientY, moved: false }
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            const d = drag.current
            if (!d) return
            const dx = e.clientX - d.x
            const dy = e.clientY - d.y
            if (Math.abs(dx) + Math.abs(dy) > 0) d.moved = true
            drag.current = { x: e.clientX, y: e.clientY, moved: d.moved }
            setCam((c) => ({ ...c, cx: c.cx - dx * s, cy: c.cy - dy * s }))
          }}
          onPointerUp={() => {
            if (drag.current && !drag.current.moved) setSelected(null)
            drag.current = null
          }}
          onPointerCancel={() => (drag.current = null)}
        >
          <g pointerEvents="none" fill="var(--vy-strong)">
            {stars.map((st, i) => (
              <circle key={i} cx={st.x} cy={st.y} r={st.r * s} opacity={st.o} />
            ))}
          </g>
          <g pointerEvents="none" fill="none" stroke="var(--vy-orbit)" strokeDasharray="1 5">
            {[2.4].map((m) => (
              <ellipse
                key={m}
                rx={SIZE.center * m}
                ry={SIZE.center * m * TILT}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </g>

          {orbits.map((o, j) => (
            <ellipse
              key={j}
              ref={(el) => {
                orbitEls.current[j] = el
                if (el) {
                  el.setAttribute('cx', String(pos[o.parent * 2]))
                  el.setAttribute('cy', String(pos[o.parent * 2 + 1]))
                }
              }}
              rx={o.r}
              ry={o.r * TILT}
              fill="none"
              stroke="var(--vy-orbit)"
              strokeDasharray={bodies[o.parent].kind === 'client' ? '2 4' : '1 4'}
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
              className="transition-opacity duration-300"
              opacity={selected !== null && o.system !== selected ? 0.15 : 1}
            />
          ))}

          {bodies.map((b, i) => {
            const { interactive, r, dim } = look(b, i)
            return (
              <g
                key={b.id}
                ref={(el) => {
                  bodyEls.current[i] = el
                  if (el) el.setAttribute('transform', `translate(${pos[i * 2]} ${pos[i * 2 + 1]})`)
                }}
                className={cn(
                  'group transition-opacity duration-300 outline-none',
                  dim && 'opacity-25',
                )}
                {...(interactive
                  ? {
                      'data-body': i,
                      role: 'button',
                      tabIndex: 0,
                      'aria-label': bodyLabel(b),
                      onClick: () => activate(b, i),
                      onKeyDown: (e: KeyboardEvent) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          e.stopPropagation()
                          activate(b, i)
                        }
                      },
                      onPointerEnter: () => setHovered(i),
                      onPointerLeave: () => setHovered((h) => (h === i ? null : h)),
                      onFocus: () => setHovered(i),
                      onBlur: () => setHovered((h) => (h === i ? null : h)),
                    }
                  : {})}
              >
                {interactive && <circle r={r + 6 * s} fill="transparent" />}
                <g
                  ref={(el) => {
                    depthEls.current[i] = el
                  }}
                >
                  {b.kind === 'center' && <CoreMark r={r} s={s} />}
                  {b.kind === 'client' && (
                    <>
                      <ClientMark r={r} s={s} />
                      {(blockedBy.get(i) ?? 0) > 0 && (
                        <circle
                          cx={r * 0.78}
                          cy={-r * 0.78}
                          r={Math.max(r * 0.2, 1.9 * s)}
                          fill="var(--vy-nasa)"
                          stroke="var(--vy-bg)"
                          strokeWidth={s}
                        />
                      )}
                      {i === selected && (
                        <circle
                          r={r * 1.9}
                          fill="none"
                          stroke="var(--vy-strong)"
                          strokeWidth={s}
                          strokeDasharray={`${3 * s} ${3 * s}`}
                        />
                      )}
                    </>
                  )}
                  {b.kind === 'project' && <ProjectMark status={b.note!.status} r={r} s={s} />}
                  {b.kind === 'task' && <TaskMark status={b.note!.status} r={r} s={s} />}
                </g>
                {interactive && (
                  <circle
                    r={r + 5 * s}
                    fill="none"
                    stroke="var(--vy-strong)"
                    strokeWidth={s * 1.2}
                    className="opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
                  />
                )}
              </g>
            )
          })}
          <g pointerEvents="none">
            {bodies.map((b, i) => {
              const { r, dim, showLabel, label } = look(b, i)
              if (!showLabel) return null
              return (
                <g
                  key={b.id}
                  ref={(el) => {
                    labelEls.current[i] = el
                    if (el)
                      el.setAttribute('transform', `translate(${pos[i * 2]} ${pos[i * 2 + 1]})`)
                  }}
                  className={cn('transition-opacity duration-300', dim && 'opacity-25')}
                >
                  <text
                    x={b.kind === 'center' || b.kind === 'project' ? 0 : r + 8 * s}
                    y={b.kind === 'center' ? r + 18 * s : b.kind === 'project' ? r + 15 * s : s * 4}
                    textAnchor={b.kind === 'center' || b.kind === 'project' ? 'middle' : 'start'}
                    fontSize={s * (b.kind === 'task' ? 10.5 : 12.5)}
                    fill={b.kind === 'task' ? 'var(--vy-secondary)' : 'var(--vy-strong)'}
                    stroke="var(--vy-bg)"
                    strokeWidth={s * 3.5}
                    paintOrder="stroke"
                    className={
                      b.kind === 'client' || b.kind === 'center' ? 'font-sans' : 'font-mono'
                    }
                    fontWeight={b.kind === 'client' || b.kind === 'center' ? 600 : 400}
                  >
                    {label}
                  </text>
                </g>
              )
            })}
          </g>
        </svg>

        {(info?.note || sel) && (
          <div
            className="pointer-events-none absolute top-3 left-3 max-w-[min(340px,calc(100%-1.5rem))] border bg-elevated px-3.5 py-3 text-ui shadow-layer"
            aria-live="polite"
          >
            {info?.note ? (
              <div className="grid gap-1">
                <span className="label-caps">{typeLabel(info.note.type)}</span>
                <span className="flex items-center gap-2 text-strong">
                  <StatusGlyph status={info.note.status} size={12} />
                  <span className="font-mono text-small">{info.note.code ?? '—'}</span>
                  <span className="truncate">{statusLabel(info.note.status)}</span>
                </span>
                <span className="text-strong">{info.note.title}</span>
                {info.progress && info.progress.total > 0 && (
                  <span className="text-small text-secondary">
                    <span className="font-mono">
                      {info.progress.done}/{info.progress.total}
                    </span>{' '}
                    tasks concluídas
                  </span>
                )}
                <span className="text-small text-faint">
                  {info.kind === 'client' ? 'Clique para entrar no sistema' : 'Clique para abrir'}
                </span>
              </div>
            ) : sel ? (
              <div className="grid gap-1.5">
                <span className="label-caps">Sistema</span>
                <span className="text-strong">{sel.b.note!.title}</span>
                <span className="text-small text-secondary">
                  {sel.projects} projetos · {sel.tasks} tasks
                  {sel.blocked > 0 && <span className="text-nasa"> · {sel.blocked} bloq.</span>}
                </span>
                <span className="flex items-center gap-3">
                  <Button className="pointer-events-auto" onClick={() => openBody(sel.b)}>
                    Abrir cliente
                  </Button>
                  <span className="text-small text-faint">Esc volta à galáxia</span>
                </span>
              </div>
            ) : null}
          </div>
        )}

        <div className="absolute bottom-3 left-3 max-w-[min(300px,calc(100%-1.5rem))] border bg-elevated px-3 py-2.5 text-ui shadow-layer">
          <p className="pb-1.5 label-caps">Legenda</p>
          <ul className="grid gap-0.5 text-small text-secondary">
            <li className="flex items-center gap-2 py-0.5">
              <svg width="28" height="16" viewBox="-14 -8 28 16" aria-hidden="true">
                <ClientMark r={4.4} s={0.5} />
              </svg>
              Cliente
            </li>
            <li className="flex items-center gap-2 py-0.5">
              <svg width="28" height="16" viewBox="-14 -8 28 16" aria-hidden="true">
                <ProjectMark status="in_review" r={4.6} s={0.5} />
              </svg>
              Projeto; o rótulo mostra tasks concluídas
            </li>
            <li className="flex items-center gap-2 py-0.5">
              <svg width="28" height="16" viewBox="-14 -8 28 16" aria-hidden="true">
                <TaskMark status="in_progress" r={3.4} s={0.5} />
              </svg>
              Task em aberto; o preenchimento é o status
            </li>
          </ul>
        </div>

        <aside className="absolute top-3 right-3 hidden max-h-[calc(100%-1.5rem)] w-60 overflow-y-auto border bg-elevated text-ui shadow-layer sm:block">
          <p className="px-3 pt-2.5 pb-1.5 label-caps">Sistemas</p>
          {systems.length === 0 && (
            <p className="px-3 pb-3 text-small text-faint">Nenhum cliente no vault.</p>
          )}
          {systems.map(({ i, b, projects, tasks, blocked }) => (
            <button
              key={b.id}
              className={cn(
                'grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-2 border-t px-3 py-2 text-left hover:bg-panel',
                i === selected && 'bg-panel shadow-[inset_3px_0_0_var(--vy-strong)]',
              )}
              onClick={() => selectSystem(i)}
              aria-pressed={i === selected}
            >
              <span className="truncate text-strong">{b.note!.title}</span>
              <span className="text-meta text-faint">
                <span className="font-mono">{projects}</span> proj ·{' '}
                <span className="font-mono">{tasks}</span> tasks
                {blocked > 0 && <span className="text-nasa"> · {blocked}</span>}
              </span>
            </button>
          ))}
          {selected !== null && (
            <button
              className="flex w-full items-center gap-2 border-t px-3 py-2 text-left text-secondary hover:bg-panel hover:text-strong"
              onClick={fitAll}
            >
              <Icon name="fit" size={14} />
              Ver toda a galáxia
            </button>
          )}
        </aside>
      </div>
    </div>
  )
}
