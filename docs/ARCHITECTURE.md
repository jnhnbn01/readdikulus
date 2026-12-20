# Readdikulus Architecture

Readdikulus is a macOS-native Tauri 2 desktop application (Rust backend + React 19 / TypeScript / Vite 7 frontend). The Rust package is still named `openpaper` (it started as a fork of [sionic-ai/openpaper](https://github.com/sionic-ai/openpaper)); the bundle identifier is `app.readdikulus.desktop`.

## Directory Layout

```text
readdikulus/
├── src/                        # React + TypeScript frontend
│   ├── main.tsx                # Entry: i18n provider, theme, mounts App
│   ├── App.tsx                 # Multi-tab IDE shell: activity rail, sidebar, top bar, reader dock, split view
│   ├── Reader.tsx              # Side-by-side original/translation reader, hover sync, citation jumps
│   ├── PdfViewer.tsx           # Native PDFKit view host (Reader ↔ PDF position sync)
│   ├── Assistant.tsx           # Selection popup, quick gloss, summary, dock ⇄ chat-bar morph
│   ├── Zotero.tsx              # Collections tree, library list, item editor, trash, settings
│   ├── Annotations.tsx         # Zotero-compatible highlight/underline/note matching & drawer
│   ├── CitationGraph.tsx       # Library citation graph: canvas physics, clusters, timeline, OpenAlex notice
│   ├── Roadmap.tsx             # Per-paper reading roadmap
│   ├── ArtifactView.tsx        # Artifact studio (AI-generated study material per paper)
│   ├── HotPapersView.tsx       # Trending papers feed
│   ├── Search.tsx / Ai.tsx     # arXiv search & AI paper finder
│   ├── Outline.tsx / QuickOpen.tsx / CommandPalette.tsx / StatusBar.tsx / BottomPanel.tsx
│   │                           # IDE pieces: outline explorer, ⌘P / ⌘⇧O, ⌘K, status bar, Problems/Tasks/AI activity
│   ├── ReadingBoard.tsx        # To read → Reading → Done / Revisit board
│   ├── Glossary.tsx / GlossaryTerms.tsx / HoverPreview.tsx / BlockCopy.tsx
│   │                           # Paper glossary, in-text term hints, citation & figure previews, copy LaTeX/Markdown/CSV
│   ├── Model.tsx / Settings.tsx / Storage.tsx / Shortcuts.tsx / PromptHarness.tsx
│   ├── MatrixView.tsx / SynthesisView.tsx / ExperimentView.tsx
│   │                           # Research workspaces, hidden behind ENABLE_RESEARCH_WORKSPACES (features.ts)
│   ├── RichMarkdown.tsx / render.ts / references.ts
│   │                           # Markdown + KaTeX, LaTeXML/xcolor macro sanitizer, clickable citations
│   ├── api.ts                  # Typed Tauri IPC bridge
│   ├── i18n.tsx + locales/     # 7 locales (ko, ja, zh, de, es, fr, pt) + .keys.json; English is the key
│   └── style.css               # Liquid Glass design system (light & dark)
├── src-tauri/                  # Rust + Objective-C macOS backend
│   ├── src/
│   │   ├── main.rs             # Tauri entry, macOS menu, command registry
│   │   ├── commands.rs         # Async Tauri commands & translation job scheduler (AppState)
│   │   ├── zotero.rs           # Zotero Web API v3, WebDAV .zip/.prop, local storage, metadata lookup
│   │   ├── annotations.rs      # Bidirectional Zotero annotation model & merge engine
│   │   ├── arxiv.rs            # arXiv LaTeXML HTML parser with retry and PDF fallback
│   │   ├── pdf.rs / layout.rs  # PDF structure parser: glyph layout, PDFKit and pdf-extract chosen by text quality
│   │   ├── pdfkit.rs / pdfkit_macos.m
│   │   │                       # Apple PDFKit + CoreGraphics extraction, page rendering, native PDF view
│   │   ├── pdfmap.rs           # Word-level PDF coordinate map for annotation positioning
│   │   ├── model.rs / sentence.rs
│   │   │                       # Doc/Block model, text cleanup (ligatures, soft hyphens, (cid:N)), sentence split
│   │   ├── graph.rs            # Citation graph engine (see below)
│   │   ├── link.rs / roadmap.rs / recommend.rs / search.rs / hotpapers.rs / hybrid.rs
│   │   ├── llm.rs / translate.rs / ask.rs / prompts.rs / usage.rs
│   │   │                       # CLI + HTTP LLM backends, batched translation, Q&A, prompt files, token ledger
│   │   ├── artifact.rs / matrix.rs / synthesis.rs / experiment.rs
│   │   ├── library.rs / storage.rs
│   │   │                       # Local paper store (<id>.doc.json, .meta.json, .<lang>.json …), cache cleanup
│   │   ├── keychain.rs         # Encrypted local secrets.vault (mode 0600), no Keychain prompts
│   │   └── glass.rs / glass_macos.m
│   │                           # Native NSVisualEffectView behind-window translucency
│   ├── prompts/                # Prompt templates (template/ and ko/), user-editable copies under app data
│   └── tauri.conf.json         # App metadata, CSP, bundle targets (app, dmg)
└── scripts/
    ├── check-locales.py        # Key & placeholder parity across the 7 locales
    └── check-i18n.cjs          # Finds UI strings missing from the locales
```

## Core Data Flows

1. **Opening a paper**
   - A cached doc (`<id>.doc.json`) opens immediately in its tab.
   - An uncached Zotero item resolves its PDF via `~/Zotero/storage/<key>/`, then WebDAV, Zotero Cloud, other PDF attachments, then arXiv HTML / DOI / URL / exact-title arXiv lookups.
   - arXiv HTML is preferred for clean blocks, equations and figures. It is retried on 429/5xx; a thin or broken conversion is compared with the PDF and the fuller one wins. The user's PDF still builds the `PdfMap` used for Zotero annotation sync.
   - PDFs go through the glyph-layout parser first; when its text scores poorly (odd characters, words glued together, too little text), PDFKit and then `pdf-extract` are tried and the best result is kept.
2. **Translation**: paragraphs are batched, translated sentence-aligned, and stored per language and mode (faithful / easy). The dock shows `EN | <target code> | both` and an **Easy** toggle (per side in split view).
3. **Original PDF view**: `paper_pdf_info` resolves the source PDF and reads page sizes via PDFKit; a native PDFKit view is laid over the reader column.
4. **Citation graph** (`graph.rs`, `library_citation_graph`)
   - Papers = Zotero items (sent from the frontend as seeds) merged with downloaded papers by arXiv ID, DOI or title.
   - Edges come from three sources:
     - local bibliographies: downloaded docs, plus Zotero local PDFs read during sync within a time budget; matched by arXiv ID, DOI, hyphenation-proof squashed titles and fuzzy per-entry matching;
     - OpenAlex `referenced_works`, with unmapped references resolved to title/DOI/arXiv so preprint and published editions connect;
     - manual edges.
   - OpenAlex results are cached in `citation_cache.json`. Misses are retried after 21 days, and empty reference lists after 14. When OpenAlex's key-less daily budget runs out, the sync stops early and the UI offers to save an OpenAlex API key (stored in the vault, sent as a Bearer header).
   - Subfields come from a weighted keyword classifier (title > tags > OpenAlex topics > abstract, plus OpenAlex's subfield). Unclear papers take their citation neighbours' majority (`subfieldInferred`). AI-discovered or custom domains can replace this.
   - Papers with no citation link get up to two IDF-weighted similar-topic links (`related`). These are drawn dashed and never counted as citations.
   - Other caches: `local_refs_cache.json` holds the parsed bibliographies and abstracts, and `openalex_refmeta.json` holds the resolved references.
5. **Storage & migration**: everything lives under `~/Library/Application Support/app.readdikulus.desktop/`. Data from the older `dev.rlaope.openpaper` folder is copied in on first launch, and the original is kept as a backup.
