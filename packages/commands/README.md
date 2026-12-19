# @lumacast/commands

The shared registry for keyboard shortcuts, native menu commands and agent
actions. The package is process-neutral.

## Add an action

1. Add its ID in `src/action-ids.ts` and metadata in the matching
   `action-metadata-*.ts` file.
2. Add the parameter schema and binding in `@lumacast/protocol`.
3. Map shortcuts or menu commands to the action where applicable.

Choose the risk class carefully. It controls the agent's confirmation behavior.
