import {
  applyTerminalAttachStreamEvent,
  EMPTY_TERMINAL_SESSION_STATE,
} from "@t3tools/client-runtime/state/terminal";
import {
  EnvironmentId,
  ThreadId,
  TerminalProcessChangedError,
  type ScopedThreadRef,
  type FilesystemEntryMetadata,
  type ResolvedKeybindingsConfig,
  type TerminalSummary,
} from "@t3tools/contracts";
import { Cause } from "effect";
import { compileResolvedKeybindingsConfig, DEFAULT_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { Atom, AsyncResult } from "effect/reactivity";
import { AppAtomRegistryProvider, appAtomRegistry } from "../rpc/atomRegistry";
import { useRightPanelStore } from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { extractTerminalLinks } from "../terminal-links";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, fakeTimers, render } from "../../test/render";
import ThreadTerminalDrawer from "./ThreadTerminalDrawer";

const fixture = vi.hoisted(() => ({
  statusByThreadId: new Map<string, "starting" | "running" | "exited">(),
  supportsConditionalWrites: true,
  terminals: [] as Array<{
    dataHandler: ((data: string) => void) | null;
    keyHandler: ((event: KeyboardEvent) => boolean) | null;
    linkProvider: {
      provideLinks: (line: number, callback: (links: unknown[] | undefined) => void) => void;
    } | null;
    cols: number;
    rows: number;
    disposed: boolean;
    mount: HTMLElement | null;
  }>,
  activeTerminalIndex: -1,
  linkText: "",
  openedPaths: [] as string[],
  focusCalls: [] as number[],
  resizeCalls: [] as Array<{ cols: number; rows: number }>,
  typeIntoSurface: null as ((data: string) => void) | null,
  pressKey: null as ((event: KeyboardEvent) => boolean) | null,
  writes: [] as Array<{ threadId: string; data: string; expectedPid?: number }>,
  messages: [] as string[],
  resetSessions: () => {},
  terminalMetadata: (
    _environmentId: EnvironmentId,
  ): Atom.Atom<AsyncResult.AsyncResult<ReadonlyArray<TerminalSummary>>> =>
    Atom.make(AsyncResult.success([])),
  setMetadataPid: (_thread: ScopedThreadRef, _pid: number) => {},
  setSession: (
    _thread: ScopedThreadRef,
    _status: "closed" | "starting" | "running",
    _version: number,
    _generation?: number,
  ) => {},
  sessionEvent: (
    _thread: ScopedThreadRef,
    _type: "snapshot" | "restarted" | "closed",
    _pid = 123,
  ) => {},
  reportedSize: null as { cols: number; rows: number } | null,
  resizeCommand: {},
  runWrite: (): Promise<{ _tag: "Success" } | AsyncResult.Failure<void, unknown>> =>
    Promise.resolve({ _tag: "Success" }),
  runResize: (_input: unknown): Promise<AsyncResult.AsyncResult<unknown, unknown>> =>
    Promise.resolve(AsyncResult.success(undefined)),
  metadata: new Map<
    string,
    Atom.Writable<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>
  >(),
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    readonly options = {};
    readonly buffer = {
      active: {
        type: "normal",
        viewportY: 0,
        baseY: 0,
        getLine: (index: number) =>
          index === 0 && fixture.linkText
            ? { isWrapped: false, translateToString: () => fixture.linkText }
            : null,
      },
    };
    private readonly terminalFixture = {
      dataHandler: null as ((data: string) => void) | null,
      keyHandler: null as ((event: KeyboardEvent) => boolean) | null,
      linkProvider: null as {
        provideLinks: (line: number, callback: (links: unknown[] | undefined) => void) => void;
      } | null,
      cols: 80,
      rows: 24,
      disposed: false,
      mount: null as HTMLElement | null,
    };
    constructor() {
      fixture.terminals.push(this.terminalFixture);
    }
    loadAddon(addon: {
      activate?: (terminal: {
        cols: number;
        rows: number;
        resize: (cols: number, rows: number) => void;
      }) => void;
    }) {
      addon.activate?.(this);
    }
    open(mount: HTMLElement) {
      this.terminalFixture.mount = mount;
      fixture.activeTerminalIndex = fixture.terminals.indexOf(this.terminalFixture);
    }
    resize(cols: number, rows: number) {
      this.cols = cols;
      this.rows = rows;
      fixture.resizeCalls.push({ cols, rows });
    }
    write(data: string) {
      fixture.messages.push(data);
    }
    clearSelection() {}
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
      this.terminalFixture.keyHandler = handler;
      fixture.pressKey = (event) =>
        fixture.terminals[fixture.activeTerminalIndex]?.keyHandler?.(event) ?? false;
    }
    onData(handler: (data: string) => void) {
      this.terminalFixture.dataHandler = handler;
      fixture.typeIntoSurface = (data) =>
        fixture.terminals[fixture.activeTerminalIndex]?.dataHandler?.(data);
      return { dispose() {} };
    }
    onBinary() {
      return { dispose() {} };
    }
    onSelectionChange() {
      return { dispose() {} };
    }
    registerLinkProvider(provider: typeof this.terminalFixture.linkProvider & {}) {
      this.terminalFixture.linkProvider = provider;
      return { dispose() {} };
    }
    hasSelection() {
      return false;
    }
    scrollToBottom() {}
    focus() {
      fixture.focusCalls.push(fixture.terminals.indexOf(this.terminalFixture));
    }
    refresh() {}
    dispose() {
      this.terminalFixture.disposed = true;
      if (fixture.activeTerminalIndex !== fixture.terminals.indexOf(this.terminalFixture)) return;
      fixture.activeTerminalIndex = fixture.terminals.findLastIndex(
        (terminal) => !terminal.disposed,
      );
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    private terminal: {
      cols: number;
      rows: number;
      resize: (cols: number, rows: number) => void;
    } | null = null;
    activate(terminal: {
      cols: number;
      rows: number;
      resize: (cols: number, rows: number) => void;
    }) {
      this.terminal = terminal;
    }
    fit() {
      const size = fixture.reportedSize;
      if (size && this.terminal) {
        this.terminal.resize(size.cols, size.rows);
      }
    }
    dispose() {}
  },
}));
vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class {
    onDidChangeResults() {
      return { dispose() {} };
    }
    findNext() {
      return false;
    }
    findPrevious() {
      return false;
    }
    clearDecorations() {}
    dispose() {}
  },
}));
vi.mock("../state/terminalSessions", async () => {
  const Atom = await import("effect/reactivity/Atom");
  const { useAtomValue } = await import("@effect/atom-react");
  // A strong map, not Atom.family: a family holds weakly, so a GC could hand setSession a new atom.
  const summary = (threadId: ThreadId, pid: number) => ({
    threadId,
    terminalId: "term-1",
    cwd: "/repo",
    worktreePath: null,
    status: "running" as const,
    pid,
    exitCode: null,
    exitSignal: null,
    hasRunningSubprocess: false,
    label: "Terminal 1",
    updatedAt: "2026-11-15T00:00:00.000Z",
  });
  const makeSession = (threadId: ThreadId) =>
    Atom.make<typeof EMPTY_TERMINAL_SESSION_STATE>({
      ...EMPTY_TERMINAL_SESSION_STATE,
      summary: summary(threadId, 123),
      pid: 123,
      supportsConditionalWrites: fixture.supportsConditionalWrites,
      status: fixture.statusByThreadId.get(threadId) ?? "closed",
      version: 1,
    });
  let sessions = new Map<string, ReturnType<typeof makeSession>>();
  const session = (environmentId: EnvironmentId, threadId: ThreadId) => {
    const key = JSON.stringify([environmentId, threadId]);
    const atom = sessions.get(key) ?? makeSession(threadId);
    sessions.set(key, atom);
    return atom;
  };
  fixture.resetSessions = () => {
    sessions = new Map();
  };
  const metadata = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<AsyncResult.AsyncResult<ReadonlyArray<TerminalSummary>>>(
      AsyncResult.waiting(AsyncResult.success([])),
    ).pipe(Atom.keepAlive),
  );
  fixture.terminalMetadata = metadata;
  fixture.setMetadataPid = (thread, pid) =>
    appAtomRegistry.set(
      metadata(thread.environmentId),
      AsyncResult.waiting(AsyncResult.success([summary(thread.threadId, pid)])),
    );
  fixture.setSession = (thread, status, version, generation) => {
    appAtomRegistry.set(session(thread.environmentId, thread.threadId), {
      ...EMPTY_TERMINAL_SESSION_STATE,
      status,
      version,
      ...(generation === undefined
        ? {}
        : { output: { ...EMPTY_TERMINAL_SESSION_STATE.output, generation } }),
    });
  };
  fixture.sessionEvent = (thread, type, pid = 123) => {
    const atom = session(thread.environmentId, thread.threadId);
    const current = appAtomRegistry.get(atom);
    appAtomRegistry.set(atom, {
      ...current,
      ...applyTerminalAttachStreamEvent(current, {
        threadId: thread.threadId,
        terminalId: "term-1",
        ...(type === "closed"
          ? { type }
          : {
              type,
              snapshot: {
                threadId: thread.threadId,
                terminalId: "term-1",
                cwd: "/repo",
                worktreePath: null,
                status: "running",
                pid,
                supportsConditionalWrites: fixture.supportsConditionalWrites,
                history: "",
                exitCode: null,
                exitSignal: null,
                label: "Terminal 1",
                updatedAt: "2026-11-15T00:00:00.000Z",
              },
            }),
      }),
    });
  };
  return {
    attachedTerminalSessionAtom: (environmentId: EnvironmentId, terminal: { threadId: ThreadId }) =>
      session(environmentId, terminal.threadId),
    useAttachedTerminalSession: (input: {
      environmentId: EnvironmentId;
      terminal: { threadId: ThreadId };
    }) => useAtomValue(session(input.environmentId, input.terminal.threadId)),
  };
});
vi.mock("../state/session", () => ({
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand:
    (command: object) =>
    async (args: { input: { threadId: string; data?: string; expectedPid?: number } }) => {
      if (command === fixture.resizeCommand) return fixture.runResize(args);
      if (args.input.data !== undefined) {
        const { threadId, data, expectedPid } = args.input;
        fixture.writes.push({
          threadId,
          data,
          ...(expectedPid === undefined ? {} : { expectedPid }),
        });
        return fixture.runWrite();
      }
      return { _tag: "Success" };
    },
}));
// The commands are replaced above; importing their runtime would connect a client.
vi.mock("../state/server", async () => {
  const Atom = await import("effect/reactivity/Atom");
  const config = Atom.make(null);
  return {
    serverEnvironment: { configValueAtom: () => config },
    primaryServerKeybindingsAtom: Atom.make([]),
  };
});
vi.mock("../state/terminal", () => ({
  terminalEnvironment: {
    write: {},
    resize: fixture.resizeCommand,
    metadata: ({ environmentId }: { environmentId: EnvironmentId }) =>
      fixture.terminalMetadata(environmentId),
  },
}));
vi.mock("../state/preview", () => ({ previewEnvironment: { open: {} } }));
vi.mock("../state/projects", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  return {
    projectEnvironment: {
      fileMetadata: ({
        environmentId,
        input,
      }: {
        environmentId: string;
        input: { path: string };
      }) => {
        const key = JSON.stringify([environmentId, input.path]);
        let atom = fixture.metadata.get(key);
        if (!atom) {
          atom = Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
            AsyncResult.success(null),
          );
          fixture.metadata.set(key, atom);
        }
        return atom;
      },
    },
  };
});
vi.mock("../editorPreferences", () => ({
  useOpenInPreferredEditor: () => (path: string) => {
    fixture.openedPaths.push(path);
    return Promise.resolve({ _tag: "Success" });
  },
}));
vi.mock("./preview/openTerminalLinkInPreview", () => ({ openTerminalLinkInPreview: () => {} }));
vi.mock("~/localApi", () => ({ readLocalApi: () => null }));
vi.mock("../hooks/useSettings", async () => {
  const { DEFAULT_CLIENT_SETTINGS } = await import("@t3tools/contracts/settings");
  return {
    useClientSettings: <T,>(select: (settings: typeof DEFAULT_CLIENT_SETTINGS) => T) =>
      select(DEFAULT_CLIENT_SETTINGS),
    ensureClientSettingsHydrated: async () => {},
    getClientSettings: () => DEFAULT_CLIENT_SETTINGS,
  };
});

