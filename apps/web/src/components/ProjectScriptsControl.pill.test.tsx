import { EnvironmentId } from "@t3tools/contracts";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { AsyncResult } from "effect/reactivity";
import { initializeGT } from "gt-react/testing";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, expect, it } from "vite-plus/test";

import ProjectScriptsControl from "./ProjectScriptsControl";

beforeAll(() => initializeGT());

it("keeps the floating pill's own add button when a project has no scripts", () => {
  const html = renderToStaticMarkup(
    <ProjectScriptsControl
      flat
      environmentId={EnvironmentId.make("test")}
      scripts={[]}
      keybindings={DEFAULT_RESOLVED_KEYBINDINGS}
      onRunScript={() => {}}
      onAddScript={async () => AsyncResult.success(undefined)}
      onUpdateScript={async () => AsyncResult.success(undefined)}
      onDeleteScript={async () => AsyncResult.success(undefined)}
    />,
  );

  expect(html).toContain('aria-label="Add action"');
  expect(html).not.toContain("data-toolbar-control");
});
