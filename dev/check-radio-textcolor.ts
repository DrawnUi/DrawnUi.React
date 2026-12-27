// SkiaRadioButton TextColor (`node dev/check.mjs dev/check-radio-textcolor.ts`, Node + CanvasKit): the caption is black
// by default in every look, takes TextColor set before it is shown, changed while it is shown, and keeps it when the
// look changes.
import { Super, SKRect, SkiaLayer, SkiaRadioButton } from "../src/index.ts";

declare const CanvasKitInit: (o: { locateFile: () => string }) => Promise<any>;
const ROOT = process.cwd();
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const W = 240, H = 40;

(async () => {
  const CK = await CanvasKitInit({ locateFile: () => `${ROOT}/node_modules/canvaskit-wasm/bin/full/canvaskit.wasm` });
  (Super as any).CK = CK;
  const frame = (root: SkiaLayer) => {
    const surface = CK.MakeSurface(W, H);
    root.Measure(W, H, 1); root.Arrange(new SKRect(0, 0, W, H), W, H, 1);
    root.Render({ Context: { Canvas: surface.getCanvas(), Surface: surface }, Destination: new SKRect(0, 0, W, H), Scale: 1 });
    surface.delete();
  };
  for (const look of ["Unset", "Windows", "Cupertino", "Material", "Material3"] as const) {
    const root = new SkiaLayer();
    const plain = new SkiaRadioButton("Plain"); plain.ControlStyle = look;
    const early = new SkiaRadioButton("Early"); early.ControlStyle = look; early.TextColor = "#FF0000";
    const live = new SkiaRadioButton("Live"); live.ControlStyle = look;
    for (const r of [plain, early, live]) { r.GroupName = `g-${look}`; root.AddSubView(r); }
    frame(root);
    check(`${look}: default caption is black`, plain.ViewText.TextColor === "#000000", String(plain.ViewText.TextColor));
    check(`${look}: TextColor set before it is shown`, early.ViewText.TextColor === "#FF0000", String(early.ViewText.TextColor));
    live.TextColor = "#00AA00"; frame(root);
    check(`${look}: TextColor changed while shown`, live.ViewText.TextColor === "#00AA00", String(live.ViewText.TextColor));
    live.ControlStyle = look === "Material" ? "Windows" : "Material"; frame(root);
    check(`${look}: TextColor kept after the look changes`, live.ViewText.TextColor === "#00AA00", String(live.ViewText.TextColor));
  }
  console.log(failures ? `FAIL ${failures}` : "OK");
  process.exit(failures ? 1 : 0);
})();
