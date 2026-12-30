mod account;
mod ai_http;
mod ai_usage;
mod app_lifecycle;
mod db;
mod desktop_links;
mod file_commands;
mod knowledge_hypergraph;
mod knowledge_vectors;
mod library_storage;
mod manuscript_files;
mod notes_export;
mod sql;
mod storage_location;
mod updates;
mod window_appearance;

use tauri::{Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
            }

            let pdf_paths: Vec<String> = args
                .into_iter()
                .filter(|arg| arg.to_lowercase().ends_with(".pdf"))
                .collect();

            if !pdf_paths.is_empty() {
                let _ = app.emit("smartreader://open-pdfs", pdf_paths);
            }
        }));
    }

    builder
        .setup(|app| {
            app.manage(app_lifecycle::ShutdownState::default());
            let directory = app.path().app_data_dir()?;
            let database = match tauri::async_runtime::block_on(storage_location::DatabaseState::open(directory)) {
                Ok(database) => database,
                Err(message) => {
                    // A disconnected volume must not silently create a second, empty library.
                    let handle = app.handle().clone();
                    app.dialog().message(message)
                        .title("无法打开 SmartReader 数据")
                        .kind(MessageDialogKind::Error)
                        .show(move |_| handle.exit(1));
                    return Ok(());
                }
            };
            app.manage(database);
            app.manage(account::Account::default());
            app.manage(ai_http::AiHttpState::new());
            Ok(())
        })
        .manage(updates::Updates::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if updates::installing(window.app_handle())
                    || app_lifecycle::request_shutdown(window.app_handle(), "close")
                {
                    api.prevent_close();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            account::account_profile,
            account::account_identity,
            account::account_login,
            account::account_cancel_login,
            account::account_update,
            account::account_change_password,
            account::account_devices,
            account::account_logout,
            app_lifecycle::enable_shutdown_handler,
            app_lifecycle::complete_shutdown,
            updates::check_app_update,
            updates::download_app_update,
            updates::cancel_app_update,
            updates::discard_app_update,
            updates::install_app_update,
            updates::open_app_releases,
            window_appearance::set_window_background_color,
            window_appearance::show_main_window,
            db::save_document,
            db::get_document,
            db::load_pdf_outline_override,
            db::save_pdf_outline_override,
            db::list_recent_documents,
            db::remove_recent_document,
            db::clear_recent_documents,
            db::save_reader_session,
            db::load_reader_session,
            db::save_preferences,
            db::load_preferences,
            db::load_cache_stats,
            storage_location::storage_location,
            storage_location::move_storage,
            db::save_bookmark,
            db::list_bookmarks,
            db::list_all_bookmarks,
            db::load_bookmark_dashboard,
            db::delete_bookmark,
            db::save_annotation,
            db::list_annotations,
            db::list_all_annotations,
            db::delete_annotation,
            db::set_document_favorite,
            db::list_favorite_documents,
            db::create_tag,
            db::rename_tag,
            db::delete_tag,
            db::merge_tags,
            db::list_tags,
            db::load_tag_dashboard,
            db::attach_document_tag,
            db::detach_document_tag,
            db::attach_annotation_tag,
            db::detach_annotation_tag,
            file_commands::commands::stat_desktop_pdf,
            file_commands::commands::reveal_desktop_file,
            file_commands::commands::read_desktop_pdf_bytes,
            file_commands::commands::read_cached_pdf,
            file_commands::commands::list_desktop_pdfs,
            file_commands::commands::resolve_dropped_pdf_paths,
            manuscript_files::open_manuscript,
            manuscript_files::create_manuscript,
            manuscript_files::save_manuscript,
            manuscript_files::read_manuscript_asset,
            manuscript_files::add_manuscript_image,
            manuscript_files::choose_manuscript_export,
            manuscript_files::write_manuscript_export,
            notes_export::begin_notes_export,
            notes_export::write_notes_export,
            notes_export::flush_notes_export,
            notes_export::finish_notes_export,
            notes_export::release_notes_export,
            notes_export::abort_notes_export,
            library_storage::read_library_storage,
            library_storage::write_library_storage,
            library_storage::write_library_storage_binary,
            library_storage::read_library_file,
            ai_http::ai_http_request,
            ai_http::ai_http_stream,
            ai_http::cancel_ai_request,
            ai_usage::record_ai_usage,
            ai_usage::load_ai_usage_summary,
            ai_usage::list_ai_usage_logs,
            ai_usage::clear_ai_usage_logs,
            knowledge_vectors::knowledge_cache_status,
            knowledge_vectors::read_knowledge_cache,
            knowledge_vectors::write_knowledge_cache,
            knowledge_vectors::search_knowledge_scope,
            knowledge_vectors::knowledge_chunk_cache_status,
            knowledge_vectors::save_knowledge_chunks,
            knowledge_vectors::delete_knowledge_chunks,
            knowledge_vectors::search_knowledge_hybrid,
            knowledge_hypergraph::save_paper_hypergraph,
            knowledge_hypergraph::delete_paper_hypergraph,
            knowledge_hypergraph::get_hypergraph_stats,
            knowledge_hypergraph::search_hypergraph_scope,
            knowledge_hypergraph::list_hypergraph_overview,
        ])
        .build(tauri::generate_context!())
        .expect("error while building SmartReader")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                if code != Some(tauri::RESTART_EXIT_CODE)
                    && (updates::installing(app) || app_lifecycle::request_shutdown(app, "exit"))
                {
                    api.prevent_exit();
                }
            }
        });
}
