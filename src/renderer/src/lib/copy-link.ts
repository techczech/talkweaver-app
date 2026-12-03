/** Clipboard failure does not change the outcome of the action that produced the link. */
export async function copyLink(url: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(url)
    return true
  } catch {
    return false
  }
}

export const linkCopyMessage = (copied: boolean): string => copied ? 'Link copied' : 'The link could not be copied.'
