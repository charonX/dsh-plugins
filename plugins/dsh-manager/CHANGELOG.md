# @charonx/dsh-manager

## 0.3.0

### Minor Changes

- Evolve Steward into a multi-Bot workbench (`Bots`): support per-Bot independent Root Sessions, `persona`, `cwd`, `modelOverride`, isolated/shared/none memory (`MEMORY.md`), Bot-scoped dispatch bridge (`steward_spawn_session`/`session_send`/`session_stop`/`report_back`), and proactive IM delivery via `dshIm.describeConversation` + `dshIm.send` with Weixin quick pairing UI.

## 0.2.0

### Minor Changes

- a04dcd1: Rebuild the steward hub around one anchored main Session: attach it to the Workspace at its cwd so IM session binding can adopt it, make the memory root and the pinned session configurable from config or the panel, and retire the executor, board, flow, and ticket surfaces.
