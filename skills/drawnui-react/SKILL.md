---
name: drawnui-react
description: "Build web UIs with DrawnUi.React (npm `drawnui-react`) — the DrawnUi (.NET) drawn-UI engine in TypeScript on CanvasKit (Skia WASM), composed with React through a custom react-reconciler. Use for any app using `drawnui-react` / `drawnui-react/core`, and for porting DrawnUi XAML / C# screens to React. Demo: https://helloreact.drawnui.net, source: https://github.com/DrawnUi/DrawnUi.React"
---

# DrawnUi.React

Works with: DrawnUi.React 1.5.0 (npm `drawnui-react`).

Same API as DrawnUi.Net: same control names, PascalCase property names, same measure / arrange / paint
contract, same defaults. Everything the `drawnui` skill (https://drawnui.net/skills/drawnui/SKILL.md) teaches
about layouts, caching, gestures and cells applies 1:1; this skill covers what React adds. `SKIPPED.md` in the
repo lists what is not ported per control, `dev/PARITY.md` the deliberate divergences. Never invent a new name
when C# has one.

## Install

```
npm i drawnui-react react react-dom
```

- New app: start from the starter template instead of writing the Vite / startup / canvas setup by hand:
  https://github.com/DrawnUi/DrawnUi.Net/tree/main/tpls/React/EmptyCode (copy the folder, `npm install`,
  `npm run dev`). The UI is `src/MainPage.tsx`, startup and fonts are in `src/main.tsx`, assets in `public`.

- `drawnui-react` = React tags + every engine type. `drawnui-react/core` = the engine only (no React), for
  code-behind classes, cells, effects.
- ES modules + `.d.ts`. CanvasKit's `.wasm` is referenced through a `?url` import: use Vite or a bundler that
  understands it. Releases are published with the `latest` dist-tag.
- Fonts are plain files under `public/fonts` (`FontCollection.ContentRoot = "fonts/"`), loaded at startup.

## Startup (same shape as DrawnUi.Net / OpenTK)

```tsx
await Super.UseDrawnUi()
  .ConfigureFonts((fonts) => fonts
    .AddFont("fonts/OpenSans-Regular.ttf", "FontText")
    .AddFont("fonts/OpenSans-Semibold.ttf", "FontText", 600)   // FontAttributes="Bold" / FontWeight={600}
    .AddSymbols()   // FontSymbols / FontSymbols2 (arrows, math) shipped subsets, like DrawnUi.Blazor
    .AddEmojis())   // FontEmoji
  .ConfigureStyles((styles) => styles.AddStyle({   // property defaults per control type, like DrawnUi.Net
    TargetType: SkiaLabel, ApplyToDerivedTypes: true, Setters: { FontFamily: "FontText" },
  }))
  .BuildAsync();    // loads CanvasKit + fonts; render the first <Canvas> after this

SkiaLabel.DefaultAccessibilityRole = Aria.RoleText;      // classes from "drawnui-react/core"
SkiaButton.DefaultAccessibilityRole = Aria.RoleButton;

createRoot(document.getElementById("root")!).render(
  <Canvas BackgroundColor="#212529" RenderingMode="Accelerated" Gestures="Enabled" style={{ height: "100dvh" }}>
    <SkiaShell Routes={ROUTES} Titles={TITLES}><RootPage /></SkiaShell>
  </Canvas>,
);
```

- No glyph = silently dropped, never tofu-substituted: set `FontFamilyFallback="FontSymbols,FontSymbols2,FontEmoji"`
  on labels / editors that show symbols or emoji. No CJK font is shipped; register your own.
- Text that needs shaping is shaped by `SkiaLabel` (no extra setup, no extra wasm): Arabic and Hebrew join and run
  right to left, Indic conjuncts and vowel signs, emoji sequences (skin tones, ZWJ families, flags, keycaps) as one
  glyph when the font has them; other text keeps the fast glyph-by-glyph path. A line with right-to-left text is drawn
  in bidirectional order, the paragraph direction taken from its first strong letter. `HorizontalTextAlignment`
  Start / End follow that direction per paragraph: an Arabic paragraph starts at the right edge with the default Start,
  End puts it at the left; Center is centered; a paragraph without letters is left to right. A `NoWrap` line wider than
  the label starts where its text starts (left edge, right edge for right-to-left) and is cut at its end, whatever the alignment. Register a font for the script as a fallback,
  e.g. `.AddFont("fonts/NotoSansArabic-Subset.ttf", "FontArabic")` + `FontFamilyFallback="FontArabic"`. A joiner, skin
  tone or variation selector keeps the font of the emoji before it. Fonts must come through `ConfigureFonts` (or
  `Super.LoadFace`) to be shaped. `SkiaEditor` edits right-to-left and mixed text like a native field: the caret, taps, Left / Right and the selection
  follow the screen, typing keeps the caret after the new letter; register the script's font in the editor's
  `FontFamilyFallback` too.
- A space keeps the style of the span it is written in: in `"as "` + `" BiG "` both spaces show, the highlight of
  `" BiG "` covers its own two spaces only. Inside one span a run of spaces counts as one; a line never starts with one.
- A control with no `FontFamily` draws in CanvasKit's built-in face, not your font (same as DrawnUi.Net). Register the
  app default with `ConfigureStyles` as above. A `SkiaLabel` style does NOT reach button captions, because `SkiaButton`
  pushes its own (empty) `FontFamily` onto its label — the .NET behaviour too — so add a second style for
  `TargetType: SkiaButton` (or set `FontFamily` per button) when you want your font on captions. `SkiaShell`'s own
  Back / Home chrome are buttons, so the button style covers them as well.
- Styles are defaults: the JSX props of a control always win, and a control built in code-behind keeps whatever your
  code set before its first measure. `BasedOn`, `Triggers` and the per-control `Style` property are not ported.
- Give the page the canvas background (`html, body, #root { background: … }`) so nothing flashes while WASM loads.

## Composition rules (React on top of the `drawnui` skill)

- JSX tags are the engine classes: `<SkiaLabel Text=… />` is `new SkiaLabel()`; every prop is a plain property
  set on the control, C# events map to one callback prop each (`Tapped`, `TextChanged`, `SelectedIndexChanged`,
  `Scrolled`, …). `ref` gives the engine instance: call its methods (`GoNext()`, `ScrollTo(…)`, `IsFocused = true`).
- `Margin` / `Padding` take a `Thickness`, a number (the same on every side: `Padding={12}`) or the C# string
  forms `"12"`, `"12,6"` (horizontal, vertical), `"1,2,3,4"` (left, top, right, bottom). A number or a string is a
  primitive prop, diffed by value, so it needs no hoisting.
- **Stable object props.** `Margin={new Thickness(…)}`, `Padding`, `Shadows={[…]}`, `FillGradient={{…}}`,
  `VisualEffects={[fx]}`, `ItemTemplate={() => …}` created inline are a new object on every render: the control
  remeasures each render, a templated layout rebuilds its cell pool, an `ImageComposite` records fully. Hoist them
  to module constants or `useMemo` / `useCallback`. Primitive props are diffed by value.
