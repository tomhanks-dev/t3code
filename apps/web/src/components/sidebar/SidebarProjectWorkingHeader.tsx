import { T, useGT, plural, part } from "gt-react";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { sidebarFolderRowId } from "./SidebarProjectFolderHeader";

export function sidebarProjectWorkingRowId(projectKey: string) {
  return `project-working:${projectKey}`;
}

export function SidebarProjectWorkingHeader(props: {
  projectKey: string;
  projectName: string;
  count: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const gt = useGT();
  const { count } = props;
  return (
    <li className="list-none ps-6">
      <CollapsibleSectionHeader
        size="default"
        data-sidebar-row={sidebarProjectWorkingRowId(props.projectKey)}
        data-sidebar-parent={sidebarFolderRowId(props.projectKey)}
        aria-label={gt`Working in ${{ project: props.projectName }}, ${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}`}
        expanded={props.expanded}
        onClick={props.onToggle}
        accessory={<span className="font-normal tabular-nums">{props.count}</span>}
      >
        <T>Working</T>
      </CollapsibleSectionHeader>
    </li>
  );
}
