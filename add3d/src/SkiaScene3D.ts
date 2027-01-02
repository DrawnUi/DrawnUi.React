// A 3D layer over a 2D game field: many objects, one pass. Port of DrawnUi.Add3d SkiaScene3D (.NET) and drawnui-add3d.
import { BuildParticleSets, FaceParticles, MergedParticleUniforms, type BuiltParticles, type Particles3D } from "./particles";
import { ShaftsOf, type Light3D } from "./lights";
import { EnvLook, type Environment3D } from "./environment";
import { ActionOnTickAnimator, SkiaControl, SkiaShaderEffect, type DrawingContext, type GestureEventProcessingInfo, type SkiaGesturesParameters } from "drawnui-react/core";
import { Invert, Euler, Mul, OrthographicGl, QuatAxisAngle, FromTRS, Radians, TransformDir, TransformPoint, type Mat4, type Quat, type Vec3 } from "./math";
import { Frustum, MirrorOf, MovedBounds, OWN_LIGHT, PushBlob, ShadowsOf } from "./shadows";
import { Player3D } from "./player";
import { Slot, type PostChain3D } from "./sksl";
import { INSTANCE_FLOATS, Renderer3D, RenderTarget, type RenderItem } from "./renderer";
import { InstancedMesh3D, type MeshInstance3D } from "./instances";
import { Finish3D, LOCAL, Looks, Scene3D, type Image3D, type MaterialOverride, type MorphWeights } from "./scene";
import { Add3dSettings, CameraViewProj, Look, ShadowQuality3D, type Camera3D, type SceneAnimationEnded, type SceneHit, type Texture3D, ToneMapping, type Bloom, type Fog, type AmbientOcclusion, type LightShafts, type MirrorFloor, type MotionBlur, type DepthOfField } from "./types";
import type { Model3D } from "./shapes";
import { Prefetch3D, type IPrefetch3D } from "./prefetch";
import { ColorLinear, ColorSrgb } from "./colors";
import { DrawFlipped, RedrawAfterFrame } from "./SkiaModel3D";

/** A model the layer can place: its scene, the point it stands on and its height at rest. */
interface ModelEntry { Name: string; Scene: Scene3D; Anchor: Vec3; Height: number }

interface Object3D {
  Name: string;
  /** Motion blur: its pose the frame before, with the model and the frame count it was drawn at. */
  Before?: Float32Array; BeforeModel?: unknown; BeforeFrame?: number;
  /** A blob shadow under it in place of its shape in the shadow maps (SetBlobShadow; every object under ShadowQuality Blob). */
  Blob?: boolean;
  /** World to its field space (FieldSpace), made per frame. */
  Field?: Mat4;
  Model: ModelEntry;
  X: number; Y: number; Size: number; Facing: number;
  Visible: boolean;
  Player: Player3D;
  Materials: (MaterialOverride | undefined)[];
  Pose: Float32Array;
  Hidden: boolean[];
  /** Placed in world units (SetTransform), maybe hanging from another object or one of its nodes (Attach). */
  Spatial?: Spatial3D;
  /** Nodes posed over the animation (SetNodePose): translation and / or rotation. */
  Offsets?: { Node: number; T?: Vec3; R?: Quat }[];
  /** Morph weights of this frame (shape keys), by node. */
  Morphs?: MorphWeights;
  /** iMouse of its slots (fragCoord units). */
  Mouse?: [number, number, number, number];
  /** Copies drawn in one call (AddInstances); such an object is moved through its batch only. */
  Batch?: InstancedMesh3D;
}

interface Spatial3D {
  /** Its transform relative to its parent (or the world). */
  Local: Mat4;
  /** The object it is attached to, and that object's node it hangs from (-1 = its origin). */
  Parent?: string;
  ParentNode: number;
}

/**
 * A 3D layer over a 2D game field. Many objects, each a model with its own place, size, facing and animations, are drawn
 * in one pass into one texture; each model is read and uploaded once however many objects use it. Objects are placed in
 * the layer's own points, like sprites: (x, y) is where an object stands (the bottom center of its model), size its
 * height. An object lower on the field is drawn in front. The view is straight on, each object tilted forward by Tilt
 * degrees, so a game moves them as it moves 2D sprites.
 */
export class SkiaScene3D extends SkiaControl implements IPrefetch3D {
  private readonly models: ModelEntry[] = [];
  private readonly objects: Object3D[] = [];
  private readonly byName = new Map<string, Object3D>();
  private readonly errors: { Model: string; Error: string }[] = [];
  private readonly target = new RenderTarget();
  private readonly items: RenderItem[] = [];
  private locals = new Float32Array(0);
  private loop?: ActionOnTickAnimator;
  private lastNanos = 0;
  private painted = false;
  /** Drawn on screen once: it renders there, warming ahead is no longer needed. */
  private drawn = false;
  private tilt = 15;
  private outlineWidth = 0;
  private playing = true;
  private look = Look.Lit;
  private antialias = false;
  private tone = ToneMapping.None;
  private exposure = 1;
  private bloom?: Bloom;
  private fog?: Fog;
  private ao?: AmbientOcclusion;
  private shafts?: LightShafts;
  private mirror?: MirrorFloor;
  private motion?: MotionBlur;
  /** Snow, rain, confetti, fire or smoke, and their sets made ready to draw. */
  private particles?: Particles3D;
  private readonly builtParticles: BuiltParticles[] = [];
  private readonly particleUniforms: { App?: Map<string, number[]>; Map?: Map<string, number[]> } = {};
  /** Motion blur: the camera of the frame before, and the count of frames drawn with it (each object keeps the pose of the last). */
  private cameraBefore?: Float32Array;
  private motionFrame = 0;
  private environment?: Environment3D;
  private lights?: readonly Light3D[];
  private shadowsOn = false;
  private groundShadow = 0.35;
  private shadowSoftness = 0.5;
  private shadowReach = 0;
  private dof?: DepthOfField;
  private chain?: PostChain3D;
  private slots: readonly (string | undefined)[] = [];
  private shaderSize: [number, number] = [512, 512];
  private shaderError?: string;
  private readonly shaderUniforms = new Map<string, number[]>();
  private readonly shaderImages = new Map<string, Image3D>();
  private outlineColor = "#000000";
  private gpuReady = false;
  private queued = false;
  private readonly camera = new Float32Array(16);
  private freeCamera?: Camera3D;
  private anchorLocals = new Float32Array(0);
  private anchorWorld = new Float32Array(0);

  /** An object's animation played with PlayOnce or Hold ended: the object's name and the animation's. */
  AnimationEnded?: (sender: SkiaScene3D, e: SceneAnimationEnded) => void;
  /** A tap landed on an object (the nearest one under the finger). Taps on empty field go to what is behind the layer. */
  Tapped3D?: (sender: SkiaScene3D, hit: SceneHit) => void;

  /** Forward tilt of every object, degrees (15 by default): how much of its top the player sees. */
  get Tilt(): number { return this.tilt; }
  set Tilt(value: number) { this.tilt = value; this.Redraw(); }

  /**
   * A camera the app places, in world units (y up, as in glTF). Undefined (the default) = the straight-on view of the
   * field in points. Objects keep their transforms when it changes.
   */
  get Camera(): Camera3D | undefined { return this.freeCamera; }
  set Camera(value: Camera3D | undefined) { this.freeCamera = value; this.Redraw(); }

  /** How objects are drawn: Lit (default), Toon or Flat. */
  get Look(): Look { return this.look; }
  set Look(value: Look) { this.look = value; this.Redraw(); }

