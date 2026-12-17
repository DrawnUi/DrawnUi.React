import { createContext, type ReactNode } from "react";
import Reconciler from "react-reconciler";
import { ConcurrentRoot, DefaultEventPriority } from "react-reconciler/constants";
import type { Canvas } from "../core/Canvas";
import { SkiaControl } from "../core/SkiaControl";
import { ApplyProps as applyProps, type ControlProps } from "../core/Props";
import { SkiaLabel } from "../controls/SkiaLabel";
import { TextSpan } from "../controls/TextSpan";
import { SkiaRichLabel } from "../controls/SkiaRichLabel";
import { SkiaLabelFps } from "../controls/SkiaLabelFps";
import { SkiaSwitch } from "../controls/SkiaSwitch";
import { SkiaCheckbox } from "../controls/SkiaCheckbox";
import { SkiaRadioButton } from "../controls/SkiaRadioButton";
import { SkiaProgress } from "../controls/SkiaProgress";
import { SkiaSlider } from "../controls/SkiaSlider";
import { SkiaCarousel } from "../controls/SkiaCarousel";
import { SkiaShaderCarousel } from "../controls/SkiaShaderCarousel";
import { SkiaDrawer } from "../controls/SkiaDrawer";
import { SkiaGrid, SkiaLayer, SkiaLayout, SkiaMasonry, SkiaRow, SkiaStack, SkiaWrap } from "../controls/SkiaLayout";
import { SkiaHotspot } from "../controls/SkiaHotspot";
import { SkiaButton } from "../controls/SkiaButton";
import { SkiaImage } from "../controls/SkiaImage";
import { SkiaImageTiles } from "../controls/SkiaImageTiles";
import { SkiaDecoratedGrid } from "../controls/SkiaDecoratedGrid";
import { SkiaScrollBar } from "../controls/SkiaScrollBar";
import { RefreshIndicator } from "../controls/RefreshIndicator";
import { SkiaSvg } from "../controls/SkiaSvg";
import { SkiaBackdrop } from "../controls/SkiaBackdrop";
import { SkiaEditor } from "../controls/SkiaEditor";
import { SkiaSprite } from "../controls/SkiaSprite";
import { SkiaSpriteSet } from "../controls/SkiaSpriteSet";
import { SkiaLottie } from "../controls/SkiaLottie";
import { SkiaGif } from "../controls/SkiaGif";
import { SkiaScroll } from "../controls/SkiaScroll";
import { SkiaFrame, SkiaShape } from "../controls/SkiaShape";

/** Anything React can mount: controls, plus TextSpan (a SkiaLabel child that is not a control, as in C#). */
type HostInstance = SkiaControl | TextSpan;

/** JSX tag name -> engine class. Add a control here to expose it to React. */
export const Registry: Record<string, new () => HostInstance> = {
  SkiaLayout, SkiaStack, SkiaRow, SkiaLayer, SkiaWrap, SkiaMasonry, SkiaGrid, SkiaDecoratedGrid, SkiaBackdrop, SkiaEditor, SkiaSprite, SkiaSpriteSet, SkiaLabel, SkiaLabelFps, SkiaRichLabel, TextSpan, SkiaHotspot, SkiaButton, SkiaImage, SkiaImageTiles, SkiaSvg, SkiaLottie, SkiaGif, SkiaScroll, SkiaScrollBar, RefreshIndicator, SkiaShape, SkiaFrame,
  SkiaSwitch, SkiaCheckbox, SkiaRadioButton, SkiaProgress, SkiaSlider, SkiaCarousel, SkiaShaderCarousel, SkiaDrawer,
};

type Props = ControlProps;

// DrawnUI Designer, dev builds only: the React fiber that created each control (DesignerSourceOf). Vite replaces
// import.meta.env.DEV, false in production builds, so the map and its use compile away; without Vite it is undefined
// and nothing is kept.
const designerSources: WeakMap<object, DesignerFiber> | undefined = import.meta.env?.DEV ? new WeakMap() : undefined;
interface DesignerFiber { _debugStack?: { stack?: string }; _debugOwner?: { type?: { name?: string; displayName?: string } | string } }

/** What DrawnUI Designer reads about the JSX element that created a control (dev builds; undefined in production). */
export interface DesignerSource {
  /** The React fiber that created the control. */
  Fiber: unknown;
  /** The name of the component that rendered the element (the fiber's owner). */
  Component?: string;
  /** The raw stack captured where the element was created. */
  Stack?: string;
  /** The first app frame of that stack: positions in the served (transformed) module, map them through its source map. */
  File?: string;
  Line?: number;
  Column?: number;
}

