/**
 * Minimal ambient types for `d3-force-3d`, which ships none.
 *
 * Deliberately narrow: only the forces `forces.ts` builds, and only the setters
 * it calls. A fuller transcription of d3's API would be mostly untested
 * guesswork -- when a new force or setter is needed, add it here alongside the
 * call site that needs it.
 *
 * The force objects are opaque to us in every other respect: they are handed
 * straight to `r3f-forcegraph`'s `d3Force(name, force)` and never inspected.
 */
declare module "d3-force-3d" {
  /** A d3 force. Every setter returns the force itself, so calls chain. */
  export interface Force {
    id(accessor: unknown): Force
    distance(value: unknown): Force
    strength(value: unknown): Force
    radius(value: unknown): Force
    iterations(count: number): Force
  }

  export function forceLink(links?: unknown[]): Force
  export function forceManyBody(): Force
  export function forceCollide(radius?: unknown): Force
  export function forceRadial(
    radius: unknown,
    x?: number,
    y?: number,
    z?: number,
  ): Force
  export function forceCenter(x?: number, y?: number, z?: number): Force
  export function forceX(x?: unknown): Force
  export function forceY(y?: unknown): Force
  export function forceZ(z?: unknown): Force
}
