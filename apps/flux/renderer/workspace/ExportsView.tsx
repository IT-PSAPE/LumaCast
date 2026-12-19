import { Badge, Progress, Button } from "@lumacast/ui";
import { useApp } from "./app-context";

const STATUS_TONE: Record<string, "brand" | "success" | "warning" | "error" | "neutral"> = {
  queued: "neutral",
  running: "brand",
  completed: "success",
  failed: "error",
  cancelled: "warning",
};

export function ExportsView() {
  const { state, run, safe } = useApp();
  return (
    <div className="flex flex-col gap-1 overflow-auto p-6">
      <h1 className="text-label-sm">Exports</h1>
      <p className="text-tertiary">Recent edited copies and batch progress from this session.</p>
      {!state.jobs.length && (
        <p className="py-12 text-tertiary">Select photos, then choose Export to create your first batch.</p>
      )}
      {state.jobs.map((job) => (
        <article className="flex flex-col gap-2 border-b border-primary py-5" key={job.id}>
          <div className="flex items-center gap-2">
            <strong>
              {job.total} photo{job.total === 1 ? "" : "s"}
            </strong>
            <Badge size="md" tone={STATUS_TONE[job.status] ?? "neutral"} className="capitalize">{job.status}</Badge>
            <span className="flex-1" />
            {["queued", "running"].includes(job.status) && (
              <Button size="md" onClick={() => safe(() => run("cancel_export_job", { id: job.id }))}>
                Cancel
              </Button>
            )}
          </div>
          <Progress size="sm" max={job.total} value={job.done} label={`Export progress, ${job.done} of ${job.total}`} />
          <p className="text-tertiary text-body-sm">
            {job.done} / {job.total} processed · {job.errors.length} error(s)
          </p>
          {job.outputs.map((p) => (
            <p className="text-body-sm [overflow-wrap:anywhere] text-success" key={p}>
              {p}
            </p>
          ))}
          {job.errors.map((e, i) => (
            <p className="select-text text-body-sm [overflow-wrap:anywhere] text-error" key={i}>
              {e.message}
            </p>
          ))}
        </article>
      ))}
    </div>
  );
}
