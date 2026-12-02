import { byCode, queryNotes, type Note, type VaultIndex } from '@/vault/vault-index'

// Galáxia do vault: o workspace é o núcleo; cada cliente orbita o núcleo com seu sistema (projetos
// orbitam o cliente, tasks orbitam o projeto). Os clientes ficam em anéis concêntricos: os do mesmo
// anel giram juntos, então nunca se aproximam, e cada anel tem a sua faixa de raio. O disco é visto
// inclinado (TILT). O layout é determinístico e calculado no plano; a inclinação só comprime o
// eixo y, e as folgas já a levam em conta, então nada se sobrepõe em instante algum.

export type BodyKind = 'center' | 'client' | 'project' | 'task'

export interface Body {
  id: string
  kind: BodyKind
  note: Note | null
  /** índice do corpo que ele orbita; -1 para o núcleo */
  parent: number
  /** índice do cliente dono do sistema (o próprio, para o cliente); -1 para o núcleo */
  system: number
  /** raio do corpo */
  size: number
  /** raio da órbita em torno do pai */
  orbit: number
  /** velocidade angular em rad/s */
  omega: number
  phase: number
  /** raio do sistema que ele carrega (corpo + tudo que orbita); só cliente e projeto */
  ext: number
  /** tasks concluídas ou canceladas / total do projeto, incluindo as que não aparecem como bolinha */
  progress?: { done: number; total: number }
}

export interface Orbit {
  parent: number
  system: number
  r: number
}

export interface Galaxy {
  /** pais sempre antes dos filhos */
  bodies: Body[]
  orbits: Orbit[]
  /** meia largura e meia altura (já inclinada) do disco, para enquadrar */
  bounds: { halfW: number; halfH: number }
  counts: { clients: number; projects: number; tasks: number }
}

/** Tasks nesses status não pedem atenção; viram progresso do projeto em vez de bolinha. */
export const CLOSED = new Set(['done', 'cancelled'])

export const TILT = 0.66
export const SIZE: Record<BodyKind, number> = { center: 16, client: 10, project: 6.5, task: 3.6 }

// A inclinação encolhe as distâncias verticais em TILT, então o espaço entre corpos é medido já
// compensado (Z), para que na tela eles continuem sem se tocar.
const Z = 1 / TILT
const GAP = SIZE.task * 2 * Z * 0.7
const STEP = SIZE.task * 2 * Z * 1.12
const PAD = 14

/** Velocidade angular: órbitas menores giram mais rápido (aprox. 3ª lei de Kepler). */
const omegaAt = (r: number, scale: number) => scale * Math.pow(30 / r, 1.5)
const SPEED = { project: 0.3, task: 0.6 }

/** Clientes giram devagar: mais perto do núcleo, mais rápido (aprox. 1/r^0,8). */
const clientOmega = (r: number) => 0.08 * Math.pow(60 / r, 0.8)

function hashPhase(key: string) {
  let h = 2166136261
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619)
  return ((h >>> 0) / 4294967296) * Math.PI * 2
}

/** Distribui n tasks em anéis concêntricos de capacidade crescente. */
function ringsFor(n: number, innerR: number) {
  const rings: { r: number; count: number }[] = []
  let left = n
  for (let k = 0; left > 0; k++) {
    const r = innerR + k * STEP
    const count = Math.min(left, Math.max(3, Math.floor((2 * Math.PI * r) / STEP)))
    rings.push({ r, count })
    left -= count
  }
  return rings
}

/** Empilha sistemas em faixas radiais: cada um ocupa [r - ext, r + ext], com folga entre eles. */
function stack(exts: number[], start: number) {
  const radii: number[] = []
  let edge = start
  for (const ext of exts) {
    radii.push(edge + ext)
    edge += ext * 2 + GAP
  }
  return { radii, outer: exts.length ? edge - GAP : start }
}

/**
 * Distribui os sistemas (círculos de raio `ext`) em anéis em volta do núcleo. Os de um anel giram
 * juntos, então o ângulo entre vizinhos é fixo: ele é escolhido para a corda entre os centros ser
 * pelo menos ext + ext + PAD. Cada anel ocupa uma faixa de raio só dele, com folga já compensada
 * pela inclinação.
 */
function ringPack(exts: number[], coreR: number) {
  const left = exts.map((_, i) => i).sort((a, b) => exts[b] - exts[a] || a - b)
  const out = new Array<{ r: number; theta: number }>(exts.length)
  const gapBand = PAD * Z
  let edge = coreR
  let ringNo = 0
  while (left.length) {
    const e0 = exts[left[0]]
    const R = edge + gapBand + e0
    const gap = (a: number, b: number) => {
      const x = (exts[a] + exts[b] + PAD) / (2 * R)
      return x > 1 ? Infinity : 2 * Math.asin(x)
    }
    const need = (list: number[]) =>
      list.length < 2 ? 0 : list.reduce((t, a, k) => t + gap(a, list[(k + 1) % list.length]), 0)
    const items = [left[0]]
    for (const c of left.slice(1)) if (need([...items, c]) <= Math.PI * 2) items.push(c)
    // sobra de ângulo repartida igualmente entre os vãos
    const slack = items.length < 2 ? 0 : (Math.PI * 2 - need(items)) / items.length
    let theta = ringNo * 0.9
    items.forEach((a, k) => {
      out[a] = { r: R, theta }
      if (items.length > 1) theta += gap(a, items[(k + 1) % items.length]) + slack
    })
    for (const a of items) left.splice(left.indexOf(a), 1)
    edge = R + e0
    ringNo++
  }
  return { out, outer: edge }
}

