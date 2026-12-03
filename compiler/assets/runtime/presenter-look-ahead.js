// The private cursor never enters the deck state. The normal publisher is reachable here
// only through the two explicit Show inputs, after the workspace has been left.
export function createPresenterLookAhead(options) {
  const { document, root, slides } = options
  const get = id => document.getElementById(id)
  const panel = get('presenterLookWorkspace')
  const controls = get('presenterLookControls')
  const toggle = get('presenterLookAhead')
  const stage = get('presenterLookSlide')
  const grid = get('presenterLookGridPane')
  const gridButton = get('presenterLookGrid')
  const back = get('presenterLookPrevious')
  const next = get('presenterLookNext')
  const show = get('presenterLookShow')
  const cancel = get('presenterLookCancel')
  const notes = get('presenterLookNotes')
  const notesBody = get('presenterLookNotesBody')
  const status = get('presenterLookStatus')
  const room = get('presenterLookAudience')
  const nextPicture = get('presenterLookNextPicture')
  const nextLabel = get('presenterLookNextLabel')
  const roomLabel = get('presenterLookRoomLabel')
  const roomTitle = get('presenterLookRoomTitle')
  const roomDetail = get('presenterLookRoomDetail')
  const title = get('presenterLookTitle')
  let selection = null
  let gridOpen = false
  let destination = false
  let destinationRevision = 0
  let pointerRevision = null
  let enterHeld = false
  let presenceTimer = null
  let gridObserver = null

  const active = () => selection !== null
  const write = (element, value) => { if (element.textContent !== value) element.textContent = value }
  const anchor = () => options.index()
  const number = index => index + 1
  const select = index => {
    const picked = Math.max(0, Math.min(slides.length - 1, index))
    if (picked === selection) return
    selection = picked
    renderSelection()
    if (gridOpen) focusCard()
  }
  function updateDestination() {
    const connected = options.hasAudience()
    if (connected === destination) return false
    destination = connected
    destinationRevision++
    return true
  }
  function renderRoom() {
    if (!active()) return
    updateDestination()
    const audienceIndex = anchor()
    if (gridOpen) grid.querySelector('[data-look-slide="' + audienceIndex + '"]')?.classList.toggle('tw-look-grid-room', destination)
    const counter = String(number(audienceIndex))
    const viewing = destination ? options.audienceContent(room) : null
    room.hidden = !destination
    room.closest('.tw-look-room').toggleAttribute('data-audience', destination)
    write(roomLabel, destination ? 'The audience sees this' : 'Rehearsal')
    write(roomTitle, viewing?.title || (destination ? 'Slide ' + counter + ' · ' + options.title(audienceIndex) : 'No audience connected'))
    write(roomDetail, viewing?.detail || (destination ? 'Stays here until you show another slide.' : ''))
    const position = destination ? viewing ? 'Deck on ' : 'Audience on ' : 'Rehearsal on '
    write(status, position + counter + ' · Looking at ' + number(selection))
    show.classList.toggle('tw-look-send', destination)
    show.classList.toggle('tw-look-private-action', !destination)
    show.hidden = false
    const label = destination ? 'Show slide ' + number(selection) + ' to the audience' : 'Rehearse from slide ' + number(selection)
    const cancelLabel = viewing?.cancel || 'Go back to slide ' + counter + ', change nothing'
    write(show.querySelector('.tw-look-action-label'), label)
    write(cancel.querySelector('.tw-look-action-label'), cancelLabel)
    show.dataset.tip = label
    cancel.dataset.tip = cancelLabel
  }
  function renderSelection() {
    const slide = slides[selection]
    const view = 'Only you see this · '
    title.textContent = view + (gridOpen ? 'All ' + slides.length + ' slides' : 'Slide ' + number(selection) + ' of ' + slides.length)
    stage.hidden = gridOpen
    grid.hidden = !gridOpen
    gridButton.textContent = gridOpen ? 'One slide at a time' : 'Grid'
    gridButton.dataset.tip = gridOpen ? 'Look at one slide at a time' : 'Open private slide grid'
    gridButton.setAttribute('aria-expanded', String(gridOpen))
    back.disabled = selection === 0
    next.disabled = selection === slides.length - 1
    if (!gridOpen) options.picture(stage, selection)
    renderRoom()
    if (gridOpen) {
      for (const card of grid.querySelectorAll('[data-look-slide]')) {
        const index = Number(card.dataset.lookSlide)
        card.tabIndex = index === selection ? 0 : -1
        card.setAttribute('aria-pressed', String(index === selection))
        card.classList.toggle('tw-look-grid-room', destination && index === anchor())
      }
    }
    notes.hidden = root.dataset.notesPlacement === 'off'
    get('presenterLookNotesLabel').textContent = 'Notes for slide ' + number(selection) + ' · only you'
      + (root.dataset.notesPlacement === 'camera-column' ? ' · By hand' : '')
    const note = slide.querySelector('aside.notes')?.cloneNode(true)
    if (note?.textContent.trim()) notesBody.replaceChildren(note)
    else notesBody.textContent = 'No notes on this slide.'
    notesBody.scrollTop = 0
    const preview = gridOpen ? selection : selection + 1
    nextLabel.textContent = gridOpen ? 'Looking at slide ' + number(selection) : 'After slide ' + number(selection) + ' · only you'
    options.picture(nextPicture, preview)
  }
  function focusCard() {
    const card = grid.querySelector('[aria-pressed="true"]')
    card?.focus({ preventScroll: true })
    card?.scrollIntoView?.({ block: 'nearest' })
  }
  function hydrateCard(card) {
    if (!card || card.dataset.lookReady) return
    card.dataset.lookReady = '1'
    options.picture(card.querySelector('.preview'), Number(card.dataset.lookSlide))
  }
  function buildGrid() {
    grid.replaceChildren()
    let group = null
    let previousSection
    const cards = []
    slides.forEach((slide, index) => {
      const section = options.section(index)
      if (!group || section !== previousSection) {
        previousSection = section
        group = document.createElement('section')
        group.className = 'tw-look-grid-section'
        const heading = document.createElement('h3')
        heading.textContent = section || 'Opening'
        group.append(heading)
        grid.append(group)
      }
      const card = document.createElement('button')
      card.type = 'button'
      card.className = 'tw-look-card'
      card.dataset.lookSlide = String(index)
      card.dataset.lookStatus = options.status(index) || ''
      const picture = document.createElement('span')
      picture.className = 'preview'
      const label = document.createElement('span')
      label.className = 'tw-look-card-label'
      label.textContent = number(index) + ' · ' + options.title(index)
        + (card.dataset.lookStatus === 'skipped' ? ' · skipped' : '')
      card.append(picture, label)
      group.append(card)
      cards.push(card)
    })
    if (typeof IntersectionObserver === 'function') {
      gridObserver = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          gridObserver.unobserve(entry.target)
          hydrateCard(entry.target)
        }
      }, { root: grid, rootMargin: '120px' })
      for (const card of cards) gridObserver.observe(card)
    } else {
      hydrateCard(cards[selection])
    }
  }
  function clearGrid() {
    gridObserver?.disconnect()
    gridObserver = null
    grid.replaceChildren()
  }
  function switchGrid() {
    if (!active()) return
    gridOpen = !gridOpen
    if (gridOpen) buildGrid()
    else clearGrid()
    renderSelection()
    if (gridOpen) focusCard()
    else gridButton.focus()
  }
  function start() {
    if (active()) return
    selection = anchor()
    gridOpen = false
    updateDestination()
    root.dataset.lookAhead = '1'
    document.documentElement.dataset.twLookAhead = '1'
    status.hidden = panel.hidden = controls.hidden = false
    toggle.setAttribute('aria-pressed', 'true')
    options.onEnter()
    renderSelection()
    panel.focus()
    presenceTimer = setInterval(renderRoom, 1000)
  }
  function exit(showing = false) {
    document.activeElement?.blur()
    selection = null
    clearInterval(presenceTimer)
    clearGrid()
    delete root.dataset.lookAhead
    delete document.documentElement.dataset.twLookAhead
    status.hidden = panel.hidden = controls.hidden = true
    show.hidden = true
    toggle.setAttribute('aria-pressed', 'false')
    options.onLeave(showing)
  }
  function commit(pointer) {
    if (!active()) return
    if (updateDestination() || (pointer && pointerRevision !== null && pointerRevision !== destinationRevision)) {
      renderRoom()
      return
    }
    const chosen = selection
    const send = destination
    exit(true)
    options.show(chosen, send)
  }

  function moveRow(delta) {
    const cards = [...grid.querySelectorAll('[data-look-slide]')]
    const current = cards[selection].getBoundingClientRect()
    const nextRow = cards.map(card => [card, card.getBoundingClientRect()])
      .filter(([, rect]) => delta * (rect.top - current.top) > 1)
      .sort(([, a], [, b]) => delta * (a.top - b.top)
        || Math.abs(a.left - current.left) - Math.abs(b.left - current.left))
    if (nextRow.length) select(Number(nextRow[0][0].dataset.lookSlide))
    else if (current.height === 0) select(selection + delta)
  }
  function handleKey(event) {
    if (event.key === 'Enter' && enterHeld) return true
    if (!active()) return false
    const key = event.key
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
    if (key === 'Tab') return false
    if (key === 'Escape') { exit(); return true }
    if (options.shortcut(event)) { if (!event.repeat) exit(); return true }
    if (key === 'Enter' && plain) {
      const control = event.target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), button, a[href], summary, [role], [tabindex]')
      const card = gridOpen ? control?.closest('[data-look-slide]') : null
      if (control && control !== panel && control !== show && !card) return false
      if (event.repeat) return true
      enterHeld = true
      if (card && Number(card.dataset.lookSlide) !== selection) select(Number(card.dataset.lookSlide))
      else commit(false)
      return true
    }
    if (options.notesKey(event)) {
      notesBody.scrollTop += (event.shiftKey ? -1 : 1) * Math.max(24, notesBody.clientHeight - 28)
      return true
    }
    if (!plain) return true
    if (key === 'Home') select(0)
    else if (key === 'End') select(slides.length - 1)
    else if (gridOpen && (key === 'ArrowDown' || key === 'ArrowUp')) moveRow(key === 'ArrowDown' ? 1 : -1)
    else if (key === ' ' && event.target?.closest?.('button') === show) return true
    else if (options.direction(event)) select(selection + options.direction(event))
    return true
  }
  function page(move) {
    if (!active()) return
    if (move === 'first') select(0)
    else if (move === 'last') select(slides.length - 1)
    else if (move === 'next') select(selection + 1)
    else if (move === 'previous') select(selection - 1)
  }
  toggle.addEventListener('click', () => { if (active()) exit(); else start() })
  gridButton.addEventListener('click', switchGrid)
  back.addEventListener('click', () => { if (active()) select(selection - 1) })
  next.addEventListener('click', () => { if (active()) select(selection + 1) })
  grid.addEventListener('click', event => {
    const card = event.target.closest('[data-look-slide]')
    if (active() && gridOpen && card) select(Number(card.dataset.lookSlide))
  })
  show.addEventListener('pointerdown', () => { pointerRevision = destinationRevision })
  show.addEventListener('click', event => {
    commit(event.detail > 0)
    pointerRevision = null
  })
  cancel.addEventListener('click', () => { if (active()) exit() })
  document.defaultView.addEventListener('keyup', event => { if (event.key === 'Enter') enterHeld = false }, true)
  document.defaultView.addEventListener('blur', () => { enterHeld = false })
  document.defaultView.addEventListener('pagehide', () => clearInterval(presenceTimer), { once: true })
  return { active, start, handleKey, page, renderRoom, owns: node => Boolean(node?.nodeType && (panel.contains(node) || controls.contains(node))) }
}

export function presenterLookAheadRuntimeSource() {
  return createPresenterLookAhead.toString()
}
