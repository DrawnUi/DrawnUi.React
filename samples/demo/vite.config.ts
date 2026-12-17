import { defineSample } from "../vite.shared";
import { drawnUiPrerender } from "../../src/vite"; // consumers: import { drawnUiPrerender } from "drawnui-react/vite"

const config = defineSample(import.meta.url);
// SEO Pre-render: with DRAWNUI_PRERENDER=<built folder> the build also writes a page per screen (prerender.tsx)
config.plugins!.push(drawnUiPrerender("prerender.tsx"));
export default config;
