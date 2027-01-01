# Readdikulus

macOS-native Zotero-first research paper reader and side-by-side AI translator built with Tauri 2, Rust, React 19, and Apple PDFKit.

> Built upon [OpenPaper](https://github.com/sionic-ai/openpaper) (MIT License).

## Key Features

- **Zotero-First Library & Sync**
  - Browse collapsible Zotero collections (and sub-collections) directly in the main sidebar, with inline collection create/rename/delete (keep papers vs. move papers including sub-collections to Trash) and Zotero Trash management (restore, delete permanently, empty trash).
  - Compact & Detailed library views, `shortTitle` display, full-metadata search (`qmode=everything`), inline item/tag/collection editing, and remove-from-collection vs. move-to-Trash choices.
  - Multi-source PDF loading: local `~/Zotero/storage`, Zotero WebDAV (`.zip` + `.prop`), Zotero Cloud, `linked_file` / `linked_url` attachments, and arXiv/DOI/title fallbacks.
  - Local PDF uploads automatically look up bibliographic metadata (DOI → Crossref, arXiv ID → arXiv API, Title → Crossref) and sync straight into Zotero.
- **Bidirectional Zotero Annotations**
  - 5-color highlights, 5-color underlines, and margin notes mapped to PDF page coordinates (`PdfMap`) and synced bidirectionally with Zotero.
  - Dedicated top-right Notes drawer toggle (never auto-opens on paper load).
- **Side-by-Side Translation, Roadmap & PDF Viewer**
  - Floating macOS Liquid Glass bottom dock with a compact icon switcher (PDF, Body, Roadmap), `EN | <target language> | ⇆` columns plus a one-click **Easy** toggle (also per side in split view), one-click model retranslation (`↻`), paper summary, and an AI Q&A bar the dock morphs into.
  - Robust imports: arXiv LaTeXML HTML with retries and PDF fallback, and a PDF reader that rebuilds columns, headings, figures, tables and equations from character positions, with PDFKit as fallback.
  - The original PDF as the main view (pdf.js), linked sentence by sentence to the translation in the right sidebar, with highlights, right-click sticky notes, link previews, two PDFs side by side, figure/table/equation copying and Preview.app handoff.
  - Closer to paper: Anchor View (the place being read held on the left, the same paper free on the right), figures, tables and equations with their captions, or any live part of a page, in small windows that stay on top and come back with the paper, memos in the page margins, zoom at the printed size, and notes in windows of their own.
  - Numbered clickable citations (`[1]`, `[12, 15]`, normalizing raw BibTeX citekeys) that jump smoothly to the bottom References section with a 1-second accent highlight.
  - KaTeX math rendering with automatic sanitization of LaTeXML / `xcolor` / `pgfsys` color macros.
- **Paper and Code, Auto Highlight, Reference Cards**
  - Links each equation and step of the method to the lines of the paper's GitHub or Hugging Face repository that carry it out (the app finds the repository itself, and asks before linking one from a web search), shows what the code calls each symbol, compares the reported settings with the ones in the code, and points out where the two differ. The whole repository can be browsed and searched in the app, and any sentence or equation can be looked up in it. The repository is downloaded and read, never run.
  - Marks the key sentences by role in the PDF and the text, with the table or figure behind each, and explains the paper's symbols and abbreviations.
  - Hovering a citation shows the cited paper's title, venue, citations and abstract. The text of that bibliography entry is looked up in OpenAlex.
- **Peek & Context**
  - **Peek**, a look at a paper without opening it: click it in any list for its first page, how far you read, what you marked and its links in the Mind Map.
  - **Context**, a tab beside the paper with the figures, tables, equations and papers the page on screen speaks of.
- **Distill & Mind Map**
  - **Distill**, a tab beside the paper: write what you will still need of it in some years, with hints when you are stuck. The AI writes its own first and keeps it hidden; then it holds your text against the paper and says what to look at again, what is missing and what only you saw. It is one of the paper's notes as well: it goes to Zotero and holds figures, tables and equations.
  - **Mind Map**, one map that every Roadmap joins: the paper you pick in the middle, those it is linked to on both sides. Distilled papers lie open and solid lines join them; links can be drawn by hand.
- **Citation Graph**
  - Library-wide citation graph built from local bibliographies (downloaded papers and Zotero's local PDFs) and OpenAlex `referenced_works`, with preprint/published editions merged, manual edges, and an optional OpenAlex API key.
  - AI-subfield clustering (title, tags, OpenAlex topics, abstract; neighbours for unclear papers), AI-discovered or custom domains, timeline layout, and dashed similar-topic links for papers without citations.
- **Research Workspace**
  - Status bar, outline explorer, quick open (`⌘P`) and go-to-symbol (`⌘⇧O`), focus mode, layout presets, bottom panel (Problems / Tasks / AI activity), reading board, preview & pinned tabs, tear-off windows, and an opt-in Library Q&A.
- **Flexible LLM Backends**
  - Unified CLI providers (`Claude CLI`, `Codex CLI`, `Antigravity CLI`) with independent **Model** and **Reasoning Effort** selection, separately for questions, translation, Auto Highlight, code and research if you like, plus direct API support (Gemini, Anthropic, OpenAI, OpenRouter, DeepSeek, Ollama, custom OpenAI-compatible endpoints) and automatic backup failover.
- **macOS Native Polish & Cache Management**
  - Native behind-window `NSVisualEffectView` Liquid Glass translucency, multi-tab workspace (`⌘T`, `⌘W`, `⌘1–9`, `⌘,` for Settings, `⌘+`/`⌘−`/`⌘0` zoom), bottom-right floating translation progress dock, and unified Settings dialog with per-category disk/cache management (including figure cache clearing with automatic background restoration).

## Requirements

- macOS 11+ (Apple Silicon / Intel)
- Node.js 22+ & Rust toolchain (edition 2024)
- Xcode Command Line Tools (`PDFKit.framework`, `AppKit.framework`, `CoreGraphics.framework`)

## Development & Release Build

```bash
# Install frontend dependencies, as listed in package-lock.json
npm ci

# Run in development mode
npm run dev

# Run checks & unit tests
npm run i18n
npm test
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml

# Build macOS .app and .dmg release bundles
npm run tauri -- build --bundles app,dmg
```

Release outputs are placed under `src-tauri/target/release/bundle/macos/Readdikulus.app` and `src-tauri/target/release/bundle/dmg/`.

## Data Directory

User settings, cached papers, translations, the citation-graph caches and Zotero links are stored locally at:

```text
~/Library/Application Support/app.readdikulus.desktop/
```

On first launch, data from an older `dev.rlaope.openpaper` folder is copied over (the original is left as a backup). API keys live in an encrypted `secrets.vault` (mode `0600`) in the same folder.

## License

MIT — see [LICENSE](./LICENSE). Originally forked from [sionic-ai/openpaper](https://github.com/sionic-ai/openpaper).
