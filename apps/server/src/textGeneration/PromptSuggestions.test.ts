import type {
  ProjectionRecords,
  ProjectionRecordField,
} from "../orchestration-v2/ProjectionStore.ts";
import { describe, expect, it, vi } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2AppThread,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Settings from "../serverSettings.ts";
import * as Generation from "./TextGeneration.ts";
import * as Suggestions from "./PromptSuggestions.ts";

const threadId = ThreadId.make("suggestions-thread");
const runId = RunId.make("suggestions-run");
const input = { threadId, runId };

function user(text: string, ordinal: number, id = runId) {
  return {
    type: "user_message",
    runId: id,
    createdBy: "user",
    status: "completed",
    text,
    ordinal,
  } as Extract<OrchestrationV2TurnItem, { type: "user_message" }>;
}

function answer(text: string, ordinal: number, id = runId) {
  return {
    type: "assistant_message",
    runId: id,
    status: "completed",
    streaming: false,
    text,
    ordinal,
  } as Extract<OrchestrationV2TurnItem, { type: "assistant_message" }>;
}

function fixture(
  generate?: Generation.TextGeneration["Service"]["generatePromptSuggestion"],
  native = false,
) {
  let shell = {
    latestRunId: runId,
    activeRunId: null,
    pendingRuntimeRequest: null,
  } as OrchestrationV2ThreadShell;
  let status: OrchestrationV2Run["status"] = "completed";
  const turnItems = [
    user("Implement CSV export.", 0),
    answer("I can finish the export next. Shall I proceed?", 1),
  ];
  const generation = vi.fn(
    generate ??
      (() => Effect.succeed({ suggestion: "Continue implementing the export, then verify it." })),
  );
  const records = vi.fn(() =>
    Effect.succeed<ProjectionRecords<ProjectionRecordField>>({
      attempts: [],
      nodes: [],
      subagents: [],
      providerSessions: [],
      providerThreads: [],
      providerTurns: [],
      runtimeRequests: [],
      plans: [],
      turnItems,
      checkpointScopes: [],
      checkpoints: [],
      contextHandoffs: [],
      contextTransfers: [],
      thread: { projectId: ProjectId.make("project") } as OrchestrationV2AppThread,
      runs: [{ id: runId, status }] as OrchestrationV2Run[],
      messages: [],
    }),
  );
  const layer = Layer.effect(
    Suggestions.PromptSuggestions,
    Suggestions.make(
      { getThreadShell: () => Effect.sync(() => shell), getThreadRecords: records },
      { generatePromptSuggestion: generation },
    ),
  ).pipe(
    Layer.provide([NodeServices.layer, Settings.layerTest({ promptSuggestionsEnabled: native })]),
  );
  return {
    layer,
    generation,
    turnItems,
    setShell: (next: Partial<OrchestrationV2ThreadShell>) => {
      shell = { ...shell, ...next };
    },
    setStatus: (next: typeof status) => {
      status = next;
    },
  };
}

describe("prompt suggestions", () => {
  it.effect("uses conversation context and shares one generation per completed turn", () => {
    const f = fixture();
    return Effect.gen(function* () {
      const service = yield* Suggestions.PromptSuggestions;
      const results = yield* Effect.all([service.generate(input), service.generate(input)], {
        concurrency: "unbounded",
      });
      expect(results[0]).toEqual({
        suggestion: "Continue implementing the export, then verify it.",
      });
      expect(results[1]).toEqual(results[0]);
      expect(yield* service.generate(input)).toEqual(results[0]);
      expect(f.generation).toHaveBeenCalledTimes(1);
      const request = f.generation.mock.calls[0]![0];
      expect(request.projectId).toBe(ProjectId.make("project"));
      expect(request.context).toContain("Implement CSV export.");
      expect(request.context).toContain("Shall I proceed?");
      expect(request.modelSelection).toEqual(DEFAULT_SERVER_SETTINGS.textGenerationModelSelection);
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("keeps the latest steer and answer when progress fills the message window", () => {
    const f = fixture();
    const earlierRunId = RunId.make("installer-run");
    f.turnItems.splice(
      0,
      f.turnItems.length,
      user("Update the installer.", 0, earlierRunId),
      answer("The installer is updated.", 1, earlierRunId),
      user("Delete the archives.", 2),
      user("Actually, just check for duplicates.", 3),
      ...Array.from({ length: 12 }, (_, i) => ({
        ...answer("Checking files.", i + 4),
        phase: "commentary" as const,
      })),
      { ...answer("I can prepare a report.", 16), phase: "final_answer" },
      { ...answer("Background job finished.", 17), delivery: "async" },
      { ...answer("", 18), status: "cancelled" },
    );
    return Effect.gen(function* () {
      const service = yield* Suggestions.PromptSuggestions;
      yield* service.generate(input);
      const { context } = f.generation.mock.calls[0]![0];
      expect(context).toContain("just check for duplicates");
      expect(context).toContain("I can prepare a report.");
      expect(context).not.toMatch(/installer|Delete|Checking files|Background job/);
    }).pipe(Effect.provide(f.layer));
  });

  it.effect.each([
    { reason: "unanswered", tail: [user("Hold off while I review.", 2)] },
    {
      reason: "unread",
      tail: [
        { ...user("Hold off while I review.", 2), status: "pending" as const },
        answer("Shall I run the export?", 3),
      ],
    },
  ])("does not reuse a reply for an $reason steer", ({ tail }) => {
    const f = fixture();
    f.turnItems.push(...tail);
    return Effect.gen(function* () {
      const service = yield* Suggestions.PromptSuggestions;
      expect(yield* service.generate(input)).toEqual({ suggestion: "" });
      expect(f.generation).not.toHaveBeenCalled();
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("does not bill the configured model for a client using native suggestions", () => {
    const f = fixture(undefined, true);
    return Effect.gen(function* () {
      const service = yield* Suggestions.PromptSuggestions;
      expect(yield* service.generate(input)).toEqual({ suggestion: "" });
      expect(f.generation).not.toHaveBeenCalled();
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("suppresses stale, running, rolled-back, and pending-request turns", () => {
    const f = fixture();
    return Effect.gen(function* () {
      const service = yield* Suggestions.PromptSuggestions;
      f.setShell({ activeRunId: RunId.make("new-run") });
      expect(yield* service.generate(input)).toEqual({ suggestion: "" });
      f.setShell({ activeRunId: null, latestRunId: RunId.make("new-run") });
      expect(yield* service.generate(input)).toEqual({ suggestion: "" });
      f.setShell({
        activeRunId: null,
        latestRunId: runId,
        pendingRuntimeRequest: { kind: "user_input" } as NonNullable<
          OrchestrationV2ThreadShell["pendingRuntimeRequest"]
        >,
      });
      expect(yield* service.generate(input)).toEqual({ suggestion: "" });
      f.setShell({ pendingRuntimeRequest: null });
      f.setStatus("rolled_back");
      expect(yield* service.generate(input)).toEqual({ suggestion: "" });
      expect(f.generation).not.toHaveBeenCalled();
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("discards a generation that finishes after a new turn starts", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const f = fixture(() =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(finish)),
          Effect.as({ suggestion: "Continue." }),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* Suggestions.PromptSuggestions;
        const pending = yield* service.generate(input).pipe(Effect.forkChild);
        yield* Deferred.await(started);
        f.setShell({ activeRunId: RunId.make("new-run") });
        yield* Deferred.succeed(finish, undefined);
        expect(yield* Fiber.join(pending)).toEqual({ suggestion: "" });
      }).pipe(Effect.provide(f.layer));
    }),
  );
});
