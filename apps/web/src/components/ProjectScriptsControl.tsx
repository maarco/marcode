import type {
  EnvironmentId,
  ProjectScript,
  ProjectScriptIcon,
  ResolvedKeybindingsConfig,
  T3ProjectFileScript,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AddFilled,
  Box1Filled,
  ClipboardTickFilled,
  MicroscopeFilled,
  PlayFilled,
  ScanFilled,
  Setting3Filled,
} from "@aliimam/icons";
import { ChevronDownIcon, DownloadIcon, PlusIcon, SettingsIcon } from "lucide-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { forwardRef, useImperativeHandle, useRef, useState } from "react";

import { commandForProjectScript, primaryProjectScript } from "~/projectScripts";
import { projectScriptMenuLabel } from "@t3tools/shared/projectScriptsCopy";
import { shortcutLabelForCommand } from "~/keybindings";
import {
  EMPTY_PROJECT_SCRIPT_INPUT,
  editorRequestForScript,
  ProjectScriptEditorDialog,
  type NewProjectScriptInput,
  type ProjectScriptActionResult,
  type ProjectScriptEditorRequest,
  type ProjectScriptSubmit,
} from "./projectScriptEditor";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { Button } from "./ui/button";
import { Group, GroupSeparator } from "./ui/group";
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
import { PillTooltip, pillIconButtonClass } from "./FloatingPillNav";
import { PillNavHoverCard } from "./PillNavHoverCard";
import { stackedThreadToast, toastManager } from "./ui/toast";
import type { UnifiedWorkspaceMutationResult } from "~/unifiedWorkspace/types";

export type { NewProjectScriptInput, ProjectScriptActionResult };

const NO_FILE_SCRIPTS: ReadonlyArray<T3ProjectFileScript> = [];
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

interface ProjectScriptsControlProps {
  environmentId: EnvironmentId;
  presentation?: "toolbar" | "menu";
  onRequestMenuClose?: () => void;
  onActionsMenuOpen?: () => void;
  scripts: ReadonlyArray<ProjectScript>;
  fileScripts?: ReadonlyArray<T3ProjectFileScript>;
  keybindings: ResolvedKeybindingsConfig;
  preferredScriptId?: string | null;
  onRunScript: (script: ProjectScript) => void;
  onAddScript: (
    input: NewProjectScriptInput,
    onActionCreated?: (scriptId: string) => void,
  ) => Promise<ProjectScriptActionResult>;
  onUpdateScript: (
    scriptId: string,
    input: NewProjectScriptInput,
    retryingCreation?: boolean,
  ) => Promise<ProjectScriptActionResult>;
  onDeleteScript: (scriptId: string) => Promise<ProjectScriptActionResult>;
  flat?: boolean;
  placement?: { parentId: string | null } | null;
  onPlaceScript?: (input: {
    scriptId: string;
    parentId: string | null;
  }) => Promise<UnifiedWorkspaceMutationResult>;
}

export interface ProjectScriptsControlHandle {
  openAddDialog: () => void;
}

