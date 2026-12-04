import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Logger from "effect/Logger";
import * as Console from "effect/Console";
import * as NodeUtil from "node:util";
import type { DatabaseMigrationProgress as Progress } from "@t3tools/contracts";
import {
  databaseMigrationProgress,
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";

import { migrationEntries, migrationManifest, runMigrations } from "./Migrations.ts";
import {
  MARCODE_MIGRATION_ID_START,
  marcodeMigrationEntries,
  validateMarcodeMigrationEntries,
} from "./marcodeMigrations.ts";

it("keeps Marcode migration 33 and appends upstream thread lifecycle migrations", () => {
  // Marcode owns id 33. Upstream migrations that would have claimed it are
  // shifted up on each sync, so an already-applied install never renumbers.
  // This pin is intentional: a sync that adds a migration fails here loudly.
  // Upstream shipped these as 032-047; Marcode's ProjectWorkspaceLayout holds
  // 033, so every shared migration sits one id higher here. Filter the frozen
  // deployed range explicitly so future 9000+ Marcode entries do not change
  // what this compatibility assertion covers.
  assert.deepStrictEqual(
    migrationEntries.filter(([id]) => id >= 33 && id <= 55).map(([id, name]) => [id, name]),
    [
      [33, "ProjectWorkspaceLayout"],
      [34, "ProjectionThreadsSettled"],
      [35, "ProjectionThreadsSnoozed"],
      [36, "ProjectionThreadTitleRegeneration"],
      [37, "ProjectionThreadsPinned"],
      [38, "ProjectionTurnsKeysetIndex"],
      [39, "ProjectionThreadsPinOrderKey"],
      [40, "ProjectionProjectsDefaultThreadEnvMode"],
      [41, "ProjectionProjectFaviconPath"],
      // Marcode owns 42; the following are upstream migrations renumbered +1 on
      // the way in (upstream 042-047 -> Marcode 043-048) so applied ids never move.
      [42, "AuthSessionClientConnection"],
      // Added by the 761d4bac sync as upstream's 042-047.
      [43, "ProjectionThreadLinkedPullRequest"],
      [44, "ProjectionThreadsUnsettledAt"],
      [45, "ClearAutomaticProjectModelDefaults"],
      [46, "ProjectionProjectsAutoPull"],
      [47, "RepairAutomaticSettlementTimestamps"],
      [48, "ProjectionProjectIcon"],
      // Added by the 223ff449 sync as upstream's 048.
      [49, "ProjectionThreadBranchPullRequest"],
      // Added by the 52b2bf77 sync as upstream's 049.
      [50, "ProjectionThreadsActiveOrderKey"],
      // Added by the d15210cd sync as upstream's 050-054.
      [51, "ProjectionThreadPullRequests"],
      [52, "ProjectionThreadMessageContext"],
      [53, "ProjectionThreadTitleState"],
      [54, "PullRequestFilesViewed"],
      [55, "ProjectionThreadsAutoSettleDisabledAt"],
    ],
  );

  const ids = migrationEntries.map(([id]) => id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepStrictEqual(
    ids,
    [...ids].sort((left, right) => left - right),
  );
});

it("reserves a separate high-numbered namespace for future Marcode migrations", () => {
  assert.ok(MARCODE_MIGRATION_ID_START >= 9000);
  validateMarcodeMigrationEntries(marcodeMigrationEntries);
  assert.deepStrictEqual(
    migrationEntries.slice(0, 49).map(([id]) => id),
    Array.from({ length: 49 }, (_, index) => index + 1),
  );
});

const FIRST_UPSTREAM_ADDITION_ID = 56;
const upstreamAdditions = migrationManifest.filter(([id]) => id >= FIRST_UPSTREAM_ADDITION_ID);
// A Marcode-only migration from the 9000+ registry that an install may already have recorded.
const MARCODE_RECORDED_ID = 9000;

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

describe("runMigrations", () => {
  it.effect("applies every migration to a fresh database", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* runMigrations(), migrationManifest);
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.isAbove(yield* v2TableCount, 0);
      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "upgrades a Marcode database at exactly 55, then rechecks it without a write lock",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 55 });
        const current = yield* Ref.make<Progress | null>(null);
        const steps: Array<Progress | null> = [];
        const loggedSteps: Array<Progress | null> = [];
        let output = "";
        const pretty = Logger.consolePretty({ mode: "tty", colors: false });
        const logger = Logger.make((options) => {
          pretty.log(options);
          if (String(options.message).startsWith(DATABASE_MIGRATION_PROGRESS_MESSAGE)) {
            steps.push(Ref.getUnsafe(current));
            loggedSteps.push(databaseMigrationProgress(output.slice(-4_000)));
          }
        });
        assert.deepStrictEqual(
          yield* runMigrations().pipe(
            Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
            Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
            Effect.provideService(Console.Console, {
              ...globalThis.console,
              log: (...args) => {
                output += `${NodeUtil.format(...args)}\n`;
              },
            }),
          ),
          upstreamAdditions,
        );
        assert.deepStrictEqual(
          steps,
          upstreamAdditions.map((_, index) => ({
            current: index + 1,
            total: upstreamAdditions.length,
          })),
        );
        assert.deepStrictEqual(loggedSteps, steps);
        assert.isNull(yield* Ref.get(current));
        assert.deepStrictEqual(
          yield* runMigrations().pipe(
            Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
          ),
          [],
        );
        assert.isNull(yield* Ref.get(current));
        assert.deepStrictEqual(yield* history, migrationManifest);
        assert.isAbove(yield* v2TableCount, 0);

        // query_only rejects BEGIN IMMEDIATE, which CLI startup would otherwise take on the live database.
        yield* sql`PRAGMA query_only = ON`;
        assert.deepStrictEqual(yield* runMigrations(), []);
        assert.deepStrictEqual(yield* history, migrationManifest);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("drops the unused correlation index and keeps correlation values", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 55 });
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json
        )
        VALUES (
          'event-1', 'thread', 'thread-1', 0, 'thread.created', '2026-01-01T00:00:00.000Z',
          'command-1', NULL, 'correlation-1', 'client', '{}', '{}'
        )
      `;

      yield* runMigrations();

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'orchestration_events' AND sql IS NOT NULL
      `;
      const indexNames = indexes.map((row) => row.name);
      assert.notInclude(indexNames, "idx_orch_events_correlation_id");
      for (const kept of [
        "idx_orch_events_stream_version",
        "idx_orch_events_stream_sequence",
        "idx_orch_events_command_id",
        "idx_orchestration_events_agent_stream_sequence",
      ]) {
        assert.include(indexNames, kept);
      }
      const events = yield* sql<{ readonly correlation_id: string | null }>`
        SELECT correlation_id FROM orchestration_events WHERE event_id = 'event-1'
      `;
      assert.deepStrictEqual(events, [{ correlation_id: "correlation-1" }]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("runs each new upstream migration once when a 9000+ id is already recorded", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 55 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${MARCODE_RECORDED_ID}, 'MarcodeFutureMigration')
      `;

      // The migrator alone would skip 56-77 here because they sit below the recorded 9000.
      assert.deepStrictEqual(yield* runMigrations(), upstreamAdditions);
      assert.isAbove(yield* v2TableCount, 0);
      assert.deepStrictEqual(yield* history, [
        ...migrationManifest,
        [MARCODE_RECORDED_ID, "MarcodeFutureMigration"],
      ]);
      // A second start has nothing left to run.
      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses to start when another build recorded a different migration at a new id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 55 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${FIRST_UPSTREAM_ADDITION_ID}, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 55 }), []);
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "56_OrchestrationV2 (recorded: FutureMainMigration)");
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([30, 55])("still starts with a site-local migration at id %s", (id) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 55 });
      yield* sql`
        UPDATE effect_sql_migrations SET name = 'SiteLocalMigration' WHERE migration_id = ${id}
      `;

      assert.deepStrictEqual(yield* runMigrations(), upstreamAdditions);
      assert.isAbove(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("only checks and applies migrations within the requested limit", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 55 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (57, 'SiteLocalMigration'), (${MARCODE_RECORDED_ID}, 'NewerMigration')
      `;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 55 }), []);
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 56 }), [
        [56, "OrchestrationV2"],
      ]);
      const before = yield* history;
      const exit = yield* Effect.exit(runMigrations({ toMigrationInclusive: 57 }));
      assert.isTrue(Exit.isFailure(exit));
      assert.include(
        String(exit),
        "57_RemoveRedundantProjectionIndexes (recorded: SiteLocalMigration)",
      );
      assert.notInclude(String(exit), "58_ScheduledTaskWebhooks");
      assert.deepStrictEqual(yield* history, before);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
  it.effect("keeps the migrations that finished before a later one failed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 82 });
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_item_counts (thread_id TEXT)`;

      const current = yield* Ref.make<Progress | null>(null);
      const exit = yield* Effect.exit(
        runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => id <= 85),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("reapplies peer link migrations whose ledger rows are missing", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 73 });
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id BETWEEN 71 AND 73`;

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id >= 71),
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("still starts after a newer build recorded a later V2 migration", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${Math.max(...migrationManifest.map(([id]) => id)) + 1}, 'NewerV2Migration')
      `;

      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

// Upstream files 033-054 were renamed on the fork; later files retain upstream numbers.
it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files = (yield* fs.readDirectory(path.join(import.meta.dirname, "Migrations"))).flatMap(
      (name) => {
        const match = /^(\d+)_(\w+)\.ts$/.exec(name);
        if (!match) return [];
        const fileId = Number(match[1]);
        return [
          [
            fileId >= 55 && match[2] !== "ProjectionThreadsAutoSettleDisabledAt"
              ? fileId + 1
              : fileId,
            match[2],
          ] as const,
        ];
      },
    );
    assert.deepStrictEqual(
      files.toSorted(([a], [b]) => a - b),
      migrationManifest.filter(([id]) => id < 9000),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