- Templated lists: `ItemsSource={array}` + `ItemTemplate={template}`; cells extend `SkiaDynamicDrawnCell`
  (build the visuals in the constructor, override `SetContent(item)`). `RecyclingTemplate`,
  `MeasureItemsStrategy` (`MeasureAll` default / `MeasureFirst` = uniform rows, set it explicitly / `MeasureVisible`), `Split` / `SplitAlign` /
  `DynamicColumns` / `Invert` for Wrap / Row / Grid. The single-column Column is the virtualized list; a templated Row /
  Wrap / Grid / split Column follows `RecyclingTemplate` too: `Enabled` binds pooled views only to the slots on screen
  (every slot when the layout sits under a cached parent), `Disabled` keeps one view per item. Appending to `ItemsSource` keeps measured rows, prepending keeps the visible rows in place, and reordering the same items (drag to reorder) keeps every measured height and the scroll offset; any other change rebuilds.
- Masonry (`<SkiaMasonry>` = `Type="Masonry"`, `Split` 2, horizontal fill): `Split` columns of equal width, every
  item goes to the bottom of the shortest column, so items of different heights leave no gaps (a `SkiaWrap` with
  `Split` makes rows, each as tall as its tallest item). `Spacing` is the gap between columns and between items; the
  first item is top left. `Split={0}` + `MinimumColumnWidth` (points): as many columns as fit the width, counted
  again on every resize, the cells filling their column (0 = one column): a card grid that goes from one column on a
  phone to two or three on a desktop with no resize code. Put the minimum on the masonry, never as the cells'
  `MinimumWidthRequest`: that would force a cell wider than a one-column window. Children or `ItemsSource` + `ItemTemplate` (recycled cells, `LoadMore`, `ScrollToIndex`
  inside a vertical `SkiaScroll`). An appended page measures only the new items, an item that changes size is
  measured alone, then the items are placed again. Every item is laid out, so the first layout and an insert in the
  middle cost time in proportion to the item count. A cell that sets its size from its item marks itself for measure
  (`NeedMeasure = true`, or `Update()` when the size changes later).
- A stack packs its children along its axis: a child's `VerticalOptions="Center"` cannot centre it in a column's
  leftover space (nor `HorizontalOptions` in a row). Use `SkiaLayer` (absolute) when a child has to sit in the
  middle of a bigger box, which is also how a full-height drag handle keeps its icon centred.
- A row aligns its children to the top (`VerticalOptions` Start is the default): a row mixing font sizes, or an
  icon with text, needs `VerticalOptions="Center"` on each child, or the smaller one sits high.
- Code-behind controls: `new MySprite()` then `host.AddSubView(x)` in `useEffect`, and on cleanup
  `host.RemoveSubView(x); x.Dispose()`. JSX children are disposed by the renderer when they unmount.
- Games: subclass `DrawnGame` (engine class, DrawnUi.Gaming API): build sprites in the constructor, `StartLoop()`
  (it waits for attach), override `GameLoop(deltaSeconds)` and `OnKeyDown` / `OnKeyUp` (DOM `event.code` names), move
  cached sprites with `Left` / `Top`. Pause on `document.hidden` and `Resume()` on return, else the first frame back
  carries the whole hidden time as its delta. Reference: the demo's `#/pong` page (`samples/demo/pages/pong`).
  A game that must go on in a hidden tab sets `AllowInBackground = "Loop"`: `GameLoop` keeps being called on a timer of its
  own, with the real time since the previous call as its delta, and nothing is drawn; shown again, one frame draws the
  state it reached. The browser decides how often a hidden page's timer runs: measured in Chrome, 60 calls a second
  while the page plays sound, once a second for a silent page, once a minute after a minute hidden. Write the game step
  for any delta (move by speed x delta, split a long delta into steps).
- A `SkiaScroll` sizes to its content on a side without a request that is not `Fill`, up to the space it is given
  (as DrawnUI for .NET and Rust): give a page or list scroll `HorizontalOptions="Fill" VerticalOptions="Fill"`.
- Taps on rows of a `SkiaScroll` work as phone lists: a press the scroll panned taps no row, and a press on a list still
  flinging stops it and taps nothing. A click or tap whose pointer moves a pixel or two stays a tap: the canvas sends no
  drag until the pointer went `Canvas.FirstPanThresholdPoints` (5) from the press, and none for moves under a pixel or
  with almost no speed (the next drag carries the whole move).
- `SkiaScroll` extras are JSX children with a `Tag`: `Tag="Header"`, `"Footer"`, `"RefreshIndicator"`,
  `"ScrollBar"`, `"ScrollBarHorizontal"`; everything else is the single `Content`. Header modes: in the flow,
  `HeaderSticky`, `HeaderBehind` + `HeaderParallaxRatio`; `ScrollBarsVisibility`, or `<SkiaScrollBar Tag="ScrollBar" IsDraggable />`
  for a desktop bar the user can drag (thumb drag, track press). `AutoHide` is on by default: the bar shows while the
  content scrolls and fades `HideDelaySecs` (1) after it stops, over `HideDurationSecs` (0.25); `AutoHide={false}`
  keeps it always visible. A grab on a hidden `IsDraggable` bar shows it again at once; hovering does not. `RefreshEnabled` +
  `RefreshCommand`, `SnapToChildren`, `TrackIndexPosition` / `CurrentIndex`.
- A Fill child inside a `SkiaRow` auto-sizes (C# rule). Use a `SkiaGrid` with `*` columns, or the stack itself.
- A Column with no width and not Fill (a centered card stack, say) is as wide as its widest child needs, Fill children
  included: wrapping text needs all the room it has, short text only its own width, an empty Fill divider adds nothing;
  the Fill children are then laid out at that width. A Row does the same on its height. Give the stack `Fill` or a
  `WidthRequest` to make it take the whole width.
- `SkiaShell` (JSX `<SkiaShell>` from `drawnui-react`; the same shell as a control, `new SkiaShell()` with controls as pages, from `drawnui-react/core`): `Routes` (page factories receive the navigation arguments), `GoToAsync("detail?id=7")`
  or `GoToAsync("detail", true, { id: 7 })`, `useShell()` inside pages (`GoBackAsync`, `OpenPopupAsync`,
  `PushModalAsync`, `ShowToast`, tabs), `Navigating` (set `e.Cancel`) / `Navigated` / `RouteChanged`, browser
  history + deep links (`UseBrowserHistory`), safe-area `Insets`. `RouteChanged` fires once when the shell starts (a deep link's
  page): a component that mounts later and needs the route reads `useShell().Route` or keeps the last value it got.
  The built-in bar speaks the app's language: `BackText="‹  Retour"` and `HomeText="Accueil"` (screen readers get
  Back without the arrow); `SkiaLabel.CopyButtonText` names the Copy button of a touch selection.
  Lifecycle (1.6.0): pages, popups, modals and toasts get `OnAppearing` / `OnAppeared` / `OnDisappearing` /
  `OnDisappeared` / `OnRemoved` (`IVisibilityAware`, same calls as .NET). JSX content:
  `useShellLifecycle({ OnAppeared, OnDisappeared, OnRemoved })`; an engine control implements the methods. Pause on
  `OnDisappeared`, resume on `OnAppeared`, release what the view holds outside itself (streams, timers,
  subscriptions) in `OnRemoved`: it comes once when the view leaves its stack for good, never for a covered page or a
  tab switch.
  Own bars: `NavBarTemplate={(info) => <MyBar />}` (info: `Route`, `Title`, `CanGoBack`, `IsRoot`) replaces Back /
  title / Home on every pushed page, NavBarHeight tall at the top; its buttons call `useShell().GoBackAsync()` /
  `PopToRootAsync()`. `TabBarTemplate={(info) => <MyTabs />}` (info: `Tabs`, `SelectedTab`, re-rendered on every tab
  change) replaces the tab bar, TabBarHeight tall at the bottom; it calls `SelectTabAsync(i)`. `ShowNavBar={false}`
  starts pages at the top with no bar, `ShowTabBar={false}` lets the tab roots reach the bottom. `TabSelected(index)`
  follows tab changes. The built-in Back, Home and tabs tint under the mouse (`ShellDefaults.NavButtonHoverColor`,
  `TabHoverColor`).