const ProjectScriptsControl = forwardRef<ProjectScriptsControlHandle, ProjectScriptsControlProps>(
  function ProjectScriptsControl(
    {
      environmentId,
      presentation = "toolbar",
      onRequestMenuClose,
      onActionsMenuOpen,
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
    },
    ref,
  ) {
    const gt = useGT();
    const messages = useMessages();
    const [editorRequest, setEditorRequest] = useState<ProjectScriptEditorRequest | null>(null);
    const editorRequestIdRef = useRef(0);
    const placementScriptIdRef = useRef<string | null>(null);
    const primaryScript =
      (preferredScriptId ? scripts.find((script) => script.id === preferredScriptId) : undefined) ??
      primaryProjectScript(scripts);
    const importableScripts = fileScripts.filter(
      (fileScript) =>
        !scripts.some(
          (script) =>
            script.command === fileScript.command ||
            script.name.toLowerCase() === fileScript.name.toLowerCase(),
        ),
    );

    const openAddDialog = () => {
      editorRequestIdRef.current += 1;
      placementScriptIdRef.current = null;
      setEditorRequest({ scriptId: null, initial: EMPTY_PROJECT_SCRIPT_INPUT });
    };
    useImperativeHandle(ref, () => ({ openAddDialog }), []);

    const openEditDialog = (script: ProjectScript) => {
      editorRequestIdRef.current += 1;
      placementScriptIdRef.current = null;
      onRequestMenuClose?.();
      setEditorRequest(editorRequestForScript(script, keybindings));
    };

    const placeCreatedScript = async (scriptId: string, name: string) => {
      if (!placement || !onPlaceScript) return;
      const result = await onPlaceScript({ scriptId, parentId: placement.parentId });
      if (!result.ok) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Action created, but couldn't be placed`,
            description: gt`"${name}" is visible at the project root instead. ${{ message: result.message }}`,
          }),
        );
      }
    };

    const submitScript: ProjectScriptSubmit = async (
      scriptId,
      input,
      onActionCreated,
      retryingCreation,
    ) => {
      const result =
        scriptId === null
          ? await onAddScript(input, (createdId) => {
              placementScriptIdRef.current = createdId;
              onActionCreated(createdId);
            })
          : await onUpdateScript(scriptId, input, retryingCreation);
      if (
        result._tag !== "Failure" &&
        (scriptId === null || retryingCreation) &&
        placementScriptIdRef.current
      ) {
        await placeCreatedScript(placementScriptIdRef.current, input.name);
        placementScriptIdRef.current = null;
      }
      return result;
    };

    const importFileScript = async (fileScript: T3ProjectFileScript) => {
      const requestId = ++editorRequestIdRef.current;
      placementScriptIdRef.current = null;
      let createdScriptId: string | null = null;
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
      const result = await onAddScript(payload, (scriptId) => {
        createdScriptId = scriptId;
      });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        const error = squashAtomCommandFailure(result);
        if (requestId !== editorRequestIdRef.current) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to import ${{ name: fileScript.name }}.`,
              ...(error instanceof Error ? { description: error.message } : {}),
            }),
          );
          return;
        }
        setEditorRequest({
          scriptId: null,
          initial: payload,
          ...(createdScriptId ? { createdScriptId } : {}),
          error: error instanceof Error ? error.message : gt`Failed to import action.`,
        });
        placementScriptIdRef.current = createdScriptId;
        return;
      }
      if (createdScriptId) await placeCreatedScript(createdScriptId, payload.name);
    };

    const importMenuItems = importableScripts.length > 0 && (
      <>
        {scripts.length > 0 ? <MenuSeparator /> : null}
        <MenuGroup>
          <MenuGroupLabel>
            <T>
              From <Var>t3.json</Var>
            </T>
          </MenuGroupLabel>
          {importableScripts.map((fileScript) => (
            <MenuItem
              key={`${fileScript.name} ${fileScript.command}`}
              onClick={() => void importFileScript(fileScript)}
            >
              <ScriptIcon icon={fileScript.icon ?? "play"} />
              <MenuItemLabel>{fileScript.name}</MenuItemLabel>
              <MenuShortcut>
                <DownloadIcon
                  className="size-3.5"
                  aria-label={gt({ context: "verb, import an action from t3.json" })`Import`}
                />
              </MenuShortcut>
            </MenuItem>
          ))}
        </MenuGroup>
      </>
    );

    const scriptItems = (
      <>
        {scripts.map((script) => {
          const shortcutLabel = shortcutLabelForCommand(
            keybindings,
            commandForProjectScript(script.id),
          );
          return (
            <MenuItem key={script.id} className="group" onClick={() => onRunScript(script)}>
              <ScriptIcon icon={script.icon} />
              <MenuItemLabel>{projectScriptMenuLabel(script, messages)}</MenuItemLabel>
              <span className="relative ms-auto flex h-6 min-w-6 items-center justify-end">
                {shortcutLabel ? <MenuShortcut>{shortcutLabel}</MenuShortcut> : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="size-6"
                  aria-label={gt`Edit ${{ name: script.name }}`}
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
        {importMenuItems}
        <MenuItem onClick={openAddDialog}>
          <PlusIcon className="size-4" />
          <MenuItemLabel>
            <T>Add action</T>
          </MenuItemLabel>
        </MenuItem>
      </>
    );

    const flatAddActionControl =
      importableScripts.length > 0 ? (
        <Menu
          highlightItemOnHover={false}
          onOpenChange={(open) => {
            if (open) onActionsMenuOpen?.();
          }}
        >
          <PillNavHoverCard
            metaKey="thread:add-action"
            render={
              <MenuTrigger
                render={
                  <button
                    type="button"
                    className={pillIconButtonClass()}
                    aria-label={gt`Project actions`}
                  />
                }
              >
                <AddFilled className="size-4" />
              </MenuTrigger>
            }
          />
          <MenuPopup align="end">{scriptItems}</MenuPopup>
        </Menu>
      ) : (
        <PillNavHoverCard
          metaKey="thread:add-action"
          render={
            <button
              type="button"
              className={pillIconButtonClass()}
              aria-label={gt`Add action`}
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
          <>
            {primaryScript ? (
              <MenuItem onClick={() => onRunScript(primaryScript)}>
                <ScriptIcon icon={primaryScript.icon} />
                <MenuItemLabel>
                  <T>
                    Run <Var>{primaryScript.name}</Var>
                  </T>
                </MenuItemLabel>
                <MenuShortcut>
                  {shortcutLabelForCommand(keybindings, commandForProjectScript(primaryScript.id))}
                </MenuShortcut>
              </MenuItem>
            ) : null}
            {scripts.length || importableScripts.length ? (
              <>
                <MenuGroupLabel>
                  <T>Project actions</T>
                </MenuGroupLabel>
                {scriptItems}
              </>
            ) : (
              <MenuItem onClick={openAddDialog}>
                <PlusIcon className="size-4" />
                <MenuItemLabel>
                  <T>Add project action…</T>
                </MenuItemLabel>
              </MenuItem>
            )}
          </>
        ) : flat && primaryScript ? (
          <div
            aria-label={gt`Project scripts`}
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
                  label={gt`Run ${{ name: script.name }}${shortcutLabel ? ` (${shortcutLabel})` : ""}, right-click to edit`}
                  render={
                    <button
                      type="button"
                      className={pillIconButtonClass()}
                      aria-label={gt`Run ${{ name: script.name }}`}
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
          <Group role="group" aria-label={gt`Project scripts`}>
            <SharedTooltipTrigger
              render={
                <Button
                  size="xs"
                  variant="outline"
                  className="w-7 px-0 sm:w-6 @3xl/header-actions:w-auto! @3xl/header-actions:px-[calc(--spacing(2)-1px)]"
                  aria-label={gt`Run ${{ name: primaryScript.name }}`}
                  onClick={() => onRunScript(primaryScript)}
                />
              }
              label={gt`Run ${{ name: primaryScript.name }}`}
            >
              <ScriptIcon icon={primaryScript.icon} />
              <span className="sr-only @3xl/header-actions:not-sr-only @3xl/header-actions:ml-0.5">
                {primaryScript.name}
              </span>
            </SharedTooltipTrigger>
            <GroupSeparator className="hidden @3xl/header-actions:block" />
            <Menu
              highlightItemOnHover={false}
              onOpenChange={(open) => {
                if (open) onActionsMenuOpen?.();
              }}
            >
              <MenuTrigger
                render={<Button size="icon-xs" variant="outline" aria-label={gt`Script actions`} />}
              >
                <ChevronDownIcon className="size-4" />
              </MenuTrigger>
              <MenuPopup align="end">{scriptItems}</MenuPopup>
            </Menu>
          </Group>
        ) : flat ? (
          flatAddActionControl
        ) : importableScripts.length > 0 ? (
          <Menu
            highlightItemOnHover={false}
            onOpenChange={(open) => {
              if (open) onActionsMenuOpen?.();
            }}
          >
            <MenuTrigger
              render={<Button size="xs" variant="outline" aria-label={gt`Project actions`} />}
            >
              <PlusIcon className="size-3.5" />
              <span className="sr-only @3xl/header-actions:not-sr-only @3xl/header-actions:ml-0.5">
                <T>Add action</T>
              </span>
              <ChevronDownIcon className="size-3.5" />
            </MenuTrigger>
            <MenuPopup align="end">{scriptItems}</MenuPopup>
          </Menu>
        ) : (
          <SharedTooltipTrigger
            render={
              <Button
                size="xs"
                variant="outline"
                className="w-7 px-0 sm:w-6 @3xl/header-actions:w-auto!"
                aria-label={gt`Add action`}
                onClick={openAddDialog}
              />
            }
            label={gt`Add action`}
          >
            <PlusIcon className="size-3.5" />
            <span className="sr-only @3xl/header-actions:not-sr-only @3xl/header-actions:ml-0.5">
              <T>Add action</T>
            </span>
          </SharedTooltipTrigger>
        )}

        <ProjectScriptEditorDialog
          environmentId={environmentId}
          request={editorRequest}
          scripts={scripts}
          onSubmit={submitScript}
          onDelete={(scriptId) => void onDeleteScript(scriptId)}
          onClose={() => setEditorRequest(null)}
        />
      </>
    );
  },
);

export default ProjectScriptsControl;
