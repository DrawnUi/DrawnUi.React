// A glTF 2.0 scene (.glb) drawn in real 3D inside a DrawnUI screen. Port of DrawnUi.Add3d SkiaModel3D (.NET) and
// drawnui-add3d (Rust): same names, same rules.
import { BuildParticleSets, FaceParticles, MergedParticleUniforms, type BuiltParticles, type Particles3D } from "./particles";
import { ShaftsOf, type Light3D } from "./lights";
import { EnvLook, type Environment3D } from "./environment";
import { ActionOnTickAnimator, SkiaControl, SkiaShaderEffect, SkiaScroll, Super, VelocityAccumulator, type DrawingContext, type GestureEventProcessingInfo, type SkiaGesturesParameters } from "drawnui-react/core";
import { Euler, Invert, Mul, TransformDir, type Mat4, type Quat, type Vec3 } from "./math";
import { MovedBounds, OWN_LIGHT, ShadowsOf, MirrorOf } from "./shadows";
import { Player3D } from "./player";
import { Slot, type PostChain3D } from "./sksl";
import { Renderer3D, RenderTarget, type RenderItem } from "./renderer";
import { Finish3D, LOCAL, Looks, Scene3D, type Image3D, type MaterialOverride, type MorphWeights } from "./scene";
import { Look, LoadState3D, type ModelHit, type PointOnScreen, type Texture3D, ToneMapping, type Bloom, type Fog, type AmbientOcclusion, type LightShafts, type MirrorFloor, type MotionBlur, type DepthOfField } from "./types";
import type { Model3D } from "./shapes";
import { Prefetch3D, type IPrefetch3D } from "./prefetch";
import { ColorLinear, ColorSrgb } from "./colors";

/** A node's own transform set from code: it replaces what the file and the animations give that part. */
interface NodeOverride { T?: Vec3; R?: Quat; S?: Vec3; Hidden?: boolean }

/**
 * A glTF 2.0 scene (.glb) drawn in real 3D: depth buffer, a light, base colors and color textures, skeleton animations.
 * Drawn with CanvasKit's own WebGL2 context into a texture the control then shows, so layout, gestures and everything
 * drawn around it work as for any control. Drag to turn it. Give it no image cache on it or above it while it moves.
 */
export class SkiaModel3D extends SkiaControl implements IPrefetch3D {
  private scene?: Scene3D;
  private player = new Player3D();
  private readonly target = new RenderTarget();
  private nodes: NodeOverride[] = [];
  private materials: (MaterialOverride | undefined)[] = [];
  private locals = new Float32Array(0);
  private pose = new Float32Array(0);
  private ownHidden: boolean[] = [];
  private hidden: boolean[] = [];
  private hiddenDirty = true;
  private source?: string;
  private loadVersion = 0;
  private tilt = 0;
  private tiltX = 0;
  private tiltY = 0;
  private tiltOn = false;
  private shownYaw = NaN;
  private shownPitch = 0;
  private shownZoom = 0;
  private readonly items: RenderItem[] = [];
  private loop?: ActionOnTickAnimator;
  private lastNanos = 0;
  private drawn = false;
  private animation?: string;
  private yaw = 20;
  private pitch = 10;
  private autoRotate = 0;
  private zoom = 1;
  private outlineWidth = 0;
  private homeYaw = 20;
  private homePitch = 10;
  private homeZoom = 1;
  /** The glide back to the home view, 0 to 1 (1 = none running), and where it started. */
  private reset = 1;
  private fromYaw = 0;
  private fromPitch = 0;
  private fromZoom = 1;
  private minZoom = 0.5;
  private maxZoom = 2.5;
  /** This gesture's drag: 0 not decided yet, 1 turns the model, 2 left to the parent. */
  private panAxis = 0;
  /** The pinch so far as one factor (0 = no pinch going on), and the zoom it started from. */
  private pinch = 0;
  private pinchFrom = 1;
  private multiTouch = false;
  private lastTapMs = 0;
  // ---- Fling (.NET 3929baa3, 846583d4) ----
  private fling = false;
  /** Degrees per second the model turns on by itself after a drag was let go, slowing as a scroll does. */
  private flingYaw = 0;
  private flingPitch = 0;
  private dragged = false;
  private readonly velocity = new VelocityAccumulator();
  /** The way the automatic turn goes: 1 as the app set it, -1 after a fling the other way (it follows the last swipe). */
  private autoDirection = 1;
  /** The scroll's deceleration: the speed keeps this share of itself each millisecond. */
  private static readonly FlingDeceleration = 0.998;
  /** Drawn since the last frame tick: a model that was not (off screen) stops asking for frames. */
  private painted = false;
  /** Something changed since the last 3D render (every change calls Update); false = its image can be shown again. */
  private stale = true;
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
  /** Motion blur: the camera and the pose of the frame before. */
  private before?: { ViewProj: Float32Array; Pose: Float32Array };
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
  private camera = new Float32Array(16);
  private gpuReady = false;
  private queued = false;

  /** Drags turn the scene (on by default). */
  Orbit = true;
  /** Two fingers pinching and Ctrl (Cmd) + mouse wheel zoom the view, between MinZoom and MaxZoom (off by default). A plain wheel over the model still scrolls the page. */
  PinchZoom = false;
  /** Two taps in a row glide the view back home (ResetView); off by default. */
  ResetOnDoubleTap = false;
  /**
   * Drags turn the model only around its vertical axis, and a drag that starts vertical is left to the parent, also
   * outside a scroll (off by default). Inside a vertical SkiaScroll a drag that starts vertical always scrolls; without
   * LockPitch a sideways one turns and tilts the model.
   */
  LockPitch = false;
  /** The file could not be read, or loading Source failed: why (undefined when it was read). */
  Error?: string;
  /** Where loading Source stands; Ready for a model given as bytes or made in code. */
  LoadState: LoadState3D = LoadState3D.Ready;

  /** Loading Source started (Loading), ended (Ready), or failed (Failed, the reason in Error). */
  LoadStateChanged?: (sender: SkiaModel3D, state: LoadState3D) => void;
  /** An animation played with PlayOnce or Hold ended: its name. */
  AnimationEnded?: (sender: SkiaModel3D, name: string) => void;
  /**
   * The view moved (turn, tilt or zoom), at most once per frame, raised as the model draws: the place to move labels kept
   * on its points (ScreenPosition).
   */
  ViewChanged?: (sender: SkiaModel3D) => void;
  /** A tap landed on the scene's surface (not on empty space around it): the node, the material and the point it hit. */
  Tapped3D?: (sender: SkiaModel3D, hit: ModelHit) => void;

  /** A scene from the bytes of a .glb, a model made in code (Model3D), or nothing yet (Source names the file). */
  /** A model: the bytes of a .glb (with `variant`, one of its finishes, KHR_materials_variants), or one made in code. */
  constructor(model?: Uint8Array | ArrayBuffer | Model3D, variant?: string) {
    super();
    if (model !== undefined) this.SetModel(model, variant);
  }