/**
 * The JSX element that created `control`, for DrawnUI Designer: its fiber, owner component and source position (parsed
 * from the fiber's stack only when asked). Undefined in production builds and for controls made outside React.
 */
export function DesignerSourceOf(control: SkiaControl): DesignerSource | undefined {
  if (!import.meta.env?.DEV) return undefined;
  const fiber = designerSources?.get(control);
  if (!fiber) return undefined;
  const owner = fiber._debugOwner?.type;
  const stack = fiber._debugStack?.stack;
  const source: DesignerSource = { Fiber: fiber, Component: typeof owner === "string" ? owner : owner?.displayName ?? owner?.name, Stack: stack };
  // React's stack: "Error: react-stack-top-frame", the jsx runtime's own frame, then the frame that wrote the JSX
  // ("at Card (url-or-path:line:col)", or "at url-or-path:line:col" for an anonymous function)
  const frames = stack?.split("\n").filter((l) => /^\s*at /.test(l)) ?? [];
  const m = frames.length > 1 ? /^\s*at (?:.*? \()?(.+?):(\d+):(\d+)\)?\s*$/.exec(frames[1]) : null;
  if (m) { source.File = m[1]; source.Line = Number(m[2]); source.Column = Number(m[3]); }
  return source;
}

let currentUpdatePriority: number = DefaultEventPriority;
const noop = () => {};

/** React requires a non-null host context object. */
type HostContext = Record<string, never>;
const hostContext: HostContext = {};

function appendChild(parent: SkiaControl, child: SkiaControl): void {
  if (parent instanceof SkiaLayout) return parent.InsertChild(child);
  child.IsChildrenItem = true;
  parent.AddSubView(child);
}

/**
 * A portal target other than the canvas: JSX rendered into a place an engine control made for it (the shell's pages,
 * popups, modals). Its top-level controls are handed to it in order.
 */
export interface DrawnContainer {
  appendChild(child: SkiaControl): void;
  insertBefore(child: SkiaControl, before: SkiaControl): void;
  removeChild(child: SkiaControl): void;
  clear(): void;
}
type Container = Canvas | DrawnContainer;
const IsDrawnContainer = (c: Container): c is DrawnContainer => typeof (c as DrawnContainer).appendChild === "function";

type Cfg = Reconciler.HostConfig<string, Props, Container, SkiaControl, never, never, never, never, SkiaControl, HostContext, null, number, -1, null>;

