import type { SkiaControl } from "./SkiaControl";
import type { RecyclingTemplate } from "./Types";

/**
 * Mirrors DrawnUi ViewsAdapter (ChildrenFactory): creates template instances for item indexes and,
 * with RecyclingTemplate.Enabled, keeps a pool so a view leaving the visible range is rebound to the
 * next index that needs one instead of being created again.
 */
export class ViewsAdapter {
  private readonly inUse = new Map<number, SkiaControl>();
  private readonly pool: SkiaControl[] = [];
  /** Views bound and measured ahead of the viewport (DrawnUi prepared views), not drawn yet: index -> view. */
  private readonly prepared = new Map<number, SkiaControl>();
  private warmTimer = 0;
  private template?: () => SkiaControl;
  private items: readonly unknown[] = [];
  private recycling: RecyclingTemplate = "Enabled";
  /** Views created so far (diagnostics). */
  Created = 0;

  constructor(private readonly parent: SkiaControl) {}

  get PoolSize(): number { return this.pool.length; }
  /** The items views are bound to. */
  get Items(): readonly unknown[] { return this.items; }
  get InUseCount(): number { return this.inUse.size; }

  /** New template / items / mode: every realized view is dropped (DrawnUi ApplyItemsSource). */
  Initialize(template: (() => SkiaControl) | undefined, items: readonly unknown[], recycling: RecyclingTemplate): void {
    this.template = template;
    this.items = items;
    this.recycling = recycling;
    // the views of the previous template are never used again: free what they own (caches, effects, animations)
    for (const v of this.inUse.values()) { v.Parent = undefined; v.Dispose(); }
    for (const v of this.pool) v.Dispose();
    for (const v of this.prepared.values()) v.Dispose();
    this.inUse.clear();
    this.pool.length = 0;
    this.prepared.clear();
    this.CancelWarm();
  }

  /** Items array changed but the template did not: keep views, they get rebound on next use. */
  UpdateItems(items: readonly unknown[]): void {
    this.items = items;
    this.ReleasePreparedExcept(new Set());
    for (const [index, view] of this.inUse) {
      if (index >= items.length) { this.ReleaseViewAt(index); continue; }
      if (view.BindingContext !== items[index]) view.BindingContext = items[index];
    }
  }

  GetExistingViewAtIndex(index: number): SkiaControl | undefined { return this.inUse.get(index); }

  /** Items were inserted at the head: realized views keep their item, only their index moves (no rebind). */
  ShiftIndices(by: number, items: readonly unknown[]): void {
    this.items = items;
    this.ReleasePreparedExcept(new Set());
    const moved = new Map<number, SkiaControl>();
    for (const [index, view] of this.inUse) moved.set(index + by, view);
    this.inUse.clear();
    for (const [index, view] of moved) this.inUse.set(index, view);
  }

  /** The realized view for an index, if any (no creation). */
  GetViewForIndex(index: number): SkiaControl | undefined { return this.inUse.get(index); }

  /**
   * View bound to items[index]: existing, recycled from the pool, or freshly created. `quiet`: bound before it is
   * attached, so the rebind invalidates the view alone and not the layout, which measures or draws it right away.
   */
  GetOrCreateViewForIndex(index: number, quiet = false): SkiaControl | undefined {
    const existing = this.inUse.get(index);
    if (existing) return existing;
    const ready = this.prepared.get(index);
    if (ready) {
      // bound and measured ahead: drawn now with no rebind
      this.prepared.delete(index);
      if (ready.BindingContext === this.items[index]) { ready.Parent = this.parent; this.inUse.set(index, ready); return ready; }
      this.pool.push(ready);
    }
    if (!this.template || index < 0 || index >= this.items.length) return undefined;
    let view = this.recycling === "Enabled" ? this.pool.pop() : undefined;
    if (!view) { view = this.template(); this.Created++; }
    if (!quiet) view.Parent = this.parent;
    view.ContextIndex = index;
    view.BindingContext = this.items[index];
    view.Parent = this.parent;
    this.inUse.set(index, view);
    return view;
  }

