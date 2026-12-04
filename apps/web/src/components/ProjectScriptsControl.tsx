import {
  type ProjectScript,
  type ProjectScriptIcon,
  type ResolvedKeybindingsConfig,
  type T3ProjectFileScript,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { ChevronDownIcon, DownloadIcon, PlusIcon, SettingsIcon } from "lucide-react";
import {
  AddFilled,
  Box1Filled,
  ClipboardTickFilled,
  MicroscopeFilled,
  PlayFilled,
  ScanFilled,
  Setting3Filled,
} from "@aliimam/icons";
import { useGT } from "gt-react";
import React, {
  type FormEvent,
  forwardRef,
  type KeyboardEvent,
  useCallback,
  useImperativeHandle,
  useMemo,
  useState,
} from "react";

import {
  keybindingValueForCommand,
  decodeProjectScriptKeybindingRule,
} from "~/lib/projectScriptKeybindings";
import { keybindingFromKeyboardEvent } from "~/components/settings/KeybindingsSettings.logic";
import {
  commandForProjectScript,
  nextProjectScriptId,
  primaryProjectScript,
} from "~/projectScripts";
import { shortcutLabelForCommand } from "~/keybindings";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { PillTooltip, pillIconButtonClass } from "./FloatingPillNav";
import { PillNavHoverCard } from "./PillNavHoverCard";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Group, GroupSeparator } from "./ui/group";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "./ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";
import { Switch } from "./ui/switch";
import { Textarea } from "./ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { stackedThreadToast, toastManager } from "./ui/toast";
import type { UnifiedWorkspaceMutationResult } from "~/unifiedWorkspace/types";

const SCRIPT_ICONS: Array<{ id: ProjectScriptIcon; label: string }> = [
  { id: "play", label: "Play" },
  { id: "test", label: "Test" },
  { id: "lint", label: "Lint" },
  { id: "configure", label: "Configure" },
  { id: "build", label: "Build" },
  { id: "debug", label: "Debug" },
];

// These render inside the floating pill, so they follow its icon language:
// @aliimam filled glyphs at 16px. The pack has no filled bug/flask/hammer, so
// the closest filled equivalent stands in for each concept.
function ScriptIcon({
  icon,
  className = "size-4",
}: {
  icon: ProjectScriptIcon;
  className?: string;
}) {
  if (icon === "test") return <MicroscopeFilled className={className} />;
  if (icon === "lint") return <ClipboardTickFilled className={className} />;
  if (icon === "configure") return <Setting3Filled className={className} />;
  if (icon === "build") return <Box1Filled className={className} />;
  if (icon === "debug") return <ScanFilled className={className} />;
  return <PlayFilled className={className} />;
}

export interface NewProjectScriptInput {
  name: string;
  command: string;
  icon: ProjectScriptIcon;
  runOnWorktreeCreate: boolean;
  /**
   * Upstream added a synchronous setup mode: a `runOnWorktreeCreate` action the
   * worktree waits for. Marcode's editor does not expose the toggle yet, so a new
   * action keeps the asynchronous default.
   */
  waitForSetup: boolean;
  /** Run when the thread settles (upstream); the editor keeps an edited script's value. */
  runOnSettle: boolean;
  stopOnSettle?: boolean;
  keybinding: string | null;
  /** Optional URL to open in the in-app preview when this script runs. */
  previewUrl: string | null;
  /** When true, automatically open the preview panel pointed at `previewUrl`. */
  autoOpenPreview: boolean;
}

export type ProjectScriptActionResult = AtomCommandResult<void, unknown>;

const NO_FILE_SCRIPTS: ReadonlyArray<T3ProjectFileScript> = [];

interface ProjectScriptsControlProps {
  presentation?: "toolbar" | "menu";
  onRequestMenuClose?: () => void;
  scripts: ReadonlyArray<ProjectScript>;
  /** Scripts declared in the project's checked-in t3.json, offered for import. */
  fileScripts?: ReadonlyArray<T3ProjectFileScript>;
  keybindings: ResolvedKeybindingsConfig;
  preferredScriptId?: string | null;
  onRunScript: (script: ProjectScript) => void;
  onAddScript: (input: NewProjectScriptInput) => Promise<ProjectScriptActionResult>;
  onUpdateScript: (
    scriptId: string,
    input: NewProjectScriptInput,
    retryingCreation?: boolean,
  ) => Promise<ProjectScriptActionResult>;
  onDeleteScript: (scriptId: string) => Promise<ProjectScriptActionResult>;
  /** render one direct button per script (right-click edits) instead of split button + menu */
  flat?: boolean;
  /**
   * Unified workspace sidebar placement (spec §9 "Add command"). When set, a
   * newly-created (not edited) script is placed under `parentId` immediately
   * after `onAddScript` succeeds. On placement failure the script is left at
   * the project root (the default for an unplaced command) and the failure
   * is reported — the script itself is never deleted.
   */
  placement?: { parentId: string | null } | null;
  onPlaceScript?: (input: {
    scriptId: string;
    parentId: string | null;
  }) => Promise<UnifiedWorkspaceMutationResult>;
}

