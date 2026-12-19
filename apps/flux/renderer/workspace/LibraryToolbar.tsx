import { MagnifyingGlass } from '@phosphor-icons/react';
import { Select, TextField, Toolbar, Field, Label } from "@lumacast/ui";
import { useUi, useUiStore } from "../store/ui-store";
import { useApp } from "./app-context";

export function LibraryToolbar() {
  const ui = useUiStore();
  const { library } = useApp();
  const section = useUi((s) => s.section);
  const query = useUi((s) => s.query);
  const sort = useUi((s) => s.sort);
  const minRating = useUi((s) => s.minRating);
  const selectionCount = useUi((s) => s.selection.length);
  const count = library.photos.length;
  return (
    <Toolbar size="sm" label="Library" variant="bordered" className="max-[1200px]:gap-1.5">
      <Toolbar.Start>
        <div>
          <h1>
            <Label.sm tone="primary" className="max-w-width-md max-[1000px]:max-w-width-xs">
              {section === "all" ? "All photos" : section === "favorites" ? "Favorites" : section.split(/[\\/]/).pop()}
            </Label.sm>
          </h1>
          <span className="text-tertiary text-label-sm">
            {count} photo{count === 1 ? "" : "s"}
            {selectionCount ? ` · ${selectionCount} selected` : ""}
          </span>
        </div>
      </Toolbar.Start>
      {/* The controls keep their width and the title yields (it truncates): equal flex shares clipped the search field in narrow windows. */}
      <Toolbar.End className="flex-none">
        <Field labelPlacement="hidden">
          <Field.Label>Search photos</Field.Label>
          <TextField
            className="w-width-xs max-[1200px]:w-28"
            size="sm"
            type="search"
            placeholder="Search photos"
            value={query}
            onValueChange={(value) => ui.set({ query: value })}
          >
            <span className="order-first flex shrink-0 items-center text-tertiary"><MagnifyingGlass size={13} /></span>
          </TextField>
        </Field>
        <Field labelPlacement="hidden">
          <Field.Label>Sort photos</Field.Label>
          <Select
            className="w-28 max-[1200px]:w-24"
            size="sm"
            value={sort}
            onValueChange={(value) => ui.set({ sort: value })}
          >
            <Select.Option value="name">Name</Select.Option>
            <Select.Option value="date">Newest</Select.Option>
            <Select.Option value="rating">Rating</Select.Option>
          </Select>
        </Field>
        <Field labelPlacement="hidden">
          <Field.Label>Minimum rating</Field.Label>
          <Select
            className="w-28 max-[1200px]:w-24"
            size="sm"
            value={minRating}
            onValueChange={(value) => ui.set({ minRating: value })}
          >
            {[
            { value: 0, label: "All ratings" },
            ...[1, 2, 3, 4, 5].map((n) => ({ value: n, label: `${n}+ stars` })),
          ].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
          </Select>
        </Field>
      </Toolbar.End>
    </Toolbar>
  );
}
