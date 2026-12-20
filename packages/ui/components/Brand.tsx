import Link from "next/link";
import { BRAND } from "../app/brand";

interface BrandMarkProps {
  size?: number;
  /**
   * The mark is decoration beside the wordmark, so it is hidden by default.
   * A caller that renders it alone passes a name and gets `role="img"` instead.
   */
  title?: string;
}

/**
 * The pennant F: a mast and two pennants that also read as the initial.
 *
 * The `-0.7` shift centres the ink box, not the viewBox: the pennants carry the
 * visual weight to the right, and an unshifted mark looks pushed over.
 */
export function BrandMark({ size = 28, title }: BrandMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      className="brand-mark"
      role={title === undefined ? undefined : "img"}
      aria-label={title}
      aria-hidden={title === undefined ? true : undefined}
      focusable="false"
    >
      <g transform="translate(-0.7 0)">
        <path
          d="M9.5 6.5v19"
          fill="none"
          stroke={BRAND.brass}
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        <path
          d="M10.5 7.8c4.7-1.1 9.9-.5 14.6 1.4l-.7 2.4c-4.6-1.9-9.5-2.4-14-1.4z"
          fill={BRAND.brassHi}
        />
        <path
          d="M10.5 14.2c4-.8 8.1-.4 11.9 1l-.5 2.3c-3.8-1.4-7.6-1.8-11.4-1z"
          fill={BRAND.brassLo}
        />
      </g>
    </svg>
  );
}

interface BrandLockupProps {
  /**
   * Where the lockup leads. The shell passes `/` because the landing route has
   * no nav entry of its own: without this the only way back is the address bar.
   * The setup wizard renders it unlinked, since it is already the whole page.
   */
  href?: string;
}

/** The sidebar lockup: mark, lowercase wordmark, tracked tagline. */
export function BrandLockup({ href }: BrandLockupProps) {
  const lockup = (
    <>
      <BrandMark />
      <div>
        <div className="brand-name">{BRAND.name}</div>
        <div className="brand-sub">{BRAND.tagline}</div>
      </div>
    </>
  );
  if (href === undefined) return <div className="brand">{lockup}</div>;
  return (
    // The wordmark is on every page; prefetching the home route from each of
    // them is one more request for a click most people never make.
    <Link className="brand" href={href} prefetch={false} aria-label={`${BRAND.name} home`}>
      {lockup}
    </Link>
  );
}
