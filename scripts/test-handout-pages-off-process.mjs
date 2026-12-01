#!/usr/bin/env node
/**
 * A publish's handout pages are built in a process of its own (handout-pages-off-process.ts).
 *
 * Under plain Node: one child per publish, job sent as a message, one answer, the child ended after it;
 * a build error, a child that exits or reports a fatal error, a job that cannot be copied and a child
 * that cannot be started each fail that publish only, and a silent child is killed at the deadline.
 * Then the REAL child script (handout-pages-worker.ts) runs as a Node child process (stand-in:
 * scripts/lib/node-compile-child.mjs) with the real bundled compiler, and writes where the job says and
 * nowhere else. The real process boundary (a heap of its own) is proven under Electron by
 * e2e/diagnose-handout-own-heap.mjs.
 */
import { strict as assert } from 'node:assert'
import { EventEmitter } from 'node:events'
import { closeSync, copyFileSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { runInNewContext } from 'node:vm'
import sharp from 'sharp'
import { chunkHandoutPage } from '../compiler/scripts/lib/handout-page-chunks.mjs'
import { createHandoutMediaStager } from '../src/main/handout-media-assets.ts'
import { createHandoutPagesOffProcess } from '../src/main/handout-pages-off-process.ts'
import { forkNodeCompileChild } from './lib/node-compile-child.mjs'

const made = []
class FakeChild extends EventEmitter {
  constructor(path) { super(); this.path = path; this.posted = []; this.killed = false; made.push(this) }
  postMessage(job) {
    if (typeof job.bad === 'function') throw new Error('An object could not be cloned.')
    this.posted.push(job)
  }
  kill() { this.killed = true; return true }
  answer(value) { this.emit('message', value) }
}
const spawn = (path) => new FakeChild(path)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const outcome = (promise) => promise.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }))
const job = { kind: 'pages', n: 1 }

// 1. A job goes to a fresh child as a message; its answer resolves the publish and ends the child.
{
  made.length = 0
  const build = createHandoutPagesOffProcess('w.js', spawn, 60_000)
  const first = build(job)
  const [a] = made
  assert.equal(a.path, 'w.js')
  assert.deepEqual(a.posted, [job], 'the job is sent as a message')
  a.answer({ ok: true, result: { warnings: ['w'] } })
  assert.deepEqual(await first, { warnings: ['w'] })
  assert.ok(a.killed, 'the child is ended after its answer')
  a.emit('exit', 0) // its exit arrives late: nothing happens
  const second = build(job)
  assert.equal(made.length, 2, 'one child per publish')
  made[1].answer({ ok: true, result: { warnings: [] } })
  await second
}

// 2. The build's own error is passed on as it is.
{
  made.length = 0
  const build = createHandoutPagesOffProcess('w.js', spawn, 60_000)
  const pending = outcome(build(job))
  made[0].answer({ ok: false, error: 'The pictures are too big.' })
  const r = await pending
  assert.equal(r.ok, false)
  assert.equal(r.e.message, 'The pictures are too big.')
  assert.ok(made[0].killed)
}

// 3. A child that exits (out of memory, a crash) or reports a fatal error fails that publish only.
{
  made.length = 0
  const build = createHandoutPagesOffProcess('w.js', spawn, 60_000)
  const crashed = outcome(build(job))
  made[0].emit('exit', 5)
  const r = await crashed
  assert.equal(r.ok, false)
  assert.match(r.e.message, /The handout could not be built \(the build stopped with code 5\)\./)
  const fatal = outcome(build(job))
  made[1].emit('error', 'FatalError', 'boom')
  const f = await fatal
  assert.match(f.e.message, /The handout could not be built \(the build stopped: FatalError at boom\)\./)
  made[1].emit('exit', 5)
  const next = build(job)
  assert.equal(made.length, 3, 'the next publish starts a fresh child')
  made[2].answer({ ok: true, result: { warnings: [] } })
  await next
}

// 4. A job that cannot be copied, and a child that cannot be started, fail that publish.
{
  made.length = 0
  const build = createHandoutPagesOffProcess('w.js', spawn, 60_000)
  const bad = await outcome(build({ ...job, bad: () => 1 }))
  assert.match(bad.e.message, /could not be cloned/)
  assert.ok(made[0].killed, 'the child of a job that could not be sent is ended')
  const refusing = createHandoutPagesOffProcess('w.js', () => { throw new Error('no child') }, 60_000)
  assert.equal((await outcome(refusing(job))).e.message, 'no child')
}

// The advisory child gives the next build a chance to hydrate media.
{
  made.length = 0
  const build = createHandoutPagesOffProcess('w.js', spawn, 20)
  const result = await build({ kind: 'preflight' })
  assert.match(result.warnings[0], /still be downloading/)
  assert.deepEqual(result.publicationFiles, { checked: 0, findings: [] })
  assert.ok(made[0].killed)
}