  /** Index left the visible range: recycled views go back to the pool, non-recycled ones stay realized. */
  ReleaseViewAt(index: number): void {
    const view = this.inUse.get(index);
    if (!view) return;
    if (this.recycling !== "Enabled") return; // Disabled = one view per item, kept alive
    this.inUse.delete(index);
    view.Parent = undefined; // detached until rebound: keeps pooled cells out of gestures and the accessibility tree
    this.pool.push(view);
  }

  // ---- warm pool and prepared views (DrawnUi ViewsAdapter.FillPoolInBackgroundAsync / CellPreparationService, as on
  // single-threaded WebAssembly: the work runs between frames in small slices, never inside a frame) ----

  get PreparedCount(): number { return this.prepared.size; }
  IsViewPrepared(index: number): boolean { return this.inUse.has(index) || this.prepared.has(index); }

  /**
   * A moment after the first paint, creates template views until `target` wait in the pool, 5 per slice with the
   * browser's event loop between slices, so a later scroll does not build cells in the middle of a frame.
   */
  WarmPool(target: number): void {
    if (this.recycling !== "Enabled" || !this.template || this.warmTimer) return;
    const slice = () => {
      this.warmTimer = 0;
      if (!this.template) return;
      for (let i = 0; i < 5 && this.pool.length < target; i++) { this.pool.push(this.template()); this.Created++; }
      if (this.pool.length < target) this.warmTimer = setTimeout(slice, 1) as unknown as number;
    };
    this.warmTimer = setTimeout(slice, 50) as unknown as number;
  }

  private CancelWarm(): void { if (this.warmTimer) { clearTimeout(this.warmTimer); this.warmTimer = 0; } }

  /** Binds a free view to items[index] ahead of the viewport (no parent: out of gestures and accessibility). */
  PrepareViewForIndex(index: number): SkiaControl | undefined {
    const known = this.inUse.get(index) ?? this.prepared.get(index);
    if (known) return known;
    if (this.recycling !== "Enabled" || !this.template || index < 0 || index >= this.items.length) return undefined;
    let view = this.pool.pop();
    if (!view) { view = this.template(); this.Created++; }
    view.Parent = undefined;
    view.ContextIndex = index;
    view.BindingContext = this.items[index];
    this.prepared.set(index, view);
    return view;
  }

  /** Prepared views no longer wanted go back to the pool (keeping their binding until reused). */
  ReleasePreparedExcept(keep: ReadonlySet<number>): void {
    for (const [index, view] of this.prepared) if (!keep.has(index)) { this.prepared.delete(index); this.pool.push(view); }
  }

  /** Releases every realized index outside [first, last]. */
  ReleaseOutside(first: number, last: number): void {
    if (this.recycling !== "Enabled") return;
    for (const index of [...this.inUse.keys()]) if (index < first || index > last) this.ReleaseViewAt(index);
  }

  /** Releases every realized index not in `keep` (non-contiguous sets, e.g. a looped carousel). */
  ReleaseExcept(keep: ReadonlySet<number>): void {
    if (this.recycling !== "Enabled") return;
    for (const index of [...this.inUse.keys()]) if (!keep.has(index)) this.ReleaseViewAt(index);
  }

  /** Disposes every realized and pooled view (the layout is being disposed). */
  DisposeAll(): void {
    this.CancelWarm();
    for (const v of this.inUse.values()) v.Dispose();
    for (const v of this.pool) v.Dispose();
    for (const v of this.prepared.values()) v.Dispose();
    this.inUse.clear();
    this.pool.length = 0;
    this.prepared.clear();
  }

  /** Views currently bound, in index order (gesture listeners / drawing). */
  GetViewsInUse(): SkiaControl[] {
    return [...this.inUse.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
  }
}
