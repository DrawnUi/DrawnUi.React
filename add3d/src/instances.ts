// Many rigid copies of one mesh drawn in one call (DrawnUi.Add3d InstancedMesh3D, .NET; instanced draws, DrawnUI for Rust).
import type { Mat4 } from "./math";
import type { InstanceStream3D } from "./renderer";

/**
 * One rigid copy. On the field: X, Y in layer points (where it stands, the bottom center), Size its height in points,
 * Facing in degrees. Made with WorldInstance: placed in world units by its matrix, with the model's own pivot (use a
 * SkiaScene3D.Camera). Color replaces the material's color; undefined keeps it.
 */
export interface MeshInstance3D { X: number; Y: number; Size: number; Facing?: number; Color?: string; World?: Mat4 }

/** A copy placed in world units by a finite right-handed affine matrix (column-major). Throws for any other. */
export function WorldInstance(transform: Mat4, color?: string): MeshInstance3D {
  const m = transform;
  const extent = Math.max(Math.hypot(m[0], m[1], m[2]), Math.hypot(m[4], m[5], m[6]), Math.hypot(m[8], m[9], m[10]));
  const det = m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);
  if (!Number.isFinite(det) || det <= 0 || !Number.isFinite(extent) || m[3] !== 0 || m[7] !== 0 || m[11] !== 0 || m[15] !== 1
    || !Number.isFinite(m[12]) || !Number.isFinite(m[13]) || !Number.isFinite(m[14]))
    throw new RangeError("Expected finite right-handed affine transform.");
  return { X: m[12], Y: m[13], Size: extent, Facing: 0, Color: color, World: Float32Array.from(m) };
}

function Validate(v: MeshInstance3D): void {
  if (!Number.isFinite(v.X) || !Number.isFinite(v.Y) || !Number.isFinite(v.Facing ?? 0) || !Number.isFinite(v.Size) || v.Size <= 0)
    throw new RangeError("Use finite coordinates and a positive height.");
}

/**
 * A single opaque mesh repeated across a SkiaScene3D (SkiaScene3D.AddInstances). All copies share one material. Changes
 * to copies are uploaded together on the next render; panning changes only a draw value. Use normal scene objects for
 * bones, picking a single copy, transparency.
 */
export class InstancedMesh3D {
  /** @internal */ readonly Items: MeshInstance3D[];
  /** @internal */ Revision = 0;
  /** @internal */ Offset = 0;
  /** @internal */ Left = 0;
  /** @internal */ Width = 0;
  /** @internal what the GPU draws, made by the layer */
  Stream?: InstanceStream3D;

  /** @internal */
  constructor(private readonly invalidate: () => void, items: readonly MeshInstance3D[]) {
    if (items.length === 0) throw new RangeError("Supply at least one copy.");
    for (const item of items) {
      Validate(item);
      if (!!item.World !== !!items[0].World) throw new RangeError("Keep field and world copies in separate batches.");
    }
    this.Items = items.slice();
  }

  /** @internal placed in world units */
  get Spatial(): boolean { return !!this.Items[0].World; }

  get Count(): number { return this.Items.length; }

  Get(index: number): MeshInstance3D { return this.Items[index]; }

  /** Replaces one copy (the same kind: field or world). */
  Set(index: number, value: MeshInstance3D): void {
    Validate(value);
    if (!!value.World !== this.Spatial) throw new RangeError("Cannot change coordinate space.");
    this.Items[index] = value;
    this.Revision++;
    this.invalidate();
  }

  /** Replaces every world copy's matrix (one per copy); colors stay. Nothing changes when one is refused. */
  SetTransforms(transforms: readonly Mat4[]): void {
    if (!this.Spatial || transforms.length !== this.Count) throw new RangeError("Expected one transform per world copy.");
    const made = transforms.map((m, i) => WorldInstance(m, this.Items[i].Color));
    for (let i = 0; i < made.length; i++) this.Items[i] = made[i];
    this.Revision++;
    this.invalidate();
  }

  /** Absolute horizontal offset in points. With a positive width, each foot wraps into [left, left + width). */
  PanX(offset: number, left = 0, width = 0): void {
    if (!Number.isFinite(offset) || !Number.isFinite(left) || !Number.isFinite(width) || width < 0) throw new RangeError("Use finite values and a width of 0 or more.");
    if (width > 0) offset %= width;
    if (this.Offset === offset && this.Left === left && this.Width === width) return;
    this.Offset = offset; this.Left = left; this.Width = width;
    this.invalidate();
  }
}
