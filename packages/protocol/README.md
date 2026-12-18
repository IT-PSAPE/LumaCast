# @lumacast/protocol

Cast's typed IPC contracts and runtime decoders for IPC, persisted values,
bundles, backups and agent actions.

## Add a decoder

Place it in the matching `codecs-*.ts` module and export it from
`codecs.ts`. Reject unknown fields and bound untrusted inputs. Report the
boundary, operation and field path through `CodecError`.

Agent action schemas and bindings must match the action registry in
`@lumacast/commands`. Keep all exports process-neutral.
