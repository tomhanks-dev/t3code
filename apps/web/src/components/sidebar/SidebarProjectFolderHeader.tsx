import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import { ChevronDownIcon, PinIcon, PlusIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { memo, useState } from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { contextMenuSourceOf } from "../../contextMenuSource";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderSummary, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import {
  SidebarProjectStatus,
  SidebarProjectStatusBreakdown,
  useSidebarProjectStatusLabel,
} from "./SidebarProjectStatus";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const PROJECT_DRAG_TYPE = "application/x-t3-project-folder";

function folderSection(group: SidebarProjectSnapshot) {
  return group.archived ? "archived" : group.pinned ? "pinned" : "open";
}

/** The folder's sidebar tree row; its thread rows name it as their parent. */
export function sidebarFolderRowId(projectKey: string) {
  return `folder:${projectKey}`;
}

export const SidebarProjectFolderHeader = memo(function SidebarProjectFolderHeader(props: {
  group: SidebarProjectSnapshot;
  collapsed: boolean;
  threads: readonly EnvironmentThreadShell[];
  onDragProject: ((key: string | null) => void) | undefined;
  draggedProject: SidebarProjectSnapshot | undefined;
  onDropProject: (group: SidebarProjectSnapshot) => void;
  onToggle: (group: SidebarProjectSnapshot) => void;
  onNewThread: (group: SidebarProjectSnapshot) => void;
  onContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const { group, collapsed, threads } = props;
  const [dragOver, setDragOver] = useState(false);
  const canDrop =
    props.onDragProject &&
    props.draggedProject &&
    props.draggedProject !== group &&
    folderSection(props.draggedProject) === folderSection(group);
  if (dragOver && !canDrop) setDragOver(false);
  const rowId = sidebarFolderRowId(group.projectKey);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const summary = resolveSidebarFolderSummary(
    threads.map((thread) => ({
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        localLastVisitedAtById[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
      ),
    })),
  );
  const status = useSidebarProjectStatusLabel(summary);
  return (
    <li
      data-testid="sidebar-project-folder"
      className="group/project-folder relative mt-2 list-none first:mt-0"
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-sidebar-row={rowId}
              data-project-folder={group.projectKey}
              aria-expanded={!collapsed}
              aria-label={gt`${{ project: group.displayName }}, ${{ status }}`}
              draggable={!!props.onDragProject}
              onDragStart={(event) => {
                event.dataTransfer.setData(PROJECT_DRAG_TYPE, "");
                event.dataTransfer.effectAllowed = "move";
                props.onDragProject?.(group.projectKey);
              }}
              onDragEnd={() => props.onDragProject?.(null)}
              onDragOver={(event) => {
                if (!canDrop || !event.dataTransfer.types.includes(PROJECT_DRAG_TYPE)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setDragOver(true);
              }}
              onDragLeave={(event) => {
                if (
                  event.relatedTarget instanceof Node &&
                  event.currentTarget.contains(event.relatedTarget)
                )
                  return;
                setDragOver(false);
              }}
              onDrop={(event) => {
                if (!canDrop || !event.dataTransfer.types.includes(PROJECT_DRAG_TYPE)) return;
                event.preventDefault();
                setDragOver(false);
                props.onDropProject(group);
              }}
              data-thread-move-over={dragOver ? "" : undefined}
              onClick={() => props.onToggle(group)}
              onContextMenu={(event) => {
                event.preventDefault();
                props.onContextMenu(
                  group,
                  { x: event.clientX, y: event.clientY },
                  contextMenuSourceOf(event),
                );
              }}
              className="flex h-8 w-full cursor-pointer [&[draggable=true]]:cursor-grab items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-thread-move-over:bg-sidebar-row-hover data-thread-move-over:ring-1 data-thread-move-over:ring-inset data-thread-move-over:ring-primary/70"
            >
              <ProjectFavicon
                project={group}
                fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
                className="pointer-events-none size-4 shrink-0"
              />
              <span
                className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground/90"
                dir={textDirection(group.displayName)}
              >
                {group.displayName}
              </span>
              {group.pinned ? (
                <PinIcon
                  aria-label={gt`Pinned`}
                  role="img"
                  className="size-3 shrink-0 text-sidebar-muted-foreground"
                />
              ) : null}
              {summary.total > 0 ? <SidebarProjectStatus summary={summary} /> : null}
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  "size-3 shrink-0 text-sidebar-muted-foreground transition-transform group-hover/project-folder:invisible group-focus-within/project-folder:invisible pointer-coarse:invisible",
                  collapsed && "-rotate-90",
                )}
              />
            </button>
          }
        />
        <TooltipPopup side="right">
          <div className="max-w-xs break-words font-medium">{group.displayName}</div>
          <SidebarProjectStatusBreakdown summary={summary} />
        </TooltipPopup>
      </Tooltip>

      <span className="absolute inset-y-0 right-0.5 flex items-center opacity-0 group-focus-within/project-folder:opacity-100 group-hover/project-folder:opacity-100 pointer-coarse:opacity-100">
        <SharedTooltipTrigger
          render={
            <Button
              data-sidebar-action-for={rowId}
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`New thread in ${{ project: group.displayName }}`}
              onClick={() => props.onNewThread(group)}
            />
          }
          label={
            <>
              <T>
                New thread in <Var>{group.displayName}</Var>
              </T>
            </>
          }
        >
          <PlusIcon aria-hidden />
        </SharedTooltipTrigger>
      </span>
    </li>
  );
});