function Drawer(props: {
  threadRef: ScopedThreadRef;
  cwd?: string;
  height?: number;
  onCloseTerminal: (terminalId: string, threadRef?: ScopedThreadRef) => void;
  keybindings?: ResolvedKeybindingsConfig;
  terminalIds?: string[];
  activeTerminalId?: string;
  onActiveTerminalChange?: (terminalId: string) => void;
}) {
  const terminalIds = props.terminalIds ?? ["term-1"];
  const activeTerminalId = props.activeTerminalId ?? "term-1";
  return (
    <ThreadTerminalDrawer
      threadRef={props.threadRef}
      threadId={props.threadRef.threadId}
      cwd={props.cwd ?? "/repo"}
      focusRequestId={0}
      height={props.height ?? 240}
      terminalIds={terminalIds}
      activeTerminalId={activeTerminalId}
      terminalGroups={[{ id: "group-1", terminalIds }]}
      activeTerminalGroupId="group-1"
      onSplitTerminal={() => {}}
      onSplitTerminalVertical={() => {}}
      onNewTerminal={() => {}}
      onActiveTerminalChange={props.onActiveTerminalChange ?? (() => {})}
      onCloseTerminal={props.onCloseTerminal}
      onHeightChange={() => {}}
      onAddTerminalContext={() => {}}
      keybindings={props.keybindings ?? []}
    />
  );
}

