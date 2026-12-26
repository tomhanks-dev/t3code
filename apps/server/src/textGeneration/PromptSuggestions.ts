import { PromptSuggestionError, PromptSuggestionInput } from "@t3tools/contracts/promptSuggestion";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Schema from "effect/Schema";
import * as Exit from "effect/Exit";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "./TextGeneration.ts";

export class PromptSuggestions extends Context.Service<
  PromptSuggestions,
  {
    readonly generate: (
      input: PromptSuggestionInput,
    ) => Effect.Effect<{ readonly suggestion: string }, PromptSuggestionError>;
  }
>()("t3/textGeneration/PromptSuggestions") {}

const decodeInput = Schema.decodeEffect(Schema.fromJsonString(PromptSuggestionInput));
const encodeInput = Schema.encodeEffect(Schema.fromJsonString(PromptSuggestionInput));

export const make = Effect.fn("PromptSuggestions.make")(function* (
  threads: Pick<Threads.ThreadManagementService["Service"], "getThreadShell" | "getThreadRecords">,
  generation: Pick<TextGeneration.TextGeneration["Service"], "generatePromptSuggestion">,
) {
  const settings = yield* ServerSettings.ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const cached = yield* Cache.makeWith<
    string,
    { readonly suggestion: string },
    PromptSuggestionError
  >(
    Effect.fn("PromptSuggestions.generateCached")(
      function* (key: string) {
        const input = yield* decodeInput(key);
        const records = yield* threads.getThreadRecords(input.threadId, ["turnItems", "runs"], {
          runIds: [input.runId],
          turnItemRunId: input.runId,
          turnItemTypes: ["user_message", "assistant_message"],
        });
        const run = records.runs.find((run) => run.id === input.runId);
        if (run?.status !== "completed") {
          return { suggestion: "" };
        }
        const items = records.turnItems.filter((item) => item.runId === run.id);
        // A late steer can still be unread when the provider finishes the original request.
        const request = items.findLast((item) => item.type === "user_message");
        if (
          request?.createdBy !== "user" ||
          request.status !== "completed" ||
          !request.text.trim()
        ) {
          return { suggestion: "" };
        }
        // A retried reply can be followed by blank, cancelled drafts.
        const reply = items.findLast(
          (item) =>
            item.type === "assistant_message" &&
            item.delivery !== "async" &&
            !(item.status === "cancelled" && !item.text),
        );
        if (
          reply?.type !== "assistant_message" ||
          reply.ordinal <= request.ordinal ||
          reply.status !== "completed" ||
          reply.streaming ||
          (reply.phase !== undefined && reply.phase !== "final_answer") ||
          !reply.text.trim()
        ) {
          return { suggestion: "" };
        }
        const context = `user: ${request.text.slice(-6000)}\n\nassistant: ${reply.text.slice(-6000)}`;
        const projectSettings = resolveProjectSettings(
          yield* settings.getSettings,
          records.thread.projectId,
        ).settings;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-prompt-suggestion-" });
        const result = yield* generation.generatePromptSuggestion({
          cwd,
          context,
          projectId: records.thread.projectId,
          modelSelection: projectSettings.textGenerationModelSelection,
        });
        const suggestion = result.suggestion.trim();
        return { suggestion: suggestion.length <= 240 ? suggestion : "" };
      },
      Effect.scoped,
      Effect.mapError((cause) => new PromptSuggestionError({ cause })),
    ),
    {
      capacity: 128,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? "1 day" : "30 seconds"),
    },
  );
  return PromptSuggestions.of({
    generate: Effect.fn("PromptSuggestions.generate")(function* (input) {
      const shell = yield* threads
        .getThreadShell(input.threadId)
        .pipe(Effect.mapError((cause) => new PromptSuggestionError({ cause })));
      if (
        shell?.latestRunId !== input.runId ||
        shell.activeRunId !== null ||
        shell.pendingRuntimeRequest !== null
      )
        return { suggestion: "" };
      const { promptSuggestionsEnabled } = yield* settings.getSettings.pipe(
        Effect.mapError((cause) => new PromptSuggestionError({ cause })),
      );
      if (promptSuggestionsEnabled) return { suggestion: "" };
      const result = yield* Cache.get(
        cached,
        yield* encodeInput(input).pipe(
          Effect.mapError((cause) => new PromptSuggestionError({ cause })),
        ),
      );
      const current = yield* threads
        .getThreadShell(input.threadId)
        .pipe(Effect.mapError((cause) => new PromptSuggestionError({ cause })));
      return current?.latestRunId === input.runId &&
        current.activeRunId === null &&
        current.pendingRuntimeRequest === null
        ? result
        : { suggestion: "" };
    }),
  });
});
export const layer = Layer.effect(
  PromptSuggestions,
  Effect.gen(function* () {
    return yield* make(
      yield* Threads.ThreadManagementService,
      yield* TextGeneration.TextGeneration,
    );
  }),
);
