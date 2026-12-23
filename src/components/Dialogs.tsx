import { closeDialog } from "../state/actions";
import { type Dialog, useProject, useServer, useStore } from "../state/store";
import { AddProjectDialog } from "./AddProjectDialog";
import { CommandDialog } from "./CommandDialog";
import { DeleteCommandDialog, RemoveProjectDialog, RenameProjectDialog } from "./ProjectDialogs";
import { EndProcessDialog } from "./EndProcessDialog";
import {
  AddServiceDialog,
  RemoveServerDialog,
  RemoveServiceDialog,
  RestartServiceDialog,
  ServerDialog,
} from "./ServerDialogs";
import { RemoveSiteDialog, SiteDialog } from "./SiteDialogs";
import { SettingsDialog } from "./SettingsDialog";
import { ShortcutsDialog } from "./ShortcutsDialog";

export function Dialogs() {
  const dialog = useStore((s) => s.dialog);
  if (dialog === null) return null;
  if (dialog.kind === "shortcuts") return <ShortcutsDialog onClose={closeDialog} />;
  if (dialog.kind === "settings") return <SettingsDialog onClose={closeDialog} />;
  if (dialog.kind === "end-process") {
    const { entry, otherPorts } = dialog;
    return <EndProcessDialog entry={entry} otherPorts={otherPorts} onClose={closeDialog} />;
  }
  if (dialog.kind === "add-project") {
    return <AddProjectDialog inspection={dialog.inspection} onClose={closeDialog} />;
  }
  if ("siteId" in dialog) return <DialogForSite dialog={dialog} />;
  if ("projectId" in dialog) return <ProjectDialog dialog={dialog} />;
  return <DialogForServer dialog={dialog} />;
}

function DialogForSite({ dialog }: { dialog: Extract<Dialog, { siteId: string | null }> }) {
  const site = useStore((s) => s.sites.find((item) => item.id === dialog.siteId));
  if (dialog.kind === "site") {
    if (!site && dialog.siteId !== null) return null;
    return <SiteDialog site={site ?? null} onClose={closeDialog} />;
  }
  return site ? <RemoveSiteDialog site={site} onClose={closeDialog} /> : null;
}

function DialogForServer({ dialog }: { dialog: Extract<Dialog, { serverId: string | null }> }) {
  const server = useServer(dialog.serverId);
  if (dialog.kind === "server") {
    if (!server && dialog.serverId !== null) return null;
    return <ServerDialog server={server ?? null} onClose={closeDialog} />;
  }
  if (!server) return null;
  const common = { server, onClose: closeDialog };
  switch (dialog.kind) {
    case "remove-server":
      return <RemoveServerDialog {...common} />;
    case "add-service":
      return <AddServiceDialog {...common} />;
    case "remove-service":
      return <RemoveServiceDialog {...common} unit={dialog.unit} />;
    case "restart-service":
      return <RestartServiceDialog {...common} unit={dialog.unit} />;
  }
}

function ProjectDialog({ dialog }: { dialog: Extract<Dialog, { projectId: string }> }) {
  const project = useProject(dialog.projectId);
  if (!project) return null;
  const common = { project, onClose: closeDialog };
  switch (dialog.kind) {
    case "rename-project":
      return <RenameProjectDialog {...common} />;
    case "remove-project":
      return <RemoveProjectDialog {...common} />;
    case "command": {
      const command = project.commands.find((item) => item.id === dialog.commandId) ?? null;
      if (command === null && dialog.commandId !== null) return null;
      return <CommandDialog {...common} command={command} />;
    }
    case "delete-command": {
      const command = project.commands.find((item) => item.id === dialog.commandId);
      return command ? <DeleteCommandDialog {...common} command={command} /> : null;
    }
  }
}