/** `showClosed`: inclui as tasks encerradas como bolinhas (por padrão elas só contam no progresso). */
export function layoutGalaxy(index: VaultIndex, showClosed = true): Galaxy {
  const bodies: Body[] = [
    {
      id: 'center',
      kind: 'center',
      note: null,
      parent: -1,
      system: -1,
      size: SIZE.center,
      orbit: 0,
      omega: 0,
      phase: 0,
      ext: SIZE.center,
    },
  ]
  const orbits: Orbit[] = []
  const tasks = queryNotes(index, { type: 'task' })
  const projects = queryNotes(index, { type: 'project' })
  const clients = queryNotes(index, { type: ['company', 'individual'] }).sort(byCode)

  const projectPlan = (p: Note) => {
    const all = tasks.filter((t) => t.project === p.path).sort(byCode)
    const mine = showClosed ? all : all.filter((t) => !CLOSED.has(t.status ?? ''))
    const rings = ringsFor(mine.length, SIZE.project + GAP + SIZE.task)
    const ext = rings.length ? rings[rings.length - 1].r + SIZE.task : SIZE.project
    const done = all.filter((t) => CLOSED.has(t.status ?? '')).length
    return { note: p, tasks: mine, rings, ext, progress: { done, total: all.length } }
  }
  const clientPlan = (c: Note) => {
    const plans = projects
      .filter((p) => p.client === c.path)
      .sort(byCode)
      .map(projectPlan)
    const { radii, outer } = stack(
      plans.map((p) => p.ext),
      SIZE.client + GAP,
    )
    return { note: c, plans, radii, ext: plans.length ? outer : SIZE.client }
  }

  const clientPlans = clients.map(clientPlan)
  const { out: slots, outer: clientsOuter } = ringPack(
    clientPlans.map((c) => c.ext),
    SIZE.center * Z + 8,
  )
  for (const r of new Set(slots.map((x) => x.r))) orbits.push({ parent: 0, system: -1, r })

  clientPlans.forEach((cp, ci) => {
    const clientIdx = bodies.length
    const { r: R, theta } = slots[ci]
    bodies.push({
      id: cp.note.path,
      kind: 'client',
      note: cp.note,
      parent: 0,
      system: clientIdx,
      size: SIZE.client,
      orbit: R,
      omega: clientOmega(R),
      phase: theta,
      ext: cp.ext,
    })
    cp.plans.forEach((pp, pi) => {
      const projectIdx = bodies.length
      const pr = cp.radii[pi]
      orbits.push({ parent: clientIdx, system: clientIdx, r: pr })
      bodies.push({
        id: pp.note.path,
        kind: 'project',
        note: pp.note,
        parent: clientIdx,
        system: clientIdx,
        size: SIZE.project,
        orbit: pr,
        omega: omegaAt(pr, SPEED.project),
        phase: hashPhase(pp.note.path),
        ext: pp.ext,
        progress: pp.progress,
      })
      let next = 0
      const offset = hashPhase(`${pp.note.path}#tasks`)
      for (const ring of pp.rings) {
        orbits.push({ parent: projectIdx, system: clientIdx, r: ring.r })
        for (let i = 0; i < ring.count; i++) {
          const t = pp.tasks[next++]
          bodies.push({
            id: t.path,
            kind: 'task',
            note: t,
            parent: projectIdx,
            system: clientIdx,
            size: SIZE.task,
            orbit: ring.r,
            omega: omegaAt(ring.r, SPEED.task),
            phase: offset + (2 * Math.PI * i) / ring.count,
            ext: SIZE.task,
          })
        }
      }
    })
  })

  // o disco inteiro cabe num círculo de raio `clientsOuter` (plano) e vira elipse na tela
  const halfW = Math.max(70, clientsOuter + SIZE.task)
  const halfH = Math.max(50, clientsOuter * TILT + SIZE.task * 2)
  const count = (k: BodyKind) => bodies.filter((b) => b.kind === k).length
  return {
    bodies,
    orbits,
    bounds: { halfW, halfH },
    counts: { clients: count('client'), projects: count('project'), tasks: tasks.length },
  }
}

/**
 * Posição de cada corpo no instante t (segundos), já inclinada, em `out` = [x0, y0, x1, y1, …].
 * `depth[i]` vai de -1 (atrás do pai) a 1 (na frente), para dar profundidade.
 */
export function positionsAt(
  g: Galaxy,
  t: number,
  out: Float64Array = new Float64Array(g.bodies.length * 2),
  depth?: Float32Array,
  /** relógio dos clientes, separado para poder parar só eles (ao entrar num sistema) */
  tc = t,
) {
  for (let i = 0; i < g.bodies.length; i++) {
    const b = g.bodies[i]
    if (b.parent < 0) {
      out[i * 2] = 0
      out[i * 2 + 1] = 0
      if (depth) depth[i] = 0
      continue
    }
    const a = b.phase + b.omega * (b.kind === 'client' ? tc : t)
    const s = Math.sin(a)
    out[i * 2] = out[b.parent * 2] + b.orbit * Math.cos(a)
    out[i * 2 + 1] = out[b.parent * 2 + 1] + b.orbit * s * TILT
    if (depth) depth[i] = s
  }
  return out
}
