import { describe, expect, it } from 'vitest'
import { fixtureFiles } from '../../../testing/vault-files'
import { buildVaultIndex } from '@/vault/vault-index'
import { layoutGalaxy, positionsAt } from './layout'

/** Vault sintético: n clientes, cada um com `projects` projetos de `tasks` tasks. */
function synthetic(n: number, projects: number, tasks: number) {
  const files = new Map<string, string | null>()
  for (let c = 1; c <= n; c++) {
    const cc = `C${String(c).padStart(3, '0')}`
    files.set(
      `Clientes/${cc} - Cliente ${c}.md`,
      `---\ncode: ${cc}\ntype: company\nstatus: active\n---\n`,
    )
    for (let p = 1; p <= projects; p++) {
      const pc = `X${c}-P${String(p).padStart(3, '0')}`
      const ppath = `Projetos/${c}/${pc} - Projeto`
      files.set(
        `${ppath}/${pc} - Projeto.md`,
        `---\ncode: ${pc}\ntype: project\nstatus: active\nclient: "[[Clientes/${cc} - Cliente ${c}]]"\n---\n`,
      )
      for (let t = 1; t <= tasks; t++) {
        const tc = `X${c}-T${p}${String(t).padStart(3, '0')}`
        files.set(
          `${ppath}/Tasks/${tc} - Task/${tc} - Task.md`,
          `---\ncode: ${tc}\ntype: task\nstatus: ready\nproject: "[[${ppath}/${pc} - Projeto]]"\n---\n`,
        )
      }
    }
  }
  return buildVaultIndex(files)
}

describe('layout da galáxia', () => {
  it('o vault sintético vira estrela, cliente, projeto e tasks', () => {
    const g = layoutGalaxy(buildVaultIndex(fixtureFiles()))
    expect(g.counts).toEqual({ clients: 1, projects: 1, tasks: 6 })
    expect(g.bodies[0].kind).toBe('center')
    const client = g.bodies.findIndex((b) => b.kind === 'client')
    const project = g.bodies.findIndex((b) => b.kind === 'project')
    expect(g.bodies[project].parent).toBe(client)
    expect(g.bodies.filter((b) => b.kind === 'task').every((b) => b.parent === project)).toBe(true)
  })

  it('pais vêm antes dos filhos e o resultado é determinístico', () => {
    const idx = synthetic(3, 2, 5)
    const a = layoutGalaxy(idx)
    expect(a.bodies.every((b, i) => b.parent < i)).toBe(true)
    expect(layoutGalaxy(idx)).toEqual(a)
  })

  it('só cliente, projeto e task viram corpos; o resto do vault não entra', () => {
    const g = layoutGalaxy(buildVaultIndex(fixtureFiles()))
    expect(new Set(g.bodies.map((b) => b.kind))).toEqual(
      new Set(['center', 'client', 'project', 'task']),
    )
    const ids = g.bodies.filter((b) => b.note).map((b) => b.note!.path)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('tasks concluídas só entram como bolinhas quando pedido, e sempre contam no progresso', () => {
    const idx = buildVaultIndex(fixtureFiles())
    const all = layoutGalaxy(idx, true)
    const open = layoutGalaxy(idx, false)
    const tasks = (g: typeof all) => g.bodies.filter((b) => b.kind === 'task').length
    expect(tasks(open)).toBeLessThan(tasks(all))
    const project = (g: typeof all) => g.bodies.find((b) => b.kind === 'project')!
    expect(project(open).progress).toEqual(project(all).progress)
    expect(project(all).progress!.total).toBe(tasks(all))
  })

  it('vault sem clientes só tem o núcleo', () => {
    const g = layoutGalaxy(buildVaultIndex(new Map()))
    expect(g.bodies).toHaveLength(1)
    expect(g.bounds.halfW).toBeGreaterThan(0)
  })

  it('os clientes orbitam o núcleo, em anéis, e os sistemas nunca se sobrepõem', () => {
    const g = layoutGalaxy(synthetic(9, 2, 6))
    const cs = g.bodies.filter((b) => b.kind === 'client')
    expect(cs.every((c) => c.parent === 0 && c.omega > 0)).toBe(true)
    // órbitas mais internas giram mais rápido
    const sorted = [...cs].sort((a, b) => a.orbit - b.orbit)
    expect(sorted[0].omega).toBeGreaterThanOrEqual(sorted[sorted.length - 1].omega)
    expect(new Set(cs.map((c) => c.orbit)).size).toBeLessThan(cs.length + 1)
    for (const t of [0, 40, 333, 5000]) {
      const at = cs.map((c) => [
        c.orbit * Math.cos(c.phase + c.omega * t),
        c.orbit * Math.sin(c.phase + c.omega * t),
      ])
      for (let i = 0; i < cs.length; i++)
        for (let j = i + 1; j < cs.length; j++)
          expect(Math.hypot(at[i][0] - at[j][0], at[i][1] - at[j][1])).toBeGreaterThan(
            cs[i].ext + cs[j].ext,
          )
    }
  })

  it('o relógio dos clientes é separado: parado, só eles ficam no lugar', () => {
    const g = layoutGalaxy(buildVaultIndex(fixtureFiles()))
    const a = positionsAt(g, 0, undefined, undefined, 0)
    const b = positionsAt(g, 50, undefined, undefined, 0)
    const client = g.bodies.findIndex((x) => x.kind === 'client')
    const task = g.bodies.findIndex((x) => x.kind === 'task')
    expect([b[client * 2], b[client * 2 + 1]]).toEqual([a[client * 2], a[client * 2 + 1]])
    expect([b[task * 2], b[task * 2 + 1]]).not.toEqual([a[task * 2], a[task * 2 + 1]])
  })

  it('nenhum corpo encosta em outro na tela, em nenhum instante, e tudo cabe no disco', () => {
    const g = layoutGalaxy(synthetic(5, 3, 14))
    const out = new Float64Array(g.bodies.length * 2)
    for (const t of [0, 7, 31.5, 120, 1000]) {
      positionsAt(g, t, out)
      for (let i = 0; i < g.bodies.length; i++) {
        expect(Math.abs(out[i * 2]) + g.bodies[i].size).toBeLessThanOrEqual(g.bounds.halfW + 1e-6)
        expect(Math.abs(out[i * 2 + 1]) + g.bodies[i].size).toBeLessThanOrEqual(
          g.bounds.halfH + 1e-6,
        )
        for (let j = i + 1; j < g.bodies.length; j++) {
          // pai e filho podem ficar próximos por definição (a órbita já os separa)
          if (g.bodies[j].parent === i || g.bodies[i].parent === j) continue
          const sep = Math.hypot(out[i * 2] - out[j * 2], out[i * 2 + 1] - out[j * 2 + 1])
          expect(sep).toBeGreaterThan(g.bodies[i].size + g.bodies[j].size)
        }
      }
    }
  })
})
