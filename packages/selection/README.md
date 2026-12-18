# @lumacast/selection

Shared collection selection and reordering. IDs are strings and callers own
resource mutations and authoritative state.

## Selection

Use `useMultiSelection` for transient state or `resolveSelection` for
controlled state. Ranges follow visible order. Pass selectable IDs to preserve
valid selections hidden by filters or collapsed groups.

`resolveActionIds` targets the selection when the clicked row is selected,
otherwise just that row. `runSelectionActions` stops on the first failure and
returns the remaining IDs for recovery.

## Reordering

`moveSelectedIds` takes a destination row index. `moveSelectionToGap` takes a
gap in the original list. Both preserve the selected members' relative order.