function setup(originalStatus: "starting" | "exited" = "exited") {
  fixture.resetSessions();
  const original: ScopedThreadRef = {
    environmentId: EnvironmentId.make(`environment-a-${expect.getState().currentTestName}`),
    threadId: ThreadId.make("thread-a"),
  };
  const other: ScopedThreadRef = {
    environmentId: EnvironmentId.make(`environment-b-${expect.getState().currentTestName}`),
    threadId: ThreadId.make("thread-b"),
  };
  fixture.statusByThreadId = new Map([
    [original.threadId, originalStatus],
    [other.threadId, "running"],
  ]);
  fixture.terminals = [];
  fixture.activeTerminalIndex = -1;
  fixture.typeIntoSurface = null;
  fixture.pressKey = null;
  fixture.writes = [];
  fixture.messages = [];
  fixture.linkText = "";
  fixture.openedPaths = [];
  fixture.focusCalls = [];
  fixture.resizeCalls = [];
  fixture.reportedSize = null;
  fixture.runResize = () => Promise.resolve(AsyncResult.success(undefined));
  fixture.runWrite = () => Promise.resolve({ _tag: "Success" });
  fixture.supportsConditionalWrites = true;
  fixture.metadata.clear();
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  useTerminalUiStateStore.setState(useTerminalUiStateStore.getInitialState());
  return { original, other };
}

