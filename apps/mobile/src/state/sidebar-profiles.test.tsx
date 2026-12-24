import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  applySidebarProfileMutation,
  defaultSidebarProfiles,
} from "@t3tools/client-runtime/sidebar-profiles";
import { expect, it } from "vite-plus/test";

import { appAtomRegistry } from "./atom-registry";
import {
  activeSidebarProfileAtom,
  selectMobileSidebarProfile,
  useMobileProfileRouteSelection,
} from "./sidebar-profile-route";

function BackgroundThread({ focused = true }: { focused?: boolean }) {
  const enabled = applySidebarProfileMutation(defaultSidebarProfiles(), {
    kind: "enable",
    enabled: true,
  });
  const document = applySidebarProfileMutation(enabled, {
    kind: "create",
    profile: { id: "work", name: "Work", icon: "◉", color: "blue" },
  });
  useMobileProfileRouteSelection(
    document,
    {
      environmentId: EnvironmentId.make("host"),
      projectId: ProjectId.make("project"),
    },
    { key: "thread", focused },
  );
  return null;
}
async function mount(ui: ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(() => root.render(ui));
  return {
    async render(next: ReactNode) {
      await act(() => root.render(next));
    },
    async [Symbol.asyncDispose]() {
      await act(() => root.unmount());
      container.remove();
    },
  };
}
it("keeps an explicitly selected profile while a previous thread remains mounted in the background", async () => {
  selectMobileSidebarProfile("general");
  await using screen = await mount(<BackgroundThread />);
  await act(() => selectMobileSidebarProfile("work"));
  await screen.render(<BackgroundThread />);
  expect(appAtomRegistry.get(activeSidebarProfileAtom)).toBe("work");
  await screen.render(<BackgroundThread focused={false} />);
  expect(appAtomRegistry.get(activeSidebarProfileAtom)).toBe("work");
  await screen.render(<BackgroundThread focused />);
  expect(appAtomRegistry.get(activeSidebarProfileAtom)).toBe("general");
});
