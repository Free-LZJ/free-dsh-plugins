/**
 * The glyph for the sidebar row and the workbench card.
 *
 * Hand-drawn for the same reason the mail panel draws its own: the shell's icon
 * set has no checklist or backlog glyph, and a wrong affordance costs more than
 * a dozen lines of SVG. The host owns the accessible label, so this stays
 * `aria-hidden`.
 *
 * @module @free-lzj/dsh-backlog/client/BacklogIcon
 */

/**
 * Render a checklist at the size the host asks for.
 * @param props - the requested edge in pixels.
 * @returns decorative checklist icon.
 */
export function BacklogIcon({ size }: { readonly size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 6.5 5.6 8 8.4 5" />
      <path d="M4 12.5 5.6 14 8.4 11" />
      <path d="M4 18.5 5.6 20 8.4 17" />
      <path d="M11.5 6.5h8.5M11.5 12.5h8.5M11.5 18.5h8.5" />
    </svg>
  )
}
