/** Shared exact ratio primitive for certification verification scoring. */
export function verificationFraction(numerator: number, denominator: number, emptyFallback: number): number {
  return denominator > 0 ? numerator / denominator : emptyFallback;
}
