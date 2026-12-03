export async function putBackRecordingSlideStarts(tools, readEdits, waitForSave) {
  const { revision = 0, boundaries = [] } = readEdits()
  // The transcript's rows render before Studio has loaded the saved edits that add Put back.
  await tools.waitForSelector(`[data-recording-editor][data-edits-revision="${revision}"] [data-row]`, { timeout: 30000 })
  const putBack = tools.getByRole('button', { name: 'Put back', exact: true })
  for (let i = 0; i < boundaries.length + 2; i++) {
    const left = await putBack.count()
    if (!left) break
    await putBack.first().click()
    await waitForSave()
    await tools.waitForFunction((left) => [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Put back').length < left, left, { timeout: 10000 })
  }
  const still = { boundaries: readEdits().boundaries || [], putBack: await putBack.count(), moved: await tools.locator('.tre-moved').count() }
  if (still.boundaries.length || still.putBack || still.moved) throw new Error(`precondition: moved slide starts not put back: ${JSON.stringify(still)}`)
}
