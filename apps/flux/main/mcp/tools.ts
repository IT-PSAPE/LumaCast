// The agent tool registry: the folder-root check every path argument must
// pass, and the edit/inspect/export tools and resources that call the same
// Commands the UI uses. The loopback HTTP transport that serves it (bearer
// token, 127.0.0.1 only, no browser origins) is in ./server.ts.
import { editingGuide, editingInstructions } from "./editing-guide";
import { lensDatabaseInfo } from "@lumacast/photo-imaging";
import { importFormats } from "@lumacast/photo-model";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
  McpError,
  ErrorCode,
} from "@modelcontextprotocol/sdk/types.js";
import { Commands, exportSchema } from "@lumacast/photo-library";
import {
  patchSchema,
  adjustmentControls,
  metadataPatchSchema,
  MAX_PHOTO_BATCH_SIZE,
  neutralRecipe,
} from "@lumacast/photo-model";

export const MCP_REQUEST_LIMITS = {
  maxBytes: 1_048_576, // Preserve the existing tighter HTTP bound.
  maxBatchMessages: 100,
  // A valid 10k-photo batch can contain several keys per photo; count the whole request.
  maxElements: 100_000,
  maxDepth: 64,
} as const;

export async function assertAllowed(file: string, roots: string[]) {
  const canonical = await realpath(file);
  const allowed = await Promise.all(roots.map((root) => realpath(root)));
  if (
    !allowed.some((root) => {
      const rel = path.relative(root, canonical);
      return (
        rel === "" ||
        (!rel.startsWith(`..${path.sep}`) &&
          rel !== ".." &&
          !path.isAbsolute(rel))
      );
    })
  )
    throw new Error(
      "PATH_DENIED: Choose an allowed folder in Lumaflux agent settings",
    );
  return canonical;
}
const json = (value: unknown) => ({
  content: [
    { type: "text" as const, text: JSON.stringify(value ?? { ok: true }) },
  ],
});
const errorResult = (e: unknown) => ({
  isError: true,
  content: [
    {
      type: "text" as const,
      text: JSON.stringify({
        error: {
          code:
            e instanceof z.ZodError
              ? "INVALID_ARGUMENT"
              : (e as Error).message.split(":")[0] || "ERROR",
          message: (e as Error).message,
        },
      }),
    },
  ],
});
export function createMcpServer(commands: Commands, roots: string[]) {
  const server = new McpServer(
    { name: "lumaflux", version: "0.1.0" },
    {
      capabilities: { resources: { subscribe: true } },
      instructions: editingInstructions,
      maxToolInputElements: MCP_REQUEST_LIMITS.maxElements,
    },
  );
  const id = z.string().min(1);
  const expectedRevision = z.number().int().nonnegative();
  function tool<Shape extends z.ZodRawShape>(
    name: string,
    description: string,
    inputSchema: Shape,
    readOnly: boolean,
    handler: (args: z.infer<z.ZodObject<Shape>>) => Promise<CallToolResult>,
  ) {
    server.registerTool(
      name,
      {
        description,
        inputSchema,
        annotations: {
          readOnlyHint: readOnly,
          destructiveHint: !readOnly,
          idempotentHint: readOnly,
          openWorldHint: false,
        },
      },
      // The SDK's callback type is a conditional over the raw shape that a
      // generic Shape cannot resolve; the cast is confined to this one call and
      // the handler's own argument type stays derived from the schema.
      (async (args: z.infer<z.ZodObject<Shape>>) => {
        try {
          return await handler(args);
        } catch (e) {
          return errorResult(e);
        }
      }) as never,
    );
  }
  tool(
    "get_capabilities",
    "Discover supported formats, edit controls, geometry and revision semantics.",
    {},
    true,
    async () =>
      json({
        formats: importFormats,
        raw: true,
        exportFormats: ["jpeg", "png", "webp"],
        controls: adjustmentControls,
        geometry: {
          rotation: "0–3 quarter turns",
          straighten: "-45–45 degrees",
          crop: "normalized after lens correction/orientation/rotation/flips; null resets",
        },
        lensCorrection: {
          mode: "metadata-matched Lensfun profiles plus manual offsets",
          distortion:
            "-100–100; zero off; automatically keeps frame inside source",
          cornerIllumination: "0–100; compensates dark corners before geometry",
          chromaticAberration:
            "lensRed/lensBlue -100–100; radial channel alignment",
          profiles: lensDatabaseInfo,
        },
        denoising: {
          luminance: "noiseLuminance 0–100",
          color: "noiseColor 0–100",
          method:
            "separable edge-aware bilateral filter before tone and sharpening; zero bypasses",
        },
        photographyGuide: "lumaflux://guides/professional-editing",
        autoAdjust:
          "Measured Light adjustment per image; suggest_adjustments supports referenceId without copying values.",
        rawProcessing:
          "LibRaw camera WB; fixed brightness; 8-bit sRGB editing, no sensor highlight reconstruction.",
        atomicBatch: true,
        mutations:
          "Supply current expectedRevision. Undo/redo also increment revision.",
        maxBatch: MAX_PHOTO_BATCH_SIZE,
      }),
  );
  tool(
    "get_editing_guide",
    "Read the professional photography workflow before editing. Covers RAW, composition, natural tone/color, adaptive reference matching, and visual verification.",
    {},
    true,
    async () => ({ content: [{ type: "text", text: editingGuide }] }),
  );
  server.registerResource(
    "professional-editing",
    "lumaflux://guides/professional-editing",
    {
      mimeType: "text/markdown",
      description: "Image-specific professional photo editing workflow",
    },
    async (uri) => ({ contents: [{ uri: uri.href, text: editingGuide }] }),
  );
  server.registerPrompt(
    "professional-photo-edit",
    {
      description:
        "Develop or reference-match photos with individual analysis and composition review.",
      argsSchema: { request: z.string(), referenceId: z.string().optional() },
    },
    async (a) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              editingGuide +
              "\n\nPhotography request: " +
              a.request +
              (a.referenceId ? "\nReference photo ID: " + a.referenceId : ""),
          },
        },
      ],
    }),
  );
  for (const [name, description, schema, readOnly] of [
    [
      "analyze_photo",
      "Measure the current rendered photo: tone, channel clipping, and color. Pair with get_preview for subject/composition judgment.",
      { id },
      true,
    ],
    [
      "get_lens_match",
      "Inspect camera/lens metadata and available calibrated corrections without editing.",
      { id },
      true,
    ],
    [
      "suggest_adjustments",
      "Analyze an individual photo and propose Light settings. Optional referenceId matches rendered tone rather than copying settings. Inspect candidate using get_preview(patch) before apply_edits.",
      { id, referenceId: id.optional() },
      true,
    ],
    [
      "auto_adjust",
      "Apply measured Light settings with undo. Optional referenceId adapts this photo to reference tone. Color, detail, and composition are preserved; visually review afterward.",
      { id, expectedRevision, referenceId: id.optional() },
      false,
    ],
    [
      "auto_lens_correction",
      "Apply a Lensfun calibration matched to camera/lens/focal metadata, preserving manual offsets. Returns warnings/no-match without guessed correction. Inspect rendered JPEGs for double correction.",
      { id, expectedRevision },
      false,
    ],
  ] as const)
    tool(name, description, schema, readOnly, async (a) =>
      json(await commands.run(name, a, "MCP")),
    );
  tool(
    "get_app_state",
    "Current selection, export jobs and recent activity; use list_photos for paginated library.",
    {},
    true,
    async () => {
      const s = commands.service.state();
      return json({
        selection: s.selection,
        jobs: s.jobs,
        activity: s.activity.slice(0, 30),
        photoCount: s.photos.length,
      });
    },
  );
  tool(
    "list_photos",
    "Search imported photos; excludes full history for compact results.",
    {
      query: z.string().default(""),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(200).default(50),
      favorite: z.boolean().optional(),
    },
    true,
    async (a) => {
      const photos = commands.service
        .state()
        .photos.filter(
          (p) =>
            p.name.toLowerCase().includes(a.query.toLowerCase()) &&
            (a.favorite === undefined || p.favorite === a.favorite),
        );
      return json({
        total: photos.length,
        photos: photos
          .slice(a.offset, a.offset + a.limit)
          .map(({ history, future, ...p }) => p),
      });
    },
  );
  tool(
    "get_photo",
    "Get metadata, current recipe and revision.",
    { id },
    true,
    async (a) => json(commands.service.photo(a.id)),
  );
  tool(
    "get_recipe",
    "Get current nondestructive edit recipe and revision.",
    { id },
    true,
    async (a) => {
      const p = commands.service.photo(a.id);
      return json({ id: p.id, revision: p.revision, recipe: p.recipe });
    },
  );
  tool("get_selection", "Get selected photo IDs.", {}, true, async () =>
    json(commands.service.state().selection),
  );
  tool(
    "import_photos",
    "Import existing files/folders inside configured roots. Originals remain untouched.",
    { paths: z.array(z.string()).min(1).max(500) },
    false,
    async (a) => {
      const paths = await Promise.all(
        a.paths.map((p: string) => assertAllowed(p, roots)),
      );
      return json(await commands.run("import_photos", { paths }, "MCP"));
    },
  );
  for (const [name, description, schema] of [
    [
      "set_selection",
      "Select photo IDs in the desktop gallery.",
      { ids: z.array(id).max(MAX_PHOTO_BATCH_SIZE) },
    ],
    [
      "update_metadata",
      "Set a photo rating or favorite status.",
      { id, ...metadataPatchSchema.shape },
    ],
    [
      "update_photos_metadata",
      "Set a rating or favorite status for photos atomically.",
      { ids: z.array(id).min(1).max(MAX_PHOTO_BATCH_SIZE), ...metadataPatchSchema.shape },
    ],
    [
      "apply_edits",
      "Apply a partial recipe to a photo at its current revision.",
      { id, expectedRevision, patch: patchSchema },
    ],
    [
      "apply_batch_edits",
      "Atomically apply individually reviewed patches. For reference matching, call suggest_adjustments(referenceId) for each image instead of duplicating values. Identical patches are for explicit exact-sync requests. Conflicts change nothing.",
      {
        edits: z
          .array(
            z.object({ id, expectedRevision, patch: patchSchema }).strict(),
          )
          .min(1)
          .max(MAX_PHOTO_BATCH_SIZE),
      },
    ],
    [
      "reset_edits",
      "Reset adjustments and geometry; preserves undo history.",
      { id, expectedRevision },
    ],
    ["undo", "Undo one committed change.", { id, expectedRevision }],
    ["redo", "Redo one undone change.", { id, expectedRevision }],
    [
      "cancel_export_job",
      "Cancel remaining exports; completed files are retained.",
      { id },
    ],
  ] as const)
    tool(name, description, schema, false, async (a) =>
      json(await commands.run(name, a, "MCP")),
    );
  tool(
    "get_preview",
    "Visually inspect current, original, uncropped, or candidate edits without committing. patch is a partial recipe; original resets the base. Use uncropped to plan normalized composition. Returns image plus current revision.",
    {
      id,
      maxDimension: z.number().int().min(64).max(2000).default(1600),
      original: z.boolean().default(false),
      uncropped: z.boolean().default(false),
      patch: patchSchema.optional(),
    },
    true,
    async (a) => {
      const p = commands.service.photo(a.id);
      const candidate = {
        ...(a.original ? neutralRecipe() : p.recipe),
        ...a.patch,
        ...(a.uncropped ? { crop: null } : {}),
      };
      const bytes = await commands.preview(a.id, candidate, a.maxDimension);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              id: p.id,
              revision: p.revision,
              original: a.original,
              uncropped: a.uncropped,
              candidate: !!a.patch,
            }),
          },
          {
            type: "image",
            data: bytes.toString("base64"),
            mimeType: "image/jpeg",
          },
        ],
      };
    },
  );
  tool(
    "export_photos",
    "Queue full-resolution exports using recipe snapshots. Destination must be an allowed existing folder. Never overwrites files.",
    exportSchema.shape,
    false,
    async (a) => {
      a.directory = await assertAllowed(a.directory, roots);
      return json(await commands.run("export_photos", a, "MCP"));
    },
  );
  tool(
    "get_export_job",
    "Inspect export progress, output paths, and per-image errors.",
    { id },
    true,
    async (a) => json(await commands.run("get_export_job", a, "MCP")),
  );
  server.registerResource(
    "app-state",
    "lumaflux://app/state",
    { mimeType: "application/json" },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          text: JSON.stringify({
            selection: commands.service.state().selection,
            photoCount: commands.service.state().photos.length,
            jobs: commands.service.state().jobs,
          }),
        },
      ],
    }),
  );
  server.registerResource(
    "photo",
    new ResourceTemplate("lumaflux://photos/{id}", { list: undefined }),
    { mimeType: "application/json" },
    async (uri, vars) => ({
      contents: [
        {
          uri: uri.href,
          text: JSON.stringify(commands.service.photo(String(vars.id))),
        },
      ],
    }),
  );
  const subscriptions = new Set<string>();
  server.server.setRequestHandler(SubscribeRequestSchema, async (request) => {
    const uri = request.params.uri;
    if (uri !== "lumaflux://app/state") {
      if (!uri.startsWith("lumaflux://photos/"))
        throw new McpError(ErrorCode.InvalidParams, "Unknown resource");
      commands.service.photo(uri.slice("lumaflux://photos/".length));
    }
    if (subscriptions.size >= 200 && !subscriptions.has(uri))
      throw new McpError(ErrorCode.InvalidParams, "Subscription limit reached");
    subscriptions.add(uri);
    return {};
  });
  server.server.setRequestHandler(UnsubscribeRequestSchema, async (request) => {
    subscriptions.delete(request.params.uri);
    return {};
  });
  const change = () => {
    for (const uri of subscriptions)
      server.server.sendResourceUpdated({ uri }).catch(() => {});
  };
  commands.service.on("change", change);
  const close = server.close.bind(server);
  server.close = async () => {
    commands.service.off("change", change);
    await close();
  };
  return server;
}
