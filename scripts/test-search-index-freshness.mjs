import { strict as assert } from 'node:assert'
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isSearchIndexEntryFresh } from '../src/main/search-index-freshness.ts'
import { createSearchIndexPersistence, sweepStaleSearchIndexTemps } from '../src/main/search-index-persistence.ts'

// Regression 2026-09-15: search-index.json entries checked by outline mtime alone survived a
// compiler upgrade with stale render_hash rows, so the Slide Browser asked for thumbnails no
// build would ever write. Freshness needs mtime AND compiler tag AND tag-carrying rows.

const rows = [{ tags: [] }, { tags: ['x'] }]
const fresh = { mtimeMs: 1000, compilerTag: 'thumb-cache-v9-aaaa', rows }

assert.equal(isSearchIndexEntryFresh(fresh, 1000, 'thumb-cache-v9-aaaa'), true, 'same mtime + same compiler + tagged rows is fresh')
assert.equal(isSearchIndexEntryFresh(undefined, 1000, 'thumb-cache-v9-aaaa'), false, 'no entry is stale')
assert.equal(isSearchIndexEntryFresh(fresh, 1001, 'thumb-cache-v9-aaaa'), false, 'outline edited → stale')
assert.equal(isSearchIndexEntryFresh(fresh, 1000, 'thumb-cache-v9-bbbb'), false, 'compiler changed → stale (render_hash keys moved)')
assert.equal(isSearchIndexEntryFresh({ ...fresh, compilerTag: 'thumb-cache-v8-aaaa' }, 1000, 'thumb-cache-v9-aaaa'), false, 'old picture-key namespace is stale')
assert.equal(isSearchIndexEntryFresh({ mtimeMs: 1000, rows }, 1000, 'thumb-cache-v9-aaaa'), false, 'entry persisted before the tag existed → stale')
assert.equal(isSearchIndexEntryFresh({ mtimeMs: 1000, compilerTag: 'thumb-cache-v9-aaaa', rows: [{}] }, 1000, 'thumb-cache-v9-aaaa'), false, 'rows without tags → stale')
assert.equal(isSearchIndexEntryFresh({ mtimeMs: 1000, compilerTag: 'thumb-cache-v9-aaaa', rows: [] }, 1000, 'thumb-cache-v9-aaaa'), true, 'an empty talk with the right mtime and compiler is fresh')

console.log('PASS search-index freshness: mtime, compiler tag and tagged rows all required')

const scratch = await mkdtemp(join(tmpdir(), 'tw-search-index-'))
try {
  const profile = join(scratch, 'profile')
  const file = join(profile, 'search-index.json')
  const index = new Map([['fixture', { rows }]])
  let errors = 0
  const persistence = createSearchIndexPersistence(() => file, () => index, { onError: () => { errors += 1 } })
  assert.equal(persistence.flush(), undefined, 'an unchanged index cannot delay quit')
  persistence.schedule()
  await persistence.flush()
  assert.equal(errors, 1, 'the first write fails while the profile path is absent')
  await mkdir(profile)
  await persistence.flush()
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), Object.fromEntries(index), 'the failed write remains pending without a new edit')
  const old = file + '.0123456789ab.tmp'
  const fresh = file + '.abcdef012345.tmp'
  const unrelated = join(profile, 'config.json.0123456789ab.tmp')
  await Promise.all([old, fresh, unrelated].map(path => writeFile(path, 'fixture')))
  const earlier = new Date(Date.now() - 120_000)
  await Promise.all([utimes(old, earlier, earlier), utimes(unrelated, earlier, earlier)])
  await sweepStaleSearchIndexTemps(file)
  await assert.rejects(readFile(old), { code: 'ENOENT' })
  for (const path of [fresh, unrelated]) assert.equal(await readFile(path, 'utf8'), 'fixture')
  console.log('PASS search-index persistence: bounded quit can flush a retry, and stale generated temps alone are removed')
} finally { await rm(scratch, { recursive: true, force: true }) }
