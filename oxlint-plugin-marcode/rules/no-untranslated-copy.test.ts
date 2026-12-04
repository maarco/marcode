import { describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("marcode/no-untranslated-copy", {
  filename: "fixture.tsx",
});

describe("marcode/no-untranslated-copy", () => {
  rule.valid("allows the Marcode product name", `const el = <p>Marcode</p>;`);

  rule.valid("allows Marcode Connect", `const el = <p>Marcode Connect</p>;`);

  rule.valid("allows Marcode Chat", `const el = <p>Marcode Chat</p>;`);
});
