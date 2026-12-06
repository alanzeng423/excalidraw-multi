# excalidraw-multi

Multi-board [Excalidraw](https://excalidraw.com/) hosted on Cloudflare Workers (Static Assets), with:

- **Multiple boards in IndexedDB** — each board is stored independently in the browser with cross-tab sync (`BroadcastChannel`) and single-writer tab locking (`navigator.locks`).
- **Excalidraw-style minimalist UI** — dot-grid canvas, floating island toolbar, transparent SVG board previews, and light/dark mode.
- **Independent English & Chinese Font Selection** — choose Latin/English fonts (Excalifont, Nunito, **Shantell Sans**, **Google Sans**, **Open Sans**, **Playwrite AR Guides**, **Bentham**, etc.) independently from 11 Chinese fonts right in the left style panel: **LXGW WenKai (霞鹜文楷)** (self-hosted), **DengXian (等线)**, **KaiTi (楷体)**, **Songti (宋体)**, **Chill Round (寒蝉全圆体)**, plus 6 Chinese handwriting fonts (**LXGW Yozai 悠哉手写体**, **Jiangxi Zhuokai 江西拙楷**, **Long Cang 龙藏手写体**, **Zhi Mang Xing 志莽行书**, **Ma Shan Zheng 马善政楷书**, **ZCOOL KuaiLe 站酷快乐体**), lazy-loaded via unicode-range `.woff2` subsets.
- **Native Text Box Markdown & Left Style Panel** — toggleable (`MD` switch) Canvas & SVG Markdown rendering directly inside Excalidraw's native text boxes and shape-bound text (`# / ## / ###` headings, `**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, `==highlight==`, `- bullets`, `- [x]` checkboxes, `> quotes`, plus partial inline text color `{c:red}...{/c}` / `{c:#hex}...{/c}` and multi-color highlights `{bg:blue}...{/bg}`), with one-click formatting & color swatches integrated right into Excalidraw's left style panel and keyboard shortcuts (`Ctrl/Cmd+B/I/E`, `Ctrl/Cmd+Shift+X/H`).
- **Canvas Markdown Cards (GFM + KaTeX)** — insert draggable, resizable, arrow-connectable Markdown cards (`+MD` / `Alt+M`) with Preview / Edit / Split modes, interactive task checkboxes, tables, code blocks, and LaTeX math, synced via IndexedDB and WebDAV.
- **Interactive Table Cards** — insert Notion/spreadsheet-style editable tables (`+表格` / `Alt+T`) with click-to-edit cells, `Tab`/`Enter`/arrow navigation, drag-to-resize columns, row/column add & delete, header/striped toggles, per-cell bold/color/fill, smart paste from Excel/Feishu/Markdown tables, one-click Copy as Markdown, plus full PNG/SVG export and homepage SVG thumbnail rendering.
- **Excalidraw Library Persistence & Sync** — persists library items across reloads and tabs in IndexedDB, supports one-click install from [libraries.excalidraw.com](https://libraries.excalidraw.com/), and syncs `library.excalidrawlib` over WebDAV.
- **End-to-End Encrypted Read-Only Share Links** — generates shareable `/share/:id#key=...` links encrypted in-browser with AES-GCM (the decryption key stays in the URL `#fragment` and is never sent to the server), stored in Cloudflare KV with configurable expiration and one-click "Copy to my boards".
- **Zero-Account Personal Cloud Sync (E2EE) + 30-Day Trash + Version History** — Cloudflare Durable Objects (SQLite + WebSocket Hibernation) with optional R2 content-addressed blob offloading, HKDF-derived non-extractable `AES-GCM-256` keys, element-level conflict-free reconciliation, soft-delete Trash (auto-purged after 30 days), and local/cloud board version history snapshots.
- **Frame Presentation Mode & Multi-Page PDF Export** — reorder or hide Frames as slides (`Alt+P`), present fullscreen with smooth zoom transitions, spotlight matte, fading red laser pointer (`L`), slide overview drawer (`G`), and export multi-page Slides PDF or Full-Board PDF client-side with CJK fonts, Markdown, tables, and interactive PDF bookmarks.
- **Cross-Board Global Full-Text Search (`Cmd/Ctrl+K`)** — maintains an automatic IndexedDB full-text index across all board titles, native text/headings, Markdown cards, interactive table cells, and Frame names with highlighted snippets and instant jump-to-element focus.
- **WebDAV Sync** — built-in Cloudflare Worker CORS proxy (`/api/webdav`) with SSRF protection, storing standard `.excalidraw` boards, `library.excalidrawlib`, and an `index.json` manifest (with deletion tombstones) for two-way sync across devices.
- **Complete Menu & Bilingual UI** — includes Canvas Search, Command Palette (`Ctrl/Cmd+/`), Theme Switcher, and persisted `zh-CN` / `en` language toggle.

## Development & Deployment

```bash
npm install
npm run dev              # local dev server
npm run build            # build client + Worker via cf build
npm run deploy:dry-run   # preview Cloudflare Workers deployment
npm run deploy           # deploy to Cloudflare Workers via cf deploy
```

### Optional Environment Variables

- `CLOUDFLARE_ACCOUNT_ID`: Cloudflare account ID (injected automatically in Cloudflare Workers Builds).
- `WORKER_DOMAIN`: Custom domain(s), comma-separated (e.g. `draw.example.com`). When omitted, deploys to `*.workers.dev`.
- `SHARE_KV_ID`: Cloudflare KV namespace ID for storing encrypted read-only share snapshots (`SHARES` binding).
- `SYNC_ALLOWED_VAULTS`: Recommended for public deployments. Comma-separated `<vaultId>:<authHash>` entries (copied from the Personal Cloud Sync modal) to lock cloud sync writes strictly to your personal vault(s).
- `SYNC_R2_BUCKET`: Optional Cloudflare R2 bucket name (`SYNC_R2` binding) for offloading encrypted images and imported PDF pages; when omitted, blobs are stored chunked in Durable Object SQLite automatically.
- `SYNC_ALLOW_OPEN`: Optional (`true`) to allow open multi-vault cloud sync without configuring `SYNC_ALLOWED_VAULTS`.
