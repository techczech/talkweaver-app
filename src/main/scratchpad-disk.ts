// Scratchpad filesystem authority. A child starts in the checked talk directory and then pins
// scratchpad as its own working directory. Every talk mutation is one relative filename: a
// subsequent directory/symlink replacement cannot redirect it. Main's cwd never changes.
// Reads are opened once, checked against lstat, and consumed through that descriptor. Consumers
// receive private, content-addressed copies, never paths back into the agent-writable folder.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { lstatSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'

export interface ScratchFileIdentity { dev: string; ino: string }
export interface ScratchDiskFile { name: string; path: string | null; mtime: string; sidecar: string | null; sketchText?: string; sketchLineCount?: number }
export interface ScratchDiskScan {
  folder: ScratchFileIdentity | null
  state: { text: string | null; error: string | null }
  files: ScratchDiskFile[]
  listedSketches: string[]
  notices: string[]
}

type ScanEntry = { name: string; key: string; file?: ScratchDiskFile } |
  { name: string; key: null; file: ScratchDiskFile }
type DiskScanReply = Omit<ScratchDiskScan, 'files'> & { entries: ScanEntry[] }

const activeChildren = new Set<ChildProcessWithoutNullStreams>()
let cache: string | undefined
function cacheFolder(): string {
  if (!cache) {
    cache = realpathSync(mkdtempSync(join(tmpdir(), 'talkweaver-scratch-snapshots-')))
    const owned = cache
    process.once('exit', () => {
      for (const child of activeChildren) { try { child.kill() } catch { /* already gone */ } }
      try { rmSync(owned, { recursive: true, force: true }) } catch { /* OS temp cleanup */ }
    })
  }
  return cache
}

/** Stable thumbnail identity for one of this process's private, write-once snapshots. */
export function scratchSnapshotIdentity(path: string): string | null {
  if (!cache) return null
  const parts = relative(cache, path).split(sep)
  return parts.length === 2 && /^[a-f0-9]{64}$/.test(parts[0]) && parts[1] !== '' && !parts[1].startsWith('.')
    ? `${parts[0]}/${parts[1]}` : null
}

// Importers accept checked private snapshots, including HTML, without reopening agent files.
export function scratchSnapshotDirectory(path: string): string | null {
  const identity = scratchSnapshotIdentity(path)
  if (!cache || !identity) return null
  const [hash, name] = identity.split('/')
  const directory = join(cache, hash)
  if (join(directory, name) !== path) return null
  try {
    const dir = lstatSync(directory)
    const file = lstatSync(path)
    if (!dir.isDirectory() || !file.isFile() || file.nlink > 1 || file.size > 64 * 1024 * 1024 || realpathSync(path) !== path) return null
    return directory
  } catch { return null }
}

// Only immutable private image snapshots are addressable. URLs carry no filesystem paths;
// Chromium streams them on demand instead of main retaining base64 copies of the entire panel.
export function scratchSnapshotUrl(path: string): string | undefined {
  const identity = scratchSnapshotIdentity(path)
  if (!identity || !/\.(svg|png|jpe?g|webp|gif)$/i.test(identity)) return undefined
  const [hash, name] = identity.split('/')
  return `twthumb://scratch/${hash}/${encodeURIComponent(name)}`
}