it("drops input until the shell runs instead of failing a write for every key", async () => {
  const { original } = setup("starting");
  fixture.setSession(original, "closed", 0);
  await using _screen = await render(<Drawer threadRef={original} onCloseTerminal={() => {}} />);
  const clearShortcut = () => new KeyboardEvent("keydown", { key: "l", ctrlKey: true });
  fixture.typeIntoSurface?.("before attach");
  fixture.pressKey?.(clearShortcut());
  await act(() => fixture.setSession(original, "running", 0));
  fixture.typeIntoSurface?.("stale metadata");
  fixture.pressKey?.(clearShortcut());
  await act(() => fixture.setSession(original, "starting", 1));
  fixture.typeIntoSurface?.("early");
  fixture.pressKey?.(clearShortcut());
  expect(fixture.writes).toEqual([]);
  await act(() => fixture.sessionEvent(original, "snapshot"));
  fixture.typeIntoSurface?.("ready");
  fixture.pressKey?.(clearShortcut());
  expect(fixture.writes).toEqual([
    { threadId: original.threadId, data: "ready" },
    { threadId: original.threadId, data: "\u000c" },
  ]);
});

it("switches terminals from a click anywhere on an inactive terminal tab", async () => {
  const { original } = setup();
  const onActiveTerminalChange = vi.fn();
  await using screen = await render(
    <Drawer
      threadRef={original}
      onCloseTerminal={() => {}}
      terminalIds={["term-1", "term-2"]}
      activeTerminalId="term-2"
      onActiveTerminalChange={onActiveTerminalChange}
    />,
  );
  const label = screen.getByRole("button", { name: "Terminal 1", exact: true }).element();
  const tab = label.parentElement!;
  const { width, height } = tab.getBoundingClientRect();
  await userEvent.click(tab, { position: { x: width - 3, y: height / 2 } });
  await userEvent.click(tab, { position: { x: width / 2, y: 1 } });
  expect(onActiveTerminalChange.mock.calls).toEqual([["term-1"], ["term-1"]]);
});

