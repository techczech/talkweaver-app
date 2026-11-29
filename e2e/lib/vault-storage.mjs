export async function openVaultExplorer(page) {
  const explorer = page.getByRole('dialog', { name: 'Vault Explorer', exact: true })
    .or(page.getByRole('region', { name: 'Vault Explorer', exact: true }))
  if (!await explorer.isVisible()) {
    const vault = page.locator('.workspace-view-titlebar').getByRole('button', { name: 'Vault', exact: true })
    if (await vault.isVisible()) {
      if (await vault.getAttribute('aria-expanded') !== 'true') await vault.click()
      await page.getByRole('button', { name: 'Open the full Vault Explorer', exact: true }).click()
    } else {
      await page.getByRole('button', { name: 'Vault Explorer', exact: true }).click()
    }
    await explorer.waitFor()
  }
  return explorer
}

// Exercise the storage browser through the same Explorer entry point as the app.
export async function openVaultStorage(page, { overview = false } = {}) {
  const storage = page.getByRole('dialog', { name: 'Vault Gallery', exact: true })
  if (await storage.isVisible()) return storage
  const explorer = await openVaultExplorer(page)
  if (overview) {
    await explorer.getByRole('navigation', { name: 'Location' }).getByRole('button', { name: 'All talks', exact: true }).click()
  }
  await explorer.getByRole('button', { name: 'Tools', exact: true }).click()
  await explorer.getByRole('button', { name: 'Details and storage', exact: true }).click()
  await storage.waitFor()
  return storage
}
