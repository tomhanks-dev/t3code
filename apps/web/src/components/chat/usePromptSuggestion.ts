import { useAtomValue } from "@effect/atom-react";
import { generatePromptSuggestion } from "../../state/promptSuggestions";
import { useAtomCommand } from "../../state/use-atom-command";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { useSyncExternalStore, useEffect, useEffectEvent, useState } from "react";

import type { Thread } from "../../types";
import { useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { offeredPromptSuggestion } from "@t3tools/client-runtime/state/thread-activity-announcement";

// Dismissed suggestions, keyed by environment and run, shared by every mounted composer and kept
// across remounts. Run ids derive from thread ids, which can repeat across environments.
let dismissedKeys: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const subscribeDismissed = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const readDismissed = () => dismissedKeys;
const dismissKey = (environmentId: EnvironmentId, runId: RunId) => `${environmentId}\u0000${runId}`;

/**
 * The suggestion to insert when Tab or the hint accepts it. The hint unmounts a render after
 * typing starts, so a late accept must not prepend the suggestion to a draft that has text.
 */
export function promptSuggestionToAccept(suggestion: string | null, draft: string): string | null {
  return draft.length === 0 ? suggestion : null;
}

/**
 * The provider's predicted next prompt, while the run that produced it is the thread's latest
 * completed run and Escape has not dismissed it.
 */
export function usePromptSuggestion(
  environmentId: EnvironmentId,
  thread: Thread | undefined,
  runs: ReadonlyArray<OrchestrationV2Run>,
): { readonly suggestion: string | null; readonly dismiss: () => void } {
  // Older servers decode the missing setting as false, so true also proves the method exists.
  const enabled = useServerConfigs().get(environmentId)?.settings.promptSuggestionsEnabled === true;
  const { data } = useEnvironmentQuery(
    // A local draft has no run, and so no suggestion, until its first send.
    enabled && thread?.latestRun
      ? orchestrationEnvironment.v2.promptSuggestion({
          environmentId,
          input: { threadId: thread.id },
        })
      : null,
  );
  const dismissed = useSyncExternalStore(subscribeDismissed, readDismissed);
  const runId = thread?.latestRun?.status === "completed" ? thread.latestRun.runId : null;
  const generated = useGeneratedPromptSuggestion(
    environmentId,
    thread?.id ?? null,
    !enabled && runId && !dismissed.has(dismissKey(environmentId, runId)) ? runId : null,
  );
  const offered = enabled
    ? offeredPromptSuggestion(data, thread?.latestRun, runs)
    : generated && runId
      ? { text: generated, runId }
      : null;
  return {
    suggestion:
      offered && !dismissed.has(dismissKey(environmentId, offered.runId)) ? offered.text : null,
    dismiss: () => {
      if (offered === null) return;
      dismissedKeys = new Set(dismissedKeys).add(dismissKey(environmentId, offered.runId));
      for (const listener of listeners) listener();
    },
  };
}

function useGeneratedPromptSuggestion(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
  runId: RunId | null,
) {
  const allowed = useAtomValue(generatePromptSuggestion.permissionAtom(environmentId));
  const generate = useAtomCommand(generatePromptSuggestion, { reportFailure: false });
  const request = useEffectEvent(generate);
  const key = `${environmentId}:${threadId}:${runId}`;
  const [result, setResult] = useState<{ key: string; suggestion: string } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests a suggestion from the destination environment when its completed turn changes
  useEffect(() => {
    if (!allowed || !threadId || !runId) return;
    let cancelled = false;
    void request({ environmentId, input: { threadId, runId } }).then((response) => {
      if (!cancelled && response._tag === "Success")
        setResult({ key, suggestion: response.value.suggestion });
    });
    return () => {
      cancelled = true;
    };
  }, [allowed, environmentId, threadId, runId, key]);
  return allowed && result?.key === key ? result.suggestion : "";
}
