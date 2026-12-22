// Plays a scene's animations: one main animation (looped, once and back, or held on its last frame), a cross-fade from
// the one before, and animations layered on top for other objects. Port of DrawnUi.Add3d Player3D.
import { QuatMul, QuatNormalize, QuatSlerp, SlerpInto } from "./math";
import { LOCAL, type MorphWeights, type Scene3D, type Track } from "./scene";

/** How a layer mixes into what plays below it (DrawnUi.Rust player.rs Mix, .NET Player3D LayerMix). */
export interface LayerMix {
  /** The nodes it moves (a bone and what hangs under it), by node index; undefined = all its animation moves. */
  Mask?: boolean[];
  /** 0 = nothing of it, 1 = all of it. */
  Weight: number;
  /** Added to what plays below: its change from its own first frame (three.js makeClipAdditive). */
  Additive: boolean;
}

/** The translation and scale slots of a node's local transform (rotation at 3..6). */
const TS = [0, 1, 2, 7, 8, 9];

export class Player3D {
  /** The main animation; Animation -1 = none. */
  Main: Track = { Animation: -1, Time: 0, Looped: true };
  /** The animation the main one fades from, and the seconds the fade has run. */
  private fading: Track = { Animation: -1, Time: 0, Looped: true };
  private fadeElapsed = 0;
  /** Cross-fade length, seconds. */
  Fade = 0.25;
  /** A once-only animation goes back to this looping one when it ends (-1 = none). */
  private backTo = -1;
  /** Animations playing at the same time as the main one. */
  private readonly layers: Track[] = [];
  Playing = true;
  Speed = 1;
  private old = new Float32Array(0);
  private readonly mixes = new Map<number, LayerMix>();
  private now = new Float32Array(0);
  private first = new Float32Array(0);

  /** Loops the scene's first animation (none when it has none). */
  constructor(scene?: Scene3D) {
    if (scene && scene.Animations.length > 0) this.Main = { Animation: 0, Time: 0, Looped: true };
  }

  get HasMain(): boolean { return this.Main.Animation >= 0; }

  private Start(animation: number, looped: boolean): void {
    if (this.Main.Animation >= 0 && this.Fade > 0) { this.fading = { ...this.Main }; this.fadeElapsed = 0; }
    this.Main = { Animation: animation, Time: 0, Looped: looped };
    this.Playing = true;
  }

  /** Ends a fade at once (the first animation shows without one). */
  FadeNow(): void { this.fading.Animation = -1; }

  /** Loops `animation`, blending into it. */
  Play(animation: number): void { this.backTo = -1; this.Start(animation, true); }

  /** Plays `animation` once, then blends back into the looping one that played before it. */
  PlayOnce(animation: number): void {
    if (this.Main.Animation >= 0 && this.Main.Looped) this.backTo = this.Main.Animation;
    this.Start(animation, false);
  }

  /** Plays `animation` once and stays on its last frame. */
  Hold(animation: number): void { this.backTo = -1; this.Start(animation, false); }

  /** Shows `animation` at `seconds` and stops there: no fade, no loop (scrubbing, a pose for a still). */
  PoseAt(animation: number, seconds: number): void {
    this.Main = { Animation: animation, Time: Math.max(seconds, 0), Looped: false };
    this.fading.Animation = -1;
    this.backTo = -1;
    this.Playing = false;
  }

  /**
   * The morph weights of this frame, as changes from each node's rest weights (DrawnUi.Rust player.rs morphs): the main
   * animation, cross-faded from the one before, then the layers by their mix. Nodes with nothing to change are left out.
   */
  Morphs(scene: Scene3D): MorphWeights | undefined {
    if (scene.MorphRest.size === 0) return undefined;
    let state: MorphWeights = new Map();
    if (this.Main.Animation >= 0) {
      state = scene.MorphOffsets(this.Main);
      if (this.fading.Animation >= 0) {
        const f = Math.min(Math.max(this.fadeElapsed / this.Fade, 0), 1);
        for (const ws of state.values()) for (let i = 0; i < ws.length; i++) ws[i] *= f;
        for (const [node, old] of scene.MorphOffsets(this.fading)) {
          let v = state.get(node);
          if (!v) state.set(node, (v = new Float32Array(old.length)));
          for (let i = 0; i < v.length; i++) v[i] += old[i] * (1 - f);
        }
      }
    }
    for (const layer of this.layers) {
      const mix = this.mixes.get(layer.Animation);
      const f = mix ? Math.min(Math.max(mix.Weight, 0), 1) : 1;
      const first = mix?.Additive ? scene.MorphOffsets({ ...layer, Time: 0 }) : undefined;
      for (const [node, ws] of scene.MorphOffsets(layer)) {
        if (mix?.Mask && !mix.Mask[node]) continue;
        let v = state.get(node);
        if (!v) state.set(node, (v = new Float32Array(ws.length)));
        const a = first?.get(node);
        for (let i = 0; i < v.length; i++) v[i] += f * (ws[i] - (a ? a[i] : v[i]));
      }
    }
    // zero changes dropped only now: an additive layer can take its first key away from a sample equal to rest
    for (const [node, ws] of state) if (ws.every((w) => w === 0)) state.delete(node);
    return state.size ? state : undefined;
  }