  /**
   * A viewer of a .gltf (or .glb) whose external buffers and images come from `resolve` by their exact URI,
   * synchronously; nothing is fetched. `variant` picks a finish. Each call reads its own copy (its resources may differ).
   */
  static FromGltf(bytes: Uint8Array | ArrayBuffer, resolve: (uri: string) => Uint8Array | undefined, variant?: string): SkiaModel3D {
    const control = new SkiaModel3D();
    let scene: Scene3D | undefined;
    try { scene = Scene3D.Load(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), resolve, variant); }
    catch (e) { control.Error = e instanceof Error ? e.message : String(e); console.warn(`[SkiaModel3D] ${control.Error}`); }
    control.Attach(scene);
    return control;
  }

  /** The finishes (KHR_materials_variants) a file offers, in the author's order. */
  static VariantNames(glb: Uint8Array | ArrayBuffer): string[] { return Scene3D.VariantNames(glb); }

  private SetModel(model: Uint8Array | ArrayBuffer | Model3D | undefined, variant?: string): void {
    if (model === undefined) { this.Attach(undefined); return; }
    let scene: Scene3D | undefined, error: string | undefined;
    if (model instanceof Uint8Array || model instanceof ArrayBuffer) ({ Scene: scene, Error: error } = variant === undefined ? Scene3D.Shared(model) : Scene3D.SharedVariant(model, variant));
    else scene = model.ToScene();
    this.Error = error;
    if (error) console.warn(`[SkiaModel3D] ${error}`);
    this.Attach(scene);
    this.Changed();
  }

  /** The bytes of a .glb to show (or a .gltf with its buffers embedded). Controls showing the same array share one copy, read once. */
  set Glb(bytes: Uint8Array | ArrayBuffer | undefined) { this.SetModel(bytes); }
  /** A model made in code (Model3D) to show. */
  set Model(model: Model3D | undefined) { this.SetModel(model); }

  /** Shows a scene: its own pose, node and material slots; the playing state and speed carry over. */
  private Attach(scene: Scene3D | undefined): void {
    const old = this.player;
    this.scene = scene;
    this.player = new Player3D(scene);
    this.player.Playing = old.Playing; this.player.Speed = old.Speed; this.player.Fade = old.Fade;
    const n = scene?.Nodes.length ?? 0;
    this.nodes = Array.from({ length: n }, () => ({}));
    this.locals = new Float32Array(n * LOCAL);
    this.pose = new Float32Array(n * 16);
    this.ownHidden = new Array(n).fill(false);
    this.hidden = new Array(n).fill(false);
    this.hiddenDirty = true;
    this.materials = new Array(scene?.Materials.length ?? 0).fill(undefined);
    const a = scene?.AnimationNamed(this.animation) ?? -1;
    if (a >= 0) { this.player.Play(a); this.player.FadeNow(); }
    this.gpuReady = false;
  }

  // ---- properties ----

  /**
   * The .glb to show, loaded in the background: a file shipped with the app (a path, as for images) or an http(s) address.
   * LoadState and LoadStateChanged follow it; the app draws its own placeholder and error from them (the reason is in
   * Error). Node and material changes made before the model is ready do not carry over: make them on Ready.
   */
  get Source(): string | undefined { return this.source; }
  set Source(value: string | undefined) {
    this.source = value;
    void this.Load(value, ++this.loadVersion);
  }

  private SetLoadState(state: LoadState3D): void {
    if (this.LoadState === state) return;
    this.LoadState = state;
    this.LoadStateChanged?.(this, state);
  }

  private async Load(source: string | undefined, version: number): Promise<void> {
    if (!source) { this.Attach(undefined); this.SetLoadState(LoadState3D.Ready); this.Changed(); return; }
    this.SetLoadState(LoadState3D.Loading);
    let scene: Scene3D | undefined, problem: string | undefined;
    try {
      const response = await fetch(Super.ResolveAssetUrl(source));
      if (!response.ok) problem = `the server answered ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`;
      else {
        ({ Scene: scene, Error: problem } = Scene3D.Shared(await response.arrayBuffer()));
        if (scene) scene.Name = source;
      }
    } catch (e) {
      problem = e instanceof TypeError ? "there was no answer from the server" : e instanceof Error ? e.message : String(e);
    }
    if (version !== this.loadVersion || this.IsDisposed) return;
    if (!scene) {
      this.Error = problem ?? "the file could not be read";
      console.warn(`[SkiaModel3D] ${source}: ${this.Error}`);
      this.Attach(undefined);
      this.SetLoadState(LoadState3D.Failed);
    } else {
      this.Error = undefined;
      this.Attach(scene);
      this.SetLoadState(LoadState3D.Ready);
    }
    this.Changed();
  }

  /**
   * Leans the model toward the mouse over it or the finger on it, up to this many degrees at the control's edge (0 = off,
   * the default); it glides home when the pointer leaves or the finger lifts. On, drags do not turn it.
   */
  get TiltToPointer(): number { return this.tilt; }
  set TiltToPointer(value: number) {
    this.tilt = Math.max(0, value);
    this.ReceivesHover = this.tilt > 0;
    if (this.tilt === 0) this.tiltOn = false;
    this.Changed();
  }

  /** The names of the scene's animations, in file order. */
  get Animations(): string[] { return this.scene?.Animations.map((a) => a.Name) ?? []; }
  /** The names of the scene's nodes (objects, bones, cameras), in file order. */
  get NodeNames(): string[] { return this.scene?.Nodes.map((n) => n.Name) ?? []; }
  /** The names of the scene's materials (its parts by look), in file order. */
  get MaterialNames(): string[] { return this.scene?.Materials.map((m) => m.Name) ?? []; }
  /** The main animation playing, by name (undefined when none). */
  get CurrentAnimation(): string | undefined {
    const a = this.player.Main.Animation;
    return this.scene && a >= 0 && a < this.scene.Animations.length ? this.scene.Animations[a].Name : undefined;
  }

  /** The animation it loops from the start, by name; the first one when not set. Set later, it plays it, blending into it. */
  get Animation(): string | undefined { return this.animation; }
  set Animation(value: string | undefined) {
    this.animation = value;
    const i = this.scene?.AnimationNamed(value) ?? -1;
    if (i < 0) return;
    const playing = this.player.Playing;
    this.player.Play(i);
    if (!this.drawn) { this.player.FadeNow(); this.player.Playing = playing; } // the start pose: no fade
    this.Changed();
  }

  /** Plays the animations (on by default); off stops them where they are. */
  get IsPlaying(): boolean { return this.player.Playing; }
  set IsPlaying(value: boolean) { this.player.Playing = value; this.Changed(); }

  /** Animation speed, 1 = as authored. */
  get Speed(): number { return this.player.Speed; }
  set Speed(value: number) { this.player.Speed = value; }

  /** How long one animation blends into the next, milliseconds (250 by default, 0 = cut). */
  get CrossfadeMs(): number { return this.player.Fade * 1000; }
  set CrossfadeMs(value: number) { this.player.Fade = Math.max(0, value) / 1000; }

  /** Turns the scene by itself, degrees per second (0 = still). */
  /** A drag that is let go keeps the model turning, slowing down as a scroll does after a swipe (off by default). A finger put down stops it. */
  get Fling(): boolean { return this.fling; }
  set Fling(value: boolean) { this.fling = value; if (!value) this.StopFling(); }

  /** Turns the model on by itself from these speeds (degrees per second) until it slows to a stop. */
  StartFling(yawPerSecond: number, pitchPerSecond: number): void {
    // a fling against the automatic turn makes it turn that way afterwards (it slows into the turn, never back)
    if (this.autoRotate !== 0 && Math.abs(yawPerSecond) > Math.abs(this.autoRotate)) this.autoDirection = Math.sign(yawPerSecond) * Math.sign(this.autoRotate);
    this.flingYaw = yawPerSecond - this.autoDirection * this.autoRotate;
    this.flingPitch = this.LockPitch ? 0 : pitchPerSecond;
    this.Changed();
  }

  private StopFling(): void { this.flingYaw = 0; this.flingPitch = 0; }

  get AutoRotate(): number { return this.autoRotate; }
  set AutoRotate(value: number) { this.autoRotate = value; this.Changed(); }

  /** The view's turn around the vertical axis, degrees (20 by default). */
  get Yaw(): number { return this.yaw; }
  set Yaw(value: number) { this.yaw = this.homeYaw = value; this.Redraw(); }

  /** The view's tilt, degrees (10 by default). */
  get Pitch(): number { return this.pitch; }
  set Pitch(value: number) { this.pitch = this.homePitch = value; this.Redraw(); }

  /** Distance as a factor of the one that fits the scene (1 = fits, below 1: closer). */
  get Zoom(): number { return this.zoom; }
  set Zoom(value: number) { this.zoom = this.homeZoom = Math.max(0.05, value); this.Redraw(); }

  /** The nearest a pinch or the wheel brings the view, as a Zoom factor (0.5 by default). */
  get MinZoom(): number { return this.minZoom; }
  set MinZoom(value: number) { this.minZoom = Math.max(0.05, value); }
  /** The farthest a pinch or the wheel takes the view, as a Zoom factor (2.5 by default). */
  get MaxZoom(): number { return this.maxZoom; }
  set MaxZoom(value: number) { this.maxZoom = Math.max(0.05, value); }

  /** How it is drawn: Lit (default), Toon or Flat. */
  get Look(): Look { return this.look; }
  set Look(value: Look) { this.look = value; this.Redraw(); }

  /**
   * Smooth 3D edges (4x multisampling, or the most the GPU offers), off by default. On, the control's GPU frame takes about
   * four times the memory; off, nothing extra is allocated. Can be switched at any time.
   */
  /** How lit colors become screen colors (three.js toneMapping): None (the default) or AcesFilmic. */
  get ToneMapping(): ToneMapping { return this.tone; }
  set ToneMapping(value: ToneMapping) { if (this.tone === value) return; this.tone = value; this.Redraw(); }

  /** Brightness before tone mapping (three.js toneMappingExposure), 1 by default. */
  get Exposure(): number { return this.exposure; }
  set Exposure(value: number) { value = Math.max(0, value); if (this.exposure === value) return; this.exposure = value; this.Redraw(); }

  /** A glow around the bright parts (undefined = none): brighter than white parts glow, as fire, lamps or emissive materials. */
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
   * SkSL slots of every surface, as DrawnUI for Rust and .NET: each takes a 2D SkiaShaderEffect text (`half4 main(float2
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
  SetMaterialGlowShader(material: string, sksl: string | undefined): boolean { return this.SetMaterialSlot(material, Slot.Glow, sksl); }
  SetMaterialColorShader(material: string, sksl: string | undefined): boolean { return this.SetMaterialSlot(material, Slot.Color, sksl); }
  SetMaterialNormalShader(material: string, sksl: string | undefined): boolean { return this.SetMaterialSlot(material, Slot.Normal, sksl); }
  SetMaterialMovementShader(material: string, sksl: string | undefined): boolean { return this.SetMaterialSlot(material, Slot.Movement, sksl); }
  SetMaterialAlphaShader(material: string, sksl: string | undefined): boolean { return this.SetMaterialSlot(material, Slot.Alpha, sksl); }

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

  private SetMaterialSlot(material: string, slot: Slot, sksl: string | undefined): boolean {
    const i = this.Material(material);
    if (i < 0) return false;
    const o = this.Override(i), next = (o.Slots ?? []).slice();
    next[slot] = sksl || undefined;
    o.Slots = next.some((s) => s) ? next : undefined;
    this.shaderError = undefined;
    this.SlotsChanged();
    return true;
  }

  private MaterialSlotLists(): (readonly (string | undefined)[] | undefined)[] { return Array.from(this.materials, (m) => m?.Slots); }
  set Antialias(value: boolean) { if (this.antialias === value) return; this.antialias = value; this.Redraw(); }

  /** An outline around every shape, in points, like an illustration's stroke (0 = none). */
  get OutlineWidth(): number { return this.outlineWidth; }
  set OutlineWidth(value: number) { this.outlineWidth = Math.max(0, value); this.Redraw(); }

  /** The outline's color (black by default). */
  get OutlineColor(): string { return this.outlineColor; }
  set OutlineColor(value: string | undefined) { this.outlineColor = value ?? "#000000"; this.Redraw(); }

  /** Whether the control asks for frames now (it moves). */
  get IsAnimating(): boolean { return this.WantsFrames; }

  // ---- methods ----

  /** Loops the animation with this name, blending into it; false when the scene has none such. */
  Play(name: string): boolean { return this.WithAnimation(name, 0); }
  /**
   * Plays the animation with this name once, then blends back into the looping one that played before it (an attack,
   * then idle again); AnimationEnded hears its end. With nothing looping before, it holds its last frame. False when none such.
   */
  PlayOnce(name: string): boolean { return this.WithAnimation(name, 1); }
  /** Plays the animation once and stays on its last frame; nothing goes back. False when there is none such. */
  Hold(name: string): boolean { return this.WithAnimation(name, 2); }
  /**
   * Shows an animation at `seconds` (clamped to its length) and stops there: no fade (scrubbing a timeline, a pose for a
   * still, shape keys at one moment). False when there is no such animation or the time is not finite.
   */
  PoseAt(name: string, seconds: number): boolean {
    const scene = this.scene, i = scene?.AnimationNamed(name) ?? -1;
    if (!scene || i < 0 || !Number.isFinite(seconds)) return false;
    this.player.PoseAt(i, Math.min(Math.max(seconds, 0), scene.Animations[i].Duration));
    this.Changed();
    return true;
  }
  /** Loops another animation together with the main one (another object of the scene). False when none such. */
  PlayLayer(name: string): boolean { return this.WithAnimation(name, 3); }
  /** Stops an animation started with PlayLayer. */
  StopLayer(name: string): void { this.WithAnimation(name, 4); }
  /**
   * The layer playing `animation` moves only these nodes and everything under them (a punch on the arm while the body
   * keeps its idle); an empty list lifts the mask. Kept per animation, set before or while it plays. False when the
   * animation or a node is missing.
   */
  SetLayerMask(animation: string, nodes: string[]): boolean {
    const scene = this.scene, i = scene?.AnimationNamed(animation) ?? -1;
    if (!scene || i < 0) return false;
    const picked = nodes.map((n) => scene.NodeNamed(n));
    if (picked.some((n) => n < 0)) return false;
    let mask: boolean[] | undefined;
    if (picked.length > 0) {
      mask = new Array<boolean>(scene.Nodes.length).fill(false);
      for (const n of picked) mask[n] = true;
      for (const n of scene.Order) { const p = scene.Nodes[n].Parent; if (p >= 0 && mask[p]) mask[n] = true; }
    }
    this.player.Mix(i).Mask = mask; this.Changed();
    return true;
  }
  /** How much of the layer playing `animation` shows over what plays below, 0..1 (default 1). False when none such. */
  SetLayerWeight(animation: string, weight: number): boolean {
    const i = this.scene?.AnimationNamed(animation) ?? -1;
    if (i < 0) return false;
    this.player.Mix(i).Weight = Math.min(Math.max(weight, 0), 1); this.Changed();
    return true;
  }
  /**
   * The layer playing `animation` adds its change from its own first frame to what plays below (a nod over a walk),
   * instead of replacing it. False when none such.
   */
  SetLayerAdditive(animation: string, additive: boolean): boolean {
    const i = this.scene?.AnimationNamed(animation) ?? -1;
    if (i < 0) return false;
    this.player.Mix(i).Additive = additive; this.Changed();
    return true;
  }

  /** Glides the view (turn, tilt, zoom) back to the one the app set last through Yaw, Pitch and Zoom, in 300 ms. */
  ResetView(): void {
    this.fromYaw = this.yaw; this.fromPitch = this.pitch; this.fromZoom = this.zoom;
    this.reset = 0;
    this.Changed();
  }

  /**
   * Where a point of the scene (scene units, the space of ModelHit.Point) shows in this control now: points from its top
   * left, and Occluded when the model's own surface hides it. Undefined with no scene, before the control has a size, or
   * for a point behind the eye. Call it each frame to keep a label on a point of a turning model.
   */
  ScreenPosition(point: Vec3): PointOnScreen | undefined {
    const scene = this.scene;
    if (!scene) return undefined;
    const { W: w, H: h } = this.SizeInPoints();
    if (w <= 0 || h <= 0) return undefined;
    const camera = this.Camera(w, h);
    const m = camera;
    const cx = m[0] * point[0] + m[4] * point[1] + m[8] * point[2] + m[12], cy = m[1] * point[0] + m[5] * point[1] + m[9] * point[2] + m[13];
    const cw = m[3] * point[0] + m[7] * point[1] + m[11] * point[2] + m[15];
    if (cw <= 1e-6) return undefined;
    const fx = (cx / cw + 1) * 0.5, fy = (1 - cy / cw) * 0.5;
    this.ComputePose();
    const { From: from, Dir: dir } = Scene3D.Ray(camera, fx, fy);
    // a point on the surface must not hide behind itself: half a percent of the model's size
    const lo = scene.BoundsMin, hi = scene.BoundsMax;
    const near = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 0.005;
    const distance = Math.hypot(point[0] - from[0], point[1] - from[1], point[2] - from[2]);
    const occluded = scene.RayBlocked(this.pose, this.hidden, this.materials, from, dir, distance - near, this.morphs);
    return { X: fx * w, Y: fy * h, Occluded: occluded };
  }

  /** Where a node is now, in the scene's units (what a following Camera aims at); undefined when there is none such. */
  NodePosition(name: string): [number, number, number] | undefined {
    const i = this.NodeIndex(name);
    if (i < 0) return undefined;
    this.ComputePose();
    return [this.pose[i * 16 + 12], this.pose[i * 16 + 13], this.pose[i * 16 + 14]];
  }

  /** Shows or hides a node by name, with what hangs under it. False when there is none such. */
  SetNodeVisible(name: string, visible: boolean): boolean {
    const i = this.NodeIndex(name);
    if (i < 0) return false;
    this.nodes[i].Hidden = !visible; this.hiddenDirty = true; this.Redraw();
    return true;
  }
  /** Moves a node by name: its own position, in its parent's units. It replaces what the file and the animations give it. */
  SetNodeTranslation(name: string, x: number, y: number, z: number): boolean {
    const i = this.NodeIndex(name);
    if (i < 0) return false;
    this.nodes[i].T = [x, y, z]; this.Redraw();
    return true;
  }
  /**
   * Turns a node by name: rotations around x, y, z in degrees (applied in that order), or a quaternion [x, y, z, w] (a turn
   * worked out in code, such as a physics step; C# SetNodeRotation(name, Quaternion)).
   */
  SetNodeRotation(name: string, rotation: Quat): boolean;
  SetNodeRotation(name: string, x: number, y: number, z: number): boolean;
  SetNodeRotation(name: string, x: number | Quat, y = 0, z = 0): boolean {
    const i = this.NodeIndex(name);
    if (i < 0) return false;
    this.nodes[i].R = typeof x === "number" ? Euler(x, y, z) : [x[0], x[1], x[2], x[3]]; this.Redraw();
    return true;
  }
  /** Scales a node by name. */
  SetNodeScale(name: string, x: number, y: number, z: number): boolean {
    const i = this.NodeIndex(name);
    if (i < 0) return false;
    this.nodes[i].S = [x, y, z]; this.Redraw();
    return true;
  }
  /** Gives a node back what the file and the animations say: position, turn, scale, shown. */
  ResetNode(name: string): boolean {
    const i = this.NodeIndex(name);
    if (i < 0) return false;
    this.nodes[i] = {}; this.hiddenDirty = true; this.Redraw();
    return true;
  }

  private Material(name: string): number { return this.scene?.MaterialNamed(name) ?? -1; }
  private Override(i: number): MaterialOverride { return Looks.Change(this.materials, i); }

  /** Recolors a material by name (a part of the model: skin, armor); undefined = the file's color. A texture is tinted by it. */
  SetMaterialColor(name: string, color: string | undefined): boolean {
    const i = this.Material(name);
    if (i < 0) return false;
    this.Override(i).Color = color ? ColorLinear(color) : undefined; this.Redraw();
    return true;
  }
  /**
   * Puts an image on a material in place of the file's own; undefined = the file's again. The image is multiplied by the
   * material's color: a white material shows it as it is. False when there is no such material.
   */
  SetMaterialImage(name: string, image: Texture3D | undefined): boolean {
    const i = this.Material(name);
    if (i < 0) return false;
    this.Override(i).Image = image?.Pixels; this.Redraw();
    return true;
  }
  /** How matte a material is, 0 (glossy) to 1 (matte, no highlight); undefined = the file's own. Lit look only. */
  SetMaterialRoughness(name: string, roughness: number | undefined): boolean {
    const i = this.Material(name);
    if (i < 0) return false;
    this.Override(i).Roughness = roughness === undefined ? undefined : Math.min(Math.max(roughness, 0), 1); this.Redraw();
    return true;
  }
  /** Thin glass seen through (screen-space, on blended materials); undefined puts back the file's. False when there is no such material. */
  SetMaterialTransmission(material: string, value: { Amount: number; Ior: number; Thickness: number } | undefined): boolean {
    const i = this.Material(material);
    if (i < 0) return false;
    this.Override(i).Transmission = value ? Finish3D.Glass(value.Amount, value.Ior, value.Thickness) : undefined; this.Redraw();
    return true;
  }
  /** A clear lacquer over the surface (Lit look); undefined puts back the file's. False when there is no such material. */
  SetMaterialClearcoat(material: string, value: { Strength: number; Roughness: number } | undefined): boolean {
    const i = this.Material(material);
    if (i < 0) return false;
    this.Override(i).Clearcoat = value ? Finish3D.Clamp(value.Strength, value.Roughness, true) : undefined; this.Redraw();
    return true;
  }
  /** Brushed-metal highlights (Lit look); undefined puts back the file's. False when there is no such material. */
  SetMaterialAnisotropy(material: string, value: { Strength: number; RotationRadians: number } | undefined): boolean {
    const i = this.Material(material);
    if (i < 0) return false;
    this.Override(i).Anisotropy = value ? Finish3D.Clamp(value.Strength, value.RotationRadians, false) : undefined; this.Redraw();
    return true;
  }
  /** Shows or hides every surface with this material. False when there is none such. */
  SetMaterialVisible(name: string, visible: boolean): boolean {
    const i = this.Material(name);
    if (i < 0) return false;
    this.Override(i).Hidden = !visible; this.Redraw();
    return true;
  }

  private WithAnimation(name: string, how: number): boolean {
    const i = this.scene?.AnimationNamed(name) ?? -1;
    if (i < 0) return false;
    switch (how) {
      case 0: this.player.Play(i); break;
      case 1: this.player.PlayOnce(i); break;
      case 2: this.player.Hold(i); break;
      case 3: this.player.AddLayer(i); break;
      default: this.player.RemoveLayer(i);
    }
    this.Changed();
    return true;
  }

  private NodeIndex(name: string): number { return this.scene?.NodeNamed(name) ?? -1; }

  /** Something that may start or stop the motion changed: frames on or off, and one redraw. */
  private Changed(): void { this.UpdateTicking(); this.Redraw(); }

  private get WantsFrames(): boolean { return !!this.scene && (this.autoRotate !== 0 || this.reset < 1 || this.player.Busy || this.TiltMoving || this.flingYaw !== 0 || this.flingPitch !== 0 || !!this.chain?.Animated || this.slotsAnimate); }

  private get TiltMoving(): boolean {
    if (this.tilt <= 0) return false;
    const t = this.TiltTarget();
    return Math.abs(t.Yaw - this.yaw) > 0.02 || Math.abs(t.Pitch - this.pitch) > 0.02;
  }

  private TiltTarget(): { Yaw: number; Pitch: number } {
    return this.tiltOn ? { Yaw: this.homeYaw - this.tiltX * this.tilt, Pitch: this.homePitch + this.tiltY * this.tilt } : { Yaw: this.homeYaw, Pitch: this.homePitch };
  }

  private UpdateTicking(): void {
    if (!this.Superview || this.IsDisposed) return;
    if (this.WantsFrames) {
      this.loop ??= new ActionOnTickAnimator(this, (nanos) => this.Tick(nanos));
      if (!this.loop.IsRunning) { this.lastNanos = 0; this.painted = true; this.loop.Start(); this.Superview.Update(); }
    } else if (this.loop?.IsRunning) this.loop.Stop();
  }

  /** One frame: time moves on, an animation played once that ended is reported. */
  private Tick(nanos: number): void {
    if (!this.painted) { this.loop?.Stop(); return; } // not drawn since the last tick (off screen): no frames, time stands still
    this.painted = false;
    const delta = this.lastNanos === 0 ? 0 : (nanos - this.lastNanos) / 1e9;
    this.lastNanos = nanos;
    this.Advance(delta);
    this.Redraw();
    if (!this.WantsFrames) this.loop?.Stop();
  }

  /** Advances the animations and the auto rotation by `delta` seconds. */
  Advance(delta: number): void {
    const scene = this.scene;
    if (!scene) return;
    this.yaw = (this.yaw + this.autoRotate * this.autoDirection * delta) % 360;
    if (this.flingYaw !== 0 || this.flingPitch !== 0) {
      this.yaw = (this.yaw + this.flingYaw * delta) % 360;
      if (this.flingPitch !== 0) this.pitch = Math.min(Math.max(this.pitch + this.flingPitch * delta, -60), 80);
      const keep = Math.pow(SkiaModel3D.FlingDeceleration, delta * 1000);
      this.flingYaw *= keep; this.flingPitch *= keep;
      // under a degree and a half per second it no longer reads as moving
      if (Math.abs(this.flingYaw) < 1.5 && Math.abs(this.flingPitch) < 1.5) this.StopFling();
    }
    if (this.tilt > 0) {
      // pointer moves come in bursts: the lean chases where they point, reaching it in about 0.15 s
      const t = this.TiltTarget(), k = Math.min(1, delta * 14);
      this.yaw += (t.Yaw - this.yaw) * k;
      this.pitch += (t.Pitch - this.pitch) * k;
    }
    if (this.reset < 1) {
      this.reset = Math.min(1, this.reset + delta / 0.3);
      const e = 1 - Math.pow(1 - this.reset, 3);
      const turn = ((((this.homeYaw - this.fromYaw) % 360) + 540) % 360) - 180; // the short way round
      this.yaw = this.fromYaw + turn * e;
      this.pitch = this.fromPitch + (this.homePitch - this.fromPitch) * e;
      this.zoom = this.fromZoom + (this.homeZoom - this.fromZoom) * e;
    }
    const ended = this.player.Advance(scene, delta);
    if (ended >= 0) this.AnimationEnded?.(this, scene.Animations[ended].Name);
  }

  /** Every node's world matrix for this frame: the animations', then what code set. */
  /** Morph weights of this frame (shape keys), by node; undefined when nothing is morphed. */
  private morphs?: MorphWeights;

  private ComputePose(): void {
    const scene = this.scene!;
    this.player.Locals(scene, this.locals);
    for (let i = 0; i < this.nodes.length; i++) {
      const o = this.nodes[i], at = i * LOCAL;
      if (o.T) this.locals.set(o.T, at);
      if (o.R) this.locals.set(o.R, at + 3);
      if (o.S) this.locals.set(o.S, at + 7);
    }
    scene.World(this.locals, this.pose, IDENTITY);
    this.morphs = this.player.Morphs(scene);
    if (this.hiddenDirty) {
      for (let i = 0; i < this.nodes.length; i++) this.ownHidden[i] = !!this.nodes[i].Hidden;
      scene.Hidden(this.ownHidden, this.hidden);
      this.hiddenDirty = false;
    }
  }

  /**
   * The view: a view nobody turns (no drag, no tilt, no auto turn) is fitted exactly as it is seen; one the user turns is
   * fitted for any yaw at this pitch by the model's outline (a ball keeps its size at every tilt), a lean toward the
   * pointer over its whole range, so hovering never moves the camera (.NET 1cbfdb01, 231903da).
   */
  private Camera(width: number, height: number): Mat4 {
    const scene = this.scene!, aspect = width / Math.max(height, 1);
    const [min, max] = this.FrameBox();
    if (!this.Orbit && this.tilt === 0 && this.autoRotate === 0) return scene.CameraAsSeen(this.camera, min, max, this.yaw, this.pitch, this.zoom, aspect, this.frameMargin);
    const outline = this.FrameOutline();
    const axis = scene.ProfileOf(-1).Axis;
    const center: [number, number, number] = [axis[0], (min[1] + max[1]) / 2, axis[1]];
    const [from, to] = this.tilt > 0 ? [this.homePitch - this.tilt, this.homePitch + this.tilt] : [this.pitch, this.pitch];
    const f = this.fitKey;
    if (aspect !== f.Aspect || from !== f.From || to !== f.To || this.frameMargin !== f.Margin || outline !== f.Outline) {
      Object.assign(f, { Aspect: aspect, From: from, To: to, Margin: this.frameMargin, Outline: outline });
      this.fit = Scene3D.OutlineFit(outline, center[1], from, to, aspect, this.frameMargin);
    }
    const radius = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2 + this.frameMargin;
    return Scene3D.CameraAt(this.camera, center, radius, this.fit * this.zoom, this.yaw, this.pitch, aspect);
  }

  private fit = 1;
  private readonly fitKey: { Aspect: number; From: number; To: number; Margin: number; Outline?: number[] } = { Aspect: NaN, From: 0, To: 0, Margin: 0 };
  private frameScene?: Scene3D;
  private frameBox: [[number, number, number], [number, number, number]] = [[-1, -1, -1], [1, 1, 1]];
  private outline?: number[];
  private frameMargin = 0;
  private frameAnimations?: readonly string[];

  /**
   * Room kept around the model's resting box, in the model's own units, for parts that move past it (dice that tumble and
   * hop, a character's swinging arms): the view backs off so they stay in sight. 0 by default.
   */
  get FrameMargin(): number { return this.frameMargin; }
  set FrameMargin(value: number) { this.frameMargin = Math.max(0, value); this.Redraw(); }

  /**
   * The animations the view keeps in frame, besides the model at rest. Undefined (the default): every animation of the
   * file, so playing any of them never cuts the model. Name only the ones the app plays when the file has bigger ones it
   * never uses (a jump, a fall): the model then shows larger.
   */
  get FrameAnimations(): readonly string[] | undefined { return this.frameAnimations; }
  set FrameAnimations(value: readonly string[] | undefined) { this.frameAnimations = value; this.frameScene = undefined; this.outline = undefined; this.Redraw(); }

  /** The box the view keeps in frame: the model at rest and through FrameAnimations. */
  private FrameBox(): [[number, number, number], [number, number, number]] { this.Frame(); return this.frameBox; }

  private readonly lightSpace = new Float32Array(16);
  private readonly groundToWorld = new Float32Array(16);
  private lightBox?: [[number, number, number], [number, number, number]];
  /**
   * The lights' space of the model (DrawnUI for Rust light_space): its framing box centered and scaled to radius 1, z up
   * (y and z swapped), so the key light and the shadows fall the same way on every model.
   */
  private LightSpace(): Mat4 {
    const box = this.FrameBox();
    if (this.lightBox === box) return this.lightSpace;
    this.lightBox = box;
    const [min, max] = box, r = Math.max(Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) * 0.5, 1e-6), k = 1 / r;
    const c = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
    // swap(y, z) * scale(1 / r) * translate(-center), column major
    const m = this.lightSpace;
    m.fill(0);
    m[0] = k; m[6] = k; m[9] = k; m[15] = 1;
    m[12] = -c[0] * k; m[13] = -c[2] * k; m[14] = -c[1] * k;
    return m;
  }

  /** The outline the view keeps in frame (reach from the vertical axis, height), worked out once. */
  private FrameOutline(): number[] {
    this.Frame();
    if (!this.outline) {
      const scene = this.scene!, out: number[] = [];
      scene.ProfileOf(-1).Points(out);
      for (let a = 0; a < scene.Animations.length; a++) if (!this.frameAnimations || this.frameAnimations.includes(scene.Animations[a].Name)) scene.ProfileOf(a).Points(out);
      this.outline = out;
    }
    return this.outline;
  }

  private Frame(): void {
    const scene = this.scene!;
    if (this.frameScene === scene) return;
    this.frameScene = scene;
    this.outline = undefined;
    if (!this.frameAnimations) { this.frameBox = [scene.PlayMin, scene.PlayMax]; return; }
    let box: [[number, number, number], [number, number, number]] = [scene.BoundsMin, scene.BoundsMax];
    for (const name of this.frameAnimations) {
      const a = scene.AnimationNamed(name);
      if (a < 0) continue;
      const [lo, hi] = scene.AnimationBounds(a);
      box = [[Math.min(box[0][0], lo[0]), Math.min(box[0][1], lo[1]), Math.min(box[0][2], lo[2])], [Math.max(box[1][0], hi[0]), Math.max(box[1][1], hi[1]), Math.max(box[1][2], hi[2])]];
    }
    this.frameBox = box;
  }

  /** What the ray through this point of the control (in points from its corner) meets first; undefined when nothing. */
  HitTest(x: number, y: number): ModelHit | undefined {
    const scene = this.scene;
    if (!scene) return undefined;
    const { W: w, H: h } = this.SizeInPoints();
    if (w <= 0 || h <= 0) return undefined;
    this.ComputePose();
    const { From: from, Dir: dir } = Scene3D.Ray(this.Camera(w, h), x / w, y / h);
    const hit = scene.RayHit(this.pose, this.hidden, this.materials, from, dir, this.morphs);
    if (!hit) return undefined;
    return { Node: scene.Nodes[hit.Node].Name, Material: scene.MaterialOf(hit.Node, hit.Primitive), Point: [from[0] + dir[0] * hit.Distance, from[1] + dir[1] * hit.Distance, from[2] + dir[2] * hit.Distance], Uv: scene.UvAt(hit.Node, hit.Primitive, this.pose, from, dir, this.morphs) };
  }

  private SizeInPoints(): { W: number; H: number } {
    const scale = this.RenderingScale > 0 ? this.RenderingScale : 1;
    if (this.DrawingRect.Width > 0) return { W: this.DrawingRect.Width / scale, H: this.DrawingRect.Height / scale };
    return { W: this.MeasuredSize.Units.Width, H: this.MeasuredSize.Units.Height };
  }

  /**
   * Which way the drag goes, decided once per drag: 1 = this model's (sideways, or any drag when nothing around it scrolls
   * vertically), 2 = the parent's (it started mostly vertical inside a vertical scroll, or with LockPitch), 0 = not moved
   * past the slop yet. As Google's model-viewer: a model inside a scrolling page never traps the vertical drags that scroll it.
   */
  private DragAxis(args: SkiaGesturesParameters): number {
    if (this.panAxis !== 0) return this.panAxis;
    if (!this.LockPitch && !this.InVerticalScroll()) return (this.panAxis = 1);
    const total = args.Event.Distance.Total;
    if (Math.abs(total.X) + Math.abs(total.Y) < 2) return 0;
    return (this.panAxis = Math.abs(total.Y) > Math.abs(total.X) ? 2 : 1);
  }

  private InVerticalScroll(): boolean {
    for (let p = this.Parent; p; p = p.Parent) if (p instanceof SkiaScroll && (p.Orientation === "Vertical" || p.Orientation === "Both")) return true;
    return false;
  }

  /** iMouse of the slots (fragCoord units): xy where the pointer is while pressed, zw where it went down. */
  private readonly mouse: [number, number, number, number] = [0, 0, 0, 0];
  private mousePressed = false;
  private readsMouse = false;

  /** The press, drag and release, for slots reading iMouse. */
  private PointerForSlots(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): void {
    const type = args.Type, m = this.mouse;
    if (!this.readsMouse || (type !== "Down" && type !== "Panning" && type !== "Up")) return;
    if (type === "Up") {
      if (!this.mousePressed) return;
      this.mousePressed = false; m[2] = m[3] = 0;
    } else {
      if (type === "Panning" && !this.mousePressed) return;
      const at = this.GetOffsetInsideControlInPoints(apply.MappedLocation, apply.ChildOffset), hit = this.HitTest(at.X, at.Y);
      if (!hit) return;
      m[0] = hit.Uv[0] * this.shaderSize[0]; m[1] = hit.Uv[1] * this.shaderSize[1];
      if (type === "Down") { this.mousePressed = true; m[2] = m[0]; m[3] = m[1]; }
    }
    this.Redraw();
  }

  override ProcessGestures(args: SkiaGesturesParameters, apply: GestureEventProcessingInfo): SkiaControl | null {
    if (this.scene) {
      this.PointerForSlots(args, apply);
      if (args.Type === "Down" || args.Type === "Up") this.pinch = 0;
      // a gesture that had two fingers on it never turns the model, up to its last finger
      if (args.Event.NumberOfTouches > 1) this.multiTouch = true;
      else if (args.Type === "Down") this.multiTouch = false;
      const type = args.Type;
      if (type === "Down") {
        // a finger put down catches the model
        this.StopFling(); this.velocity.Clear(); this.dragged = false;
      } else if (type === "Up" && this.fling && this.dragged && !this.multiTouch) {
        this.dragged = false;
        // the drag's speed when let go, in points per second, turned the way the drag turns the model
        const v = this.velocity.CalculateFinalVelocity(4000);
        this.StartFling(-v.X * 0.5, v.Y * 0.3);
      }
      if (this.tilt > 0 && (type === "Pointer" || type === "Down" || type === "Panning")) {
        if (type === "Down") this.panAxis = 0;
        else if (type === "Panning") {
          const axis = this.DragAxis(args);
          if (axis === 0) return this;
          if (axis === 2) { this.tiltOn = false; this.Changed(); return null; }
        }
        const pointer = this.GetOffsetInsideControlInPoints(apply.MappedLocation, apply.ChildOffset);
        const { W: w, H: h } = this.SizeInPoints();
        if (w > 0 && h > 0) {
          this.tiltX = Math.min(Math.max((pointer.X / w) * 2 - 1, -1), 1);
          this.tiltY = Math.min(Math.max((pointer.Y / h) * 2 - 1, -1), 1);
          this.tiltOn = true;
          this.Changed();
        }
        if (type !== "Pointer") { super.ProcessGestures(args, apply); return this; }
      } else if (this.tilt > 0 && type === "Up") {
        this.tiltOn = false;
        this.Changed();
      } else if (type === "Down" && (this.Orbit || this.PinchZoom || this.ResetOnDoubleTap || this.Tapped3D)) {
        this.panAxis = 0;
        super.ProcessGestures(args, apply);
        return this;
      } else if (type === "Panning" && this.PinchZoom && args.Event.Manipulation) {
        this.reset = 1;
        // the whole pinch from where it started, clamped only at the end
        if (this.pinch <= 0) { this.pinch = 1; this.pinchFrom = this.zoom; }
        this.pinch *= Math.max(0.2, 1 + args.Event.Manipulation.Scale);
        this.zoom = Math.min(Math.max(this.pinchFrom / this.pinch, this.minZoom), this.maxZoom);
        this.Redraw();
        return this;
      } else if (type === "Panning" && this.Orbit) {
        if (this.multiTouch) return this;
        const axis = this.DragAxis(args);
        if (axis === 0) return this;
        if (axis === 2) return null;
        const scale = Math.max(this.RenderingScale, 0.1);
        this.reset = 1;
        // the surface follows the finger: a drag to the right turns the near side to the right, in points whatever the density
        this.yaw -= (args.Event.Distance.Delta.X / scale) * 0.5;
        if (!this.LockPitch) this.pitch = Math.min(Math.max(this.pitch + (args.Event.Distance.Delta.Y / scale) * 0.3, -60), 80);
        if (this.fling) { this.dragged = true; this.velocity.CaptureVelocity(args.Event.Distance.Velocity.X / scale, args.Event.Distance.Velocity.Y / scale, args.ArrivedTimeNanos); }
        this.Redraw();
        return this;
      } else if (type === "Wheel" && this.PinchZoom && args.Event.Wheel.IsZoom) {
        // a plain wheel scrolls the page; Ctrl (Cmd) + wheel or a touchpad pinch zooms (6bp)
        const perNotch = this.Superview?.WheelDeltaPerNotch ?? 0;
        const notches = perNotch > 0 ? args.Event.Wheel.Delta / perNotch : Math.sign(args.Event.Wheel.Delta);
        this.reset = 1;
        this.zoom = Math.min(Math.max(this.zoom * Math.pow(0.88, -notches), this.minZoom), this.maxZoom);
        args.Event.Handled = true;
        this.Redraw();
        return this;
      // two taps 300 ms apart by when they happened, not when a frame got to them (a slow frame handles both late)
      } else if (type === "Tapped" && this.ResetOnDoubleTap && this.lastTapMs > 0 && args.ArrivedTimeNanos / 1e6 - this.lastTapMs < 300) {
        this.lastTapMs = 0;
        this.ResetView();
        return this;
      } else if (type === "Tapped" && (this.ResetOnDoubleTap || this.Tapped3D)) {
        if (this.ResetOnDoubleTap) this.lastTapMs = args.ArrivedTimeNanos / 1e6;
        if (!this.Tapped3D) return this;
        const at = this.GetOffsetInsideControlInPoints(apply.MappedLocation, apply.ChildOffset);
        const hit = this.HitTest(at.X, at.Y);
        if (hit) { this.Tapped3D(this, hit); return this; }
      }
    }
    return super.ProcessGestures(args, apply);
  }

  protected override Paint(ctx: DrawingContext): void {
    super.Paint(ctx);
    if (!this.scene) return;
    const dest = ctx.Destination;
    const w = Math.round(dest.Width), h = Math.round(dest.Height);
    if (w <= 0 || h <= 0) return;
    this.drawn = true;
    this.painted = true;
    this.redrawFrame = -1;
    if (this.WantsFrames && !this.loop?.IsRunning) this.UpdateTicking();
    if (this.yaw !== this.shownYaw || this.pitch !== this.shownPitch || this.zoom !== this.shownZoom) {
      this.shownYaw = this.yaw; this.shownPitch = this.pitch; this.shownZoom = this.zoom;
      this.ViewChanged?.(this);
    }
    const renderer = Renderer3D.Of(this.Superview);
    if (!renderer) return;
    // the 3D program still compiling (it started as the control was laid out): nothing drawn yet, no frame waits for it
    if (!renderer.ProgramReady) { RedrawAfterFrame(this); return; }
    // nothing changed since the last render (a parent redraws): its image again, no 3D pass
    let image = !this.stale && this.target.Owner === renderer && this.target.Width === w && this.target.Height === h ? this.target.Image : undefined;
    image ??= this.Render3D(renderer, w, h, ctx.Scale);
    this.AfterRender(renderer);
    if (image) DrawFlipped(ctx, image, dest.Left, dest.Top, w, h);
  }

  /** A slot program still compiling: drawn again after this frame; a slot that failed says why. */
  private AfterRender(renderer: Renderer3D): void {
    if (renderer.ShaderErrors.length) { this.shaderError = renderer.ShaderErrors.join("\n"); renderer.ShaderErrors.length = 0; }
    if (renderer.Waiting) { this.stale = true; RedrawAfterFrame(this); }
  }

  private Render3D(renderer: Renderer3D, w: number, h: number, scale: number) {
    this.stale = false;
    this.gpuReady = true;
    this.ComputePose();
    const viewProj = this.Camera(w, h), field = this.LightSpace();
    // motion blur: where the surfaces were the frame before (none yet: where they are)
    const was = this.motion ? this.before : undefined;
    const moved = !!was && (!Same(was.ViewProj, viewProj) || !Same(was.Pose, this.pose));
    this.items[0] = { Scene: this.scene!, Pose: this.pose, Hidden: this.hidden, Materials: this.materials, Morphs: this.morphs, Field: field, Before: was?.Pose, Mouse: this.mouse };
    let shadows;
    if (this.shadowsOn) {
      const scene = this.scene!, [lo, hi] = MovedBounds(field, scene.BoundsMin, scene.BoundsMax);
      Invert(this.groundToWorld, field);
      shadows = ShadowsOf(this.lights, TransformDir(field, OWN_LIGHT), lo, hi, this.shadowSoftness, this.groundShadow, this.groundToWorld, w, h, this.shadowReach > 0 ? [viewProj, this.shadowReach] : undefined);
    }
    // snow, rain, fire...: one more object per kind over the scene, falling through the box around it
    let count = 1, uniforms = this.shaderUniforms;
    if (this.particles) {
      BuildParticleSets(this.builtParticles, this.particles, this.scene!.BoundsMin, this.scene!.BoundsMax, (b) => FaceParticles(b, viewProj));
      uniforms = MergedParticleUniforms(this.particleUniforms, this.shaderUniforms, this.builtParticles);
      for (const b of this.builtParticles) this.items[count++] = { Scene: b.Scene, Pose: b.Pose, Hidden: b.Hidden, Materials: b.Materials, Field: field };
    }
    const image = renderer.Draw(this.target, this.items, count, { MotionBlur: this.motion, Before: was?.ViewProj, Shadows: shadows, Look: this.look, Outline: this.outlineWidth * scale, OutlineColor: ColorSrgb(this.outlineColor), Samples: this.antialias ? 4 : 1, Tone: this.tone, Exposure: this.exposure, Bloom: this.bloom, DepthOfField: this.dof, PostChain: this.chain, ShaderTime: SkiaShaderEffect.GetShaderTime(performance.now()), ShaderUniforms: uniforms, ShaderImages: this.shaderImages, Slots: this.slots, ShaderSize: this.shaderSize, Fog: this.fog, Mirror: this.mirror ? this.MirrorStyle(field) : undefined, LightShafts: this.shafts ? { On: true, Sun: ShaftsOf(this.shafts, this.lights, Invert(this.groundToWorld, field) ? this.groundToWorld : field, viewProj) } : undefined, Lights: this.lights, Environment: this.EnvironmentStyle(), AmbientOcclusion: this.ao ? { Intensity: this.ao.Intensity ?? 1, Radius: (this.ao.Radius ?? 0.05) * Math.hypot(this.scene!.BoundsMax[0] - this.scene!.BoundsMin[0], this.scene!.BoundsMax[1] - this.scene!.BoundsMin[1], this.scene!.BoundsMax[2] - this.scene!.BoundsMin[2]) } : undefined }, viewProj, w, h);
    if (this.motion) {
      const b = (this.before ??= { ViewProj: new Float32Array(16), Pose: new Float32Array(0) });
      b.ViewProj.set(viewProj);
      if (b.Pose.length !== this.pose.length) b.Pose = new Float32Array(this.pose.length);
      b.Pose.set(this.pose);
      // a move blurred this frame: one more once it stops, so the still image is sharp
      if (moved) { this.stale = true; RedrawAfterFrame(this); }
    } else this.before = undefined;
    return image;
  }

  get GpuReady(): boolean { return this.gpuReady; }

  /** Renders once off screen at its measured size: uploads its model and images, makes its target (warming, 6bn). */
  Prefetch(renderer: Renderer3D): void {
    const w = Math.round(this.MeasuredSize.Pixels.Width), h = Math.round(this.MeasuredSize.Pixels.Height);
    // a control already drawn on screen renders there (its cached parents record it then)
    if (this.scene && !this.gpuReady && !this.drawn && w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h)) this.Render3D(renderer, w, h, this.RenderingScale);
  }

  override Measure(widthConstraint: number, heightConstraint: number, scale: number) {
    const measured = super.Measure(widthConstraint, heightConstraint, scale);
    // the 3D program compiles from the first layout on, before anything 3D draws (drawnui-cross 6bn)
    Renderer3D.Warm(this.Superview);
    // rendered ahead once it comes near the screen (Prefetch3D)
    if (!this.queued && !this.gpuReady) this.queued = Prefetch3D.Add(this);
    return measured;
  }

  override ApplyHover(on: boolean): void {
    if (!on && this.tiltOn) { this.tiltOn = false; this.Changed(); } // the pointer left: the lean glides home
    super.ApplyHover(on);
  }

  override Update(): void {
    this.stale = true;
    super.Update();
  }

  /**
   * What it shows changed, not its size (a frame of an animation, the view turned, a material): drawn again, cached
   * parents composite again, nothing is measured or laid out again (as SkiaLottie). Update() would re-measure up to the
   * root on every frame of an animation.
   */
  /** The mirror floor under the model as framed (DrawnUI for Rust: moved_bounds of the field, its inverse to the world). */
  private MirrorStyle(field: Mat4) {
    const scene = this.scene!, [lo, hi] = MovedBounds(field, scene.BoundsMin, scene.BoundsMax), toWorld = new Float32Array(16);
    Invert(toWorld, field);
    return MirrorOf(this.mirror!, lo, hi, toWorld);
  }

  /** The environment as the renderer takes it, once its panorama is read (redrawn then). */
  private EnvironmentStyle() {
    const e = this.environment, data = e?.Image.Data(() => this.Redraw());
    return e && data ? { Data: data, Look: EnvLook(e, data), Background: !!e.Background } : undefined;
  }

  private Redraw(): void {
    this.stale = true;
    // once per frame: the later changes of the same frame are drawn by the same redraw
    const frame = this.Superview?.FrameTimeNanos ?? -1;
    if (frame === this.redrawFrame) return;
    this.redrawFrame = frame;
    this.InvalidateCache();
    this.RepaintComposition();
  }

  /** The frame Redraw last asked for a redraw in, until it is painted (-1: painted since). */
  private redrawFrame = -1;

  protected override OnDisposing(): void {
    this.loop?.Dispose();
    this.loop = undefined;
    Renderer3D.Release(this.target);
    super.OnDisposing();
  }
}

/**
 * Drawn nothing this frame (its 3D program still compiling): once the frame is over, the control and every cached parent
 * that recorded it empty draw again. Asked from inside the frame, a parent's cache recording would end with the request
 * forgotten and keep the empty picture.
 */
export function RedrawAfterFrame(control: SkiaControl): void {
  const canvas = control.Superview;
  if (!canvas) return;
  const once = () => { canvas.WasDrawnListeners.delete(once); if (!control.IsDisposed) control.Update(); };
  canvas.WasDrawnListeners.add(once);
}

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** The 3D frame's rows go bottom up (GL): drawn mirrored vertically into its rect. */
export function DrawFlipped(ctx: DrawingContext, image: import("canvaskit-wasm").Image, left: number, top: number, w: number, h: number): void {
  const c = ctx.Context.Canvas;
  c.save();
  c.translate(left, top + h);
  c.scale(1, -1);
  c.drawImageRect(image, [0, 0, w, h], [0, 0, w, h], drawPaint());
  c.restore();
}
let paint: import("canvaskit-wasm").Paint | undefined;
const drawPaint = () => (paint ??= new (Super.CK.Paint)());

/** Same values, element by element. */
function Same(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