// 5. A silent child is killed at the deadline; late events change nothing.
{
  made.length = 0
  const build = createHandoutPagesOffProcess('w.js', spawn, 20)
  const r = await outcome(build(job))
  assert.equal(r.ok, false)
  assert.match(r.e.message, /The handout could not be built \(the build took longer than 0\.02 seconds\)\./)
  assert.ok(made[0].killed)
  made[0].answer({ ok: true, result: { warnings: [] } }); made[0].emit('exit', 9)
  const minutes = createHandoutPagesOffProcess('w.js', spawn, 600_000)
  const waiting = outcome(minutes(job))
  made[1].answer({ ok: true, result: { warnings: [] } })
  assert.equal((await waiting).ok, true)
  await wait(30)
}

// 6. The real child script in a plain Node child process, with the real bundled compiler: a 'pages'
//    job writes exactly the handout folder's pages, its venue page and the site's 404 page.
{
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'tw-handout-off-process-')))
  try {
    const site = join(base, 'site')
    const talkOutDir = join(site, 'talk')
    const html = '<!doctype html><html><body><section class="slide" id="s1"><h1>One</h1></section></body></html>'
    const build = createHandoutPagesOffProcess(join(process.cwd(), 'src/main/handout-pages-worker.ts'), forkNodeCompileChild, 60_000)
    const result = await build({
      kind: 'pages', compilerDir: join(process.cwd(), 'compiler/scripts'), talkOutDir, siteDir: site, slug: 'talk', live: '',
      url: 'https://example.org/talk/', qr: '', downloadFile: 'talk-download.html', handoutFile: 'talk.html',
      pages: [
        { fileName: 'talk-download.html', html, lazy: false },
        { fileName: 'talk.html', html },
        { fileName: 'index.html', html },
      ],
      venue: { title: 'Talk', slides: [{ id: 's1', html: '<section id="s1">One</section>', notes: '' }], styles: '', liveTalkSlug: 'talk' },
    })
    assert.deepEqual(result.warnings, [])
    const written = []
    const walk = (dir) => { for (const name of readdirSync(dir)) { const full = join(dir, name); statSync(full).isDirectory() ? walk(full) : written.push(relative(base, full)) } }
    walk(base)
    const roots = written.map((file) => file.split('/').slice(0, 2).join('/'))
    for (const file of ['site/404.html', 'site/talk/index.html', 'site/talk/talk.html', 'site/talk/talk-download.html', 'site/talk/p/index.html']) {
      assert.ok(written.includes(file), `${file} is written: ${written.join(', ')}`)
    }
    assert.ok(roots.every((root) => root.startsWith('site/')), `nothing outside the site folder: ${written.join(', ')}`)
    // 450 MiB of input would overflow V8's maximum base64 string length if inlined.
    // The real worker runs below a 128 MiB heap cap and stages each video with bounded buffers.
    const folder = join(base, 'source')
    mkdirSync(folder)
    const largeBytes = 150 * 1024 * 1024
    const outlinePath = join(folder, 'bounded-outline.md')
    const clips = [0, 1, 2].map(index => {
      const name = `clip-${index}.mp4`
      const path = join(folder, name)
      writeFileSync(path, Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, index]))
      const fd = openSync(path, 'r+')
      try { ftruncateSync(fd, largeBytes) } finally { closeSync(fd) }
      return name
    })
    writeFileSync(join(folder, 'empty.mp4'), '')
    const text = '---\ntitle: Bounded\n---\n\n' + [...clips, 'empty.mp4'].map((clip, i) => `## Film ${i} {id=fg1${i}}\n\n![Film](${clip})`).join('\n\n')
    writeFileSync(outlinePath, text)
    const bounded = join(site, 'bounded')
    const limited = createHandoutPagesOffProcess(join(process.cwd(), 'src/main/handout-pages-worker.ts'),
      path => forkNodeCompileChild(path, { execArgv: ['--max-old-space-size=128'] }), 60_000)
    const large = await limited({
      kind: 'talk', compilerDir: join(process.cwd(), 'compiler/scripts'), talkOutDir: bounded, siteDir: site, slug: 'bounded', live: '',
      url: 'https://example.org/bounded/', qr: '', downloadFile: 'bounded-download.html', handoutFile: 'bounded.html',
      outlinePath, outline: text, text, assetRoots: [folder], homeDetails: {},
    })
    assert.deepEqual(large.warnings, ['publish-media-poster:fg13:empty.mp4'], 'a video that cannot be staged leaves a named poster warning')
    const names = readdirSync(bounded, { recursive: true }).map(name => join(bounded, name)).filter(file => statSync(file).isFile())
    assert.ok(names.every(file => statSync(file).size <= 25 * 1024 * 1024), 'every output fits the Pages limit')
    const manifests = names.filter(name => name.endsWith('.media.json'))
    assert.equal(manifests.length, clips.length, 'all videos were staged and referenced')
    for (const manifest of manifests) {
      const media = JSON.parse(readFileSync(manifest, 'utf8'))
      assert.equal(media.type, 'video/mp4')
      assert.equal(media.parts.reduce((sum, part) => sum + statSync(join(dirname(manifest), part)).size, 0), largeBytes)
    }
    for (const name of ['bounded.html', 'index.html', 'p/index.html', 'bounded-download.html']) {
      const page = readFileSync(join(bounded, name), 'utf8')
      assert.doesNotMatch(page, /data:video\//, `${name}: local video bytes are never inlined`)
      assert.ok(page.length < 3 * 1024 * 1024)
      if (name === 'bounded-download.html') assert.match(page, /Watch the video in the online handout/)
      else assert.equal([...page.matchAll(/data-lazy-src="(?:\.\.\/)?slide-assets\/[^"]+\.media\.json"/g)].length, 3)
    }

    // Reusing a candidate leaves the matching asset untouched, including through an alias and
    // a fresh stager. Only its abandoned temp names are swept.
    const clipSource = join(folder, 'small.mp4')
    const alias = join(folder, 'same-bytes.mp4')
    writeFileSync(clipSource, 'identical video bytes')
    copyFileSync(clipSource, alias)
    const stage = createHandoutMediaStager(bounded)
    const { src } = await stage(clipSource, 'video/mp4', statSync(clipSource))
    const stagedFile = join(bounded, src)
    utimesSync(stagedFile, 600, 600)
    const earlier = statSync(stagedFile)
    const orphan = join(dirname(stagedFile), '.tmp-123456789012345678901234-0')
    writeFileSync(orphan, 'incomplete part')
    const restage = createHandoutMediaStager(bounded)
    assert.equal((await restage(alias, 'video/mp4', statSync(alias))).src, src)
    assert.equal(statSync(stagedFile).mtimeMs, earlier.mtimeMs, 'identical staged video was never rewritten')
    assert.ok(!existsSync(orphan), 'abandoned part was pruned')

    // 298 MiB of decodable PNGs, including one picture over the per-file limit, then
    // an SVG beyond the deck budget whose bytes must stay in an image context.
    const images = Array.from({ length: 16 }, (_, index) => `picture-${index}.png`)
    for (const [index, name] of images.entries()) {
      const path = join(folder, name)
      await sharp({ create: { width: 24, height: 16, channels: 3, background: { r: index * 16, g: 30, b: 90 } } }).png().toFile(path)
      const fd = openSync(path, 'r+')
      try { ftruncateSync(fd, (index === 0 ? 28 : 18) * 1024 * 1024) } finally { closeSync(fd) }
    }
    const svg = Buffer.alloc(7 * 1024 * 1024, 0x20)
    svg.write('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="16"><rect width="24" height="16"/></svg>')
    writeFileSync(join(folder, 'figure.svg'), svg)
    const imagesText = '---\ntitle: Image budget\n---\n\n' + [...images, 'figure.svg'].map((name, index) => `## Picture ${index} {id=img${index}}\n\n![Picture ${index}](${name})`).join('\n\n')
    writeFileSync(outlinePath, imagesText)
    const pictures = join(site, 'pictures')
    const pictureResult = await build({
      kind: 'talk', compilerDir: join(process.cwd(), 'compiler/scripts'), talkOutDir: pictures, siteDir: site, slug: 'pictures', live: '',
      url: 'https://example.org/short-id', qr: '', downloadFile: 'pictures-download.html', handoutFile: 'pictures.html',
      outlinePath, outline: imagesText, text: imagesText, assetRoots: [folder], homeDetails: {},
    })
    assert.deepEqual(pictureResult.warnings, [], 'images are present even after exhausting the inline budget')
    assert.deepEqual(pictureResult.slideImages, { total: 17, included: 17, placeholders: 0 })
    const pictureNames = readdirSync(pictures, { recursive: true }).map(name => join(pictures, name)).filter(file => statSync(file).isFile())
    assert.ok(pictureNames.every(file => statSync(file).size <= 24 * 1024 * 1024))
    for (const name of ['pictures.html', 'index.html', 'p/index.html', 'pictures-download.html']) {
      const path = join(pictures, name)
      const shell = readFileSync(path, 'utf8')
      const chunks = [...shell.matchAll(/data-handout-chunk="([^"]+)"/g)]
      const page = chunks.length ? Buffer.concat(chunks.map(([, part]) => readFileSync(join(dirname(path), part)))).toString('utf8') : shell
      for (const index of images.keys()) {
        const tag = page.match(new RegExp(`<img [^>]*alt="Picture ${index}"[^>]*>`))?.[0]
        assert.ok(tag, `${name} carries picture ${index}`)
        const staged = tag.match(/slide-assets\/([a-z0-9.]+)"/)?.[1]
        if (staged) {
          if (name === 'pictures-download.html') assert.match(tag, /https:\/\/example\.org\/pictures\//)
          const metadata = await sharp(join(pictures, 'slide-assets', staged)).metadata()
          assert.equal(metadata.width, 24)
          assert.equal(metadata.height, 16)
          if (index === 0) assert.equal(metadata.format, 'webp', 'oversize raster becomes a smaller WebP')
        } else assert.match(tag, /src="data:image\/(png|webp);base64,[A-Za-z0-9+/=]+"/)
      }
      assert.match(page, /<img data-lazy-src="[^"]+\.svg\.bin\.media\.json"[^>]+alt="Picture 16"/, 'SVG is rendered from opaque parts')
    }
    assert.ok(pictureNames.every(file => !file.endsWith('.svg')), 'no raw SVG document can be served')
    const svgManifest = pictureNames.find(file => file.endsWith('.svg.bin.media.json'))
    const svgParts = JSON.parse(readFileSync(svgManifest, 'utf8'))
    assert.equal(svgParts.encoding, 'base64')
    assert.ok(Buffer.concat(svgParts.parts.map(part => Buffer.from(readFileSync(join(dirname(svgManifest), part), 'ascii'), 'base64'))).equals(svg))

    // Split HTML retains preview metadata, retries a failed fetch, and joins UTF-8 across byte cuts.
    const markup = '<head><title>Bounded deck</title><meta name="description" content="Slides"><meta property="og:title" content="Bounded"></head>' +
      '<section data-share-index="0" data-section="one">One</section>' +
      '<section data-share-index="1" data-section="two">' + 'β'.repeat(130) + '</section>'
    const chunked = chunkHandoutPage(markup, { dir: 'slide-assets', maxBytes: 225, download: true })
    assert.match(chunked.html, /<title>Bounded deck<\/title><meta name="description" content="Slides"><meta property="og:title" content="Bounded">/)
    assert.equal(chunked.files[0].data.toString(), markup.split('<section data-share-index="1"')[0])
    const chunks = new Map(chunked.files.map(file => [file.path, file.data]))
    const chunkNodes = [...chunked.html.matchAll(/data-handout-chunk="([^"]+)"/g)].map(match => ({ dataset: { handoutChunk: match[1] } }))
    const status = {}
    let downloaded, click, fail = true, saveClicks = 0
    const saveLink = { hidden: true, click: () => { saveClicks++ } }
    const loadButton = { addEventListener: (_type, fn) => { click = fn } }
    runInNewContext(chunked.html.match(/<script>([\s\S]*?)<\/script>/)[1], {
      document: { getElementById: id => ({ status, load: loadButton, save: saveLink })[id], querySelectorAll: () => chunkNodes },
      Blob, URL: { createObjectURL: blob => { downloaded = blob; return 'blob:offline' } },
      location: { pathname: '/bounded/bounded-download' },
      window: { AbortController, setTimeout, clearTimeout, fetch: async path => {
        if (fail) { fail = false; return { ok: false } }
        return new Response(chunks.get(path))
      } },
    })
    await click()
    assert.equal(saveClicks, 0, 'a failed section cannot emit a partial download')
    assert.equal(loadButton.disabled, false)
    await click()
    assert.equal(saveClicks, 1)
    assert.equal(saveLink.download, 'bounded.html')
    assert.equal(await downloaded.text(), markup)
    const bigDoc = chunkHandoutPage('x'.repeat(25 * 1024 * 1024), { dir: 'slide-assets', maxBytes: 24 * 1024 * 1024 })
    assert.ok(bigDoc.files.every(file => file.data.length <= 8 * 1024 * 1024))

    // A build error in the child comes back as a publish failure, not a hang.
    const failing = await outcome(build({ kind: 'pages', compilerDir: join(base, 'no-compiler'), talkOutDir, siteDir: site, slug: 'talk', live: '', url: '', qr: '', downloadFile: 'd.html', handoutFile: 'h.html', pages: [], venue: { title: '', slides: [], styles: '' } }))
    assert.equal(failing.ok, false)
    assert.ok(!existsSync(join(base, 'no-compiler')))
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
}

console.log('handout pages off-process: ok')