  /** Smooth 3D edges (4x multisampling, or the most the GPU offers), off by default. */
  /** How lit colors become screen colors (three.js toneMapping): None (the default) or AcesFilmic. */
  get ToneMapping(): ToneMapping { return this.tone; }
  set ToneMapping(value: ToneMapping) { if (this.tone === value) return; this.tone = value; this.Redraw(); }

  /** Brightness before tone mapping (three.js toneMappingExposure), 1 by default. */
  get Exposure(): number { return this.exposure; }
  set Exposure(value: number) { value = Math.max(0, value); if (this.exposure === value) return; this.exposure = value; this.Redraw(); }

  /** A glow around the bright parts (undefined = none): brighter than white parts glow, as fire, lamps or emissive materials. */
  private shadowQuality?: ShadowQuality3D;
  /** Follows Add3dSettings.Shadows: redrawn when the app changes it. */
  private readonly followsSettings = (Add3dSettings.Follow(this as unknown as { Redraw(): void }), true);
  /** The kind of shadows it draws with Shadows on; undefined = Add3dSettings.Shadows (Maps in the browser). */
  get ShadowQuality(): ShadowQuality3D | undefined { return this.shadowQuality; }
  set ShadowQuality(value: ShadowQuality3D | undefined) { this.shadowQuality = value; this.Redraw(); }

  /** Gives an object a blob shadow in place of its shape in the shadow maps (under ShadowQuality Maps); false when there is none such. */
  SetBlobShadow(name: string, on: boolean): boolean {
    const o = this.byName.get(name);
    if (!o) return false;
    o.Blob = on;
    this.Redraw();
    return true;
  }

  private Quality(): ShadowQuality3D { return this.shadowsOn ? this.shadowQuality ?? Add3dSettings.Shadows : ShadowQuality3D.Off; }
  private Blobbed(o: Object3D, q: ShadowQuality3D): boolean { return q === ShadowQuality3D.Blob || (q === ShadowQuality3D.Maps && !!o.Blob); }

  /**
   * Its own lights in place of the look's key light (none by default; Light.Directional, Point, Spot, Sky), in field space:
   * a SkiaScene3D's layer points (x right, y down the field, z up), a SkiaModel3D's model as framed (center 0, radius 1).
   */
  get Lights(): readonly Light3D[] | undefined { return this.lights; }
  set Lights(value: readonly Light3D[] | undefined) { this.lights = value?.length ? [...value] : undefined; this.Redraw(); }

  /** An HDR panorama that lights it from all around and that its polished parts mirror (none by default); Background also draws it behind. */
  get Environment(): Environment3D | undefined { return this.environment; }
  set Environment(value: Environment3D | undefined) { this.environment = value; this.Redraw(); }

  /** Snow, rain, confetti, fire or smoke over it (none by default), falling through the box around the scene: Particles3D.Snow(4000).Wind(20, 0). */
  get Particles(): Particles3D | undefined { return this.particles; }
  set Particles(value: Particles3D | undefined) {
    if (value === this.particles) return;
    this.particles = value;
    if (!value) this.builtParticles.length = 0;
    // they fall with time: frames keep coming
    this.SlotsChanged();
  }

  /** Motion blur (none by default): what moves on screen between two frames is smeared along its path. */
  get MotionBlur(): MotionBlur | undefined { return this.motion; }
  set MotionBlur(value: MotionBlur | undefined) { this.motion = value; this.Redraw(); }

  /** A polished floor under it that mirrors it (none by default), seen from above the floor only. */
  get MirrorFloor(): MirrorFloor | undefined { return this.mirror; }
  set MirrorFloor(value: MirrorFloor | undefined) { this.mirror = value; this.Redraw(); }

  /** Light shafts (none by default): the sun's light through the gaps between objects; the sun is the first Directional light of Lights. */
  get LightShafts(): LightShafts | undefined { return this.shafts; }
  set LightShafts(value: LightShafts | undefined) { this.shafts = value; this.Redraw(); }

  /** Ambient occlusion (none by default): surfaces close to others get less of the sky's light. */
  get AmbientOcclusion(): AmbientOcclusion | undefined { return this.ao; }
  set AmbientOcclusion(value: AmbientOcclusion | undefined) { this.ao = value; this.Redraw(); }
  /** Objects cast shadows from the key light onto themselves and onto a floor under them (off by default). */
  get Shadows(): boolean { return this.shadowsOn; }
  set Shadows(value: boolean) { this.shadowsOn = value; this.Redraw(); }
  /** How dark the floor under the objects gets where their shadows fall, 0 (no floor) to 1 (0.35 by default). */
  get GroundShadow(): number { return this.groundShadow; }
  set GroundShadow(value: number) { this.groundShadow = Math.min(Math.max(value, 0), 1); this.Redraw(); }
  /** The shadows' edges, 0 hard to 1 soft (0.5 by default). */
  get ShadowSoftness(): number { return this.shadowSoftness; }
  set ShadowSoftness(value: number) { this.shadowSoftness = Math.min(Math.max(value, 0), 1); this.Redraw(); }
  /** How far from the camera the shadows reach, scene units (0 = the whole scene): sharper shadows near a free camera. */
  get ShadowReach(): number { return this.shadowReach; }
  set ShadowReach(value: number) { this.shadowReach = Math.max(value, 0); this.Redraw(); }
  /** Far surfaces fade into the air's color, after tone mapping (none by default). */
  get Fog(): Fog | undefined { return this.fog; }
  set Fog(value: Fog | undefined) { this.fog = value?.Kind ? value : undefined; this.Redraw(); }
  get Bloom(): Bloom | undefined { return this.bloom; }
  set Bloom(value: Bloom | undefined) { this.bloom = value ? { Strength: value.Strength ?? 1, Radius: value.Radius ?? 0.4, Threshold: value.Threshold ?? 1 } : undefined; this.Redraw(); }

  /** Depth of field (undefined = all sharp): what is nearer or farther than the focus blurs, as through a lens. */
  get DepthOfField(): DepthOfField | undefined { return this.dof; }
  set DepthOfField(value: DepthOfField | undefined) { this.dof = value ? { ...value } : undefined; this.Redraw(); }

  /**
   * The app's post passes after the scene (SkSL `half4 post(float2 uv, half4 color)`), as DrawnUI for Rust and .NET's
   * PostChain3D; undefined = none. A pass reading iTime keeps frames coming.
   */
  get PostChain(): PostChain3D | undefined { return this.chain; }
  set PostChain(value: PostChain3D | undefined) { if (this.chain === value) return; this.chain = value; this.UpdateTicking(); this.Redraw(); }

  /** A uniform the app's SkSL declares (floats, ints, vectors, matrices, arrays as flat values). */
  SetShaderUniform(name: string, ...values: number[]): void { this.shaderUniforms.set(name, values); this.Redraw(); }

  /** An image for a `uniform shader` the app's SkSL declares (undefined = none). */
  SetShaderImage(name: string, image: Texture3D | undefined): void {
    if (image) this.shaderImages.set(name, image.Pixels); else this.shaderImages.delete(name);
    this.Redraw();
  }