/**
 * Imperative escape hatch for callers that need to open the add-script
 * dialog without a visible trigger of their own — e.g. the unified workspace
 * sidebar's "Add command" menu item (spec §9), which mounts this control
 * headless purely to reuse its editor/placement plumbing. `dialogOpen` is
 * otherwise fully self-contained local state; this doesn't add a controlled
 * mode, it just exposes the one action a caller can't reach from outside.
 */
export interface ProjectScriptsControlHandle {
  openAddDialog: () => void;
}

const ProjectScriptsControl = forwardRef<ProjectScriptsControlHandle, ProjectScriptsControlProps>(
  function ProjectScriptsControl(
    {
      scripts,
      fileScripts = NO_FILE_SCRIPTS,
      keybindings,
      preferredScriptId = null,
      onRunScript,
      onAddScript,
      onUpdateScript,
      onDeleteScript,
      flat = false,
      placement = null,
      onPlaceScript,
      presentation = "toolbar",
      onRequestMenuClose,
    },
    ref,
  ) {
    const gt = useGT();
    const addScriptFormId = React.useId();
    const [editingScriptId, setEditingScriptId] = useState<string | null>(null);
    const [dialogOpen, setDialogOpen] = useState(false);
    const [name, setName] = useState("");
    const [command, setCommand] = useState("");
    const [icon, setIcon] = useState<ProjectScriptIcon>("play");
    const [iconPickerOpen, setIconPickerOpen] = useState(false);
    const [runOnWorktreeCreate, setRunOnWorktreeCreate] = useState(false);
    const [keybinding, setKeybinding] = useState("");
    const [previewUrl, setPreviewUrl] = useState("");
    const [autoOpenPreview, setAutoOpenPreview] = useState(false);
    const [validationError, setValidationError] = useState<string | null>(null);
    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const editorRequestIdRef = React.useRef(0);

    const primaryScript = useMemo(() => {
      if (preferredScriptId) {
        const preferred = scripts.find((script) => script.id === preferredScriptId);
        if (preferred) return preferred;
      }
      return primaryProjectScript(scripts);
    }, [preferredScriptId, scripts]);
    const importableScripts = useMemo(
      () =>
        fileScripts.filter(
          (fileScript) =>
            !scripts.some(
              (script) =>
                script.command === fileScript.command ||
                script.name.toLowerCase() === fileScript.name.toLowerCase(),
            ),
        ),
      [fileScripts, scripts],
    );
    const isEditing = editingScriptId !== null;
    const dropdownItemClassName =
      "data-highlighted:bg-transparent data-highlighted:text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground data-highlighted:hover:bg-accent data-highlighted:hover:text-accent-foreground data-highlighted:focus-visible:bg-accent data-highlighted:focus-visible:text-accent-foreground";

    const captureKeybinding = (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Tab") return;
      event.preventDefault();
      if (event.key === "Backspace" || event.key === "Delete") {
        setKeybinding("");
        return;
      }
      const next = keybindingFromKeyboardEvent(event, navigator.platform);
      if (!next) return;
      setKeybinding(next);
    };

    const submitAddScript = async (event: FormEvent) => {
      event.preventDefault();
      const trimmedName = name.trim();
      const trimmedCommand = command.trim();
      if (trimmedName.length === 0) {
        setValidationError("Name is required.");
        return;
      }
      if (trimmedCommand.length === 0) {
        setValidationError("Command is required.");
        return;
      }

      setValidationError(null);
      let payload: NewProjectScriptInput;
      let newScriptId: string;
      try {
        newScriptId =
          editingScriptId ??
          nextProjectScriptId(
            trimmedName,
            scripts.map((script) => script.id),
          );
        const keybindingRule = decodeProjectScriptKeybindingRule({
          keybinding,
          command: commandForProjectScript(newScriptId),
        });
        const trimmedPreviewUrl = previewUrl.trim();
        payload = {
          name: trimmedName,
          command: trimmedCommand,
          icon,
          runOnWorktreeCreate,
          waitForSetup: false,
          runOnSettle:
            scripts.find((script) => script.id === editingScriptId)?.runOnSettle ?? false,
          stopOnSettle:
            scripts.find((script) => script.id === editingScriptId)?.stopOnSettle ?? false,
          keybinding: keybindingRule?.key ?? null,
          previewUrl: trimmedPreviewUrl.length > 0 ? trimmedPreviewUrl : null,
          autoOpenPreview: trimmedPreviewUrl.length > 0 ? autoOpenPreview : false,
        } satisfies NewProjectScriptInput;
      } catch (error) {
        setValidationError(error instanceof Error ? error.message : "Failed to save action.");
        return;
      }

      const wasEditing = editingScriptId !== null;
      const result = editingScriptId
        ? await onUpdateScript(editingScriptId, payload)
        : await onAddScript(payload);
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          setValidationError(error instanceof Error ? error.message : "Failed to save action.");
        }
        return;
      }
      setDialogOpen(false);
      setIconPickerOpen(false);

      // Placement only applies to a freshly-created command, and only when the
      // caller opted in — editing an existing command never moves it.
      if (!wasEditing && placement && onPlaceScript) {
        const placementResult = await onPlaceScript({
          scriptId: newScriptId,
          parentId: placement.parentId,
        });
        if (!placementResult.ok) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Action created, but couldn't be placed",
              description: `"${trimmedName}" is visible at the project root instead. ${placementResult.message}`,
            }),
          );
        }
      }
    };

    const openAddDialog = () => {
      editorRequestIdRef.current += 1;
      setEditingScriptId(null);
      setName("");
      setCommand("");
      setIcon("play");
      setIconPickerOpen(false);
      setRunOnWorktreeCreate(false);
      setKeybinding("");
      setPreviewUrl("");
      setAutoOpenPreview(false);
      setValidationError(null);
      setDialogOpen(true);
    };

    useImperativeHandle(ref, () => ({ openAddDialog }), [openAddDialog]);

    const openEditDialog = (script: ProjectScript) => {
      editorRequestIdRef.current += 1;
      onRequestMenuClose?.();
      setEditingScriptId(script.id);
      setName(script.name);
      setCommand(script.command);
      setIcon(script.icon);
      setIconPickerOpen(false);
      setRunOnWorktreeCreate(script.runOnWorktreeCreate);
      setKeybinding(
        keybindingValueForCommand(keybindings, commandForProjectScript(script.id)) ?? "",
      );
      setPreviewUrl(script.previewUrl ?? "");
      setAutoOpenPreview(script.autoOpenPreview ?? false);
      setValidationError(null);
      setDialogOpen(true);
    };

    const confirmDeleteScript = useCallback(() => {
      if (!editingScriptId) return;
      setDeleteConfirmOpen(false);
      setDialogOpen(false);
      void onDeleteScript(editingScriptId);
    }, [editingScriptId, onDeleteScript]);

    const importFileScript = async (fileScript: T3ProjectFileScript) => {
      const requestId = ++editorRequestIdRef.current;
      const payload: NewProjectScriptInput = {
        name: fileScript.name,
        command: fileScript.command,
        icon: fileScript.icon ?? "play",
        runOnWorktreeCreate: fileScript.runOnWorktreeCreate ?? false,
        waitForSetup: fileScript.runOnWorktreeCreate === true && fileScript.async === false,
        runOnSettle: fileScript.runOnSettle ?? false,
        stopOnSettle: fileScript.stopOnSettle ?? false,
        keybinding: null,
        previewUrl: fileScript.previewUrl ?? null,
        autoOpenPreview: fileScript.previewUrl ? (fileScript.autoOpenPreview ?? false) : false,
      };
      const newScriptId = nextProjectScriptId(
        payload.name,
        scripts.map((script) => script.id),
      );
      const result = await onAddScript(payload);
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          // Surface the failure through the regular add dialog, prefilled so
          // the user can adjust the checked-in declaration and retry.
          const error = squashAtomCommandFailure(result);
          if (requestId !== editorRequestIdRef.current) {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: `Failed to import ${fileScript.name}.`,
                ...(error instanceof Error ? { description: error.message } : {}),
              }),
            );
            return;
          }
          setEditingScriptId(null);
          setName(payload.name);
          setCommand(payload.command);
          setIcon(payload.icon);
          setIconPickerOpen(false);
          setRunOnWorktreeCreate(payload.runOnWorktreeCreate);
          setKeybinding("");
          setPreviewUrl(payload.previewUrl ?? "");
          setAutoOpenPreview(payload.autoOpenPreview);
          setValidationError(error instanceof Error ? error.message : "Failed to import action.");
          setDialogOpen(true);
        }
        return;
      }

      if (placement && onPlaceScript) {
        const placementResult = await onPlaceScript({
          scriptId: newScriptId,
          parentId: placement.parentId,
        });
        if (!placementResult.ok) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Action imported, but couldn't be placed",
              description: `"${payload.name}" is visible at the project root instead. ${placementResult.message}`,
            }),
          );
        }
      }
    };

    const importMenuItems = importableScripts.length > 0 && (
      <>
        <MenuGroup>
          <MenuGroupLabel>From t3.json</MenuGroupLabel>
          {importableScripts.map((fileScript) => (
            <MenuItem
              key={`${fileScript.name} ${fileScript.command}`}
              className={dropdownItemClassName}
              onClick={() => void importFileScript(fileScript)}
            >
              <ScriptIcon icon={fileScript.icon ?? "play"} className="size-4" />
              <span className="truncate">{fileScript.name}</span>
              <MenuShortcut className="ms-auto">
                <DownloadIcon className="size-3.5" aria-label="Import" />
              </MenuShortcut>
            </MenuItem>
          ))}
        </MenuGroup>
      </>
    );

    const flatAddActionControl =
      importableScripts.length > 0 ? (
        <Menu highlightItemOnHover={false}>
          <PillNavHoverCard
            metaKey="thread:add-action"
            render={
              <MenuTrigger
                render={
                  <button
                    type="button"
                    className={pillIconButtonClass()}
                    aria-label="Project actions"
                  />
                }
              >
                <AddFilled className="size-4" />
              </MenuTrigger>
            }
          />
          <MenuPopup align="end">
            {importMenuItems}
            <MenuItem onClick={openAddDialog}>
              <PlusIcon className="size-4" />
              Add action
            </MenuItem>
          </MenuPopup>
        </Menu>
      ) : (
        <PillNavHoverCard
          metaKey="thread:add-action"
          render={
            <button
              type="button"
              className={pillIconButtonClass()}
              aria-label="Add action"
              onClick={openAddDialog}
            >
              <AddFilled className="size-4" />
            </button>
          }
        />
      );

    return (
      <>
        {presentation === "menu" ? (
          // ── Marcode fork seam ──
          // Upstream's ThreadActionsCluster renders this control inside its own
          // menu popup, so a nested trigger would be wrong here. The dialogs
          // below stay mounted, which is what keeps "Add action" working.
          <>
            {scripts.map((script) => (
              <MenuItem density="touch" key={script.id} onClick={() => onRunScript(script)}>
                <ScriptIcon icon={script.icon} className="size-4" />
                <MenuItemLabel>
                  {script.runOnWorktreeCreate ? `${script.name} (setup)` : script.name}
                </MenuItemLabel>
              </MenuItem>
            ))}
            {importMenuItems}
            <MenuItem density="touch" onClick={openAddDialog}>
              <PlusIcon className="size-4" />
              <MenuItemLabel>Add action</MenuItemLabel>
            </MenuItem>
          </>
        ) : flat && primaryScript ? (
          // `max-w-full flex-wrap` below: inert in the normal horizontal/mobile row
          // (nothing constrains this div's width there), but once the pill is
          // docked vertically it's squeezed to one icon column — this lets the
          // row's icons stack into that column instead of forcing the whole pill
          // wide (see FloatingPillNav's `vert` container rule).
          <div
            aria-label="Project scripts"
            className="flex max-w-full flex-wrap shrink-0 items-center gap-0.5"
          >
            {scripts.map((script) => {
              const shortcutLabel = shortcutLabelForCommand(
                keybindings,
                commandForProjectScript(script.id),
              );
              return (
                <PillTooltip
                  key={script.id}
                  label={`Run ${script.name}${shortcutLabel ? ` (${shortcutLabel})` : ""}, right-click to edit`}
                  render={
                    <button
                      type="button"
                      className={pillIconButtonClass()}
                      aria-label={`Run ${script.name}`}
                      onClick={() => onRunScript(script)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        openEditDialog(script);
                      }}
                    >
                      <ScriptIcon icon={script.icon} />
                    </button>
                  }
                />
              );
            })}
            {flatAddActionControl}
          </div>
        ) : primaryScript ? (
          <Group aria-label="Project scripts">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="xs"
                    variant="outline"
                    className="w-7 px-0 sm:w-6 @3xl/header-actions:w-auto! @3xl/header-actions:px-[calc(--spacing(2)-1px)]"
                    aria-label={`Run ${primaryScript.name}`}
                    onClick={() => onRunScript(primaryScript)}
                  />
                }
              >
                <ScriptIcon icon={primaryScript.icon} />
                <span className="sr-only @3xl/header-actions:not-sr-only @3xl/header-actions:ml-0.5">
                  {primaryScript.name}
                </span>
              </TooltipTrigger>
              <TooltipPopup side="top">Run {primaryScript.name}</TooltipPopup>
            </Tooltip>
            <GroupSeparator className="hidden @3xl/header-actions:block" />
            <Menu highlightItemOnHover={false}>
              <MenuTrigger
                render={<Button size="icon-xs" variant="outline" aria-label="Script actions" />}
              >
                <ChevronDownIcon className="size-4" />
              </MenuTrigger>
              <MenuPopup align="end">
                {scripts.map((script) => {
                  const shortcutLabel = shortcutLabelForCommand(
                    keybindings,
                    commandForProjectScript(script.id),
                  );
                  return (
                    <MenuItem
                      key={script.id}
                      className={`group ${dropdownItemClassName}`}
                      onClick={() => onRunScript(script)}
                    >
                      <ScriptIcon icon={script.icon} className="size-4" />
                      <span className="truncate">
                        {script.runOnWorktreeCreate ? `${script.name} (setup)` : script.name}
                      </span>
                      <span className="relative ms-auto flex h-6 min-w-6 items-center justify-end">
                        {shortcutLabel && (
                          <MenuShortcut className="ms-0 transition-opacity group-hover:opacity-0 group-focus-visible:opacity-0">
                            {shortcutLabel}
                          </MenuShortcut>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="absolute right-0 top-1/2 size-6 -translate-y-1/2 opacity-0 pointer-events-none transition-opacity group-hover:opacity-100 group-hover:pointer-events-auto group-focus-visible:opacity-100 group-focus-visible:pointer-events-auto"
                          aria-label={`Edit ${script.name}`}
                          onPointerDown={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                          }}
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            openEditDialog(script);
                          }}
                        >
                          <SettingsIcon className="size-3.5" />
                        </Button>
                      </span>
                    </MenuItem>
                  );
                })}
                {importableScripts.length > 0 ? <MenuSeparator /> : null}
                {importMenuItems}
                <MenuItem className={dropdownItemClassName} onClick={openAddDialog}>
                  <PlusIcon className="size-4" />
                  Add action
                </MenuItem>
              </MenuPopup>
            </Menu>
          </Group>
        ) : flat ? (
          flatAddActionControl
        ) : importableScripts.length > 0 ? (
          <Menu highlightItemOnHover={false}>
            <MenuTrigger
              render={<Button size="xs" variant="outline" aria-label={gt`Project actions`} />}
            >
              <PlusIcon className="size-3.5" />
              <span className="sr-only @3xl/header-actions:not-sr-only @3xl/header-actions:ml-0.5">
                Add action
              </span>
              <ChevronDownIcon className="size-3.5" />
            </MenuTrigger>
            <MenuPopup align="end">
              {importMenuItems}
              <MenuItem className={dropdownItemClassName} onClick={openAddDialog}>
                <PlusIcon className="size-4" />
                Add action
              </MenuItem>
            </MenuPopup>
          </Menu>
        ) : (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="xs"
                  variant="outline"
                  className="w-7 px-0 sm:w-6 @3xl/header-actions:w-auto! @3xl/header-actions:px-[calc(--spacing(2)-1px)]"
                  aria-label="Add action"
                  onClick={openAddDialog}
                />
              }
            >
              <PlusIcon className="size-3.5" />
              <span className="sr-only @3xl/header-actions:not-sr-only @3xl/header-actions:ml-0.5">
                Add action
              </span>
            </TooltipTrigger>
            <TooltipPopup side="top">Add action</TooltipPopup>
          </Tooltip>
        )}

        <Dialog
          onOpenChange={(open) => {
            setDialogOpen(open);
            if (!open) {
              setIconPickerOpen(false);
            }
          }}
          onOpenChangeComplete={(open) => {
            if (open) return;
            setEditingScriptId(null);
            setName("");
            setCommand("");
            setIcon("play");
            setRunOnWorktreeCreate(false);
            setKeybinding("");
            setPreviewUrl("");
            setAutoOpenPreview(false);
            setValidationError(null);
          }}
          open={dialogOpen}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>{isEditing ? "Edit Action" : "Add Action"}</DialogTitle>
              <DialogDescription>
                Actions are project-scoped commands you can run from the top bar or keybindings.
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <form id={addScriptFormId} className="space-y-4" onSubmit={submitAddScript}>
                <div className="space-y-1.5">
                  <Label htmlFor="script-name">Name</Label>
                  <div className="flex items-center gap-2">
                    <Popover onOpenChange={setIconPickerOpen} open={iconPickerOpen}>
                      <PopoverTrigger
                        render={
                          <Button
                            type="button"
                            variant="outline"
                            className="size-9 shrink-0 hover:bg-popover active:bg-popover data-pressed:bg-popover data-pressed:shadow-xs/5 data-pressed:before:shadow-[0_1px_--theme(--color-black/4%)] dark:data-pressed:before:shadow-[0_-1px_--theme(--color-white/6%)]"
                            aria-label="Choose icon"
                          />
                        }
                      >
                        <ScriptIcon icon={icon} className="size-4.5" />
                      </PopoverTrigger>
                      <PopoverPopup align="start">
                        <div className="grid grid-cols-3 gap-2">
                          {SCRIPT_ICONS.map((entry) => {
                            const isSelected = entry.id === icon;
                            return (
                              <button
                                key={entry.id}
                                type="button"
                                className={`relative flex flex-col items-center gap-2 rounded-md border px-2 py-2 text-xs ${
                                  isSelected
                                    ? "border-primary/70 bg-primary/10"
                                    : "border-border/70 hover:bg-accent/60"
                                }`}
                                onClick={() => {
                                  setIcon(entry.id);
                                  setIconPickerOpen(false);
                                }}
                              >
                                <ScriptIcon icon={entry.id} className="size-4" />
                                <span>{entry.label}</span>
                              </button>
                            );
                          })}
                        </div>
                      </PopoverPopup>
                    </Popover>
                    <Input
                      id="script-name"
                      autoFocus
                      placeholder="Test"
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="script-keybinding">Keybinding</Label>
                  <Input
                    id="script-keybinding"
                    placeholder="Press shortcut"
                    value={keybinding}
                    readOnly
                    onKeyDown={captureKeybinding}
                  />
                  <p className="text-xs text-muted-foreground">
                    Press a shortcut. Use <code>Backspace</code> to clear.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="script-command">Command</Label>
                  <Textarea
                    id="script-command"
                    placeholder="bun test"
                    value={command}
                    onChange={(event) => setCommand(event.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="script-preview-url">Preview URL (optional)</Label>
                  <Input
                    id="script-preview-url"
                    placeholder="http://localhost:5173"
                    value={previewUrl}
                    onChange={(event) => setPreviewUrl(event.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    Open this URL in the in-app preview when this action runs.
                  </p>
                </div>
                <label className="flex items-center justify-between gap-3 rounded-md border border-border/70 px-3 py-2 text-sm">
                  <span>Run automatically on worktree creation</span>
                  <Switch
                    checked={runOnWorktreeCreate}
                    onCheckedChange={(checked) => setRunOnWorktreeCreate(Boolean(checked))}
                  />
                </label>
                <label
                  className={`flex items-center justify-between gap-3 rounded-md border border-border/70 px-3 py-2 text-sm ${
                    previewUrl.trim().length === 0 ? "opacity-60" : ""
                  }`}
                >
                  <span>Open preview automatically when this action runs</span>
                  <Switch
                    checked={autoOpenPreview}
                    disabled={previewUrl.trim().length === 0}
                    onCheckedChange={(checked) => setAutoOpenPreview(Boolean(checked))}
                  />
                </label>
                {validationError && <p className="text-sm text-destructive">{validationError}</p>}
              </form>
            </DialogPanel>
            <DialogFooter>
              {isEditing && (
                <Button
                  type="button"
                  variant="destructive-outline"
                  className="mr-auto"
                  onClick={() => setDeleteConfirmOpen(true)}
                >
                  Delete
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setDialogOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button form={addScriptFormId} type="submit">
                {isEditing ? "Save changes" : "Save action"}
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>

        <AlertDialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete action "{name}"?</AlertDialogTitle>
              <AlertDialogDescription>This action cannot be undone.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
              <Button variant="destructive" onClick={confirmDeleteScript}>
                Delete action
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      </>
    );
  },
);

export default ProjectScriptsControl;
