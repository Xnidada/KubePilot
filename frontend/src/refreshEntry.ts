// A deep link or a versioned URL can load the current bundle while Chrome
// still has a much older root document. Refresh only that cache entry.
export async function refreshLegacyEntry(bundle: string) {
  try {
    const key = 'kp-root-revalidated-v1'
    if (localStorage.getItem(key) === bundle) return
    if (location.pathname !== '/' || location.search) {
      const entry = await fetch('/', { cache: 'reload', credentials: 'same-origin', redirect: 'error' })
      if (!entry.ok || !entry.headers.get('cache-control')?.includes('must-revalidate')) return
      // During a rolling update the response can still point at the old Pod.
      if (!(await entry.text()).includes(bundle)) return
    }
    localStorage.setItem(key, bundle)
  } catch {
    // A blocked cache or storage write must not interrupt login or a form.
  }
}
