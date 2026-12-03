import { setTimeout as delay } from 'node:timers/promises'

export const deckSession = page => new URL(page.url()).searchParams.get('session')

// Opening the editor can create hidden thumbnail windows. A new Page event by
// itself cannot identify a presentation or tell us when its deck has loaded.
export async function waitForDeckWindow(app, role, { session, timeout = 45_000 } = {}) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const deck = app.windows().find(page => {
      if (page.isClosed()) return false
      const url = new URL(page.url() || 'about:blank')
      if (url.protocol !== 'file:' || url.searchParams.get('livepage') !== '1') return false
      const deckRole = url.searchParams.has('presenter') ? 'presenter' :
        url.searchParams.has('audience') ? 'audience' : 'standalone'
      return deckRole === role && (session === undefined || session === url.searchParams.get('session'))
    })
    if (deck) {
      await deck.waitForLoadState('domcontentloaded')
      return deck
    }
    await delay(50)
  }
  throw new Error('No TalkWeaver deck window opened for role ' + role)
}
