import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fixtureFiles } from '../../../testing/vault-files'
import { buildVaultIndex } from '@/vault/vault-index'

const index = buildVaultIndex(fixtureFiles())
const open = vi.fn()

vi.mock('@/vault/vault-context', () => ({
  useVault: () => ({ index, commit: 'x', loading: false }),
}))
vi.mock('@/shell/nav', () => ({ useNav: () => ({ open }) }))
vi.mock('@/workspace/workspace-context', () => ({
  useWorkspace: () => ({ active: { id: 'ws', repo: 'acme/vault', branch: 'main' } }),
}))

const { GalaxiaView } = await import('./galaxia-view')

const transformOf = (el: Element) => el.closest('g')!.getAttribute('transform')

describe('view Galáxia', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    open.mockClear()
  })

  it('só as tasks em aberto viram bolinhas; as concluídas entram pelo botão e contam no progresso', () => {
    render(<GalaxiaView />)
    const tasks = () =>
      screen
        .getAllByRole('button')
        .filter((b) => /, Task,/.test(b.getAttribute('aria-label') ?? ''))
    const abertas = tasks().length
    expect(abertas).toBeLessThan(6)
    fireEvent.click(screen.getByTestId('galaxy-closed'))
    expect(screen.getByTestId('galaxy-closed')).toHaveAttribute('aria-pressed', 'true')
    expect(tasks()).toHaveLength(6)
  })

  it('desenha cliente, projeto e tasks como corpos que abrem a nota', () => {
    render(<GalaxiaView />)
    fireEvent.click(screen.getByTestId('galaxy-closed'))
    const task = screen.getByRole('button', { name: /AC-T001 · Login de clientes/ })
    fireEvent.click(task)
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/^n:.*AC-T001/))
  })

  it('clicar no cliente entra no sistema; Esc volta; a lista de sistemas faz o mesmo', () => {
    render(<GalaxiaView />)
    const client = screen.getByRole('button', { name: /C001 · Acme/ })
    fireEvent.click(client)
    expect(open).not.toHaveBeenCalled()
    expect(screen.getByText('Sistema')).toBeInTheDocument()
    expect(screen.getByText(/1 projetos · 6 tasks/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Abrir cliente' }))
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/^n:Clientes\/C001/))
    fireEvent.keyDown(client, { key: 'Escape' })
    expect(screen.queryByText('Sistema')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Acme.*proj/ }))
    expect(screen.getByText('Sistema')).toBeInTheDocument()
  })

  it('a órbita anda, pausa e retoma', () => {
    render(<GalaxiaView />)
    fireEvent.click(screen.getByTestId('galaxy-closed'))
    const task = screen.getByRole('button', { name: /AC-T001 · Login de clientes/ })
    const t0 = transformOf(task)
    act(() => void vi.advanceTimersByTime(500))
    const t1 = transformOf(task)
    expect(t1).not.toBe(t0)

    const toggle = screen.getByTestId('galaxy-toggle')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(toggle).toHaveTextContent('Retomar')
    const frozen = transformOf(task)
    act(() => void vi.advanceTimersByTime(500))
    expect(transformOf(task)).toBe(frozen)

    fireEvent.click(toggle)
    act(() => void vi.advanceTimersByTime(500))
    expect(transformOf(task)).not.toBe(frozen)
  })

  it('os clientes orbitam o núcleo e param enquanto um sistema está aberto', () => {
    render(<GalaxiaView />)
    fireEvent.click(screen.getByTestId('galaxy-closed'))
    const client = screen.getByRole('button', { name: /C001 · Acme/ })
    const task = screen.getByRole('button', { name: /AC-T001 · Login de clientes/ })
    const c0 = transformOf(client)
    act(() => void vi.advanceTimersByTime(1000))
    expect(transformOf(client)).not.toBe(c0)

    fireEvent.click(client)
    const parado = transformOf(client)
    const t0 = transformOf(task)
    act(() => void vi.advanceTimersByTime(1000))
    expect(transformOf(client)).toBe(parado)
    expect(transformOf(task)).not.toBe(t0)

    fireEvent.keyDown(screen.getByTestId('galaxy'), { key: 'Escape' })
    act(() => void vi.advanceTimersByTime(1000))
    expect(transformOf(client)).not.toBe(parado)
  })

  it('apontar um corpo congela a órbita e mostra a nota', () => {
    render(<GalaxiaView />)
    fireEvent.click(screen.getByTestId('galaxy-closed'))
    const task = screen.getByRole('button', { name: /AC-T001 · Login de clientes/ })
    fireEvent.pointerEnter(task)
    const frozen = transformOf(task)
    act(() => void vi.advanceTimersByTime(500))
    expect(transformOf(task)).toBe(frozen)
    expect(screen.getAllByText('Login de clientes').length).toBeGreaterThan(0)
    fireEvent.pointerLeave(task)
    act(() => void vi.advanceTimersByTime(500))
    expect(transformOf(task)).not.toBe(frozen)
  })

  it('com movimento reduzido já começa pausada', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    render(<GalaxiaView />)
    expect(screen.getByTestId('galaxy-toggle')).toHaveTextContent('Retomar')
  })
})
