import { bindings, defineConfig, exports } from "cf/config";

const domains = process.env.WORKER_DOMAIN
  ? process.env.WORKER_DOMAIN.split(",")
      .map((d) => d.trim())
      .filter(Boolean)
  : undefined;

const sharesBinding = process.env.SHARE_KV_ID
  ? bindings.kv({ id: process.env.SHARE_KV_ID })
  : undefined;

const syncR2Binding = process.env.SYNC_R2_BUCKET
  ? bindings.r2({ name: process.env.SYNC_R2_BUCKET })
  : undefined;

const syncAllowedVaults = process.env.SYNC_ALLOWED_VAULTS
  ? bindings.text(process.env.SYNC_ALLOWED_VAULTS)
  : undefined;

const syncAllowOpen = process.env.SYNC_ALLOW_OPEN
  ? bindings.text(process.env.SYNC_ALLOW_OPEN)
  : undefined;

export default defineConfig({
  worker: {
    name: "excalidraw-multi",
    compatibilityDate: "2026-10-01",
    entrypoint: "./worker/index.js",
    workersDev: !domains,
    previewUrls: false,
    ...(domains ? { domains } : {}),
    exports: {
      BoardBridge: exports.durableObject({ storage: "sqlite" }),
      WorkspaceSync: exports.durableObject({ storage: "sqlite" }),
    },
    env: {
      ASSETS: bindings.assets(),
      BOARD_BRIDGE: bindings.durableObject({
        worker: "excalidraw-multi",
        exportName: "BoardBridge",
      }),
      WORKSPACE_SYNC: bindings.durableObject({
        worker: "excalidraw-multi",
        exportName: "WorkspaceSync",
      }),
      ...(sharesBinding ? { SHARES: sharesBinding } : {}),
      ...(syncR2Binding ? { SYNC_R2: syncR2Binding } : {}),
      ...(syncAllowedVaults ? { SYNC_ALLOWED_VAULTS: syncAllowedVaults } : {}),
      ...(syncAllowOpen ? { SYNC_ALLOW_OPEN: syncAllowOpen } : {}),
    },
    assets: {
      htmlHandling: "auto-trailing-slash",
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*", "/mcp", "/mcp/*"],
    },
  },
});