  /**
   * SkSL slots of every object's surfaces, as DrawnUI for Rust and .NET: each takes a 2D SkiaShaderEffect text (`half4 main(float2
   * fragCoord)`, fragCoord = uv * ShaderWidth, ShaderHeight); undefined = none. Glow: added unshaded, as light given
   * off. Color: the base color (premultiplied sRGB, lit after). Normal: a tangent-space normal map. Movement: rgb moves
   * each vertex in model units. Alpha: its alpha multiplies the surface's (then blended).
   */
  get GlowShader(): string | undefined { return this.slots[Slot.Glow]; }
  set GlowShader(value: string | undefined) { this.SetSlot(Slot.Glow, value); }
  get ColorShader(): string | undefined { return this.slots[Slot.Color]; }
  set ColorShader(value: string | undefined) { this.SetSlot(Slot.Color, value); }
  get NormalShader(): string | undefined { return this.slots[Slot.Normal]; }
  set NormalShader(value: string | undefined) { this.SetSlot(Slot.Normal, value); }
  get MovementShader(): string | undefined { return this.slots[Slot.Movement]; }
  set MovementShader(value: string | undefined) { this.SetSlot(Slot.Movement, value); }
  get AlphaShader(): string | undefined { return this.slots[Slot.Alpha]; }
  set AlphaShader(value: string | undefined) { this.SetSlot(Slot.Alpha, value); }

  /** The slots' virtual width: fragCoord.x = u * this, iResolution.x (512 by default). */
  get ShaderWidth(): number { return this.shaderSize[0]; }
  set ShaderWidth(value: number) { this.shaderSize = [Math.max(1, value), this.shaderSize[1]]; this.Redraw(); }
  /** The slots' virtual height (512 by default). */
  get ShaderHeight(): number { return this.shaderSize[1]; }
  set ShaderHeight(value: number) { this.shaderSize = [this.shaderSize[0], Math.max(1, value)]; this.Redraw(); }

  /** Why a slot did not compile (undefined = none); the surfaces then draw plain. */
  get ShaderError(): string | undefined { return this.shaderError; }

  /** One slot of one material over the control's; undefined = the control's again. False when there is no such material. */
  SetMaterialGlowShader(name: string, material: string, sksl: string | undefined): boolean { return this.SetMaterialSlot(name, material, Slot.Glow, sksl); }
  SetMaterialColorShader(name: string, material: string, sksl: string | undefined): boolean { return this.SetMaterialSlot(name, material, Slot.Color, sksl); }
  SetMaterialNormalShader(name: string, material: string, sksl: string | undefined): boolean { return this.SetMaterialSlot(name, material, Slot.Normal, sksl); }
  SetMaterialMovementShader(name: string, material: string, sksl: string | undefined): boolean { return this.SetMaterialSlot(name, material, Slot.Movement, sksl); }
  SetMaterialAlphaShader(name: string, material: string, sksl: string | undefined): boolean { return this.SetMaterialSlot(name, material, Slot.Alpha, sksl); }

  private SetSlot(slot: Slot, sksl: string | undefined): void {
    if (this.slots[slot] === (sksl || undefined)) return;
    const next = this.slots.slice();
    next[slot] = sksl || undefined;
    this.slots = next;
    this.shaderError = undefined;
    this.SlotsChanged();
  }

  /** A slot reads iTime somewhere: frames keep coming. */
  private slotsAnimate = false;
  private SlotsChanged(): void {
    const reads = (list?: readonly (string | undefined)[]) => !!list?.some((s) => s?.includes("iTime"));
    this.slotsAnimate = reads(this.slots) || this.MaterialSlotLists().some(reads) || !!this.particles;
    this.readsMouse = [this.slots, ...this.MaterialSlotLists()].some((list) => list?.some((s) => s?.includes("iMouse")));
    this.UpdateTicking();
    this.Redraw();
  }

  get Antialias(): boolean { return this.antialias; }

  private SetMaterialSlot(name: string, material: string, slot: Slot, sksl: string | undefined): boolean {
    return this.Finish(name, material, (m) => {
      const next = (m.Slots ?? []).slice();
      next[slot] = sksl || undefined;
      m.Slots = next.some((s) => s) ? next : undefined;
      this.shaderError = undefined;
      this.SlotsChanged();
    });
  }

  private MaterialSlotLists(): (readonly (string | undefined)[] | undefined)[] {
    const lists: (readonly (string | undefined)[] | undefined)[] = [];
    for (const o of this.objects) for (const m of o.Materials) if (m?.Slots) lists.push(m.Slots);
    return lists;
  }
  set Antialias(value: boolean) { if (this.antialias === value) return; this.antialias = value; this.Redraw(); }

  /** An outline around every shape, in points, like an illustration's stroke (0 = none). */
  get OutlineWidth(): number { return this.outlineWidth; }
  set OutlineWidth(value: number) { this.outlineWidth = Math.max(0, value); this.Redraw(); }

  /** The outline's color (black by default). */
  get OutlineColor(): string { return this.outlineColor; }
  set OutlineColor(value: string | undefined) { this.outlineColor = value ?? "#000000"; this.Redraw(); }

  private selection?: { Name: string; Node?: number; Width: number; Color: string };

  /**
   * Outlines one object only, or one mesh node of it, `width` points in `color` (a selection, as DrawnUI for Rust);
   * undefined puts back the layer's own outline. False, and the selection unchanged, for an unknown object or node or
   * a width that is not positive. Removing the object drops its selection.
   */
  SetSelectionOutline(target: { Object: string; Node?: string } | undefined, width = 2, color = "#ffffff"): boolean {
    if (!target) { this.selection = undefined; this.Redraw(); return true; }
    if (!Number.isFinite(width) || width <= 0) return false;
    const o = this.byName.get(target.Object);
    if (!o) return false;
    let node: number | undefined;
    if (target.Node !== undefined) {
      node = o.Model.Scene.Nodes.findIndex((n) => n.Name === target.Node && n.Mesh >= 0);
      if (node < 0) return false;
    }
    this.selection = { Name: target.Object, Node: node, Width: width, Color: color };
    this.Redraw();
    return true;
  }

  /** Plays every animation of the layer (on by default); off stops them where they are. */
  get IsPlaying(): boolean { return this.playing; }
  set IsPlaying(value: boolean) { this.playing = value; this.Changed(); }

  /** The objects' names, in the order they were added. */
  get ObjectNames(): string[] { return this.objects.map((o) => o.Name); }

  /** Models whose files could not be read: the model name and why. */
  get Errors(): readonly { Model: string; Error: string }[] { return this.errors; }

  /** The main animation of an object, by name (undefined when none or no such object). */
  CurrentAnimation(obj: string): string | undefined {
    const o = this.byName.get(obj);
    if (!o) return undefined;
    const a = o.Player.Main.Animation;
    return a >= 0 && a < o.Model.Scene.Animations.length ? o.Model.Scene.Animations[a].Name : undefined;
  }

  /** Whether the layer asks for frames now (something moves). */
  get IsAnimating(): boolean { return this.WantsFrames; }

  // ---- models ----

  /**
   * A model objects can be made of, by name: the bytes of a .glb, or a model made in code (Model3D). The same byte array
   * used by other layers or SkiaModel3D controls is read once. A name given again replaces the model.
   */
  Model(name: string, model: Uint8Array | ArrayBuffer | Model3D, variant?: string): SkiaScene3D {
    let scene: Scene3D | undefined, error: string | undefined;
    if (model instanceof Uint8Array || model instanceof ArrayBuffer) ({ Scene: scene, Error: error } = variant === undefined ? Scene3D.Shared(model) : Scene3D.SharedVariant(model, variant));
    else scene = model?.ToScene();
    return this.AddModel(name, scene, error);
  }