// ── Marcode fork seam ──
// Ghostty's mouse-reporting surface stops pointer events before split-pane activation.
// Marcode uses xterm.js, which has no corresponding Ghostty pointer layer to exercise.

it("activates a split pane whose running app stops pointer events for mouse reporting", async () => {
  const { original } = setup();
  const onActiveTerminalChange = vi.fn();
  await using _screen = await render(
    <Drawer
      threadRef={original}
      onCloseTerminal={() => {}}
      terminalIds={["term-1", "term-2"]}
      activeTerminalId="term-2"
      onActiveTerminalChange={onActiveTerminalChange}
    />,
  );
  const mounts = fixture.terminals.map((terminal) => terminal.mount);
  expect(mounts).toHaveLength(2);
  for (const mount of mounts) {
    if (!mount) throw new Error("A split pane terminal did not mount.");
    mount.addEventListener("pointerdown", (event) => event.stopPropagation());
    mount.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
  }
  expect(onActiveTerminalChange.mock.calls).toEqual([["term-1"]]);
});

it("closes an exited terminal on its own thread after navigating to one reusing its ID", async () => {
  const { original, other } = setup();
  const onCloseTerminal = vi.fn();
  await using screen = await render(
    <Drawer threadRef={original} onCloseTerminal={onCloseTerminal} />,
  );
  using _timers = fakeTimers();
  // The exit is seen once the surface loads, and its close waits for the next task.
  await screen.rerender(<Drawer threadRef={other} onCloseTerminal={onCloseTerminal} />);
  await act(async () => {
    vi.runOnlyPendingTimers();
  });
  expect(onCloseTerminal.mock.calls).toEqual([["term-1"]]);
});

// Thread navigation defaults have no `!terminalFocus`, so they apply in a focused terminal.
it("hands thread navigation shortcuts from a focused terminal back to the app", async () => {
  const { other: threadRef } = setup();
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  useRightPanelStore.getState().openBrowser(threadRef, null);
  await using _screen = await render(
    <Drawer
      threadRef={threadRef}
      onCloseTerminal={() => {}}
      keybindings={compileResolvedKeybindingsConfig([
        ...DEFAULT_KEYBINDINGS,
        { key: "ctrl+r", command: "thread.next", when: "!previewOpen" },
        { key: "ctrl+g", command: "thread.previous", when: "terminalOpen" },
      ])}
    />,
  );
  const terminalHandles = (key: string, code: string, shiftKey = true) =>
    fixture.terminals.at(-1)!.keyHandler!(
      new KeyboardEvent("keydown", { key, code, ctrlKey: true, shiftKey }),
    );

  expect([terminalHandles("{", "BracketLeft"), terminalHandles("}", "BracketRight")]).toEqual([
    false,
    false,
  ]);
  expect(terminalHandles("C", "KeyC")).toBe(true);
  // Sidebar sees the open preview and the closed drawer and rejects these, so the shell keeps them.
  expect([terminalHandles("r", "KeyR", false), terminalHandles("g", "KeyG", false)]).toEqual([
    true,
    true,
  ]);
});

