import { ChevronLeft } from 'lucide-react'

type Props = {
  /** Visible chevron size in px (approx. 16–20 recommended). */
  size?: number
  className?: string
}

/**
 * Rounded left chevron used for back/navigation controls.
 *
 * Lucide `ChevronLeft` is a pure chevron (no stem, rounded caps and joins by
 * default). The stroke is thickened to 2.75 so it reads as a bold, soft
 * chevron instead of a sharp arrow. Colors inherit from the parent button's
 * `color`, so existing theme-aware tokens keep working.
 */
export default function BackChevron({ size = 18, className }: Props) {
  return (
    <ChevronLeft
      size={size}
      strokeWidth={2.75}
      className={className}
      aria-hidden="true"
      style={{ strokeLinecap: 'round', strokeLinejoin: 'round' }}
    />
  )
}
