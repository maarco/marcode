// @effect-diagnostics nodeBuiltinImport:off - reads index.css, which ?raw returns empty under test.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import chatViewSource from "./components/ChatView.tsx?raw";
import panelLayoutControlsSource from "./components/chat/PanelLayoutControls.tsx?raw";
import rightPanelTabsSource from "./components/RightPanelTabs.tsx?raw";
import settingsRouteSource from "./routes/_chat.settings.tsx?raw";
import sidebarChromeSource from "./components/sidebar/SidebarChrome.tsx?raw";
import { PILL_NAV_META } from "./components/PillNavHoverCard";
import { PILL_SETTINGS_GROUPS, pillSettingsGroupKey } from "./components/pillNavSettingsGroups";
import { settingsNavGroups } from "./components/settings/settingsSearch";

const indexCss = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "index.css"), "utf8");

/**
 * Marcode's floating pill nav replaces upstream's thread details card and the
 * settings sidebar. A sync merges those back without a conflict, so each removal
 * is pinned here.
 */
describe("Marcode shell", () => {
  it("does not mount the thread details card or its toggle", () => {
    expect(chatViewSource).not.toContain("<ThreadDetailsPanel");
    expect(chatViewSource).not.toContain("ThreadPanelHeaderControl");
    expect(chatViewSource).toContain("showThreadPanelControl={false}");
    expect(chatViewSource).toContain('"threadPanel.toggle": () => false');
  });

  it("keeps back and forward clear of the macOS traffic lights", () => {
    expect(sidebarChromeSource).toMatch(
      /md:ml-\[calc\(var\(--workspace-controls-left\)[^"]*\][^"]*"\s*data-marcode-history-nav/,
    );
  });

  it("does not render the settings sidebar", () => {
    expect(settingsRouteSource).not.toContain("<SettingsSidebarNav");
  });

  it("drops the right panel tabs and titlebar controls below the top-docked pill", () => {
    expect(rightPanelTabsSource).toContain("data-right-panel-tabbar");
    expect(panelLayoutControlsSource).toContain("data-workspace-titlebar-controls");
    expect(indexCss).toContain('html[data-floating-pill-nav-top="true"] [data-right-panel-tabbar]');
    expect(indexCss).toContain(
      "[data-workspace-titlebar-controls]:not([data-marcode-workspace-header] *)",
    );
  });

  it("clears the pill outside the settings modal, not inside it", () => {
    expect(indexCss).toContain(":has(> [data-app-modal])");
  });
});

describe("pill settings groups", () => {
  const pillPaths: ReadonlySet<string> = new Set(
    PILL_SETTINGS_GROUPS.flatMap((group) => group.paths),
  );

  it("lists every settings page upstream's sidebar lists", () => {
    const upstreamPaths = settingsNavGroups(true).flatMap((group) => group.paths);
    expect(upstreamPaths.filter((path) => !pillPaths.has(path))).toEqual([]);
  });

  it("gives every group and page a hover card", () => {
    for (const group of PILL_SETTINGS_GROUPS) {
      expect(PILL_NAV_META[group.key].title).toBeTruthy();
      for (const path of group.paths) expect(PILL_NAV_META[path].title).toBeTruthy();
    }
  });

  it("expands the group that holds the open page", () => {
    expect(pillSettingsGroupKey("/settings/appearance")).toBe("settings:general");
    expect(pillSettingsGroupKey("/settings/browser")).toBe("settings:agents");
    expect(pillSettingsGroupKey("/settings/worktrees")).toBe("settings:code");
    expect(pillSettingsGroupKey("/settings/access")).toBe("settings:connections");
    expect(pillSettingsGroupKey("/settings/open-source-licenses")).toBe("settings:more");
    expect(pillSettingsGroupKey("/usage")).toBe("settings:more");
    expect(pillSettingsGroupKey("/pull-requests")).toBeNull();
  });
});