  /** Loops another animation together with the main one. */
  AddLayer(animation: number): void {
    if (!this.layers.some((l) => l.Animation === animation)) this.layers.push({ Animation: animation, Time: 0, Looped: true });
    this.Playing = true;
  }

  RemoveLayer(animation: number): void {
    for (let i = this.layers.length - 1; i >= 0; i--) if (this.layers[i].Animation === animation) this.layers.splice(i, 1);
  }

  /** How the layer playing `animation` mixes in; kept per animation, set before or while it plays. */
  Mix(animation: number): LayerMix {
    let mix = this.mixes.get(animation);
    if (!mix) this.mixes.set(animation, (mix = { Weight: 1, Additive: false }));
    return mix;
  }

  /** Something moves: the frames go on. */
  get Busy(): boolean { return this.fading.Animation >= 0 || (this.Playing && (this.Main.Animation >= 0 || this.layers.length > 0)); }

  /** One frame of time. Returns the once-only animation that just ended, -1 when none did. */
  Advance(scene: Scene3D, delta: number): number {
    if (!this.Playing) return -1;
    const step = delta * this.Speed;
    if (this.fading.Animation >= 0) {
      this.fading.Time += step;
      this.fadeElapsed += delta;
      if (this.fadeElapsed >= this.Fade) this.fading.Animation = -1;
    }
    for (const l of this.layers) l.Time += step;
    if (this.Main.Animation < 0) return -1;
    this.Main.Time += step;
    const duration = this.Main.Animation < scene.Animations.length ? scene.Animations[this.Main.Animation].Duration : 0;
    if (this.Main.Looped || this.Main.Time < duration) return -1;
    this.Main.Time = duration;
    const ended = this.Main.Animation;
    if (this.backTo >= 0) { const back = this.backTo; this.backTo = -1; this.Start(back, true); }
    else this.Playing = this.layers.length > 0; // held on its last frame (a death)
    return ended;
  }

  /** The local transform of every node (10 floats each): the file's, then the animations' (blended while fading). */
  Locals(scene: Scene3D, local: Float32Array): void {
    scene.Rest(local);
    if (this.Main.Animation >= 0) {
      if (this.fading.Animation >= 0) {
        const n = scene.Nodes.length;
        if (this.old.length < n * LOCAL) this.old = new Float32Array(n * LOCAL);
        const old = this.old;
        scene.Rest(old);
        scene.Apply(this.fading, old);
        scene.Apply(this.Main, local);
        const w = Math.min(Math.max(this.fadeElapsed / this.Fade, 0), 1);
        for (let i = 0; i < n; i++) {
          const at = i * LOCAL;
          for (let k = 0; k < 3; k++) {
            local[at + k] = old[at + k] + (local[at + k] - old[at + k]) * w;
            local[at + 7 + k] = old[at + 7 + k] + (local[at + 7 + k] - old[at + 7 + k]) * w;
          }
          SlerpInto(local, at + 3, old, at + 3, local, at + 3, w);
        }
      } else scene.Apply(this.Main, local);
    }
    for (const layer of this.layers) {
      const mix = this.mixes.get(layer.Animation);
      if (mix) this.ApplyMix(scene, layer, mix, local); else scene.Apply(layer, local);
    }
  }

  private ApplyMix(scene: Scene3D, track: Track, mix: LayerMix, local: Float32Array): void {
    const n = scene.Nodes.length, w = Math.min(Math.max(mix.Weight, 0), 1), mask = mix.Mask;
    if (this.now.length < n * LOCAL) this.now = new Float32Array(n * LOCAL);
    const now = this.now;
    // ponytail: whole-scene copies per layer and frame, as Rust; sample only the layer's channels if scenes with
    // thousands of nodes and several layers show it
    if (mix.Additive) {
      if (this.first.length < n * LOCAL) this.first = new Float32Array(n * LOCAL);
      const first = this.first;
      scene.Rest(first);
      scene.Apply({ Animation: track.Animation, Time: 0, Looped: false }, first);
      now.set(first.subarray(0, n * LOCAL));
      scene.Apply(track, now);
      for (let i = 0; i < n; i++) {
        if (mask && !mask[i]) continue;
        const at = i * LOCAL;
        for (const k of TS) local[at + k] += (now[at + k] - first[at + k]) * w;
        // below * slerp(identity, inverse(first) * now, w)
        const f: [number, number, number, number] = [-first[at + 3], -first[at + 4], -first[at + 5], first[at + 6]];
        const turn = QuatSlerp([0, 0, 0, 1], QuatMul(f, [now[at + 3], now[at + 4], now[at + 5], now[at + 6]]), w);
        const q = QuatNormalize(QuatMul([local[at + 3], local[at + 4], local[at + 5], local[at + 6]], turn));
        local[at + 3] = q[0]; local[at + 4] = q[1]; local[at + 5] = q[2]; local[at + 6] = q[3];
      }
      return;
    }
    now.set(local.subarray(0, n * LOCAL));
    scene.Apply(track, now);
    for (let i = 0; i < n; i++) {
      if (mask && !mask[i]) continue;
      const at = i * LOCAL;
      for (const k of TS) local[at + k] += (now[at + k] - local[at + k]) * w;
      SlerpInto(local, at + 3, local, at + 3, now, at + 3, w);
    }
  }
}