// Record<string, unknown> absorbs members that react-reconciler 0.33 reads but @types 0.32 does not declare yet.
const hostConfig: Cfg & Record<string, unknown> = {
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  isPrimaryRenderer: false,
  warnsIfNotActing: false,
  noTimeout: -1 as const,
  scheduleTimeout: setTimeout,
  cancelTimeout: clearTimeout,
  supportsMicrotasks: true,
  scheduleMicrotask: queueMicrotask,

  createInstance(type: string, props: Props, _root: unknown, _host: unknown, fiber: DesignerFiber) {
    const ctor = Registry[type];
    if (!ctor) throw new Error(`DrawnUi: unknown control <${type}>`);
    const inst = new ctor();
    // ConfigureStyles defaults first, the JSX props below override them (a TextSpan is not a control, it has none)
    (inst as Partial<SkiaControl>).ApplyInitialStyles?.(true);
    applyProps(inst, null, props);
    if (import.meta.env?.DEV) designerSources!.set(inst, fiber);
    return inst as SkiaControl;
  },
  createTextInstance(text: string): never {
    throw new Error(`DrawnUi: raw text "${text}" is not allowed, use <SkiaLabel Text="..." />`);
  },
  // JSX children are the app's children (C# IsChildrenItem): a layout keeps them in JSX order inside the slots they
  // occupy, so its own parts keep their place; an existing child passed again is a move
  appendInitialChild: (parent: SkiaControl, child: SkiaControl) => appendChild(parent, child),
  appendChild: (parent: SkiaControl, child: SkiaControl) => appendChild(parent, child),
  insertBefore: (parent: SkiaControl, child: SkiaControl, before: SkiaControl) => {
    if (parent instanceof SkiaLayout) return parent.InsertChild(child, before);
    child.IsChildrenItem = true;
    parent.InsertSubView(parent instanceof SkiaLabel ? parent.Spans.indexOf(before as unknown as TextSpan) : 0, child);
  },
  removeChild: (parent: SkiaControl, child: SkiaControl) => parent.RemoveSubView(child),
  appendChildToContainer: (c: Container, child: SkiaControl) => { if (IsDrawnContainer(c)) c.appendChild(child); else c.Content = child; },
  insertInContainerBefore: (c: Container, child: SkiaControl, before: SkiaControl) => { if (IsDrawnContainer(c)) c.insertBefore(child, before); else c.Content = child; },
  removeChildFromContainer: (c: Container, child: SkiaControl) => { if (IsDrawnContainer(c)) c.removeChild(child); else if (c.Content === child) c.Content = undefined; },
  clearContainer: (c: Container) => { if (IsDrawnContainer(c)) c.clear(); else c.Content = undefined; },

  commitUpdate: (inst: SkiaControl, _type: string, prev: Props, next: Props) => applyProps(inst, prev, next),
  commitTextUpdate: noop,
  commitMount: noop,
  finalizeInitialChildren: () => false,
  shouldSetTextContent: () => false,
  resetTextContent: noop,
  hideInstance: (inst: SkiaControl) => { inst.IsVisible = false; inst.Update(); },
  unhideInstance: (inst: SkiaControl) => { inst.IsVisible = true; inst.Update(); },
  hideTextInstance: noop,
  unhideTextInstance: noop,

  getRootHostContext: () => hostContext,
  getChildHostContext: (ctx: HostContext) => ctx,
  getPublicInstance: (inst: SkiaControl) => inst,
  prepareForCommit: () => null,
  resetAfterCommit: noop,
  preparePortalMount: noop,
  getInstanceFromNode: () => null,
  beforeActiveInstanceBlur: noop,
  afterActiveInstanceBlur: noop,
  prepareScopeUpdate: noop,
  getInstanceFromScope: () => null,
  // React deleted the element: free the engine resources (C# Dispose); children are disposed by their parent first
  detachDeletedInstance: (inst: HostInstance) => { (inst as SkiaControl).Dispose?.(); },

  setCurrentUpdatePriority: (p: number) => { currentUpdatePriority = p; },
  getCurrentUpdatePriority: () => currentUpdatePriority,
  resolveUpdatePriority: () => currentUpdatePriority || DefaultEventPriority,
  shouldAttemptEagerTransition: () => false,
  trackSchedulerEvent: noop,
  resolveEventType: () => null,
  resolveEventTimeStamp: () => -1.1,
  requestPostPaintCallback: noop,
  maySuspendCommit: () => false,
  maySuspendCommitOnUpdate: () => false,
  maySuspendCommitInSyncRender: () => false,
  preloadInstance: () => true,
  startSuspendingCommit: noop,
  suspendInstance: noop,
  suspendOnActiveViewTransition: noop,
  waitForCommitToBeReady: () => null,
  getSuspendedCommitReason: () => null,
  resetFormInstance: noop,
  NotPendingTransition: null,
  HostTransitionContext: createContext(null) as unknown as Cfg["HostTransitionContext"],
};

const reconciler = Reconciler(hostConfig);

const onError = (e: unknown) => console.error("DrawnUi.React:", e);

/** Renders `children` into `container` from inside another React tree (contexts reach it), as react-dom createPortal. */
export function createDrawnPortal(children: ReactNode, container: DrawnContainer, key?: string): ReactNode {
  return reconciler.createPortal(children, container, null, key) as unknown as ReactNode;
}

/** Creates a React root whose container is an engine Canvas. */
/** `errors`: where render errors go (default: the console). */
export function createDrawnRoot(canvas: Canvas, errors: (e: unknown) => void = onError) {
  const container = reconciler.createContainer(canvas, ConcurrentRoot, null, false, null, "", errors, errors, errors, noop, null);
  return {
    render(children: ReactNode) { reconciler.updateContainer(children, container, null, null); },
    /** Renders and commits now: the container holds the drawn controls when it returns. */
    renderSync(children: ReactNode) {
      const r = reconciler as unknown as { flushSyncFromReconciler<T>(fn: () => T): T };
      r.flushSyncFromReconciler(() => reconciler.updateContainer(children, container, null, null));
    },
    unmount() { reconciler.updateContainer(null, container, null, null); },
  };
}