it("only activates terminal paths confirmed to exist on their environment", async () => {
  const { other: threadRef } = setup();
  const key = (path: string) => JSON.stringify([threadRef.environmentId, path]);
  const pending = Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
    AsyncResult.initial(),
  );
  fixture.metadata.set(key("/repo/src/main.ts"), pending);
  fixture.metadata.set(
    key("/repo/src/…notes.ts"),
    Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
      AsyncResult.success<FilesystemEntryMetadata | null>({ kind: "file" }),
    ),
  );
  fixture.metadata.set(
    key("/repo/src"),
    Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
      AsyncResult.success<FilesystemEntryMetadata | null>({ kind: "directory" }),
    ),
  );
  await using screen = await render(
    <AppAtomRegistryProvider>
      <Drawer threadRef={threadRef} onCloseTerminal={() => {}} />
    </AppAtomRegistryProvider>,
  );
  const linksFor = async (text: string) => {
    fixture.linkText = text;
    const provider = fixture.terminals[fixture.activeTerminalIndex]!.linkProvider!;
    let links: unknown[] | undefined;
    await act(async () => {
      provider.provideLinks(1, (value) => {
        links = value;
      });
    });
    await vi.waitFor(() => expect(links, `xterm did not resolve links for ${text}`).toBeDefined());
    return links as Array<{ text: string; activate: (event: MouseEvent) => void }> | undefined;
  };

  expect((await linksFor("https://example.com"))?.map(({ text }) => text)).toEqual([
    "https://example.com",
  ]);
  for (const branch of ["t3/fix-html-image-details", "t3/fix-html-…mage-details"]) {
    const candidates = extractTerminalLinks(branch);
    expect(candidates.length).toBeGreaterThan(0);
    for (const candidate of candidates) {
      expect(await linksFor(candidate.text)).toEqual([]);
    }
  }
  fixture.linkText = "src/main.ts:12:7";
  const pressedLinks = new Promise<unknown[] | undefined>((resolve) => {
    fixture.terminals[fixture.activeTerminalIndex]!.linkProvider!.provideLinks(1, resolve);
  });
  await act(async () => {
    appAtomRegistry.set(pending, AsyncResult.success({ kind: "file" }));
  });
  expect(
    ((await pressedLinks) as Array<{ text: string }> | undefined)?.map(({ text }) => text),
  ).toEqual(["src/main.ts:12:7"]);
  expect(await linksFor("missing/file.ts")).toEqual([]);
  for (const path of ["/repo/src/…notes.ts", "/repo/src"]) {
    expect((await linksFor(path))?.map(({ text }) => text)).toEqual([path]);
  }
  const directoryLink = (await linksFor("/repo/src"))?.[0];
  await act(async () => {
    directoryLink?.activate(new MouseEvent("click", { ctrlKey: true }));
    await Promise.resolve();
  });
  expect(fixture.openedPaths).toEqual(["/repo/src"]);
  const grepHit = Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
    AsyncResult.initial(),
  );
  fixture.metadata.set(key("/repo/src/a.js:1:function"), grepHit);
  fixture.metadata.set(
    key("/repo/src/a.js"),
    Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
      AsyncResult.success<FilesystemEntryMetadata | null>({ kind: "file" }),
    ),
  );
  fixture.linkText = "./src/a.js:1:function";
  let pendingPathResolved = false;
  const pendingPathLinks = new Promise<unknown[] | undefined>((resolve) => {
    fixture.terminals[fixture.activeTerminalIndex]!.linkProvider!.provideLinks(1, (links) => {
      pendingPathResolved = true;
      resolve(links);
    });
  });
  expect(pendingPathResolved).toBe(false);
  await act(async () => {
    appAtomRegistry.set(grepHit, AsyncResult.success(null));
  });
  expect(
    ((await pendingPathLinks) as Array<{ text: string }> | undefined)?.map(({ text }) => text),
  ).toEqual(["./src/a.js:1"]);
  expect((await linksFor("./src/a.js:1"))?.map(({ text }) => text)).toEqual(["./src/a.js:1"]);
  fixture.metadata.set(
    key("/repo/src:1:22:DD"),
    Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
      AsyncResult.success<FilesystemEntryMetadata | null>({ kind: "directory" }),
    ),
  );
  expect((await linksFor("/repo/src:1:22:DD"))?.map(({ text }) => text)).toEqual([
    "/repo/src:1:22:DD",
  ]);
  fixture.metadata.set(
    key("/home/alice/notes.ts"),
    Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
      AsyncResult.success<FilesystemEntryMetadata | null>({ kind: "file" }),
    ),
  );
  await screen.rerender(
    <AppAtomRegistryProvider>
      <Drawer threadRef={threadRef} cwd="/home/alice/project" onCloseTerminal={() => {}} />
    </AppAtomRegistryProvider>,
  );
  expect((await linksFor("~/notes.ts:5:2"))?.map(({ text }) => text)).toEqual(["~/notes.ts:5:2"]);
});

