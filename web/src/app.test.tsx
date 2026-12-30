import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Dial, MobileDock } from './components/MobileAdjust'
import { Slider } from './components/Slider'
import type { BookMeta, Project } from './lib/api'
import { DEFAULT_RECIPE } from './lib/recipe'
import { hasOverride, pageRecipe, useStore } from './store'

function fakeBook(n = 5): BookMeta {
  const project: Project = {
    schema: 1,
    source: { path: '/x.pdf', sha256: 'abc', pages: n },
    book: { recipe: DEFAULT_RECIPE, crop: null, preset: null },
    pages: {},
    excluded: [],
    imposition: { mode: 'none', paper: 'A4', custom_w_mm: 210, custom_h_mm: 297, orientation: 'landscape', duplex: 'short', outer_mm: 5, gutter_mm: 8, fit: 'scale', crop_marks: false },
    compression: { preset: 'balanced', dpi: null },
  }
  return {
    id: 'abc', name: 'x', path: '/x.pdf', size: 1, engine: 't', project,
    pages: Array.from({ length: n }, (_, i) => ({ index: i, width: 420, height: 595 })),
  }
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
  useStore.setState({ past: [], future: [], lastKey: null, scope: 'book', view: 'edit', clipboard: null, presets: [{ slug: 'faint', name: 'Faint', builtin: true, recipe: { ...DEFAULT_RECIPE, light: { ...DEFAULT_RECIPE.light, black_point: 35 } } }] })
  useStore.getState().openBook(fakeBook())
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('store', () => {
  it('page selection: toggle, all, none', () => {
    const s = useStore.getState()
    s.toggleSelected(2)
    expect(useStore.getState().project!.excluded).toEqual([2])
    s.selectNone()
    expect(useStore.getState().project!.excluded).toEqual([0, 1, 2, 3, 4])
    s.selectAll()
    expect(useStore.getState().project!.excluded).toEqual([])
  })

  it('slider edits change the book recipe and clear the preset name', () => {
    const s = useStore.getState()
    s.applyPreset('faint')
    expect(useStore.getState().project!.book.preset).toBe('faint')
    s.setRecipeValue(['light', 'exposure'], 12)
    const p = useStore.getState().project!
    expect(pageRecipe(p, 0).light.exposure).toBe(12)
    expect(pageRecipe(p, 0).light.black_point).toBe(35)
    expect(p.book.preset).toBeNull()
  })

  it('per-page override layers over the book recipe', () => {
    useStore.getState().updateProject((p) => ({ ...p, pages: { '1': { override: { light: { exposure: 50 } } as never, crop: null } } }))
    const p = useStore.getState().project!
    expect(pageRecipe(p, 1).light.exposure).toBe(50)
    expect(pageRecipe(p, 0).light.exposure).toBe(0)
    expect(hasOverride(p, 1)).toBe(true)
    expect(hasOverride(p, 0)).toBe(false)
  })

  it('page navigation is clamped', () => {
    const s = useStore.getState()
    s.step(-1)
    expect(useStore.getState().current).toBe(0)
    s.setCurrent(99)
    expect(useStore.getState().current).toBe(4)
  })

  it('autosave PUTs the project after edits settle', async () => {
    vi.useFakeTimers()
    useStore.getState().setRecipeValue(['light', 'contrast'], 10)
    useStore.getState().setRecipeValue(['light', 'contrast'], 20)
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(([u, init]) => String(u).includes('/project') && init?.method === 'PUT')
    expect(calls).toHaveLength(1) // debounced into one save
    expect(JSON.parse(calls[0][1].body).book.recipe.light.contrast).toBe(20)
    vi.useRealTimers()
  })
})

describe('Slider', () => {
  it('keyboard adjusts and double-click resets', () => {
    const onChange = vi.fn()
    render(<Slider label="Exposure" value={10} min={-100} max={100} onChange={onChange} />)
    const s = screen.getByRole('slider', { name: 'Exposure' })
    fireEvent.keyDown(s, { key: 'ArrowRight' })
    expect(onChange).toHaveBeenLastCalledWith(11)
    fireEvent.keyDown(s, { key: 'ArrowLeft', shiftKey: true })
    expect(onChange).toHaveBeenLastCalledWith(0)
    fireEvent.doubleClick(s)
    expect(onChange).toHaveBeenLastCalledWith(0)
  })

  it('click value to type a number (clamped)', () => {
    const onChange = vi.fn()
    render(<Slider label="Sharpness" value={0} min={0} max={100} onChange={onChange} />)
    fireEvent.click(screen.getByText('0'))
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '250' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith(100)
  })
})

describe('undo / redo', () => {
  it('slider drag is one undo step; undo/redo restore states', () => {
    const s = useStore.getState()
    s.setRecipeValue(['light', 'exposure'], 5)
    s.setRecipeValue(['light', 'exposure'], 10)
    s.setRecipeValue(['light', 'exposure'], 15) // same key, quick succession -> coalesced
    s.toggleSelected(1)
    expect(useStore.getState().past).toHaveLength(2)
    s.undo()
    expect(useStore.getState().project!.excluded).toEqual([])
    expect(pageRecipe(useStore.getState().project!, 0).light.exposure).toBe(15)
    s.undo()
    expect(pageRecipe(useStore.getState().project!, 0).light.exposure).toBe(0)
    s.redo()
    expect(pageRecipe(useStore.getState().project!, 0).light.exposure).toBe(15)
  })

  it('page scope writes overrides; copy + paste via store', () => {
    const s = useStore.getState()
    s.setScope('page')
    s.setCurrent(2)
    s.setRecipeValue(['print', 'line_darken'], 50)
    expect(hasOverride(useStore.getState().project!, 2)).toBe(true)
    s.copyEdit()
    s.setCurrent(4)
    s.pasteEdit('page')
    expect(pageRecipe(useStore.getState().project!, 4).print.line_darken).toBe(50)
    expect(pageRecipe(useStore.getState().project!, 0).print.line_darken).toBe(0)
    s.setScope('book')
  })

  it('crop draft applies to the chosen scope on Done', () => {
    const s = useStore.getState()
    s.setView('crop')
    s.setCropDraft({ x: 0.1, y: 0, w: 0.8, h: 1, angle: 1.5 })
    s.applyCropDraft()
    const st = useStore.getState()
    expect(st.view).toBe('edit')
    expect(st.project!.book.crop).toMatchObject({ x: 0.1, angle: 1.5 })
  })
})

describe('phone adjust dock (Photos style)', () => {
  beforeEach(() => {
    // jsdom has no layout: give elements a no-op scrollTo
    Element.prototype.scrollTo = () => undefined
  })

  it('the dial changes the selected tool; picking another tool retargets it', () => {
    render(<MobileDock />)
    const dial = screen.getByRole('slider', { name: 'Exposure' })
    fireEvent.keyDown(dial, { key: 'ArrowRight', shiftKey: true })
    expect(pageRecipe(useStore.getState().project!, 0).light.exposure).toBe(10)
    fireEvent.click(screen.getByRole('button', { name: 'Contrast' }))
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Contrast' }), { key: 'ArrowLeft' })
    const r = pageRecipe(useStore.getState().project!, 0)
    expect(r.light.contrast).toBe(-1)
    expect(r.light.exposure).toBe(10)
  })

  it('switches flip on tap, and Black & white adds its own two tools', () => {
    render(<MobileDock />)
    expect(screen.queryByRole('button', { name: 'Sensitivity' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Black & white' }))
    expect(pageRecipe(useStore.getState().project!, 0).print.threshold.enabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Sensitivity' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Grayscale' }))
    expect(pageRecipe(useStore.getState().project!, 0).color.grayscale).toBe(true)
  })
})

describe('live dragging', () => {
  it('shows the value without saving or adding undo steps until release', () => {
    const s = useStore.getState()
    s.setLive(['light', 'exposure'], 30)
    expect(useStore.getState().project!.book.recipe.light.exposure).toBe(0)
    expect(useStore.getState().past.length).toBe(0)
    s.setLive(['light', 'exposure'], 42)
    useStore.getState().endLive()
    const st = useStore.getState()
    expect(st.live).toBeNull()
    expect(st.project!.book.recipe.light.exposure).toBe(42)
    expect(st.past.length).toBe(1) // the whole drag is one undo step
    st.undo()
    expect(useStore.getState().project!.book.recipe.light.exposure).toBe(0)
  })
})

describe('phone ruler motion', () => {
  let frames: FrameRequestCallback[] = []
  let now = 0
  beforeEach(() => {
    frames = []
    now = 0
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length })
    vi.stubGlobal('cancelAnimationFrame', () => { frames = [] })
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    Element.prototype.setPointerCapture = () => undefined
  })
  const tick = (ms = 16) => { now += ms; const f = frames; frames = []; act(() => f.forEach((cb) => cb(now))) }
  const run = (max = 400) => { for (let i = 0; i < max && frames.length; i++) tick() }

  const ptr = (el: Element, type: string, x: number) =>
    act(() => { fireEvent(el, new MouseEvent(type, { clientX: x, bubbles: true })) })

  function setup(value = 0) {
    const live: number[] = []
    const commits: number[] = []
    render(<Dial label="Exposure" value={value} min={-100} max={100} def={0}
      onLive={(v) => live.push(v)} onCommit={(v) => commits.push(v)} />)
    return { el: screen.getByRole('slider', { name: 'Exposure' }), live, commits }
  }

  it('a slow drag reports live values and commits once on release', () => {
    const { el, live, commits } = setup()
    ptr(el, 'pointerdown', 300)
    for (let i = 1; i <= 10; i++) { now += 50; ptr(el, 'pointermove', 300 - i * 6); tick(1) }
    now += 200 // finger rests before lifting: no fling
    ptr(el, 'pointerup', 240)
    expect(live.at(-1)).toBe(20) // 60 px left = +20
    expect(commits).toEqual([20])
  })

  it('a flick keeps gliding after release, then commits where it stops', () => {
    const { el, live, commits } = setup()
    ptr(el, 'pointerdown', 300)
    for (let i = 1; i <= 4; i++) { now += 10; ptr(el, 'pointermove', 300 - i * 15); tick(1) }
    ptr(el, 'pointerup', 240)
    expect(commits).toEqual([]) // still gliding
    run()
    expect(commits).toHaveLength(1)
    expect(commits[0]).toBeGreaterThan(30) // went further than the finger did (+20)
    expect(commits[0]).toBeLessThanOrEqual(100)
    expect(live.length).toBeGreaterThan(3)
  })

  it('pulling past the end stretches, then springs back to the end', () => {
    const { el, commits } = setup(90)
    ptr(el, 'pointerdown', 300)
    now += 100
    ptr(el, 'pointermove', 150) // 50 units: 40 past the end
    tick(1)
    now += 300
    ptr(el, 'pointerup', 150)
    run()
    expect(commits).toEqual([100])
  })
})
