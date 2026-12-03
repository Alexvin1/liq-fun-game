/** The USDC coin as the reference draws it: a blue disc, a white ring, a dollar sign. */
export function UsdcMark() {
  return (
    <svg className="usdc-mark" viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="16" fill="#2775CA" />
      <circle cx="16" cy="16" r="11.2" fill="none" stroke="#fff" strokeWidth="1.9" />
      <text x="16" y="21.6" textAnchor="middle" fill="#fff" fontSize="15.5" fontWeight="700"
        fontFamily="-apple-system, system-ui, sans-serif">$</text>
    </svg>
  );
}