it("drops the rest of a split paste when the shell restarts mid-paste", async () => {
  const { other: threadRef } = setup();
  let settleWrite = () => {};
  fixture.runWrite = () =>
    new Promise((resolve) => {
      settleWrite = () => resolve({ _tag: "Success" });
    });
  await using _screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
  fixture.typeIntoSurface?.("p".repeat(70_000));
  await act(async () => {
    fixture.sessionEvent(threadRef, "restarted");
    settleWrite();
  });
  fixture.typeIntoSurface?.("after");
  expect(fixture.writes.map(({ data }) => data.length)).toEqual([65_536, 5]);
});

it.each([
  { pid: 123, guarded: true, recovers: true },
  { pid: 456, guarded: true, recovers: true },
  { pid: 123, guarded: false, recovers: true },
  { pid: 456, guarded: false, recovers: false },
])(
  "recovers interrupted paste with conditional writes $guarded and attachment PID $pid",
  async ({ pid, guarded, recovers }) => {
    const { other: threadRef } = setup();
    fixture.supportsConditionalWrites = guarded;
    if (!guarded) fixture.setMetadataPid(threadRef, 123);
    let settleWrite = () => {};
    fixture.runWrite = () =>
      new Promise((resolve) => {
        settleWrite = () => {
          fixture.runWrite = () => Promise.resolve({ _tag: "Success" });
          resolve({ _tag: "Success" });
        };
      });
    await using _screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
    const large = `\x1b[200~${"p".repeat(70_000)}\x1b[201~`;
    fixture.typeIntoSurface?.(large);
    await act(async () => {
      fixture.sessionEvent(threadRef, "snapshot", pid);
      settleWrite();
    });
    await act(async () => {
      fixture.typeIntoSurface?.("after");
    });
    expect(
      fixture.messages.filter((message) => message.includes("paste interrupted")),
    ).toHaveLength(1);
    const identity = guarded ? { expectedPid: 123 } : {};
    expect(fixture.writes.map(({ threadId: _, ...write }) => write)).toEqual([
      { data: large.slice(0, 65_536), ...identity },
      ...(recovers ? [{ data: "\x1b[201~", ...identity }] : []),
      { data: "after" },
    ]);
  },
);

