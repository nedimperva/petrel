import { render } from "solid-js/web";
import "@fontsource-variable/inter";
import "@fontsource-variable/literata";
import "@fontsource-variable/literata/wght-italic.css";
import "@fontsource/jetbrains-mono/400.css";
// iA Writer Quattro, one of the writing fonts in Settings (SIL Open Font License).
import "@fontsource/ia-writer-quattro/400.css";
import "@fontsource/ia-writer-quattro/400-italic.css";
import "@fontsource/ia-writer-quattro/700.css";
// Every window's styles; the main window's own come with App.tsx, so the Quick Bar and trigger popup load less.
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/page.css";
import "./styles/overlays.css";
import "./styles/windows.css";
import "./styles/looks.css";

const search = new URLSearchParams(location.search);
const trigger = "__PETREL_TRIGGER__" in window || search.has("trigger");
// The unified Quick Bar serves both Capture and Copy (`petrel --capture`, `petrel --picker`, or `?capture` / `?picker` in dev).
const quickbar =
  !trigger &&
  ("__PETREL_QUICKBAR__" in window ||
    "__PETREL_CAPTURE__" in window ||
    "__PETREL_PICKER__" in window ||
    search.has("quickbar") ||
    search.has("capture") ||
    search.has("picker"));
document.documentElement.dataset.window = trigger ? "trigger" : quickbar ? "quickbar" : "main";
// The window title is what Hyprland matches floating windows by (src-tauri/src/hypr.rs).
document.title = trigger ? "Petrel trigger" : quickbar ? "Petrel quick bar" : "Petrel";

const root = trigger ? import("./TriggerPopup") : quickbar ? import("./QuickBar") : import("./App");
void root.then(({ default: Screen }) => render(() => <Screen />, document.getElementById("root")!));
