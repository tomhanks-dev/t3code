import { useEffect } from "react";
import type { ScopedProjectRef, SidebarProfilesDocument } from "@t3tools/contracts";
import {
  GENERAL_PROFILE_ID,
  sidebarProfileForProject,
} from "@t3tools/client-runtime/sidebar-profiles";
import { Atom } from "effect/reactivity";
import { appAtomRegistry } from "./atom-registry";

export const activeSidebarProfileAtom = Atom.make(GENERAL_PROFILE_ID).pipe(Atom.keepAlive);
export function selectMobileSidebarProfile(id: string) {
  appAtomRegistry.set(activeSidebarProfileAtom, id);
}
export function useMobileProfileRouteSelection(
  document: SidebarProfilesDocument,
  project: ScopedProjectRef | null,
  navigation: { key: string; focused: boolean },
) {
  const { key, focused } = navigation;
  const environmentId = project?.environmentId;
  const projectId = project?.projectId;
  const owner =
    document.enabled && environmentId && projectId
      ? sidebarProfileForProject(document, { environmentId, projectId })
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- route identity or ownership changes reveal its profile without following background preference refreshes
  useEffect(() => {
    if (owner && environmentId && projectId && key && focused) selectMobileSidebarProfile(owner);
  }, [owner, environmentId, projectId, key, focused]);
}