- Fullscreen from the app: `Super.SetFullscreen(on)` from a tap or a key handler (browsers allow it only right after
  user input; a refused request logs a warning), `Super.IsFullscreen` reads the page's state, and
  `Super.OnFullscreenChanged((on) => ...)` (returns the unsubscribe) runs once per change, the browser's Esc included.
- Colors are DrawnUi strings everywhere: `#RGB`, `#ARGB`, `#RRGGBB`, `#AARRGGBB` (alpha FIRST, as in MAUI / C#), or
  `rgb()` / `rgba()`. When app code paints with CanvasKit directly (an offscreen `Surface`, a `Paint`), convert with
  `Super.ParseColor(color)`; never call `CK.parseColorString` (CSS order, reads `#22FFFFFF` as opaque cyan) or build
  `CK.Color(...)` from a DrawnUi string. `#RRGGBBAA` must never surface in app code.
- Shrinking an image with CanvasKit directly (thumbnails, icon export): use Skia's quality levels, not bicubic alone.
  `drawImageRectCubic` never reads mipmaps, so a big reduction (1024 to 72) comes out jagged. Build mipmaps once
  (`img.makeCopyWithDefaultMipmaps()`, then delete the original) and shrink with `drawImageRectOptions(img, src, dst,
  CK.FilterMode.Linear, CK.MipmapMode.Linear, paint)`; keep cubic (`1/3, 1/3` = Mitchell) for enlarging. On an
  image decoded or drawn on the CPU, `MipmapMode.Linear` also makes the mipmaps itself (a 512 px pattern of 2 px lines
  shrunk to 64 px keeps every line, in Node and in WebGL); `MipmapMode.None` and cubic lose such lines.
- Heavy offscreen rendering (thumbnails, icon sets, exports): a Web Worker with its own CanvasKit
  (`CanvasKitInit({ locateFile: () => wasmUrl })`, same `canvaskit-wasm/bin/full` files as the engine, so the browser
  cache serves them) on its own GPU: `ck.MakeWebGLContext(ck.GetWebGLContext(new OffscreenCanvas(1, 1)))`, then
  `ck.MakeRenderTarget(context, w, h)` per image, `readPixels` to send the result back. Measured (CanvasKit 0.42,
  Chrome): 20-40x the CPU raster speed, 9x with readback and transfer for 94 thumbnails; against an 8x supersampled
  reference the GPU is as close or closer than the CPU at every size, much closer for blurred shadows. Keep the CPU
  path (`ck.MakeSurface`) as the fallback: no WebGL in workers, a `webglcontextlost` on the OffscreenCanvas, or an
  error, then redo the job on the CPU. The page's thread stays free (blocked 14-40 ms at most). Set `worker: { format:
  "es" }` in vite.config.
- An app icon or any PNG that must have no alpha channel: copy the pixels into `CK.MakeImage` with
  `alphaType: CK.AlphaType.Opaque` and encode that; the PNG comes out RGB (color type 2).
- Images (`SkiaImageManager`, as DrawnUi.Net): every control on the same source shares one decoded image
  (`ReuseBitmaps`, on; off, each control gets a copy of its own of the one cached copy). Cached images are fetched
  again after `CacheLongevitySecs` (1800). The cache keeps at most `CacheBudgetMb` megabytes of decoded pixels (128,
  0 = no limit; `Instance.CacheMemoryMb` reads it): over it, images no control shows go, the one used longest ago
  first; images on screen never go. `RemoveFromCache(uri)` drops an entry, never an image a control still shows.
  `LoadImageManagedAsync` (queued, cached) and `PreloadImages` warm it; `LoadImageAsync` is a direct load outside the
  cache whose image the caller owns. Failed loads resolve to `undefined` after `EnableHttpRetry` retries.
- A picture that failed loads again by itself: `<SkiaImage RetryLoading={3} />` tries up to 3 more times, 1 s, 4 s,
  then 15 s after each failure (default 1, 0 = never, -1 = until the source changes). Every control showing the same
  source shares one timer and one request; `Error` runs once per failed try, `HasError` tells the state. When the
  browser comes back online, every failed picture loads again, whatever the value.
- Image effects (`SkiaImage` / `SkiaImageTiles`, as DrawnUi.Net): `AddEffect="Recolor"` with `ColorTint` (and
  `Contrast`, 1 = as is) paints the picture's brightness in the tint, stretched around its middle by Contrast: one gray
  picture or texture becomes any color (themes, rooms, teams); a transparent tint = no effect. On `SkiaImageTiles` the
  image effects (`AddEffect`, `Blur`, `PaintColorFilter`, `PaintImageFilter`) apply once to the whole tiled result.
- Caching is the same plan as C#: `UseCache="Image"` on stable subtrees, `"Operations"` for vector content (the
  default on shapes and labels), `"ImageComposite"` for a layer whose children change independently (only the
  dirty children are re-recorded; `LastCompositeRecord` reports what happened), `None` for per-frame painters.
  Inside an ImageComposite a change at any depth (a card in an inner stack of a list) redraws only that card's area
  when it changes only the look: color props (`BackgroundColor`, `TextColor`, any `...Color`, gradients) and
  transforms / Opacity. Any other prop, or an imperative `Update()`, records the whole composite: drive hover and
  selection looks with color props.
  Shader effects need an Image-type cache on their control. That cache is only the shader's INPUT: a
  post-render effect runs on every frame its control is drawn (measured: one shader pass per drag frame on
  a moving sibling). For a static result under something that moves, wrap the control in a parent with
  `UseCache="Image"` — the parent records the shaded output once and blits it; its own `TranslationX` /
  `RepaintComposition()` do not stale that cache (measured: 0 shader passes over a 20-step drag).
- Invalidation vocabulary when writing custom controls: `Update()` = remeasure + redraw; `InvalidateCache()` = own
  content changed; `RepaintComposition()` = my transform / paint changed, ancestor caches go stale; `Repaint()` =
  just ask for a frame. A control that changes its own drawing calls `InvalidateCache(); RepaintComposition();`.
- Most control properties are plain fields: a value set from code (a hover or selection look in `HoverChanged`, a
  ref) shows only after `UpdateDraw()` (a look: color, gradient) or `Update()` (anything that changes size), which is
  what a JSX prop change does for you. `SkiaLabel` text properties invalidate by themselves.
- A control drawn entirely outside the canvas clip (scrolled away, off a page) is skipped with its subtree; its cache
  is still recorded when it is stale. A custom control that paints outside its rect must say how far
  (`ComputeEffectsMargin`), and nothing that has to happen every frame belongs in `Paint`: use an animator.
  Changes under a hidden parent ask for no frame, its animators pause and go on when it shows again.
- Web cache defaults: `SkiaLottie` uses `Operations`, `SkiaGif` no cache (the .NET `ImageDoubleBuffered` needs a
  background thread the browser does not have); set `UseCache` to override.
- `Opacity` below 1 is drawn into the control's own paints where nothing in it can overlap: a label with text alone, a
  shape with a fill alone, any control with `UseCache="Image"` (its cached image is drawn translucent). Those cost no
  offscreen pass. Other translucent controls (with children, a stroke, shadows or effects) draw through an offscreen
  layer, one pass per frame: for translucent rows in a list, put the opacity on the labels or cache the row as `Image`.
- Transforms, 2D and 3D: applied at render around the arranged box, so layout never changes and the control's own
  cache stays valid while it moves or turns. MAUI names: `TranslationX` / `TranslationY` (points), `Rotation`
  (degrees, clockwise), `ScaleX` / `ScaleY` (`-1` mirrors), `SkewX` / `SkewY`, `Opacity`; `AnchorX` / `AnchorY` =
  the pivot as a fraction of the box (0.5, 0.5 = center; it is also the hinge of a 3D turn). Taps land on the drawn
  control, not its layout box, also inside a cached parent that a scroll moved. Animate with `RotateToAsync`,
  `ScaleToAsync`, `TranslateToAsync`, `FadeToAsync`, or any property with
  `AnimateRangeAsync((v) => { card.RotationY = v; }, from, to, ms, easing)`; set a transform from code, outside an
  animation, then call `RepaintComposition()`.
  A new `*ToAsync` of the same kind replaces the running one: awaiting code gets an AbortError, a fire-and-forget call
  stays silent. An animation callback that throws is logged once; the other animations and the frame go on.
- 3D, perspective built in (no shader, no matrix of your own): `RotationY` turns around the vertical axis (a flip; a
  200 x 200 card at 50 draws 131 wide, the left edge nearer: 231 vs 177 tall), `RotationX` around the horizontal one
  (at 40: 155 tall, the bottom edge nearer: 225 vs 180 wide), `RotationZ` around the axis facing you; all combine
  with `Rotation` (RotationX 16, RotationY 20, Rotation -6 = a card lying on a table). Past 90 a control shows its
  content mirrored, as its back: for a real back side show a second face while `cos(RotationX) * cos(RotationY) < 0`
  and mirror it (`ScaleX = -1` for a Y turn, `ScaleY = -1` for an X turn). `TranslationZ` is depth: positive comes
  toward you and draws bigger, negative goes away and draws smaller, turned or flat: scale = 576 / (576 -
  TranslationZ), so -300 = 0.66x, +150 = 1.35x, +300 = 2.09x. Image caches inside a turned or scaled control are
  drawn smooth. A horizontal `SkiaScroll` in a tilted card scrolls by a sideways swipe and a tap picks the item
  under the finger, while an up or down swipe on it still scrolls the page.
- Animators: `Pause()` / `Resume()` (goes on from where it was), `PingPongAnimator`, the MAUI easings (`SinInOut`,
  `BounceIn` / `BounceOut`, `SpringIn` / `SpringOut` overshoot). A held press raises `LongPressing` after
  `TouchEffect.LongPressTimeMsDefault` (750 ms, settable, as AppoMobi; `Canvas.LongPressTimeMs` is the same value); the release after it is no tap.
- Text: `CharacterSpacing` (1 = the font's own; each glyph gets (value - 1) points more), measured, wrapped and cut at
  the width it draws. Chinese and Japanese wrap between characters, never before closing punctuation or small kana
  (`SkiaLabel.CanBreakInsideWord`); Korean and Latin wrap at spaces, a Latin word wider than the line by characters.
- A gradient's `Light` above 1 lightens each color by multiplying its lightness (1.25 = a quarter lighter, hue and
  saturation kept, as in DrawnUI for .NET); below 1 darkens it by multiplying red, green and blue (0.7 = 70 %).
- A label's `FillGradient` colors its text (each line, or the whole block with `GradientByLines={false}`); on a label
  with a `BackgroundColor` it fills that background instead and the text keeps `TextColor`.
- Pictures in fast lists: while a `SkiaScroll` flings, or the wheel spins, faster than `VelocityImageLoaderLock`
  (2500 points per second, 0 = off) no new picture load starts, and a recycled cell given another picture cancels its old
  load, so the pictures where the list stops load first. `SkiaImageManager.IsLoadingLocked` stays the app's own switch.
- Scroll from code frame by frame (an auto-scroll, a ticker, your own animation) with `scroll.ScrollBy(dx, dy)`: it moves
  the content by that many points from where it is, kept inside the content (positive = toward the end), and calls made
  frame after frame count as scrolling (`IsScrolling`, hover waits) until a frame passes without one. Setting
  `ViewportOffsetY` yourself moves it too but leaves the scroll at rest.
- `SkiaScroll.ScrollToIndex(index, animate, "Start" | "Center" | "End")` keeps aiming until the row's place is
  measured (a `MeasureVisible` list estimates rows it has not measured yet), so it lands on the row; a press, the
  wheel or another scroll cancels it, and `LoadMoreCommand` waits until it lands. It reaches any item of a templated
  list, Row, Wrap, Grid, split Column or Masonry that is the scroll's `Content`, shown or not.
- `LoadMoreCommand` fires once per content within `LoadMoreOffset` of the end; a fling counts from where it will stop,
  so the next page starts loading while the list still flies. It also counts the time a page takes to arrive (measured
  from the last page, or `LoadMoreLatencyMs` when you know it), so a slow page is asked for early enough.
- Effects: `VisualEffects={[effect]}` with `SkiaShaderEffect` (`ShaderSource` url or `ShaderCode`, Shadertoy
  uniforms `iResolution` / `iImageResolution` / `iTime` / `iOffset` / `iMouse` + `iImage1`, `SetUniform`,
  `UseBackground` Always / Once / Never), `ShaderDoubleTexturesEffect`, `ShaderTransitionEffect`,
  `AnimatedShaderEffect`; `SkiaShaderCarousel` slides must be `UseCache="Image"`. `SkiaBackdrop` copies what is on screen
  under the area it covers, also inside a scaled, moved or turned parent. A picture-cached parent (`Operations` /
  `OperationsFull`, the default of `SkiaShape`) replays its first copy: set `UseCache="None"` on it when what shows
  through changes after the cache is recorded (animated content behind, moving panel, picture still loading); keep the
  cache over a still, loaded background (no per-frame cost). The library never changes a parent's cache,
  a console warning names the case once. Inside an Image-cached parent it copies that cache's surface: right when what shows
  through the glass is inside that cache, wrong when it should show content outside it. `SetUniform` and animation ticks
  redraw the effect over the parent's cache, which is kept; set `ShouldInvalidateParentCache = true` when the parent's
  content refreshes only through the effect's redraws (a custom paint reading live data without `Update()`), then
  every such change rebuilds the parent's cache. After changing a value only the shader reads, call
  `UpdateUniforms()`; the effect's `Update()` always rebuilds the parent's cache. On a cached control (any cache type)
  the shader replaces the control and `iImage1` is the control's own content, so a transparent result shows what is
  behind it; on an uncached control (`UseCache="None"`) the control paints first and the shader draws over it, reading
  the canvas there (the control and what is behind it: glass, ripples). An effect implementing
  `ProcessGestures` receives the parent's gestures first.
- `<Canvas Gestures>`: `"Enabled"` shares input with the host page like MAUI's `Enabled` inside a native scroll view,
  so a canvas embedded in a longer page never traps page scrolling. Touch: a finger pan along an axis the page can
  scroll scrolls the page (the canvas pointer is cancelled, a `SkiaScroll` settles without flinging), taps and the
  other axis stay on the canvas; a page that cannot scroll (a full-page app) keeps every touch. Inside an iframe the
  embedding page cannot be inspected, so it is assumed to scroll vertically: a framed widget hands vertical pans to it
  (use `"Lock"` for a framed app that needs its own vertical drags). A touch that starts on a control using its Down (a `ConsumeGestures` handler
  that sets `Consumed`, a slider, a carousel) is claimed: the page does not take that drag, so a sideways drag cannot be
  stolen mid-gesture (iOS Safari ignores `touch-action` for off-axis drags). Touches starting elsewhere share the page. Wheel: the page scrolls
  unless a control used it (a `SkiaScroll` that moved, a `ConsumeGestures` handler that set `Consumed`; a
  `BlockGesturesBelow` layer that only blocks does not count). `"Lock"` keeps all input: use it for a widget whose own
  vertical drags (inner list, drawer, drag to reorder) must win inside a scrolling page. A custom control overriding
  `ProcessGestures` to act on a wheel sets `args.Event.Handled = true` so the page does not scroll too.
- Right click / long press / Menu key: `ContextMenu={(sender, e) => { …; return true; }}` on any control (routed like
  a tap: deepest child first, then parents, then `<Canvas ContextMenu>`); `true` suppresses the browser's canvas menu,
  no handler = browser menu as usual. `e.Location` points, `e.Local` pixels in the control, `e.Source`
  mouse / touch / keyboard, `e.Native` the DOM event. Taps (`Tapped`, button presses, toggles) come from a finger, a pen
  and the left mouse button (1.7.2); a right or middle click keeps its `Down` / `Up` (`e.Parameters.Event.Pointer.Button`
  "Right" / "Middle", `DeviceType`, `PressedButtons`), the context menu, Copy and selection, and presses nothing.
  Tap and press ripples (`AnimationTapped`, `SkiaButton`, tappable spans) play for the same pointers;
  `SkiaControl.IsPrimaryPointer(args)` gives custom controls the same test.
  The Menu key / Shift+F10 on the control in keyboard focus open its context menu at its center (`e.Source` "keyboard"),
  from it or the first control above it with `ContextMenu`, then the `Canvas` one.
- `Canvas.IsWindowActive` / `WindowActiveChanged`: the browser window has the keyboard. A focused `SkiaEditor` keeps its
  focus while the window is inactive, its caret hidden and still, and shows it again when the window comes back.
- `Canvas.SystemTheme` ("Light" / "Dark") and `<Canvas SystemThemeChanged={(theme) => ...}>`: the system appearance,
  raised once at creation and once per change (a repeated value is not raised).
- Designer actions (states the DrawnUI Designer can jump the app to): `designerAction("Levels/Level 3", fn)` (returns its
  remover; works outside React), `useDesignerAction(path, fn, deps?)`, `<DesignerAction Name="Dialogs/Options" onRun={fn} />`;
  `DesignerActions.Paths` / `Run(path)` / `Changed` for agents. Nothing runs without a designer attached.
- Focus follows a completed tap: it moves to the control that took the tap when it has `CanBeFocused`, a tap on
  nothing clears it (an editor stops editing), a tap taken by a control that cannot be focused (a Send button) leaves
  it alone, and `LockFocus` on the focused control keeps it. To end editing on a tap on a page's empty space, give the
  page root (and any container that takes taps) `CanBeFocused`, plus `BlockGesturesBelow` when it has no tap handler.
  `canvas.FocusedChild` / `canvas.ReportFocus(control | undefined)`.
- Tooltips: `Tooltip="Saves the file"` on any control; it shows after the mouse rests 600 ms, centered 6 pt above the
  control (below where there is no room), the next one at once; it closes on leave, press, wheel, key, scrolling and
  window blur, never shows on touch, takes no hover and has no accessibility node. `Super.TooltipsFromAccessibility =
  true` makes icon buttons show their `AccessibilityLabel` (or any control its `AccessibilityHint`). Look and timing:
  `Super.TooltipStyle = new TooltipStyle({ BackgroundColor, BorderColor, TextColor, FontSize, MaxWidth, ShowDelayMs,
  AtCursor, OffsetX, OffsetY, CreateTooltip })` (or `canvas.TooltipStyle`), read when the next tooltip is built.
- Popup windows (menus, dropdowns): `OpenPopupWindow(canvas, <SkiaShape …>…</SkiaShape>, anchor, options)` from
  "drawnui-react" (or `canvas.OpenPopupWindow(control, anchor, options)` with a control) returns an id. Anchor: a point
  in canvas points (the context menu's `e.Location`: opens there, flipped left / up at the edges), a rect or a control
  (opens below it, above where there is no room). Drawn over everything and given input first; closes on a press outside
  (that press goes nowhere), Escape, the wheel outside, window blur, `canvas.ClosePopupWindow(id)` /
  `ClosePopupWindows()`; `canvas.PopupWindowClosed.add(id => …)`. Options: `Size`, `CloseOnPointerLeave`, `Passive`
  (shows only). Menus are app content: give items `AccessibilityRole` menuitem and a hover look. A popup with a
  menu, list or radio group in it takes the keyboard on its checked item, else its first one, when it opens (the
  arrows walk its items, also when the role sits on a shape around their column) when it is opened from the keyboard
  (Enter on a focused control, a key handler such as Alt+F); Tab stays inside it while it is open; when it closes
  with the keyboard in it, the keyboard goes back to the control it opened from. A popup opened with the mouse leaves
  the keyboard where it is.
- Desktop menu bar (a row of titles, `Aria.RoleMenuBar`, each opening its menu below it with `OpenPopupWindow(canvas,
  menu, title)`; menus `Aria.RoleMenu`, items `Aria.RoleMenuItem`), the behavior desktop users expect:
  - Mouse: a click opens a menu; while one is open, the mouse over another title opens that one.
  - Alt alone puts the keyboard on the bar (the first title lit, no menu open); Alt with the underlined letter opens
    that menu directly (Alt+F for File).
  - On the bar: Left / Right go round all titles; Down, Enter or Space opens the lit title's menu on its first usable
    item.
  - In a menu: Up / Down / Home / End walk the usable items only (dimmed items and separators skipped) and go round;
    Right opens a submenu or the next menu, Left closes the submenu or opens the previous menu; Enter / Space run the
    item; Escape closes one level (submenu, menu, then the bar); Alt also leaves. Leaving gives the keyboard back to
    where it was.
  - Look: the keyboard's place (a title, the open menu's title, the lit item) shows the menus' selected look in the
    accent color; the hover keeps its lighter look; a resting mouse does not take the highlight back while the keyboard
    drives (count a hover only after a real `pointermove`).
  - Screen readers: `AccessibilityExpanded` on each title (aria-expanded, read as a menu opener), and
    `canvas.SetAccessibilityFocus(control)` on every line or title the keys light, so the reader follows it. When the
    bar lets go with nowhere to give the keyboard back to: `canvas.SetAccessibilityFocus(undefined)` (cancels the
    canvas' return to the closed menu's title) and `canvas.KeyboardFocusNode = undefined` (the keys are the app's).
  - The keys: `KeyboardManager.Subscribe(down, char, up)` (Alt alone = an Alt key up with nothing pressed between),
    `KeyboardManager.IsAltPressed` / `IsControlPressed`; `preventDefault()` on the keys the bar uses. The canvas
    navigation has each key first: skip Enter / Space when `KeyboardManager.IsKeyHandled` (the focused title or line
    was activated already, its `Tapped` did the work), and Escape when it is handled (the canvas closed the open menu:
    one level). Unselect the title on `canvas.PopupWindowClosed`. Shortcuts show at the right of each item and work
    with the menus closed too. Let the menu walk its own items from the keys, so it works the same in a canvas popup and
    in a popup window of its own.
  - Reference: the HelloReact Tooltips & Menus page (`samples/demo/pages/MenusPage.tsx`).
- `KeyboardWrap` on an arrow-key group (`Aria.RoleMenu`, `RoleList`...): the arrows go round, from the last item to
  the first and back; Home / End unchanged. Default false.
- Multi-touch: a `Panning` while two or more fingers are down carries `e.Parameters.Event.Manipulation` (`Scale`: the
  fingers' spread over the previous move minus 1, `Rotation`: degrees turned the short way, `Center` / `PreviousCenter`,
  `ScaleTotal` / `RotationTotal`, `TouchesCount`); pinch to zoom with `zoom *= 1 + Scale`. A press that had a second
  finger down is no tap.
- A control that consumes a gesture keeps it until it stops consuming, so a drag survives the finger leaving the
  control. To drag inside a `SkiaScroll` (the scroll owns vertical pans), take `Down` on a handle with
  `ConsumeGestures`, set `scroll.RespondsToGestures = false` for the drag and restore it on `Up`, and count travel in
  CONTENT space (pointer movement plus what the list scrolled underneath) so edge auto-scroll keeps advancing the row.
  Reordering the array as you go is cheap: the layout applies a permutation in place, see the `#/reorder` demo page.
