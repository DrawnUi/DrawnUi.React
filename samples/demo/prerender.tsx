// SEO Pre-render of the Hello app (drawnui-react/prerender): run by the drawnUiPrerender plugin after the build when
// DRAWNUI_PRERENDER names the built folder; writes a page per screen, the sitemap and robots.txt there.
import { RunPrerenderIfRequested } from "drawnui-react/prerender";
import { APP_TITLE, AppContent, Startup } from "./app";

await Startup();
await RunPrerenderIfRequested(APP_TITLE, () => <AppContent view={null} />);
