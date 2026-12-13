// skills/drawnui-react is a copy of skills/drawnui-react in the DrawnUi/DrawnUi.Skills hub, the one place the public
// DrawnUI skills are edited (DRAWNUI_SKILLS_REPO, default ../DrawnUi.Skills). This runs the hub's sync: it checks
// every skill for internal markers and writes the hub's skills into their copies, this one included.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const hub = resolve(process.env.DRAWNUI_SKILLS_REPO ?? "../DrawnUi.Skills");
const script = join(hub, "dev", "sync-skills.mjs");
if (!existsSync(script)) throw new Error(`skills hub not found: ${hub} (set DRAWNUI_SKILLS_REPO)`);
execFileSync(process.execPath, [script, "--write"], { stdio: "inherit" });
