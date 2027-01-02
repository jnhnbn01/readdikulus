# Readdikulus Architecture

Readdikulus is a macOS-native Tauri 2 desktop application (Rust backend + React 19 / TypeScript / Vite 7 frontend). The Rust package is still named `openpaper` (it started as a fork of [sionic-ai/openpaper](https://github.com/sionic-ai/openpaper)); the bundle identifier is `app.readdikulus.desktop`.

## Directory Layout

```text
readdikulus/
├── src/                        # React + TypeScript frontend
│   ├── main.tsx                # Entry: i18n provider, theme, mounts App
│   ├── App.tsx                 # Joins the hooks below and lays out the window; holds no logic of its own
│   ├── use*.ts                 # The window's state, one hook per subject (useTabs, usePaper, useAnnotations, …).
│   │                           # App calls them in order; each takes the results of earlier ones as named inputs
│   ├── TopBar.tsx / TabStrip.tsx / ActivityRail.tsx / SideBar.tsx / AppDialogs.tsx
│   │                           # The window around the paper; each takes only the hook results it uses. One bar: the places
│   │                           # (ActivityRail), the tabs, and a menu with the rest (StatusBar)
│   ├── MainView.tsx / PaperStage.tsx / SplitStage.tsx / RightPanel.tsx / PaperDock.tsx / DockMenus.tsx
│   │                           # The main area, one paper or two side by side, the panel beside it and its dock
│   ├── Reader.tsx              # Side-by-side original/translation reader, hover sync, citation jumps
│   ├── PdfViewer.tsx           # PDF view (pdf.js): selection, links, block tools, sentence linking
│   │                           # Also Anchor View: a held and a free viewer of one paper (see useSplitView)
│   ├── pageWheel.ts            # Turning the PDF's pages by scrolling sideways, one page for each move of the fingers
│   ├── pdfBefore.ts            # What a PDF page shows until it is drawn: itself as last seen, or a quick picture from macOS; no drawing while pages fly by
│   ├── printSize.ts / marginNotes.ts
│   │                           # Zoom at the printed size; memos of annotations beside the pages
│   ├── PieceWindow.tsx / LiveArea.tsx / floatPieces.ts / ownWindow.ts
│   │                           # Figures, tables, equations and cut-out areas held over the paper
│   ├── PiecesPanel.tsx / PiecesDock.tsx
│   │                           # The list of a paper's popups, in the left sidebar or over the dock: fold, show, reorder, remove
│   ├── PeekPane.tsx / peek.ts  # A paper picked in a list, beside the list: first page, progress, marks, links on the map
│   ├── ContextPanel.tsx / context.ts
│   │                           # Figures, tables, equations and papers that the page on screen speaks of
│   ├── MindMap.tsx / mapTree.ts # The map of papers, and where each of them stands on it. MapSwitch.tsx: it and the citation graph share a tab
│   ├── Distill.tsx / distillStore.ts
│   │                           # What the reader distills of a paper; distill_note.rs keeps it as a note as well
│   ├── NoteWindow.tsx / noteWindows.ts
│   │                           # A note in a window of its own, and what the windows tell each other
│   ├── TranslationPanel.tsx    # Translation beside the PDF, linked sentence by sentence
│   ├── Assistant.tsx           # Selection popup, quick gloss, summary, dock ⇄ chat-bar morph
│   ├── Zotero.tsx              # Collections tree, library list, item editor, trash, settings
│   ├── Annotations.tsx         # Zotero-compatible highlight/underline/note matching & drawer
│   ├── CitationGraph.tsx       # Library citation graph: canvas physics, clusters, timeline, OpenAlex notice
│   ├── Roadmap.tsx             # Per-paper reading roadmap
│   ├── HotPapersView.tsx       # Trending papers feed
│   ├── ArxivView.tsx / Ai.tsx  # Newest AI papers on arXiv with search & AI paper finder
│   ├── FeedSwitch.tsx / DockSeg.tsx / DockPop.tsx / YearRange.tsx / besidePop.ts
│   │                           # arXiv and Hot Papers share a tab: the switch in their dock; cards over a dock's buttons
│   ├── Outline.tsx / QuickOpen.tsx / CommandPalette.tsx / StatusBar.tsx / BottomPanel.tsx
│   │                           # Getting around: outline explorer, ⌘P / ⌘⇧O, ⌘K, status bar, Problems/Tasks/AI activity
│   ├── ReadingBoard.tsx        # To read → Reading → Done / Revisit board
│   ├── Glossary.tsx / GlossaryTerms.tsx / HoverPreview.tsx / BlockCopy.tsx
│   │                           # Paper glossary, in-text term hints, citation & figure previews, copy LaTeX/Markdown/CSV
│   ├── Model.tsx / Settings.tsx / Storage.tsx / Shortcuts.tsx / PromptHarness.tsx
│   ├── RichMarkdown.tsx / render.ts / references.ts
│   │                           # Markdown + KaTeX, LaTeXML/xcolor macro sanitizer, clickable citations
│   ├── api.ts                  # Typed Tauri IPC bridge
│   ├── useDismiss.ts + FindField.tsx   # Closing what is open by a press outside or Escape; the ⌘F bar of the text and of the PDF
│   ├── sizes.ts + widths.ts    # Sizes one drags, and the window widths with a layout of their own: told only to those that use them, since
│   │                           # handed down by CSS, or asked by media queries, each change would restyle the whole paper
│   ├── i18n.tsx + locales/     # 7 locales (ko, ja, zh, de, es, fr, pt) + .keys.json; English is the key
│   ├── style.css + styles/     # tokens.css has the values; ink.css the frame, popups.css what opens over it, and type.css,
│   │                           # imported last, the look of the whole
├── src-tauri/                  # Rust + Objective-C macOS backend
│   ├── src/
│   │   ├── main.rs             # Tauri entry, macOS menu, command registry
│   │   ├── commands.rs         # Async Tauri commands & translation job scheduler (AppState)
│   │   ├── zotero.rs           # Zotero Web API v3, WebDAV .zip/.prop, local storage, metadata lookup
│   │   ├── annotations.rs      # Bidirectional Zotero annotation model & merge engine
│   │   ├── arxiv.rs            # arXiv LaTeXML HTML parser with retry and PDF fallback
│   │   ├── pdf.rs / layout.rs  # PDF structure parser: character positions first, PDFKit as fallback
│   │   ├── pdfkit.rs / pdfkit_macos.m
│   │   │                       # Apple PDFKit + CoreGraphics extraction, page rendering
│   │   ├── guide.rs            # Auto Highlight: key sentences, evidence, symbols
│   │   ├── codelink.rs         # Links the paper's method and settings to lines of its GitHub repository
│   │   ├── coderepo.rs         # Downloads a repository and reads it: files, functions, settings, search
│   │   ├── refcard.rs          # Card of a cited paper (OpenAlex)
│   │   ├── pdfmap.rs           # Word-level PDF coordinate map for annotation positioning
│   │   ├── pictures.rs         # A paper's pictures, served one by one out of its file (`rdpic://`) as they come into view, huge ones made smaller; quick pictures of PDF pages
│   │   ├── model.rs / sentence.rs
│   │   │                       # Doc/Block model, text cleanup (ligatures, soft hyphens, (cid:N)), sentence split
│   │   ├── graph.rs            # Citation graph engine (see below)
│   │   ├── distill.rs / distill_note.rs / mindmap.rs
│   │   │                       # Distill with the AI's own and its comments, its note, and the links between papers
│   │   ├── link.rs / roadmap.rs / recommend.rs / search.rs / hotpapers.rs / fronts.rs / hybrid.rs
│   │   ├── llm.rs / translate.rs / ask.rs / prompts.rs / usage.rs
│   │   │                       # CLI + HTTP LLM backends, batched translation, Q&A, prompt files, token ledger
│   │   ├── library.rs / storage.rs
│   │   │                       # Local paper store (<id>.doc.json, .meta.json, .<lang>.json …), cache cleanup
│   │   ├── satellite.rs        # Windows of a paper (popups, notes): opened from its window; popups are remembered and shown with it
│   │   ├── keychain.rs         # Encrypted local secrets.vault (mode 0600), no Keychain prompts
│   │   └── glass.rs / glass_macos.m
│   │                           # Native NSVisualEffectView behind-window translucency
│   ├── prompts/                # Prompt templates (template/ and ko/), user-editable copies under app data
│   └── tauri.conf.json         # App metadata, CSP, bundle targets (app, dmg)
├── tests/                      # What runs in the window without a window: the queue of changes that wait for Zotero
└── scripts/
    ├── check-locales.py        # Key & placeholder parity across the 7 locales
    └── check-i18n.cjs          # Finds UI strings missing from the locales
```

## Core Data Flows

1. **Opening a paper**
   - A cached doc (`<id>.doc.json`) opens immediately in its tab.
   - With the PDF as the main view, an uncached Zotero item opens as its PDF alone (`zotero::open_pdf_first`): a doc without blocks, source `zotero/unread.pdf`, on which annotations already sync. `zotero_read_text` reads its text in the background and swaps it in; AI calls wait for it (`withText` in `api.ts`).
   - Otherwise an uncached Zotero item resolves its PDF via `~/Zotero/storage/<key>/`, then WebDAV, Zotero Cloud, other PDF attachments, then arXiv HTML / DOI / URL / exact-title arXiv lookups.
   - arXiv HTML is preferred for clean blocks, equations and figures. It is retried on 429/5xx; a thin or broken conversion is compared with the PDF and the fuller one wins. The user's PDF still builds the `PdfMap` used for Zotero annotation sync.
   - PDFs are read from the position of each character (`pdfread.rs`), put together into columns, headings, figures, tables and equations (`pdflow.rs`), and turned into a doc (`pdf.rs`); figures and hard equations are drawn from the page. When that text scores poorly, PDFKit's text is tried and the better one kept.
   - A doc made from a PDF carries `reader` (`pdf::READER`). One from an older reader is made again on opening if nothing is translated (`paper_renew_text`), else the text view offers it; `storage::replace_text` moves translations and annotation anchors, `moveReading.ts` bookmarks and the reading place.
   - Recently read docs stay in memory on both sides (`Library::doc`, `getDoc` in `api.ts`) and are checked by file stamp; the last few PDFs stay open in `pdfOpen.ts`.
2. **Translation**: started only by its button, never by opening a paper; the same goes for roadmaps (`paper_roadmap_saved` only looks one up) and the CLI sign-in checks (`llm_statuses(check)`). Paragraphs are batched, translated sentence-aligned, and stored per language and mode (faithful / easy). The dock shows `EN | <target code> | both` and an **Easy** toggle (per side in split view).
3. **Original PDF view**: `paper_pdf_info` resolves the source PDF and reads page sizes; the file's bytes (`paper_pdf_bytes`) are drawn with pdf.js. `paper_pdf_align` (`pdfalign.rs`) matches every sentence, caption and reference to rectangles in the PDF, which drives the sentence highlighting, previews and block tools.
   - Opening order: `warmPdf` starts on the PDF while the paper's text is read, a spare pdf.js worker is kept ready, the first page is drawn before the other pages are measured (`OpenPdf.measured`), and the answer of `paper_pdf_align` for a whole paper is kept in `<id>.align.json` until the text or the map changes. `TranslationPanel` draws the blocks around the reading position first and the rest in slices.
   - Reading aids: `guide.rs` (key sentences, evidence, symbols; `<id>.<lang>.guide.json`), `codelink.rs` (outline from `coderepo.rs` → one call that pairs passages with functions → up to three that read them, one that compares the settings → line ranges; `<id>.<lang>.code.json`, with the repository itself in `<id>.repo.json`; `code_find` and `code_walk` add one link or one explanation later) and `refcard.rs` (OpenAlex lookup of one bibliography entry). `aids.ts` holds them in the window, `PaperMarks.tsx` marks them in the text, `PdfViewer.tsx` on the pages, `GuidePanel.tsx` / `CodePanel.tsx` list them, `CodeView.tsx` shows the repository's files. What the model quotes is checked against the paper and the files; anything not found there is dropped.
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