export function scratchSnapshotFileFor(address: string): string | null {
  if (!cache) return null
  try {
    const url = new URL(address)
    if (url.protocol !== 'twthumb:' || url.host !== 'scratch' || url.username || url.password || url.search || url.hash) return null
    // The parts come from the address text itself, not url.pathname: the round-trip below accepts only
    // the one canonical spelling, so nothing the URL parser would normalise can reach the join.
    const prefix = 'twthumb://scratch/'
    if (!address.startsWith(prefix)) return null
    const rest = address.slice(prefix.length).split('/')
    if (rest.length !== 2 || rest.some((part) => /[?#]/.test(part))) return null
    const parts = [rest[0], decodeURIComponent(rest[1])]
    if (parts.length !== 2 || !/^[a-f0-9]{64}$/.test(parts[0]) || !parts[1] || /[\\/\0]/.test(parts[1]) || parts[1].startsWith('.')) return null
    const path = join(cache, ...parts)
    if (scratchSnapshotUrl(path) !== address) return null
    return scratchSnapshotDirectory(path) ? path : null
  } catch { return null }
}

// Constant Node program; no outline, filename or content is interpolated into executable text.
// Electron runs it in Node-only mode, including in signed packages. No window or profile opens.
import { MAX_SKETCH_BYTES, type ScratchSketch } from '../shared/scratchpad.ts'

const IO_SCRIPT = String.raw`
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const same = (a,b) => String(a.dev) === String(b.dev) && String(a.ino) === String(b.ino);
const identity = (s) => ({dev:String(s.dev), ino:String(s.ino)});
const fingerprint = (s) => [s.dev, s.ino, s.mode, s.size, s.mtimeNs, s.ctimeNs].join(':');
const fileKey = (name) => {
  try { return fingerprint(fs.lstatSync(name, {bigint:true})); }
  catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
};
const sketchText = (bytes) => new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes);
const plain = (n) => typeof n === 'string' && n !== '' && !/[\\/\0]/.test(n) && !n.startsWith('.');
const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
function readPlain(name, max = 64 * 1024 * 1024) {
  const listed = fs.lstatSync(name,{bigint:true});
  if (!listed.isFile()) throw new Error(listed.isSymbolicLink() ? 'is a link' : 'is not a plain file');
  if (listed.size > max) throw new Error('is too large to read safely');
  const fd = fs.openSync(name, flags);
  try {
    const opened = fs.fstatSync(fd,{bigint:true});
    if (!opened.isFile() || !same(listed, opened)) throw new Error('changed while opening');
    if (opened.size > max) throw new Error('is too large to read safely');
    const bytes = Buffer.alloc(Number(opened.size)); let offset = 0;
    while (offset < bytes.length) {
      const n = fs.readSync(fd,bytes,offset,bytes.length-offset,null);
      if (n === 0) throw new Error('changed while reading');
      offset += n;
    }
    const after = fs.fstatSync(fd,{bigint:true});
    if (!same(opened, after) || opened.size !== after.size || opened.mtimeNs !== after.mtimeNs || opened.ctimeNs !== after.ctimeNs) throw new Error('changed while reading');
    return {bytes, info:after};
  } finally { fs.closeSync(fd); }
}
function run(job) {
  if (!same(fs.statSync('.',{bigint:true}), job.talkId) || fs.realpathSync('.') !== job.talk) throw new Error('The talk folder changed. Nothing was changed.');
  let info;
  try { info = fs.lstatSync('scratchpad',{bigint:true}); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!info && (job.action === 'sketch-read' || job.action === 'sketch-write')) throw new Error('The sketch folder is missing.');
  if (!info && job.action === 'scan') return {folder:null, state:{text:null,error:null}, entries:[], listedSketches:[], notices:[]};
  if (!info) { fs.mkdirSync('scratchpad'); info = fs.lstatSync('scratchpad',{bigint:true}); }
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('The Slide Scratchpad folder is a link or is not a folder. Nothing was changed.');
  if (job.folder && !same(info,job.folder)) throw new Error('The Slide Scratchpad folder changed. Nothing was changed.');
  process.chdir('scratchpad');
  const held = fs.statSync('.',{bigint:true}); const heldPath = fs.realpathSync('.');
  const holds = () => {
    const named = fs.lstatSync(job.folderPath,{bigint:true});
    if (!named.isDirectory() || named.isSymbolicLink() || !same(named,held) || fs.realpathSync('.') !== heldPath) throw new Error('The Slide Scratchpad folder changed. Nothing was changed.');
    if (!same(fs.statSync(job.talk,{bigint:true}),job.talkId) || fs.realpathSync(job.talk) !== job.talk) throw new Error('The talk folder changed. Nothing was changed.');
  };
  if (!same(info,held)) throw new Error('The Slide Scratchpad folder changed. Nothing was changed.');
  holds();
  const readSketch = name => {
    if (!plain(name) || path.extname(name).toLowerCase() !== '.md') throw new Error('Choose a Markdown sketch.');
    const {bytes} = readPlain(name, job.maxSketch);
    const text = sketchText(bytes);
    return {name, text, revision:crypto.createHash('sha256').update(bytes).digest('hex')};
  };
  if (job.action === 'sketch-read') return readSketch(job.name);
  if (job.action === 'sketch-create' || job.action === 'sketch-write') {
    if (typeof job.text !== 'string' || Buffer.byteLength(job.text) > job.maxSketch) throw new Error('The sketch is too large to save.');
    const create = job.action === 'sketch-create';
    const name = create ? 'Sketch-'+crypto.randomBytes(4).toString('hex')+'.md' : job.name;
    const temp = '.sketch.'+crypto.randomBytes(12).toString('hex')+'.tmp';
    try {
      fs.writeFileSync(temp,job.text,{flag:'wx',mode:0o600});
      holds();
      if (create) {
        // Publish complete bytes if supported. Exclusive create still protects an existing filename.
        try { fs.linkSync(temp,name); }
        catch (e) {
          if (!['ENOTSUP','EPERM','EXDEV','EOPNOTSUPP'].includes(e.code)) throw e;
          holds();
          fs.writeFileSync(name,job.text,{flag:'wx',mode:0o600});
        }
      } else {
        if (readSketch(name).revision !== job.revision) throw new Error('This sketch changed on disk. Your typing is still here. Save it as a new sketch.');
        fs.renameSync(temp,name);
      }
    } finally { try { fs.unlinkSync(temp); } catch {} }
    holds();
    const saved = readSketch(name);
    if (saved.text !== job.text) throw new Error('The sketch save could not be confirmed.');
    return saved;
  }
  const state = () => {
    try { return {text:readPlain('scratchpad-state.json').bytes.toString('utf8'),error:null}; }
    catch (e) { return e.code === 'ENOENT' ? {text:null,error:null} : {text:null,error:e.message}; }
  };
  const snapshot = (name, source) => {
    const hash = crypto.createHash('sha256').update(source.bytes).digest('hex');
    const bucket = path.join(job.cache,hash); fs.mkdirSync(bucket,{recursive:true,mode:0o700});
    const copy = path.join(bucket,name);
    let existing;
    try { existing = fs.lstatSync(copy); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (existing && !existing.isFile()) throw new Error('Invalid private snapshot');
    // Not a whole-file replacement: publish a write-once private snapshot of agent media.
    if (!existing) {
      const staging = path.join(bucket,'.'+crypto.randomBytes(12).toString('hex')+'.tmp');
      try {
        fs.writeFileSync(staging,source.bytes,{flag:'wx',mode:0o600});
        try { fs.renameSync(staging,copy); }
        catch (e) { if (!['EEXIST','EPERM','EACCES'].includes(e.code) || !fs.lstatSync(copy).isFile()) throw e; }
      } finally { try { fs.unlinkSync(staging); } catch {} }
    }
    return copy;
  };
  if (job.action === 'scan') {
    const saved = state(); const entries = []; const listedSketches = []; const notices = [];
    const known = job.knownFolder && same(held, job.knownFolder) ? job.known : {};
    for (const name of fs.readdirSync('.').sort()) {
      const ext = path.extname(name).toLowerCase();
      if (!plain(name) || !job.extensions.includes(ext)) continue;
      if (ext === '.md') listedSketches.push(name);
      try {
        const primary = fileKey(name);
        if (!primary) continue;
        const sidecarName = name+'.json';
        let sidecarBefore = null;
        try { sidecarBefore = ext === '.md' ? '' : fileKey(sidecarName); } catch {}
        const key = primary+'|'+sidecarBefore;
        const cached = Object.hasOwn(known, name) ? known[name] : null;
        if (sidecarBefore !== null && cached?.key === key &&
            (!cached.copy || fs.lstatSync(cached.copy, {throwIfNoEntry:false})?.isFile())) {
          entries.push({name,key});
          continue;
        }
        const source = readPlain(name, ext === '.md' ? job.maxSketch : undefined);
        if (ext === '.md') {
          const text = sketchText(source.bytes);
          entries.push({name,key:fingerprint(source.info)+'|',file:{
            name,path:text.length > 20000 ? snapshot(name, source) : null,mtime:source.info.mtime.toISOString(),
            sidecar:null,sketchText:text.slice(0,20000),sketchLineCount:text.split(/\r?\n/).filter(line=>line.trim()).length
          }});
          continue;
        }
        const copy = snapshot(name, source);
        let sidecar = null; let sidecarKey = null;
        try {
          const read = readPlain(sidecarName,256*1024);
          sidecar = read.bytes.toString('utf8');
          sidecarKey = fingerprint(read.info);
        } catch (e) { if (e.code === 'ENOENT') sidecarKey = ''; }
        entries.push({name,key:sidecarKey === null ? null : fingerprint(source.info)+'|'+sidecarKey,
          file:{name,path:copy,mtime:source.info.mtime.toISOString(),sidecar}});
      } catch (e) {
        if (e.message === 'is too large to read safely') notices.push('The Slide Scratchpad file '+JSON.stringify(name)+' is larger than '+(path.extname(name).toLowerCase() === '.md' ? '400 KB' : '64 MB')+', so it was not loaded. The original was left unchanged.');
        // Vanished, linked, unreadable or changing: never consume a replacement.
      }
    }
    holds();
    return {folder:identity(held),state:saved,entries,listedSketches,notices};
  }
  const before = state();
  if (before.error || before.text !== job.previous) throw new Error('The Slide Scratchpad saved state changed or could not be read. Nothing was changed.');
  if (job.action === 'backup') {
    if (!plain(job.name) || !job.name.startsWith('scratchpad-state.broken-') || !job.name.endsWith('.json')) throw new Error('Invalid recovery filename');
    fs.writeFileSync(job.name,job.previous,{flag:'wx',mode:0o600});
  } else if (job.action === 'write') {
    // Keep the replacement relative to this child's pinned working directory.
    const temp = '.scratchpad-state.json.'+process.pid+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';
    try { fs.writeFileSync(temp,job.text,{flag:'wx',mode:0o600}); fs.renameSync(temp,'scratchpad-state.json'); }
    finally { try { fs.unlinkSync(temp); } catch {} }
    if (readPlain('scratchpad-state.json').bytes.toString('utf8') !== job.text) throw new Error('The Slide Scratchpad write could not be confirmed.');
  } else { throw new Error('Unknown Slide Scratchpad operation'); }
  holds();
  return null;
}
let input = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', c => input += c);
process.stdin.on('end', () => { try { process.stdout.write(JSON.stringify({ok:true,value:run(JSON.parse(input))})); } catch(e) { process.stdout.write(JSON.stringify({ok:false,error:e.message})); process.exitCode=1; } });
`

export function createScratchpadDisk(talkDir: string, spawnChild: typeof spawn = spawn) {
  const talk = realpathSync(talkDir)
  const talkId = statSync(talk, { bigint: true })
  const folderPath = join(talk, 'scratchpad')
  function run<T>(request: Record<string, unknown>): Promise<T> {
    const input = JSON.stringify({ ...request, talk, talkId: { dev: talkId.dev.toString(), ino: talkId.ino.toString() }, folderPath, maxSketch: MAX_SKETCH_BYTES, cache: cacheFolder() })
    return new Promise((resolve, reject) => {
      const childEnv: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: '1' }
      // Built-ins only: never inherit loaders, module paths, injected libraries or inspector hooks.
      // Windows needs its OS root for the runtime; no program is looked up on PATH.
      if (process.platform === 'win32') childEnv.SystemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT
      const child = spawnChild(process.execPath, ['-e', IO_SCRIPT], {
        cwd: talk, env: childEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
      })
      activeChildren.add(child)
      let output = ''; let diagnostic = ''; let done = false
      let stopped: Error | null = null
      const stop = (error: Error): void => {
        if (done || stopped) return
        stopped = error
        clearTimeout(timer)
        try { child.kill('SIGKILL') } catch { /* close still decides when this writer has ended */ }
      }
      // Only close releases the store queue. A kill request alone is not proof that a writer
      // has stopped: rejecting early could let its late commit overwrite the next action.
      const finish = (): void => {
        if (done) return
        done = true; clearTimeout(timer)
        if (stopped) { reject(stopped); return }
        try {
          const answer = JSON.parse(output) as { ok: boolean; value?: T; error?: string }
          if (!answer.ok) reject(new Error(answer.error ?? 'The Slide Scratchpad operation failed.'))
          else resolve(answer.value as T)
        } catch { reject(new Error(`The Slide Scratchpad operation did not answer. ${diagnostic.slice(0, 300)}`)) }
      }
      const timer = setTimeout(() => stop(new Error('The Slide Scratchpad operation did not finish. Nothing was set aside.')), 15_000)
      child.on('error', stop)
      child.stdin.on('error', stop)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        if (stopped || done) return
        output += chunk
        if (output.length > 64 * 1024 * 1024) stop(new Error('The Slide Scratchpad answer was too large.'))
      })
      child.stderr.on('data', (chunk: Buffer) => { if (diagnostic.length < 1000) diagnostic += chunk.toString() })
      child.on('close', () => { activeChildren.delete(child); finish() })
      try { child.stdin.end(input) } catch (error) { stop(error instanceof Error ? error : new Error(String(error))) }
    })
  }
  // Cache only material read and checked by this disk worker, scoped to the held folder.
  // The next worker verifies each source and sidecar identity before reusing its private snapshot.
  let scannedFolder: ScratchFileIdentity | null = null
  let scannedFiles = new Map<string, { key: string; file: ScratchDiskFile }>()
  return {
    sketchRead: (name: string): Promise<ScratchSketch> => run({ action: 'sketch-read', name }),
    sketchCreate: (text: string): Promise<ScratchSketch> => run({ action: 'sketch-create', text }),
    sketchWrite: (name: string, revision: string, text: string): Promise<ScratchSketch> => run({ action: 'sketch-write', name, revision, text }),
    async scan(extensions: string[]): Promise<ScratchDiskScan> {
      const previous = scannedFiles
      const { entries, ...scan } = await run<DiskScanReply>({
        action: 'scan', extensions, knownFolder: scannedFolder,
        known: Object.fromEntries([...previous].map(([name, entry]) => [name, { key: entry.key, copy: entry.file.path }]))
      })
      const next = new Map<string, { key: string; file: ScratchDiskFile }>()
      const files = entries.map(entry => {
        const file = entry.file ?? previous.get(entry.name)!.file
        if (entry.key !== null) next.set(entry.name, { key: entry.key, file })
        return file
      })
      scannedFolder = scan.folder
      scannedFiles = next
      return { ...scan, files }
    },
    write: (text: string, previous: string | null, folder: ScratchFileIdentity | null): Promise<void> => run({ action: 'write', text, previous, folder }),
    backup: (name: string, previous: string, folder: ScratchFileIdentity | null): Promise<void> => run({ action: 'backup', name, previous, folder })
  }
}