it.each(["metadata first", "closed"] as const)(
  "clears legacy paste recovery when the process is gone (%s)",
  async (change) => {
    const { other: threadRef } = setup();
    fixture.supportsConditionalWrites = false;
    fixture.setMetadataPid(threadRef, 123);
    let failWrite = () => {};
    fixture.runWrite = () =>
      new Promise((resolve) => {
        failWrite = () => {
          fixture.runWrite = () => Promise.resolve({ _tag: "Success" });
          resolve(AsyncResult.failure(Cause.die(new Error("acknowledgement lost"))));
        };
      });
    await using _screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
    const paste = `\x1b[200~${"p".repeat(70_000)}\x1b[201~`;
    fixture.typeIntoSurface?.(paste);
    await act(async () => {
      if (change === "closed") fixture.sessionEvent(threadRef, "closed");
      else fixture.setMetadataPid(threadRef, 456);
      failWrite();
    });
    expect(fixture.writes.map(({ data }) => data)).toEqual([paste.slice(0, 65_536)]);
    await act(async () => {
      // After close, reopen without a PID change to expose any stale recovery obligation.
      fixture.sessionEvent(threadRef, "snapshot", change === "closed" ? 123 : 456);
      fixture.typeIntoSurface?.("after");
    });
    expect(fixture.writes.map(({ data }) => data)).toEqual([paste.slice(0, 65_536), "after"]);
  },
);

it("stops a split paste on its original process once that process is replaced", async () => {
  const { other: threadRef } = setup();
  fixture.runWrite = async () =>
    fixture.writes.length >= 2 && fixture.writes.at(-1)?.expectedPid !== undefined
      ? AsyncResult.failure(Cause.fail(new TerminalProcessChangedError()))
      : { _tag: "Success" };
  await using _screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
  const paste = `\x1b[200~${"p".repeat(140_000)}\x1b[201~`;
  await act(async () => {
    fixture.typeIntoSurface?.(paste);
    fixture.typeIntoSurface?.("after");
  });
  expect(fixture.writes.map(({ data, expectedPid }) => ({ data, expectedPid }))).toEqual([
    { data: paste.slice(0, 65_536), expectedPid: 123 },
    { data: paste.slice(65_536, 131_072), expectedPid: 123 },
    { data: "\x1b[201~", expectedPid: 123 },
    { data: "after", expectedPid: undefined },
  ]);
});

it("closes an interrupted paste after disposal before input from a remounted view", async () => {
  const { other: threadRef } = setup();
  let settleWrite = () => {};
  fixture.runWrite = () =>
    new Promise((resolve) => {
      settleWrite = () => {
        fixture.runWrite = () => Promise.resolve({ _tag: "Success" });
        resolve({ _tag: "Success" });
      };
    });
  await using screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
  const large = `\x1b[200~${"p".repeat(70_000)}\x1b[201~`;
  fixture.typeIntoSurface?.(large);
  fixture.typeIntoSurface?.("stale");
  await screen.rerender(<div />);
  await act(async () => {
    settleWrite();
  });
  await screen.rerender(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
  await act(async () => {
    fixture.typeIntoSurface?.("after");
  });
  expect(fixture.writes.map(({ data }) => data.length)).toEqual([65_536, 6, 5]);
});

it("resends a failed resize once in each writable session", async () => {
  using _timers = fakeTimers();
  const { other: threadRef } = setup();
  const resizes: unknown[] = [];
  const failure = AsyncResult.failure(Cause.die(new Error("resize rejected")));
  let failFirstResize = () => {};
  fixture.runResize = (input) => {
    resizes.push(input);
    if (resizes.length > 1) return Promise.resolve(failure);
    return new Promise((resolve) => {
      failFirstResize = () => resolve(failure);
    });
  };
  await using _screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
  fixture.reportedSize = { cols: 57, rows: 41 };
  await act(() => {
    window.dispatchEvent(new Event("resize"));
  });
  await act(() => vi.advanceTimersToNextFrame());
  expect(fixture.resizeCalls).toContainEqual({ cols: 57, rows: 41 });
  // The first request fails while the attachment reconnects, so its retry is not sent.
  await act(async () => {
    fixture.setSession(threadRef, "running", 0, 1);
    failFirstResize();
  });
  expect(resizes).toHaveLength(1);
  await act(async () => {
    fixture.setSession(threadRef, "running", 1, 2);
  });
  const resize = {
    environmentId: threadRef.environmentId,
    input: { threadId: threadRef.threadId, terminalId: "term-1", cols: 57, rows: 41 },
  };
  expect(resizes).toEqual([resize, resize, resize]);
});
