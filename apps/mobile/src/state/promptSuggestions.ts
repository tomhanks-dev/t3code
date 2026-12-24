import { WS_METHODS } from "@t3tools/contracts/rpc";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { connectionAtomRuntime } from "../connection/runtime";

export const generatePromptSuggestion = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:prompt-suggestion:generate",
  tag: WS_METHODS.promptSuggestionGenerate,
});