  /**
   * A model from a .gltf (or .glb) whose external buffers and images come from `resolve` by their exact URI,
   * synchronously; `variant` picks a finish (KHR_materials_variants).
   */
  ModelFromGltf(name: string, bytes: Uint8Array | ArrayBuffer, resolve: (uri: string) => Uint8Array | undefined, variant?: string): SkiaScene3D {
    let scene: Scene3D | undefined, error: string | undefined;
    try { scene = Scene3D.Load(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), resolve, variant); }
    catch (e) { error = e instanceof Error ? e.message : String(e); }
    return this.AddModel(name, scene, error);
  }

  private AddModel(name: string, scene: Scene3D | undefined, error: string | undefined): SkiaScene3D {
    if (!scene) {
      this.errors.push({ Model: name, Error: error ?? "no model" });
      console.warn(`[SkiaScene3D] model ${name}: ${error ?? "no model"}`);
      return this;
    }
    const lo = scene.BoundsMin, hi = scene.BoundsMax;
    const entry: ModelEntry = { Name: name, Scene: scene, Anchor: [(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2], Height: Math.max(hi[1] - lo[1], 1e-3) };
    const at = this.models.findIndex((m) => m.Name === name);
    if (at >= 0) this.models[at] = entry; else this.models.push(entry);
    if (this.locals.length < scene.Nodes.length * LOCAL) this.locals = new Float32Array(scene.Nodes.length * LOCAL);
    return this;
  }

  // ---- objects ----

  /**
   * Places an object made of `model` (a name given to Model), standing at (x, y) of the layer in points, `size` points
   * tall; it loops its model's first animation. The same name replaces an object. False when there is no such model.
   */
  Add(name: string, model: string, x: number, y: number, size: number): boolean {
    const entry = this.models.find((m) => m.Name === model);
    if (!entry) return false;
    const scene = entry.Scene;
    const obj: Object3D = {
      Name: name, Model: entry, X: x, Y: y, Size: size, Facing: 0, Visible: true, Player: new Player3D(scene),
      Materials: new Array(scene.Materials.length).fill(undefined), Pose: new Float32Array(scene.Nodes.length * 16), Hidden: new Array(scene.Nodes.length).fill(false),
    };
    const old = this.byName.get(name);
    if (old) { this.DetachChildren(name); this.objects[this.objects.indexOf(old)] = obj; } else this.objects.push(obj);
    this.byName.set(name, obj);
    this.Changed();
    return true;
  }

  /** Removes an object; false when there is none such. */
  Remove(name: string): boolean {
    const obj = this.byName.get(name);
    if (!obj) return false;
    this.DetachChildren(name);
    this.byName.delete(name);
    this.objects.splice(this.objects.indexOf(obj), 1);
    if (this.selection?.Name === name) this.selection = undefined;
    this.Changed();
    return true;
  }

  /** Removes every object. */
  ClearObjects(): void { this.objects.length = 0; this.byName.clear(); this.selection = undefined; this.Changed(); }

  /** Moves an object: where it stands, in the layer's points. */
  SetPosition(name: string, x: number, y: number): boolean {
    const o = this.byName.get(name);
    if (!o || o.Batch) return false;
    o.X = x; o.Y = y; this.Redraw();
    return true;
  }

  /** Turns an object around its vertical axis, degrees (0 = facing the player, 90 = to the right). */
  SetFacing(name: string, degrees: number): boolean {
    const o = this.byName.get(name);
    if (!o || o.Batch) return false;
    o.Facing = degrees; this.Redraw();
    return true;
  }

  /** An object's height in points. */
  SetSize(name: string, size: number): boolean {
    const o = this.byName.get(name);
    if (!o || o.Batch) return false;
    o.Size = size; this.Redraw();
    return true;
  }

  /** Shows or hides an object (a hidden one asks for no frames). */
  SetVisible(name: string, visible: boolean): boolean {
    const o = this.byName.get(name);
    if (!o) return false;
    o.Visible = visible; this.Changed();
    return true;
  }

  /** Loops an object's animation by name, blending into it. */
  Play(name: string, animation: string): boolean { return this.WithAnimation(name, animation, 0); }
  /** Plays an object's animation once, then back to the loop it played before. */
  PlayOnce(name: string, animation: string): boolean { return this.WithAnimation(name, animation, 1); }
  /** Plays an object's animation once and holds its last frame. */
  Hold(name: string, animation: string): boolean { return this.WithAnimation(name, animation, 2); }

  /** An object's animation speed, 1 = as authored (vary it so a crowd does not move in step). */
  SetSpeed(name: string, speed: number): boolean {
    const o = this.byName.get(name);
    if (!o) return false;
    o.Player.Speed = speed;
    return true;
  }

  /** Recolors one material of one object; undefined = the file's color. */
  SetMaterialColor(name: string, material: string, color: string | undefined): boolean {
    const o = this.byName.get(name);
    const i = o?.Model.Scene.MaterialNamed(material) ?? -1;
    if (!o || o.Batch || i < 0) return false;
    Looks.Change(o.Materials, i).Color = color ? ColorLinear(color) : undefined;
    this.Redraw();
    return true;
  }

  /** Thin glass on one material of one object (blended materials); undefined = the file's. False for a batch or an unknown name. */
  SetMaterialTransmission(name: string, material: string, value: { Amount: number; Ior: number; Thickness: number } | undefined): boolean {
    return this.Finish(name, material, (m) => { m.Transmission = value ? Finish3D.Glass(value.Amount, value.Ior, value.Thickness) : undefined; });
  }
  /** A clear lacquer on one material of one object; undefined = the file's. False for a batch or an unknown name. */
  SetMaterialClearcoat(name: string, material: string, value: { Strength: number; Roughness: number } | undefined): boolean {
    return this.Finish(name, material, (m) => { m.Clearcoat = value ? Finish3D.Clamp(value.Strength, value.Roughness, true) : undefined; });
  }
  /** Brushed-metal highlights on one material of one object; undefined = the file's. False for a batch or an unknown name. */
  SetMaterialAnisotropy(name: string, material: string, value: { Strength: number; RotationRadians: number } | undefined): boolean {
    return this.Finish(name, material, (m) => { m.Anisotropy = value ? Finish3D.Clamp(value.Strength, value.RotationRadians, false) : undefined; });
  }
  private Finish(name: string, material: string, set: (m: MaterialOverride) => void): boolean {
    const o = this.byName.get(name);
    const i = o?.Model.Scene.MaterialNamed(material) ?? -1;
    if (!o || o.Batch || i < 0) return false;
    set(Looks.Change(o.Materials, i));
    this.Redraw();
    return true;
  }

  /** Puts an image on one material of one object; undefined = the file's again. */
  SetMaterialImage(name: string, material: string, image: Texture3D | undefined): boolean {
    const o = this.byName.get(name);
    const i = o?.Model.Scene.MaterialNamed(material) ?? -1;
    if (!o || i < 0) return false;
    Looks.Change(o.Materials, i).Image = image?.Pixels;
    this.Redraw();
    return true;
  }

  /**
   * Shows an object's animation at `seconds` (clamped to its length) and stops it there, no fade. False for an unknown
   * object or animation, or a time that is not finite.
   */
  PoseAt(name: string, animation: string, seconds: number): boolean {
    const o = this.byName.get(name);
    const a = o?.Model.Scene.AnimationNamed(animation) ?? -1;
    if (!o || a < 0 || !Number.isFinite(seconds)) return false;
    o.Player.PoseAt(a, Math.min(Math.max(seconds, 0), o.Model.Scene.Animations[a].Duration));
    this.Changed();
    return true;
  }

  /** Stops or resumes every animation of the layer. */
  SetPlaying(on: boolean): void { this.IsPlaying = on; }

  private WithAnimation(name: string, animation: string, how: number): boolean {
    const o = this.byName.get(name);
    const a = o?.Model.Scene.AnimationNamed(animation) ?? -1;
    if (!o || a < 0) return false;
    if (how === 0) o.Player.Play(a); else if (how === 1) o.Player.PlayOnce(a); else o.Player.Hold(a);
    this.Changed();
    return true;
  }

  /**
   * Places a named batch of copies of a registered rigid model (one node, one primitive, no skin, no animation, an
   * opaque material), drawn in one call. Replacing, hiding and removing it use its name, as for objects. Throws for an
   * unknown model or one that cannot be instanced.
   */
  AddInstances(name: string, model: string, instances: readonly MeshInstance3D[]): InstancedMesh3D {
    const scene = this.models.find((m) => m.Name === model)?.Scene;
    if (!scene) throw new RangeError("Register the model first.");
    const node = scene.Nodes[0];
    if (scene.Nodes.length !== 1 || !node || node.Mesh < 0 || node.Skin >= 0 || scene.Animations.length !== 0 || scene.Meshes[node.Mesh].length !== 1)
      throw new RangeError("InstancedMesh3D requires one rigid node and one primitive.");
    const material = scene.Meshes[node.Mesh][0].Material;
    if (material >= 0 && scene.Materials[material].Blend) throw new RangeError("InstancedMesh3D requires an opaque or masked material.");
    const batch = new InstancedMesh3D(() => this.Redraw(), instances);
    this.Add(name, model, 0, 0, instances[0].Size);
    this.byName.get(name)!.Batch = batch;
    return batch;
  }

  /** The batch's copies for the GPU, made again only when they, the tilt or the camera changed. */
  private PrepareInstances(o: Object3D): void {
    const batch = o.Batch!, key = `${this.tilt}|${!!this.freeCamera}`;
    const old = batch.Stream as (typeof batch.Stream & { Key?: string; Made?: number }) | undefined;
    if (old && old.Key === key && old.Made === batch.Revision) { old.Pan[0] = batch.Offset; old.Pan[1] = batch.Left; old.Pan[2] = batch.Width; return; }
    const scene = o.Model.Scene, rest = scene.Nodes[0].Rest;
    const own = FromTRS(scratchC, [rest[0], rest[1], rest[2]], [rest[3], rest[4], rest[5], rest[6]], [rest[7], rest[8], rest[9]]);
    const rows = old && old.Rows.length >= batch.Count * INSTANCE_FLOATS ? old.Rows : new Float32Array(batch.Count * INSTANCE_FLOATS);
    const copy = { Model: o.Model, X: 0, Y: 0, Size: 1, Facing: 0 } as Object3D;
    const mi = scene.Meshes[scene.Nodes[0].Mesh]?.[0]?.Material ?? -1;
    const base = scene.Materials[mi]?.Color ?? [0.8, 0.8, 0.8, 1];
    for (let i = 0; i < batch.Count; i++) {
      const c = batch.Items[i];
      let m: Mat4;
      if (c.World) m = Mul(scratchA, c.World, own);
      else { copy.X = c.X; copy.Y = c.Y; copy.Size = c.Size; copy.Facing = c.Facing ?? 0; m = Mul(scratchA, this.Placement(copy, placement), own); }
      const at = i * INSTANCE_FLOATS;
      for (let r = 0; r < 3; r++) for (let k = 0; k < 4; k++) rows[at + r * 4 + k] = m[k * 4 + r];
      // the copy's color, else the material's (a batch's material keeps the file's color)
      rows.set(c.Color ? ColorLinear(c.Color) : base, at + 12);
      rows.fill(0, at + 16, at + INSTANCE_FLOATS);
      rows[at + 20] = c.World ? 0 : c.X; // foot x, what panning moves and wraps (DrawnUi.Net: the before pose's spare value)
    }
    const stream = Object.assign(old ?? { Pan: [0, 0, 0] as [number, number, number] }, { Rows: rows, Count: batch.Count, Revision: (old?.Revision ?? 0) + 1, Key: key, Made: batch.Revision, Spatial: batch.Spatial });
    stream.Pan[0] = batch.Offset; stream.Pan[1] = batch.Left; stream.Pan[2] = batch.Width;
    batch.Stream = stream;
  }

  // ---- objects in 3D (DrawnUi.Add3d SkiaScene3D.Spatial, drawnui-add3d layer) ----

  /** Places an object made of `model` in world units at `position`, with its authored origin. False when there is no such model. */
  AddXyz(name: string, model: string, position: Vec3): boolean {
    if (!Finite(position) || !this.Add(name, model, 0, 0, 1)) return false;
    return this.SetTransform(name, position, [0, 0, 0], [1, 1, 1]);
  }

  /**
   * An object's position, XYZ Euler rotation in degrees and scale, relative to its parent (Attach) or the world. From
   * then on it is placed in world units, not on the field. False for an unknown object, or values that are not finite
   * or a scale of 0.
   */
  SetTransform(name: string, position: Vec3, degrees: Vec3, scale: Vec3): boolean {
    const o = this.byName.get(name);
    if (!o || o.Batch || !Finite(position) || !Finite(degrees) || !Finite(scale) || Math.min(Math.abs(scale[0]), Math.abs(scale[1]), Math.abs(scale[2])) < 1e-8) return false;
    const local = FromTRS(new Float32Array(16), position, Euler(degrees[0], degrees[1], degrees[2]), scale);
    if (o.Spatial) o.Spatial.Local = local; else o.Spatial = { Local: local, ParentNode: -1 };
    this.Redraw();
    return true;
  }

  /**
   * Hangs `child` under `parent`: its transform is then relative to the parent's origin, or to the parent's node named
   * `node` (that node's animation moves it too). Both need a transform (SetTransform). False for unknown names or
   * nodes, or a loop.
   */
  Attach(child: string, parent: string, node?: string): boolean {
    const c = this.byName.get(child), p = this.byName.get(parent);
    if (!c || !p || !c.Spatial || !p.Spatial || c.Batch || p.Batch) return false;
    for (let cursor: Object3D | undefined = p; ;) {
      if (cursor === c) return false;
      const up: string | undefined = cursor.Spatial?.Parent;
      if (up === undefined) break;
      cursor = this.byName.get(up);
      if (!cursor) return false;
    }
    let index = -1;
    if (node !== undefined && (index = p.Model.Scene.NodeNamed(node)) < 0) return false;
    c.Spatial.Parent = parent;
    c.Spatial.ParentNode = index;
    this.Redraw();
    return true;
  }

  /** Takes an attached object off its parent, keeping where it is in the world. False when it is not attached. */
  Detach(child: string): boolean {
    const c = this.byName.get(child);
    if (!c?.Spatial?.Parent) return false;
    c.Spatial = { Local: this.SpatialPlacement(c, new Float32Array(16)), ParentNode: -1 };
    this.Redraw();
    return true;
  }

  /** An object's world transform (its parents and their animated nodes included, column-major); undefined for an unknown object. */
  WorldTransform(name: string): Mat4 | undefined {
    const o = this.byName.get(name);
    return o ? this.Placement(o, new Float32Array(16)) : undefined;
  }

  /**
   * The world transform of one node of an object, its animation and parents included (camera focus, labels); its
   * translation is elements 12..14. Undefined for an unknown object or node.
   */
  NodeWorldTransform(name: string, node: string): Mat4 | undefined {
    const o = this.byName.get(name);
    const index = o?.Model.Scene.NodeNamed(node) ?? -1;
    if (!o || index < 0) return undefined;
    const out = this.Placement(o, new Float32Array(16));
    return Mul(out, out, this.AnchorPose(o, index, scratchB));
  }

  /**
   * Poses one node of an object over its animation: its translation and / or XYZ rotation in degrees, relative to its
   * parent node (a lid opening, a crown pulled out). Objects attached to that node follow. Both undefined = the
   * animation's own pose again. False for an unknown object or node, or values that are not finite.
   */
  SetNodePose(name: string, node: string, translation?: Vec3, degrees?: Vec3): boolean {
    const o = this.byName.get(name);
    if (!o || (translation && !Finite(translation)) || (degrees && !Finite(degrees))) return false;
    const index = o.Model.Scene.NodeNamed(node);
    if (index < 0) return false;
    const offsets = (o.Offsets ??= []);
    const at = offsets.findIndex((e) => e.Node === index);
    if (!translation && !degrees) { if (at >= 0) offsets.splice(at, 1); }
    else {
      const entry = { Node: index, T: translation ? ([...translation] as Vec3) : undefined, R: degrees ? Euler(degrees[0], degrees[1], degrees[2]) : undefined };
      if (at >= 0) offsets[at] = entry; else offsets.push(entry);
    }
    this.Redraw();
    return true;
  }

  private static ApplyOffsets(o: Object3D, locals: Float32Array): void {
    if (!o.Offsets) return;
    for (const { Node: n, T: t, R: r } of o.Offsets) {
      if (t) locals.set(t, n * LOCAL);
      if (r) locals.set(r, n * LOCAL + 3);
    }
  }

  /** The object's world matrix: its own transform, under its parents (and their nodes) up to the world. */
  private SpatialPlacement(o: Object3D, out: Mat4): Mat4 {
    out.set(o.Spatial!.Local);
    let edge = o.Spatial!;
    // a parent removed in between: the child stays where its own transform puts it
    for (let parent = edge.Parent !== undefined ? this.byName.get(edge.Parent) : undefined; parent?.Spatial; parent = edge.Parent !== undefined ? this.byName.get(edge.Parent) : undefined) {
      if (edge.ParentNode >= 0) Mul(out, this.AnchorPose(parent, edge.ParentNode, scratchB), out);
      Mul(out, parent.Spatial.Local, out);
      edge = parent.Spatial;
    }
    return out;
  }

  /** A node's matrix in its object's model, this frame's animation included, before the object's placement. */
  private AnchorPose(o: Object3D, index: number, out: Mat4): Mat4 {
    const scene = o.Model.Scene, n = scene.Nodes.length;
    if (this.anchorLocals.length < n * LOCAL) { this.anchorLocals = new Float32Array(n * LOCAL); this.anchorWorld = new Float32Array(n * 16); }
    o.Player.Locals(scene, this.anchorLocals);
    SkiaScene3D.ApplyOffsets(o, this.anchorLocals);
    scene.World(this.anchorLocals, this.anchorWorld, identity);
    out.set(this.anchorWorld.subarray(index * 16, index * 16 + 16));
    return out;
  }

  /** The objects attached to `name` come off it, staying where they are. */
  private DetachChildren(name: string): void {
    for (const o of this.objects) if (o.Spatial?.Parent === name) o.Spatial = { Local: this.SpatialPlacement(o, new Float32Array(16)), ParentNode: -1 };
  }

  /** Shown: itself and every object it hangs from (a hidden watch hides its strap). */
  private Shown(o: Object3D): boolean {
    for (let cur: Object3D | undefined = o; ;) {
      if (!cur.Visible) return false;
      const up = cur.Spatial?.Parent;
      if (up === undefined) return true;
      cur = this.byName.get(up);
      if (!cur) return true;
    }
  }

  // ---- frames ----

  private Changed(): void { this.UpdateTicking(); this.Redraw(); }

  /**
   * What it shows changed, not its size (objects moved or turned, a frame of their animations, a material): drawn
   * again, cached parents composite again, nothing is measured or laid out again (as SkiaLottie).
   */
  /** The mirror floor under the shown objects: the box around them on the layer's ground (DrawnUI for Rust ground_bounds). */
  private MirrorStyle(placement: Mat4) {
    const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const o of this.objects) {
      if (!this.Shown(o)) continue;
      const [a, b] = MovedBounds(Mul(scratchB, this.FieldSpace(o, (o.Field ??= new Float32Array(16))), this.Placement(o, placement)), o.Model.Scene.BoundsMin, o.Model.Scene.BoundsMax);
      for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], a[k]); hi[k] = Math.max(hi[k], b[k]); }
    }
    return MirrorOf(this.mirror!, lo, hi, this.GroundToWorld());
  }

  /** The environment as the renderer takes it, once its panorama is read (redrawn then). */
  private EnvironmentStyle() {
    const e = this.environment, data = e?.Image.Data(() => this.Redraw());
    return e && data ? { Data: data, Look: EnvLook(e, data), Background: !!e.Background } : undefined;
  }

  private Redraw(): void {
    // once per frame: a game moving a hundred objects asks for one redraw, not two hundred
    const frame = this.Superview?.FrameTimeNanos ?? -1;
    if (frame === this.redrawFrame) return;
    this.redrawFrame = frame;
    this.InvalidateCache();
    this.RepaintComposition();
  }

  /** The frame Redraw last asked for a redraw in, until it is painted (-1: painted since). */
  private redrawFrame = -1;

  private get WantsFrames(): boolean {
    if (this.chain?.Animated || this.slotsAnimate) return true;
    if (!this.playing) return false;
    for (const o of this.objects) if (o.Visible && o.Player.Busy) return true;
    return false;
  }

  private UpdateTicking(): void {
    if (!this.Superview || this.IsDisposed) return;
    if (this.WantsFrames) {
      this.loop ??= new ActionOnTickAnimator(this, (nanos) => this.Tick(nanos));
      if (!this.loop.IsRunning) { this.lastNanos = 0; this.painted = true; this.loop.Start(); this.Superview.Update(); }
    } else if (this.loop?.IsRunning) this.loop.Stop();
  }

  private Tick(nanos: number): void {
    if (!this.painted) { this.loop?.Stop(); return; } // not drawn since the last tick (off screen): no frames, time stands still
    this.painted = false;
    const delta = this.lastNanos === 0 ? 0 : (nanos - this.lastNanos) / 1e9;
    this.lastNanos = nanos;
    this.Advance(delta);
    this.Redraw();
    if (!this.WantsFrames) this.loop?.Stop();
  }

  /** The objects' animations advance by `delta` seconds, then the app hears what ended. */
  Advance(delta: number): void {
    if (!this.playing) return;
    // an index loop: a handler may add or remove objects
    for (let i = 0; i < this.objects.length; i++) {
      const o = this.objects[i];
      const ended = o.Player.Advance(o.Model.Scene, delta);
      if (ended >= 0) this.AnimationEnded?.(this, { Object: o.Name, Animation: o.Model.Scene.Animations[ended].Name });
    }
  }

  // ---- drawing ----

  /** The object's place in the layer: points, y down on the field, nearer the lower it stands. */
  private Placement(o: Object3D, out: Mat4): Mat4 {
    if (o.Spatial) return this.SpatialPlacement(o, out);
    const s = o.Size / o.Model.Height, a = o.Model.Anchor;
    // T(x, -y, y) * Rx(tilt) * Ry(facing) * S * T(-anchor)
    FromTRS(out, [o.X, -o.Y, o.Y], QuatMulAxis(Radians(this.tilt), Radians(o.Facing)), [s, s, s]);
    Mul(out, out, FromTRS(scratchA, [-a[0], -a[1], -a[2]], [0, 0, 0, 1], [1, 1, 1]));
    return out;
  }

  /** Every node's world matrix of an object, its place included, into its own pose. */
  private Pose(o: Object3D): void {
    const scene = o.Model.Scene;
    o.Player.Locals(scene, this.locals);
    SkiaScene3D.ApplyOffsets(o, this.locals);
    scene.World(this.locals, o.Pose, this.Placement(o, placement));
    o.Morphs = o.Player.Morphs(scene);
  }

  /**
   * An object's field space, the lights' space where every object stands on the layer's one ground (DrawnUI for Rust
   * field_space): ground x across, y down the field, z height. With a free camera: the world with y and z swapped.
   */
  private FieldSpace(o: Object3D, out: Mat4): Mat4 {
    out.fill(0);
    if (this.freeCamera) { out[0] = 1; out[6] = 1; out[9] = 1; out[15] = 1; return out; }
    // swap(y, z) * Rx(-tilt), then the two translations folded in
    const t = Radians(this.tilt), c = Math.cos(t), s = Math.sin(t);
    out[0] = 1; out[5] = -s; out[6] = c; out[9] = c; out[10] = s; out[15] = 1;
    const x = o.Batch ? 0 : o.X, y = o.Batch ? 0 : o.Y;
    const p = TransformDir(out, [-x, y, -y]);
    out[12] = p[0] + x; out[13] = p[1] + y; out[14] = p[2];
    return out;
  }

  /**
   * The blob shadows of the blob casters, on the ground the lowest object stands on: a disc as wide as an object's
   * footprint, smaller and lighter as it rises above it; discs outside the view left out (DrawnUI for Rust blobs_of).
   */
  private BlobsOf(boxes: [Vec3, Vec3, Object3D][], quality: ShadowQuality3D, groundToWorld: Mat4, viewProj: Mat4) {
    const z = Math.min(...boxes.map((b) => b[0][2]));
    const planes = Frustum(viewProj), strip: number[] = [];
    for (const [lo, hi, o] of boxes) {
      if (!this.Blobbed(o, quality)) continue;
      // ponytail: x extent only (as Rust); a long model turned sideways gets a round disc of its depth
      const r = (hi[0] - lo[0]) * 0.5;
      if (r <= 0) continue;
      // height over the ground, in disc radii: at two the shadow is gone
      const up = Math.min(Math.max((lo[2] - z) / (2 * r), 0), 1);
      const x = o.Spatial || o.Batch ? (lo[0] + hi[0]) * 0.5 : o.X, y = o.Spatial || o.Batch ? (lo[1] + hi[1]) * 0.5 : o.Y;
      const radius = r * 1.6 * (1 - 0.4 * up);
      const at = TransformPoint(groundToWorld, [x, y, z]);
      if (planes.some((p) => p[0] * at[0] + p[1] * at[1] + p[2] * at[2] + p[3] < -radius * 1.5)) continue;
      PushBlob(strip, x, y, radius, this.groundShadow * 1.6 * (1 - up));
    }
    return { Strip: new Float32Array(strip), Z: z, GroundToWorld: groundToWorld };
  }

  private readonly groundToWorld = new Float32Array(16);
  /** Ground (x across, y down, z height) to the world the camera sees (DrawnUI for Rust ground_to_world). */
  private GroundToWorld(): Mat4 {
    const m = this.groundToWorld;
    m.fill(0);
    m[15] = 1;
    if (this.freeCamera) { m[0] = 1; m[6] = 1; m[9] = 1; return m; }
    const t = Radians(this.tilt);
    m[0] = 1; m[5] = -1; m[6] = 1; m[9] = Math.cos(t); m[10] = Math.sin(t);
    return m;
  }

  /** A straight-on view of the layer in points, deep enough for any object. */
  private ViewProjection(w: number, h: number): Mat4 {
    if (this.freeCamera) return CameraViewProj(this.camera, this.freeCamera, w / Math.max(h, 0.001));
    const depth = (w + h) * 4 + 10_000;
    return OrthographicGl(this.camera, 0, w, -h, 0, -depth, depth);
  }

  private SizeInPoints(): { W: number; H: number } {
    const scale = this.RenderingScale > 0 ? this.RenderingScale : 1;
    if (this.DrawingRect.Width > 0) return { W: this.DrawingRect.Width / scale, H: this.DrawingRect.Height / scale };
    return { W: this.MeasuredSize.Units.Width, H: this.MeasuredSize.Units.Height };
  }

  /** The nearest object surface under a point of the layer (points from its corner); undefined when none. */
  HitTest(x: number, y: number): SceneHit | undefined {
    const { W: w, H: h } = this.SizeInPoints();
    if (w <= 0 || h <= 0) return undefined;
    const { From: from, Dir: dir } = Scene3D.Ray(this.ViewProjection(w, h), x / w, y / h);
    let best: SceneHit | undefined, bestDistance = Number.MAX_VALUE;
    for (const o of this.objects) {
      if (o.Batch || !this.Shown(o)) continue;
      this.Pose(o);
      const scene = o.Model.Scene;
      const hit = scene.RayHit(o.Pose, o.Hidden, o.Materials, from, dir, o.Morphs);
      if (hit && hit.Distance < bestDistance) {
        bestDistance = hit.Distance;
        best = { Object: o.Name, Node: scene.Nodes[hit.Node].Name, Material: scene.MaterialOf(hit.Node, hit.Primitive), Uv: scene.UvAt(hit.Node, hit.Primitive, o.Pose, from, dir, o.Morphs) };
      }
    }
    return best;
  }

  private mousePressed?: Object3D;
  private readsMouse = false;

  /** The press, drag and release, for slots reading iMouse: the touched object's own. */
  private PointerForSlots(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): void {
    const type = args.Type, pressed = this.mousePressed;
    if (!this.readsMouse || (type !== "Down" && type !== "Panning" && type !== "Up")) return;
    if (type === "Up") {
      if (!pressed) return;
      this.mousePressed = undefined; pressed.Mouse![2] = pressed.Mouse![3] = 0;
    } else {
      if (type === "Panning" && !pressed) return;
      const at = this.GetOffsetInsideControlInPoints(apply.MappedLocation, apply.ChildOffset), hit = this.HitTest(at.X, at.Y);
      const o = hit && this.byName.get(hit.Object);
      if (!hit || !o || (type === "Panning" && o !== pressed)) return;
      const m = (o.Mouse ??= [0, 0, 0, 0]);
      m[0] = hit.Uv[0] * this.shaderSize[0]; m[1] = hit.Uv[1] * this.shaderSize[1];
      if (type === "Down") { this.mousePressed = o; m[2] = m[0]; m[3] = m[1]; }
    }
    this.Redraw();
  }

  override ProcessGestures(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): SkiaControl | null {
    this.PointerForSlots(args, apply);
    if (this.Tapped3D && args.Type === "Tapped") {
      const at = this.GetOffsetInsideControlInPoints(apply.MappedLocation, apply.ChildOffset);
      const hit = this.HitTest(at.X, at.Y);
      if (hit) { this.Tapped3D(this, hit); return this; }
    }
    return super.ProcessGestures(args, apply);
  }

  protected override Paint(ctx: DrawingContext): void {
    super.Paint(ctx);
    const dest = ctx.Destination;
    const w = Math.round(dest.Width), h = Math.round(dest.Height);
    if (w <= 0 || h <= 0 || (this.objects.length === 0 && !this.particles)) return;
    this.painted = true;
    this.drawn = true;
    this.redrawFrame = -1;
    if (this.WantsFrames && !this.loop?.IsRunning) this.UpdateTicking();
    const renderer = Renderer3D.Of(this.Superview);
    if (!renderer) return;
    if (!renderer.ProgramReady) { RedrawAfterFrame(this); return; }
    const image = this.Render3D(renderer, w, h, ctx.Scale);
    if (renderer.ShaderErrors.length) { this.shaderError = renderer.ShaderErrors.join("\n"); renderer.ShaderErrors.length = 0; }
    // a slot program still compiling: drawn again after this frame
    if (renderer.Waiting) RedrawAfterFrame(this);
    if (image) DrawFlipped(ctx, image, dest.Left, dest.Top, w, h);
  }

  private Render3D(renderer: Renderer3D, w: number, h: number, scale: number) {
    this.gpuReady = true;
    let count = 0, target: [number, number | undefined] | undefined;
    const quality = this.Quality();
    const sel = this.selection;
    for (const o of this.objects) {
      if (!this.Shown(o)) continue;
      if (sel && o.Name === sel.Name) target = [count, sel.Node];
      if (o.Batch) this.PrepareInstances(o); else this.Pose(o);
      const item = (this.items[count++] ??= { Scene: o.Model.Scene, Pose: o.Pose, Hidden: o.Hidden, Materials: o.Materials });
      item.Scene = o.Model.Scene; item.Pose = o.Pose; item.Hidden = o.Hidden; item.Materials = o.Materials; item.Instances = o.Batch?.Stream; item.Morphs = o.Morphs; item.Mouse = o.Mouse;
      item.Field = this.FieldSpace(o, (o.Field ??= new Float32Array(16)));
      item.Casts = !this.Blobbed(o, quality);
      // motion blur: where it was the frame before, if it was shown then with the same model
      item.Before = this.motion && !o.Batch && o.Before && o.BeforeModel === o.Model && o.BeforeFrame === this.motionFrame ? o.Before : undefined;
    }
    scale = Math.max(scale, 0.1);
    const viewProj = this.ViewProjection(w / scale, h / scale);
    let shadows, blobs;
    if (quality !== ShadowQuality3D.Off && count > 0) {
      // every object stands on the layer's one ground: the box around them there (DrawnUI for Rust ground_bounds)
      const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
      const boxes: [Vec3, Vec3, Object3D][] = [];
      for (const o of this.objects) {
        if (!this.Shown(o)) continue;
        const [a, b] = MovedBounds(Mul(scratchB, o.Field!, this.Placement(o, placement)), o.Model.Scene.BoundsMin, o.Model.Scene.BoundsMax);
        boxes.push([a, b, o]);
        for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], a[k]); hi[k] = Math.max(hi[k], b[k]); }
      }
      const groundToWorld = this.GroundToWorld();
      // blob objects draw nothing into the maps: without any other caster there are none
      if (quality === ShadowQuality3D.Maps && boxes.some((b) => !this.Blobbed(b[2], quality)))
        shadows = ShadowsOf(this.lights, TransformDir(this.items[0].Field!, OWN_LIGHT), lo, hi, this.shadowSoftness, this.groundShadow, groundToWorld, w, h, this.shadowReach > 0 ? [viewProj, this.shadowReach] : undefined);
      if (this.groundShadow > 0 && boxes.some((b) => this.Blobbed(b[2], quality))) blobs = this.BlobsOf(boxes, quality, groundToWorld, viewProj);
    }
    // a selection outlines its object only (none when it is hidden)
    const outline = sel ? (target ? sel.Width : 0) : this.outlineWidth;
    // snow or rain over the field: x across, y the height over the ground, z down the field (points); by default from a
    // height of half the layer, over every ground point that shows (DrawnUI for Rust layer.rs)
    let uniforms = this.shaderUniforms;
    if (this.particles) {
      const fw = w / scale, fh = h / scale, height = fh * 0.5 / 1.25;
      const ground = this.GroundToWorld(), place = Mul(new Float32Array(16), ground, SWAP_YZ), field = new Float32Array(16);
      Invert(field, ground);
      BuildParticleSets(this.builtParticles, this.particles, [0, 0, 0], [fw, height, fh + height * 1.25 * Math.cos(this.tilt * Math.PI / 180)], (b) => { b.Pose.set(place); FaceParticles(b, viewProj); });
      uniforms = MergedParticleUniforms(this.particleUniforms, this.shaderUniforms, this.builtParticles);
      for (const b of this.builtParticles) this.items[count++] = { Scene: b.Scene, Pose: b.Pose, Hidden: b.Hidden, Materials: b.Materials, Field: field };
    }
    const before = this.motion ? this.cameraBefore : undefined;
    const image = renderer.Draw(this.target, this.items, count, { MotionBlur: this.motion, Before: before, Shadows: shadows, Blobs: blobs, Look: this.look, Outline: outline * scale, OutlineColor: ColorSrgb(sel ? sel.Color : this.outlineColor), OutlineTarget: target, Samples: this.antialias ? 4 : 1, Tone: this.tone, Exposure: this.exposure, Bloom: this.bloom, DepthOfField: this.dof, PostChain: this.chain, ShaderTime: SkiaShaderEffect.GetShaderTime(performance.now()), ShaderUniforms: uniforms, ShaderImages: this.shaderImages, Slots: this.slots, ShaderSize: this.shaderSize, Fog: this.fog, Mirror: this.mirror && count > 0 ? this.MirrorStyle(placement) : undefined, LightShafts: this.shafts ? { On: true, Sun: ShaftsOf(this.shafts, this.lights, this.GroundToWorld(), viewProj) } : undefined, Lights: this.lights, Environment: this.EnvironmentStyle(), AmbientOcclusion: this.ao ? { Intensity: this.ao.Intensity ?? 1, Radius: (this.ao.Radius ?? 0.05) * Math.hypot(w, h) / scale } : undefined }, viewProj, w, h);
    if (this.motion) {
      let moved = !!before && !SameValues(before, viewProj);
      this.motionFrame++;
      for (const o of this.objects) {
        if (!this.Shown(o) || o.Batch) continue;
        if (!moved && o.Before && o.BeforeModel === o.Model && o.BeforeFrame === this.motionFrame - 1 && !SameValues(o.Before, o.Pose)) moved = true;
        if (!o.Before || o.Before.length !== o.Pose.length) o.Before = new Float32Array(o.Pose.length);
        o.Before.set(o.Pose);
        o.BeforeModel = o.Model;
        o.BeforeFrame = this.motionFrame;
      }
      (this.cameraBefore ??= new Float32Array(16)).set(viewProj);
      // a move blurred this frame: one more once it stops, so the still image is sharp
      if (moved) RedrawAfterFrame(this);
    } else this.cameraBefore = undefined;
    return image;
  }

  get GpuReady(): boolean { return this.gpuReady; }

  Prefetch(renderer: Renderer3D): void {
    const w = Math.round(this.MeasuredSize.Pixels.Width), h = Math.round(this.MeasuredSize.Pixels.Height);
    if (this.objects.length > 0 && !this.gpuReady && !this.drawn && w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h)) this.Render3D(renderer, w, h, this.RenderingScale);
  }

  override Measure(widthConstraint: number, heightConstraint: number, scale: number) {
    const measured = super.Measure(widthConstraint, heightConstraint, scale);
    Renderer3D.Warm(this.Superview);
    if (!this.queued && !this.gpuReady) this.queued = Prefetch3D.Add(this);
    return measured;
  }

  protected override OnDisposing(): void {
    this.loop?.Dispose();
    this.loop = undefined;
    Renderer3D.Release(this.target);
    super.OnDisposing();
  }
}

/** Rx(tilt) * Ry(facing) as one rotation. */
function QuatMulAxis(tilt: number, facing: number): [number, number, number, number] {
  const a = QuatAxisAngle([1, 0, 0], tilt), b = QuatAxisAngle([0, 1, 0], facing);
  return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
}
const placement = new Float32Array(16), scratchA = new Float32Array(16), scratchB = new Float32Array(16), scratchC = new Float32Array(16);
const identity = (() => { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; })();
const Finite = (v: Vec3) => Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);

/** Same values, element by element. */
function SameValues(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** x, height, ground y to the world's x, y, z: the particles' box on the layer's ground. */
const SWAP_YZ = new Float32Array([1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1]);
