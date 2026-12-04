// Match the sidebar gap during a drag, before pointer-up commits its visibility.
export const COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS =
  "[[data-sidebar-state=collapsed]:not([data-sidebar-drag-state=expanded])_&]:pl-[var(--workspace-titlebar-content-left)] [[data-sidebar-drag-state=collapsed]_&]:pl-[var(--workspace-titlebar-content-left)] max-md:[[data-sidebar-state=expanded]_&]:pl-[var(--workspace-titlebar-content-left)] [[data-sidebar-drag-state]_&]:transition-none!";

/**
 * For surfaces that never mount a sidebar (settings, usage). The collapsed
 * variant above keys off a `data-sidebar-state` ancestor, so on those routes it
 * never matches and the header slides under the native window controls.
 */
export const SIDEBARLESS_TITLEBAR_INSET_CLASS = "pl-[var(--workspace-titlebar-content-left)]";
