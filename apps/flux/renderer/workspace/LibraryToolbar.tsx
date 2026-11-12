import { Search } from "lucide-react";
import { Select, TextField, Toolbar } from "@lumacast/ui";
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
          <h1 className="max-w-[350px] truncate text-xs font-medium max-[1000px]:max-w-[160px]">
            {section === "all" ? "All photos" : section === "favorites" ? "Favorites" : section.split(/[\\/]/).pop()}
          </h1>
          <span className="text-tertiary label-xs">
            {count} photo{count === 1 ? "" : "s"}
            {selectionCount ? ` · ${selectionCount} selected` : ""}
          </span>
        </div>
      </Toolbar.Start>
      {/* The controls keep their width and the title yields (it truncates): equal flex shares clipped the search field in narrow windows. */}
      <Toolbar.End className="flex-none">
        <TextField
          className="w-40 max-[1200px]:w-28"
          size="sm"
          type="search"
          icon={<Search size={13} />}
          label="Search photos"
          labelPlacement="hidden"
          placeholder="Search photos"
          value={query}
          onValueChange={(value) => ui.set({ query: value })}
        />
        <Select
          className="w-28 max-[1200px]:w-24"
          size="sm"
          label="Sort photos"
          labelPlacement="hidden"
          value={sort}
          onValueChange={(value) => ui.set({ sort: value })}
          options={[
            { value: "name", label: "Name" },
            { value: "date", label: "Newest" },
            { value: "rating", label: "Rating" },
          ]}
        />
        <Select
          className="w-28 max-[1200px]:w-24"
          size="sm"
          label="Minimum rating"
          labelPlacement="hidden"
          value={minRating}
          onValueChange={(value) => ui.set({ minRating: value })}
          options={[
            { value: 0, label: "All ratings" },
            ...[1, 2, 3, 4, 5].map((n) => ({ value: n, label: `${n}+ stars` })),
          ]}
        />
      </Toolbar.End>
    </Toolbar>
  );
}