- Lifted drag (the row floats over the list instead of only swapping places): the ghost cannot live in a recycled
  cell, put it in an `InputTransparent` overlay layer that covers the page, above the scroll that clips the list.
  Size it from the row's `DrawingRect`, move it with `Left` / `Top` in points plus `RepaintComposition()` per frame,
  and read the scale off the overlay, not the ghost: a hidden control is never measured, so its `RenderingScale` is
  still 1. Blank the real row while it is lifted, so the travelling gap shows where the drop lands, and re-read the
  target row's rect on each frame of the drop animation, because the list is still catching up with the last move.
- Keyboard navigation (the DrawnUi.Net contract): Tab / Shift+Tab walk interactive nodes in reading order, Enter /
  Space activate, arrows / Home / End / PageUp / PageDown go to the focused control first (override
  `OnAccessibilityKey(key)` and return true when used; `SkiaSlider` steps), then to its group. Give a list or a row of
  buttons a group role (`Aria.RoleList`, `RoleGrid`, `RoleToolbar`, `RoleRadioGroup`, `RoleTabList`, `RoleMenu`,
  `RoleMenuBar`, `RoleListBox`): it becomes one Tab stop and the arrows walk its items by index, recycled cells
  included (scrolled in, then focused). In a Masonry group the arrows follow the tiles on screen: Up / Down the same
  column, Left / Right the nearest tile of the neighbour column, PageUp / PageDown one viewport along the column.
  Cells need a role and a label (set `AccessibilityLabel` in `SetContent`).
  Only what the pointer can use is reachable: `InputTransparent`, a locking `LockChildrenGestures` above, a control
  switched off with `RespondsToGestures={false}` take a node out. A `SkiaEditor` is a Tab stop; Tab leaves it for the next node.
  When the focused control leaves the screen (its page or popup closed), no control keeps the focus and the keys
  belong to the app again; the next Tab starts from the canvas. `<Canvas ArrowsStartKeyboardNavigation>` (off by
  default, games keep their arrows): with nothing focused, Down / Right go to the first Tab stop, Up / Left to the last.
