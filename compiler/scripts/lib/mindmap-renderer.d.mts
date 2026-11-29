type MindmapNode = { text: string; children?: MindmapNode[] }
export function mindmapOutline(nodes: MindmapNode[], rootLabel?: string): {
  outline: string; branchCount: number; label: string
} | null
export function mindmapRenderOptions(accent?: string): {
  colorFreezeLevel: number
  maxWidth: number
  color: string[]
  fitRatio: number
}
