import type { PillNavMetaKey } from "./PillNavHoverCard";

/**
 * On a settings route the pill's gear splits into these groups: the one holding the
 * open page expands into its pages, the rest stay folded. Order follows upstream's
 * `settingsNavGroups`; titles, icons and colours come from `PILL_NAV_META`.
 */
export const PILL_SETTINGS_GROUPS = [
  {
    key: "settings:general",
    paths: [
      "/settings/general",
      "/settings/appearance",
      "/settings/chat",
      "/settings/diffs",
      "/settings/keybindings",
      "/settings/voice",
      "/settings/snap-shot",
    ],
  },
  {
    key: "settings:agents",
    paths: [
      "/settings/providers",
      "/settings/threads",
      "/settings/browser",
      "/settings/devices",
      "/settings/scheduled-tasks",
    ],
  },
  {
    key: "settings:code",
    paths: ["/settings/projects", "/settings/source-control", "/settings/worktrees"],
  },
  {
    key: "settings:connections",
    paths: ["/settings/connections", "/settings/access", "/settings/secrets"],
  },
  {
    key: "settings:more",
    paths: [
      "/settings/maintenance",
      "/settings/diagnostics",
      "/settings/labs",
      "/usage",
      "/settings/archived",
      "/settings/about",
    ],
  },
] as const satisfies ReadonlyArray<{
  key: PillNavMetaKey;
  paths: ReadonlyArray<PillNavMetaKey>;
}>;

export function isPillSettingsPath(pathname: string): boolean {
  return pathname.startsWith("/settings") || pathname === "/usage";
}

/** The group a settings route belongs to; pages without an entry (licenses) fold into More. */
export function pillSettingsGroupKey(pathname: string): PillNavMetaKey | null {
  if (!isPillSettingsPath(pathname)) return null;
  const group = PILL_SETTINGS_GROUPS.find((candidate) =>
    candidate.paths.some((path) => pathname === path || pathname.startsWith(`${path}/`)),
  );
  return group?.key ?? "settings:more";
}
