// Small, synchronous hook runner for tests that exercise state transitions
// without a DOM. Commit layout effects before passive effects and run cleanup.
module.exports = function hookRunner() {
  const slots = []
  let cursor, layout, passive, changed
  const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
  function effect(queue, fn, deps) {
    const i = cursor++
    if (!same(slots[i]?.deps, deps)) queue.push(() => {
      slots[i]?.cleanup?.()
      slots[i] = { deps, cleanup: fn() }
    })
  }
  const react = {
    useState(initial) {
      const i = cursor++
      if (!slots[i]) {
        const value = typeof initial === 'function' ? initial() : initial
        const set = update => {
          const current = slots[i].value
          const next = typeof update === 'function' ? update(current) : update
          if (!Object.is(next, current)) changed = true
          slots[i].value = next
        }
        slots[i] = { value, set }
      }
      return [slots[i].value, slots[i].set]
    },
    useMemo(factory, deps) {
      const i = cursor++
      if (!same(slots[i]?.deps, deps)) slots[i] = { deps, value: factory() }
      return slots[i].value
    },
    useCallback(fn, deps) { return react.useMemo(() => fn, deps) },
    useRef(value) { return react.useMemo(() => ({ current: value }), []) },
    useLayoutEffect(fn, deps) { effect(layout, fn, deps) },
    useEffect(fn, deps) { effect(passive, fn, deps) },
  }
  return {
    react,
    render(run) {
      for (let pass = 0; pass < 10; pass++) {
        cursor = 0
        layout = []
        passive = []
        changed = false
        const result = run()
        for (const fn of [...layout, ...passive]) fn()
        if (!changed) return result
      }
      throw new Error('Hook updates did not settle')
    },
    unmount() { slots.forEach(slot => slot.cleanup?.()) },
  }
}
