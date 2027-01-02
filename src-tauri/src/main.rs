use std::sync::Arc;
use tauri::Manager;

/// macOS app menu: Settings (⌘,), New Tab (⌘T), and Close Tab (⌘W) are routed to the webview as
/// `menu` events; with one tab left, Close Tab closes the window.
fn app_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{
        AboutMetadata, HELP_SUBMENU_ID, Menu, MenuItem, PredefinedMenuItem as P, Submenu,
        WINDOW_SUBMENU_ID,
    };
    let info = app.package_info();
    let about = AboutMetadata {
        name: Some(info.name.clone()),
        version: Some(info.version.to_string().replacen('+', ".", 1)),
        ..Default::default()
    };
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                info.name.clone(),
                true,
                &[
                    &P::about(app, None, Some(about))?,
                    &P::separator(app)?,
                    &MenuItem::with_id(app, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?,
                    &P::separator(app)?,
                    &P::services(app, None)?,
                    &P::separator(app)?,
                    &P::hide(app, None)?,
                    &P::hide_others(app, None)?,
                    &P::separator(app)?,
                    &P::quit(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "File",
                true,
                &[
                    &MenuItem::with_id(app, "new-tab", "New Tab", true, Some("CmdOrCtrl+T"))?,
                    &MenuItem::with_id(app, "close-tab", "Close Tab", true, Some("CmdOrCtrl+W"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &MenuItem::with_id(app, "undo", "Undo", true, Some("CmdOrCtrl+Z"))?,
                    &P::redo(app, None)?,
                    &P::separator(app)?,
                    &P::cut(app, None)?,
                    &P::copy(app, None)?,
                    &P::paste(app, None)?,
                    &P::select_all(app, None)?,
                ],
            )?,
            &Submenu::with_items(app, "View", true, &[&P::fullscreen(app, None)?])?,
            &Submenu::with_id_and_items(
                app,
                WINDOW_SUBMENU_ID,
                "Window",
                true,
                &[&P::minimize(app, None)?, &P::maximize(app, None)?],
            )?,
            &Submenu::with_id_and_items(
                app,
                HELP_SUBMENU_ID,
                "Help",
                true,
                &[&MenuItem::with_id(
                    app,
                    "shortcuts",
                    "Keyboard Shortcuts",
                    true,
                    Some("CmdOrCtrl+/"),
                )?],
            )?,
        ],
    )
}

fn main() {
    // Migrate WKWebView localStorage before Tauri initializes the WebView under the new bundle ID.
    openpaper::library::migrate_legacy_webkit();
    tauri::Builder::default()
        .menu(app_menu)
        .on_menu_event(|app, event| {
            use tauri::Emitter;
            let id = event.id().as_ref();
            if matches!(id, "new-tab" | "close-tab" | "settings" | "shortcuts" | "undo") {
                // Only the window in front acts on ⌘T/⌘W/…; papers can be open in several windows.
                let focused = app
                    .webview_windows()
                    .into_values()
                    .find(|w| w.is_focused().unwrap_or(false));
                match focused {
                    Some(w) => {
                        // `emit` would reach every window, whichever one it is called on.
                        let _ = app.emit_to(w.label(), "menu", id);
                    }
                    None => {
                        let _ = app.emit_to("main", "menu", id);
                    }
                }
            }
        })
        .register_asynchronous_uri_scheme_protocol(openpaper::pictures::SCHEME, |ctx, request, responder| {
            let state = ctx.app_handle().state::<Arc<openpaper::AppState>>().inner().clone();
            let kept = ctx.app_handle().path().app_cache_dir().ok().map(|d| d.join("pictures"));
            tauri::async_runtime::spawn_blocking(move || {
                use tauri::http::{Response, header};
                let answer = Response::builder().header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
                let _ = responder.respond(match openpaper::pictures::page_picture(request.uri().path(), |id| {
                    openpaper::zotero::resolve_pdf_bytes_for_doc(&state.library, &state.zotero, id).ok()
                })
                .or_else(|| openpaper::pictures::sized(request.uri().path(), request.uri().query(), kept.as_deref(), || state.library.picture(request.uri().path()))) {
                    Some((kind, bytes)) => answer
                        .header(header::CONTENT_TYPE, kind)
                        .header(header::CACHE_CONTROL, "max-age=31536000, immutable")
                        .body(bytes),
                    None => answer.status(404).body(Vec::new()),
                }.unwrap_or_default());
            });
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data = app.path().app_data_dir()?;
            // Moves the library of the app's former name; a failure must not stop startup.
            if let Err(e) = openpaper::library::migrate_legacy(&data) {
                eprintln!("could not move the old library: {e}");
            }
            app.manage(Arc::new(openpaper::AppState::new(data.join("papers"))?));
            if let Some(win) = app.get_webview_window("main") {
                openpaper::glass::apply_window_glass(&win);
                openpaper::glass::center_lights(&win);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            openpaper::commands::languages,
            openpaper::commands::library_list,
            openpaper::commands::library_get,
            openpaper::commands::library_stamp,
            openpaper::commands::library_remove,
            openpaper::commands::library_set_read,
            openpaper::commands::library_folders,
            openpaper::commands::library_set_folders,
            openpaper::commands::open_arxiv,
            openpaper::commands::open_pdf,
            openpaper::commands::arxiv_papers,
            openpaper::commands::ai_recommend,
            openpaper::commands::llm_status,
            openpaper::commands::llm_statuses,
            openpaper::commands::llm_settings,
            openpaper::commands::llm_set_settings,
            openpaper::commands::llm_set_key,
            openpaper::commands::llm_models,
            openpaper::commands::llm_open_key_page,
            openpaper::commands::llm_backup,
            openpaper::commands::paper_roadmap,
            openpaper::commands::paper_roadmap_saved,
            openpaper::commands::gloss_selection,
            openpaper::commands::answer_note,
            openpaper::commands::llm_test,
            openpaper::commands::open_arxiv_page,
            openpaper::commands::open_external_url,
            openpaper::commands::translation_start,
            openpaper::commands::translation_redo,
            openpaper::commands::translation_status,
            openpaper::commands::usage_summary,
            openpaper::commands::usage_clear,
            openpaper::commands::open_paper_window,
            openpaper::commands::open_note_window,
            openpaper::commands::open_piece_window,
            openpaper::commands::keep_paper_windows,
            openpaper::commands::piece_go_to,
            openpaper::commands::piece_ready,
            openpaper::commands::piece_on_top,
            openpaper::commands::piece_content,
            openpaper::commands::pieces_list,
            openpaper::commands::pieces_change,
            openpaper::commands::pieces_sort,
            openpaper::commands::piece_thumbs,
            openpaper::commands::paper_page,
            openpaper::commands::paper_front,
            openpaper::commands::paper_float,
            openpaper::commands::focus_window,
            openpaper::commands::screen_ppi,
            openpaper::commands::translation_active,
            openpaper::commands::translation_cancel,
            openpaper::commands::update_check,
            openpaper::commands::update_install,
            openpaper::commands::ask_claude,
            openpaper::commands::ask_stop,
            openpaper::commands::guide_get,
            openpaper::commands::guide_make,
            openpaper::commands::distill_get,
            openpaper::commands::distill_save,
            openpaper::commands::distilled_get,
            openpaper::commands::distilled_make,
            openpaper::commands::distill_compare,
            openpaper::commands::mindmap_get,
            openpaper::commands::mindmap_change,
            openpaper::commands::mindmap_connect,
            openpaper::commands::code_get,
            openpaper::commands::code_make,
            openpaper::commands::code_search_repo,
            openpaper::commands::code_find,
            openpaper::commands::code_walk,
            openpaper::commands::code_tree,
            openpaper::commands::code_file,
            openpaper::commands::code_search,
            openpaper::commands::reference_card,
            openpaper::commands::library_ask,
            openpaper::commands::summarize_paper,
            openpaper::commands::zotero_config,
            openpaper::commands::zotero_set_settings,
            openpaper::commands::zotero_set_key,
            openpaper::commands::zotero_set_webdav_password,
            openpaper::commands::zotero_test_webdav,
            openpaper::commands::zotero_pick_local_dir,
            openpaper::commands::zotero_open_key_page,
            openpaper::commands::zotero_test,
            openpaper::commands::zotero_collections,
            openpaper::commands::zotero_create_collection,
            openpaper::commands::zotero_rename_collection,
            openpaper::commands::zotero_delete_collection,
            openpaper::commands::zotero_items,
            openpaper::commands::zotero_update_item,
            openpaper::commands::zotero_delete_item,
            openpaper::commands::zotero_restore_item,
            openpaper::commands::zotero_delete_item_permanently,
            openpaper::commands::zotero_empty_trash,
            openpaper::commands::zotero_all_items,
            openpaper::commands::zotero_merge_duplicates,
            openpaper::commands::zotero_add_existing_doc,
            openpaper::commands::zotero_batch_modify,
            openpaper::commands::zotero_batch_delete,
            openpaper::commands::save_text_file,
            openpaper::commands::zotero_import,
            openpaper::commands::zotero_read_text,
            openpaper::commands::paper_zotero_link,
            openpaper::commands::annotations_list,
            openpaper::commands::annotation_create,
            openpaper::commands::annotation_tags,
            openpaper::commands::annotation_update,
            openpaper::commands::annotation_delete,
            openpaper::commands::annotations_sync,
            openpaper::commands::zotero_sync_pending,
            openpaper::commands::zotero_sync_problems,
            openpaper::commands::zotero_waiting_elsewhere,
            openpaper::commands::storage_summary,
            openpaper::commands::storage_clear_cache,
            openpaper::commands::storage_restore_images,
            openpaper::commands::paper_reload_components,
            openpaper::commands::equation_tex,
            openpaper::commands::paper_renew_text,
            openpaper::commands::paper_refetch_source,
            openpaper::commands::paper_bibtex,
            openpaper::commands::paper_pdf_bytes,
            openpaper::commands::paper_pdf_align,
            openpaper::commands::paper_pdf_areas,
            openpaper::commands::paper_pdf_open_external,
            openpaper::commands::paper_notes_list,
            openpaper::commands::paper_notes_sync,
            openpaper::commands::paper_note_save,
            openpaper::commands::paper_note_delete,
            openpaper::commands::note_picture_add,
            openpaper::commands::note_picture,
            openpaper::commands::install_browser_connector,
            openpaper::commands::library_search_fulltext,
            openpaper::commands::ai_compare_papers,
            openpaper::commands::glossary_get,
            openpaper::commands::glossary_set,
            openpaper::commands::glossary_extract,
            openpaper::commands::translation_retry_unit,
            openpaper::commands::keychain_status,
            openpaper::commands::keychain_import_legacy,
            openpaper::commands::settings_backup_export,
            openpaper::commands::settings_backup_import,
            openpaper::commands::diagnostics_report,
            openpaper::commands::set_window_appearance,
            openpaper::commands::storage_open_folder,
            openpaper::commands::prompts_list,
            openpaper::commands::prompt_revise,
            openpaper::commands::prompt_undo,
            openpaper::commands::prompt_reset,
            openpaper::commands::prompts_reset_all,
            openpaper::commands::library_search_hybrid,
            openpaper::commands::paper_resources,
            openpaper::commands::ai_chat_load,
            openpaper::commands::ai_chat_save,
            openpaper::commands::library_citation_graph,
            openpaper::commands::graph_add_manual_edge,
            openpaper::commands::graph_remove_manual_edge,
            openpaper::commands::graph_set_subfield,
            openpaper::commands::graph_openalex_key_status,
            openpaper::commands::graph_set_openalex_key,
            openpaper::commands::graph_ai_domains_load,
            openpaper::commands::graph_ai_classify,
            openpaper::commands::graph_custom_domains_load,
            openpaper::commands::graph_custom_domains_save,
            openpaper::commands::hot_papers_fetch,
            openpaper::commands::ranking_fetch,
        ])
        .build(tauri::generate_context!())
        .expect("readdikulus failed to start")
        .run(|app, event| {
            use tauri::Emitter;
            match event {
                tauri::RunEvent::Exit => {
                    let state = app.state::<Arc<openpaper::AppState>>();
                    openpaper::satellite::leaving(&state.library);
                    state.cancel_all();
                }
                tauri::RunEvent::ExitRequested { .. } => {
                    openpaper::satellite::leaving(&app.state::<Arc<openpaper::AppState>>().library);
                }
                tauri::RunEvent::WindowEvent { label, event, .. } => {
                    use openpaper::satellite;
                    use tauri::WindowEvent;
                    let state = app.state::<Arc<openpaper::AppState>>();
                    match event {
                        WindowEvent::Moved(_) | WindowEvent::Resized(_) => satellite::moved(app, &label),
                        WindowEvent::Focused(false) => satellite::rested(app, state.inner(), &label),
                        WindowEvent::CloseRequested { .. } => satellite::closed(app, state.inner(), &label),
                        WindowEvent::Destroyed => satellite::window_gone(app, state.inner(), &label),
                        _ => {}
                    }
                }
                #[cfg(target_os = "macos")]
                tauri::RunEvent::Opened { urls } => {
                    let list: Vec<String> = urls.iter().map(|u| u.to_string()).collect();
                    if !list.is_empty() {
                        let _ = app.emit_to("main", "open-url", list);
                    }
                    if let Some(win) = app.get_webview_window("main") {
                        let _ = win.set_focus();
                    }
                }
                _ => {}
            }
        });
}
