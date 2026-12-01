// The desktop presentation's scroll protocol. Each host supplies the current pair of surfaces.
// Scripts receive only validated pixel coordinates and child indexes. They grant no page a bridge.
import { withDeadline, type DeadlineTimers } from './live-page-freeze.ts'

type ScrollPosition = [path: number[], x: number, y: number]
type Execute = (script: string) => Promise<unknown>

export const PAGE_FOLLOW_TIMEOUT_MS = 1000
const MAX_POSITIONS = 33
const MAX_DEPTH = 32

const SAVED_VIEW = 'window.__twPageFollowSavedSurface?.()'

function readScroll(rootExpression: string, isDocument: boolean): string {
  return `(() => {
  const root = ${rootExpression};
  if (!root) return null;
  const tree = ${isDocument ? 'document.documentElement' : 'root'};
  const events = ${isDocument ? 'document' : 'root'};
  const key = Symbol.for('talkweaver.page-scroll');
  const paths = events[key] ?? new Map();
  function remember(target) {
    if (!(target instanceof Element) || target === root || target === tree) return;
    const path = [];
    for (let el = target; el && el !== tree; el = el.parentElement) {
      if (!el.parentElement || path.length === ${MAX_DEPTH}) return;
      path.unshift(Array.prototype.indexOf.call(el.parentElement.children, el));
    }
    const address = path.join('.');
    paths.delete(address);
    paths.set(address, path);
    if (paths.size >= ${MAX_POSITIONS}) paths.delete(paths.keys().next().value);
  }
  if (!events[key]) {
    events.addEventListener('scroll', ({ target }) => remember(target), { capture: true, passive: true });
    events[key] = paths;
  }
  ${isDocument ? '' : `// Saved views know their nested scroll surfaces, even before the first listener.
  for (const scroller of root.querySelectorAll('.embed-saved-view-scroll')) {
    if (scroller.scrollLeft || scroller.scrollTop) remember(scroller);
  }`}
  const positions = [[[], ${isDocument ? 'scrollX, scrollY' : 'root.scrollLeft, root.scrollTop'}]];
  for (const path of paths.values()) {
    const el = path.reduce((at, index) => at?.children[index], tree);
    if (el) positions.push([path, el.scrollLeft, el.scrollTop]);
  }
  return positions;
})()`
}

export const READ_PAGE_SCROLL = readScroll('window', true)
export const READ_SAVED_VIEW_SCROLL = readScroll(SAVED_VIEW, false)

function checkedPositions(value: unknown): ScrollPosition[] | null {
  if (!Array.isArray(value) || !value.length || value.length > MAX_POSITIONS) return null
  const positions: ScrollPosition[] = []
  for (const item of value) {
    if (!Array.isArray(item) || item.length !== 3) return null
    const [path, x, y] = item
    if (!Array.isArray(path) || path.length > MAX_DEPTH || !path.every(i => Number.isSafeInteger(i) && i >= 0)) return null
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 2 ** 25 || Math.abs(y) > 2 ** 25) return null
    positions.push([path, x, y])
  }
  return positions
}

function reachedPositions(wanted: ScrollPosition[], actual: ScrollPosition[] | null): boolean {
  return actual?.length === wanted.length && wanted.every(([path, x, y], index) => {
    const [actualPath, actualX, actualY] = actual[index]
    return path.length === actualPath.length && path.every((part, index) => part === actualPath[index])
      && Math.abs(x - actualX) <= 1 && Math.abs(y - actualY) <= 1
  })
}

export function pageScrollFollower(timers: DeadlineTimers = globalThis as unknown as DeadlineTimers): (pair: {
  key: string
  read: Execute
  write: Execute
  current: () => boolean
  savedView?: boolean
  deadline?: number
}) => Promise<void> {
  let last = ''
  let pending = false
  return async ({ key, read, write, current, savedView, deadline = Date.now() + PAGE_FOLLOW_TIMEOUT_MS }) => {
    if (pending) return
    pending = true
    try {
      const sample = await withDeadline(read(savedView ? READ_SAVED_VIEW_SCROLL : READ_PAGE_SCROLL), deadline, Date.now, timers)
      const positions = sample.ok ? checkedPositions(sample.value) : null
      if (!positions || !current()) return
      const encoded = JSON.stringify(positions)
      const next = `${key}\n${encoded}`
      if (next === last) return
      const root = savedView ? SAVED_VIEW : 'window'
      const applied = await withDeadline(write(`(() => {
        const root = ${root};
        if (!root) return false;
        const tree = ${savedView ? 'root' : 'document.documentElement'};
        const reached = [];
        for (const [path, left, top] of ${encoded}) {
          const element = path.length ? path.reduce((at, index) => at?.children[index], tree) : root;
          if (!element?.scrollTo) continue;
          element.scrollTo({ left, top, behavior: 'instant' });
          reached.push([path, ${savedView ? 'element.scrollLeft, element.scrollTop'
            : 'path.length ? element.scrollLeft : scrollX, path.length ? element.scrollTop : scrollY'}]);
        }
        return reached;
      })()`), deadline, Date.now, timers)
      if (applied.ok && current() && reachedPositions(positions, checkedPositions(applied.value))) last = next
    } catch {
      // A frame can disappear or its renderer can refuse a script during navigation.
    } finally {
      pending = false
    }
  }
}
