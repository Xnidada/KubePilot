interface JobTarget {
  namespace: string
  name: string
  uid: string
}

// Stop before the next request if navigation, filtering or a reload invalidates
// the confirmation. A failed request does not imply that other jobs failed.
export async function runJobBatch<T extends JobTarget>(
  rows: T[], current: () => boolean, apply: (row: T) => Promise<unknown>,
) {
  let succeeded = 0
  const failed: string[] = []
  for (const row of rows) {
    if (!current()) break
    try {
      if (!row.uid) throw new Error('missing UID')
      await apply(row)
      succeeded++
    } catch {
      failed.push(`${row.namespace}/${row.name}`)
    }
  }
  const skipped = rows.length - succeeded - failed.length
  return { succeeded, failed, skipped }
}
