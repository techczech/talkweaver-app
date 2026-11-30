import { useMemo } from 'react'
import { outlineReviewDiff } from '../../../shared/outline-merge'

export default function ReviewChangedLines({ before, after }: { before: string; after: string }) {
  const diff = useMemo(() => outlineReviewDiff(before, after), [before, after])
  const trailing = diff.trailingWhitespace
  return <pre className="tw-review-diff" aria-label="Markdown changes" tabIndex={0}>
    {diff.formatting.map(({ label, before, after, count }) => <span key={JSON.stringify([label, before, after])}>
      {label}{count > 1 && ` (${count} lines)`}{' · '}<del>{before}</del>{' → '}<ins>{after}</ins>{'\n'}
    </span>)}
    {trailing && <span>
      {trailing.count === 1 ? `Trailing whitespace changed on line ${trailing.lines[0]}`
        : `Trailing whitespace changed on ${trailing.count} lines (${trailing.count > trailing.lines.length ? 'e.g. ' : ''}${trailing.lines.join(', ')})`}
      {trailing.mixed ? ` · Example from line ${trailing.lines[0]} · ` : ' · '}
      <del>{trailing.before}</del>{' → '}<ins>{trailing.after}</ins>{'\n'}
    </span>}
    {diff.lines.map((line, index) => line.op === 'add'
      ? <ins key={index}>{line.text}{'\n'}</ins> : <del key={index}>{line.text}{'\n'}</del>)}
    {diff.incomplete && 'Some text changes are too large to compare here. See the full versions.'}
    {!diff.incomplete && !diff.formatting.length && !trailing && !diff.lines.length && 'No text or formatting differences.'}
  </pre>
}