- Dialogs drawn over the screen: `AccessibilityModal` on the dialog's root (a backdrop still blocks the taps). While it
  shows, screen readers and Tab reach only its controls (and popup windows over it), the one drawn on top wins, it
  reads as a dialog with its `AccessibilityLabel` as name, the keyboard moves into it when it appears with the keyboard
  in use and goes back where it was when it closes. Default off: nothing changes unless an app sets it. `SkiaShell`
  popups and modals are such dialogs while open (a popup's outside tap still closes it, the popup is no Tab stop).
- `AccessibilityLive="polite"` on a status text: its new text reaches screen readers on the next frame. A caption
  beside a control that says the same name (a slider's label) gets `Aria.RolePresentation`, so it is heard once.
- Input off: `RespondsToGestures={false}` is the one switch on `SkiaButton`, switch, checkbox, radio, slider, scroll,
  carousel and drawer (`IsDisabled` on a button is its obsolete opposite). A button, toggle or radio that is off
  ignores taps and presses (no `Tapped` / `Down` / `Up`, no toggle), and a tap on it stops there instead of reaching
  what is under it; moves and the wheel pass on. Every such control is skipped by the keyboard and reported disabled,
  also when the value changes later. A scroll or drawer that is off still lets its content take taps. Code can still
  change any of them.
  A custom control that switches itself off (a `SkiaLayer` subclass used as a button) does what `SkiaButton` does, in
  two places (same contract as DrawnUi.Net): `override AcceptsInput()` returning false (plus `NotifyAccessibility()`
  on change) is for keyboard and screen readers only (aria-disabled, no Tab stop); the pointer dispatch never reads
  it, so its own `Tapped` still fires until `ProcessGestures` starts with
  `if (off) return this.BlockedGestureResult(args);` (no press, no Tapped, nothing under it reacts; moves and the wheel
  go on to a scroll behind it). Undo a press in progress when it turns off.
- 3D raised button with no shader (the add3d gallery's `Button3D`): a `SkiaShape` face (CornerRadius 10, height 40,
  `BevelType="Bevel"` + `SkiaBevel({ Depth: 1.2, LightColor: "#FFFFFF", ShadowColor: "#000000", Opacity: 0.5 })`,
  vertical `FillGradient` lighter 20 % / face / darker 10 % at 0, 0.55, 1) inside a `SkiaLayer` 4 pt taller with
  `UseCache="Image"`; `Shadows`: a hard copy (`Blur 0, Y 4`, face color 45 % darker) = its side, plus a soft one
  (`Blur 8, Y 7, Opacity 0.35`). Pressed: face `TranslationY = 4`, side shadow `Y = 0`; hover: face 14 % lighter;
  caption engraved by two offset copies (-1 dark, +1 light). Register a code-built control as a JSX tag with
  `Registry.Name = Class` + `const Name = "Name" as unknown as FC<DrawnProps<Class>>`; the tag constructs it with no
  arguments, so everything set from JSX goes through setters.
- Keyboard: `KeyboardManager.Subscribe(down, char, up?)` (DOM `event.code` names). `SkiaEditor` focuses on tap; a
  hidden textarea feeds IME / soft keyboard / clipboard into the same editing methods. Subscribers see every key,
  also those typed into a page input or sent to a focused button: before acting on a key or calling preventDefault,
  return when `KeyboardManager.IsOwnedByElement(e)` (or `IsInputMethodKey(e)` for text input), so the focused
  element keeps its keys.
- Key order (same in every DrawnUI engine): the canvas keyboard navigation gets a key first (the focused control's
  Enter / Space activation, group arrows, slider steps, Escape closing a popup window, arrows starting navigation),
  then the KeyDown subscribers run with `KeyboardManager.IsKeyHandled` true when navigation used it; Tab belongs to the
  browser. A handler that would act on the same key (a menu opening on Enter) skips handled keys: one press does one
  thing. `canvas.SetAccessibilityFocus(control)` in that handler wins over the canvas' own focus move of the same
  frame (a group's arrow move, a closed popup giving the keyboard back to its opener); `undefined` cancels a waiting
  move; `canvas.KeyboardFocusNode = undefined` leaves no drawn control focused.
- Accessibility: an invisible DOM overlay mirrors accessible controls over the `aria-hidden` canvas
  (`AccessibilityRole`, `AccessibilityLabel`, `AccessibilityHint`, `AccessibilityIsPressed`, `AccessibilityLive`,
  `Aria.RolePresentation` to hide). `AccessibilityTextSelectable` (opt-in) makes a label's text selectable and
  copyable, drawn by the label as in DrawnUi.Net (mouse drag across labels, double click, touch long press with a drawn
  Copy button, Ctrl+C; `canvas.SelectedText` / `CopyTextSelection()` / `ClearTextSelection()`,
  `SkiaLabel.TextSelectionColor`); the label takes the mouse press, so keep it off inside gesture-driven controls.
  Each name is said once: a text or heading inside a node, repeating that node's label, is read only once (a card
  button keeps its name and the title is left out; a group card loses its name and its heading says it). A control
  role (button, link, checkbox, switch, slider, textbox, tab, option, menu item...) that cannot take input is
  `aria-disabled` and gets no tab stop.
- Hover: `IsHovered` is true on every control under the mouse that takes hover, a card and the button inside it
  alike. Opt-in: `ReceivesHover={true}` or a `HoverChanged={(me, on) => ...}` handler (it turns hover on); buttons,
  sliders, toggles, radio buttons, carousels and drawers hover by default (`ReceivesHover={false}` turns it off). A
  tap handler never makes a control hover. While a scroll, carousel or drawer moves its content nothing changes,
  hover is checked once when it stops; leaving the canvas clears it; touch never hovers. Put the hover look in state
  and pass it as a color prop, so a list in an `ImageComposite` redraws only that card.
- Pointer (hand) cursor over tappable things: a `Tapped` handler alone does NOT show it. The control must also be in
  the accessibility overlay, so give it a role: `AccessibilityRole={Aria.RoleButton}` on a tappable card, row or
  shape, with `AccessibilityRole={Aria.RolePresentation}` on the labels inside so the card stays one target.
  `SkiaButton` has no default role: set `SkiaButton.DefaultAccessibilityRole = Aria.RoleButton` once at startup.
  Switch, checkbox, radio and slider carry their roles already. A control driven only by `ConsumeGestures` (a drag
  grip) has no `Tapped`, so it needs `AccessibilityCanInteract={true}` as well. A `TextSpan` with `Tapped` gets the
  hand over just that span when its label has a role.
- Fresh files after every deploy: `import { drawnUiAssetStamps } from "drawnui-react/vite"`, add `drawnUiAssetStamps()`
  to `plugins`. It hashes every file in the public folder at build time and puts the map into index.html; every
  engine loader (images, sprites, fonts, SVG, GIF, Lottie, shaders) fetches through `Super.ResolveAssetUrl`, which
  adds `?v=<hash>`, so browsers and CDNs can cache those files for long without serving an old copy after a change.
  Bundled files already have hashed names. Replace `Super.ResolveAssetUrl` to map sources yourself (a CDN prefix).
- Embedded widgets (1.6.0), `import { Fiddle } from "drawnui-react"`, same API as DrawnUI Fiddle for .NET and Rust:
  `Fiddle.Query.Int("count", 5)` (URL parameters, case-insensitive; `Text`, `Double`, `Bool`, `Csv`, `List`),
  `Fiddle.Emit("buy", { plan: "premium" })` (to the embedding page as `{ fiddle, app, data }`, JSON up to 4 KB),
  `Fiddle.Open(url)` (the page decides when embedded), `Fiddle.Load(httpsUrl, json => ..., err => ...)` (256 KB),
  `Fiddle.HoldReady()` / `Fiddle.Ready()` (the `ready` message follows the first complete frame), and events from
  the page: `Fiddle.OnMessage((name, data) => ...)` for `iframe.contentWindow.postMessage({ fiddle: name, data }, "*")`,
  no reload. The page listens with `addEventListener("message", e => e.data.fiddle)`.
- SEO Pre-render, a page per screen (1.5.0): `SkiaShell` `PageMeta={{ "": {...}, route: { Address, Title,
  Description, Image, ImageAlt, Export } }}` (all optional; Address default from the nav title, `Export: false` for
  routes that need arguments). Put startup and the content inside `<Canvas>` in a module without DOM code
  (`app.tsx`), then `prerender.tsx`: `await Startup(); await RunPrerenderIfRequested("My app", () => <AppContent />)`
  from `drawnui-react/prerender`, and `drawnUiPrerender("prerender.tsx")` from `drawnui-react/vite` in `plugins`.
  `DRAWNUI_PRERENDER=dist DRAWNUI_SITE_URL=https://example.com/ npx vite build` draws every exported route headless in
  Node and writes `<address>/index.html` (title, description, canonical, link previews, links), sitemap and robots;
  same pages as DrawnUI for .NET and Rust. Problems stop it before writing (exit 1, route + fix named). The browser
  shows pre-rendered screens at their clean address (`/pong-game/`), old `#/route` links open. Guard `document` /
  `window` in components it draws (`typeof document !== "undefined"`). Link preview pictures: JPG, 1200x630.
  Tab title: `<SkiaShell AppTitle="My app">` (the same title the pre-render gets) sets `document.title` on every route
  change to that route's page title (`SkiaShell.PageTitle(route, appTitle)`); without `AppTitle` the tab title is left
  alone. A site in a folder: Vite `base: "/app/"` (trailing slash, same origin as `DRAWNUI_SITE_URL`).
- Crawlers / AI agents: `import { drawnUiStatic } from "drawnui-react/vite"`, `plugins: [react(), drawnUiStatic()]`
  (needs `playwright-core` + a Chrome at build). After `vite build` it boots the built app headlessly, reads the
  accessibility tree of the root page and of each page a root button opens, and writes visible semantic HTML
  (heading → heading, button → link, label → paragraph) after `#root` in `dist/index.html`, or at
  `<!-- drawnui-static -->`. Below the fold when the mount element fills the viewport; the first `<Canvas>` removes
  it after frame 1, so people never see it next to the canvas; check it with `curl`, not DevTools. Non-rendering
  bots read it, Googlebot (renders JS) sees the a11y overlay instead — a control without `AccessibilityRole` is in
  neither. Style via `.drawnui-static` or `render: { style: false }`.

## 3D add-on (`drawnui-react-add3d`)

`npm i drawnui-react-add3d` (peer: `drawnui-react`). Importing it registers two JSX tags; the engine classes are in
`drawnui-react-add3d/core`. Live demo: https://add3dreact.drawnui.net. Draw with `RenderingMode="Accelerated"`: 3D
renders through the canvas's WebGL 2 context.

- `<SkiaModel3D>`: one glTF scene framed by its own camera. Props: `Glb` (bytes), `Source` (an address or app file,
  loads async; `LoadState`, `LoadStateChanged`), `Model` (a `Model3D` made in code), `Animation`, `Yaw`, `Pitch`,
  `Zoom`, `PinchZoom`, `ResetOnDoubleTap`, `LockPitch`, `AutoRotate`, `TiltToPointer`, `Orbit`, `Look`
  (`Look.Lit` / `Toon` / `Flat`), `OutlineWidth`, `OutlineColor`, `Antialias`, `Tapped3D={(me, hit) => …}`
  (`hit.Node`, `hit.Material`, `hit.Point`), `AnimationEnded`, `ViewChanged`.
- Through the ref: `Play`, `PlayOnce`, `Hold`, `PlayLayer`, `StopLayer`, `SetNodeVisible / Translation / Rotation /
  Scale`, `ResetNode`, `SetMaterialColor`, `SetMaterialImage(name, Texture3D.Decode(bytes))`, `SetMaterialRoughness`,
  `SetMaterialVisible`, `ScreenPosition(point)` (where a 3D point is on screen and whether the model hides it),
  `ResetView()`. Names come from the file: `Animations`, `NodeNames`, `MaterialNames`; never guess them.
- Keep `Glb` and `Model` values stable between renders (`useMemo`, a module constant): a new value rebuilds the scene
  and drops material overrides. Set images and colors from a ref callback or `useEffect`.
- `<SkiaScene3D ref={field} Tilt={30}>`: many objects on a 2D field, one pass, each model loaded once. In
  `useEffect`: `field.current.Model("slime", glb)`, `Add("mob7", "slime", x, y, height)`, then `SetPosition`,
  `SetFacing`, `Play(name, animation)`, `PlayOnce`, `Remove` from game code (no re-render). `Tapped3D` gives
  `hit.Object`.
- Shapes in code: `new Model3D().Part("earth", Mesh3D.Sphere(1), "#FFFFFF").At(x, y, z).Turned(x, y, z)`, meshes
  `Sphere`, `Cylinder`, `Torus`, `Cuboid`, `RoundedCuboid`, `Lathe`, `Extrude(path, depth)`.
- Inside a `SkiaScroll` a drag picks its direction: vertical scrolls the page, sideways turns the model; a plain wheel
  scrolls, Ctrl / Cmd + wheel or a touchpad pinch zooms. A still model asks for no frames; never cache an animated
  model.

## Debugging in the browser

- Tools (DrawnUI Designer and the like): `canvas.PopupWindowRoots` (the open popup windows' roots),
  `canvas.WasDrawnListeners` (a Set of handlers run after every drawn frame, next to the `WasDrawn` prop), and in dev
  builds `DesignerSourceOf(control)` from "drawnui-react" (the React element that created it: owner component, source
  position). Production builds keep nothing for it.
- The `Canvas` ref exposes the engine view: `FPS`, `FrameTime`, `RenderingScale`, `AccessibilityManager.Snapshot`.
  Draw events as props (DrawnView names): `WillFirstTimeDraw={(canvas, ctx) => …}` runs once right before the first frame, `WasDrawn={(canvas) => …}` after every frame (keep it cheap, it runs at frame rate); `canvas.WasRendered` becomes true after the first frame. The first frame is drawn before your JSX content mounts, so it shows only the background.
- On-screen FPS: `<SkiaLabelFps />` (C# SkiaLabelFps) as a sibling on top of your content, e.g. `{import.meta.env.DEV && <SkiaLabelFps VerticalOptions="End" HorizontalOptions="End" />}` inside a `<SkiaLayer>`. It shows the frames the canvas draws (measured over 0.5 s, 0 on a still screen) and asks for no frames itself; `ForceRefresh={true}` keeps the canvas drawing every frame, so it reads the rate the canvas reaches.
- The accessibility overlay is the easiest automation hook: every accessible control is a DOM node with
  `role` / `aria-label` positioned over its drawn rect (labels expose their text). Drive UI tests through it.
- Nothing repaints while idle: an animation or a scroll must request frames (`Repaint()`, animators). If something
  moves in the overlay but not on screen, a cached parent was not staled (`RepaintComposition`).
