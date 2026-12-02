mod commands;
mod host;
mod remote;
mod shell;

use patchouli_core::{Core, Paths};
use tauri::Manager;

use shell::{ghost, tray, web};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if let Some(code) = patchouli_core::ai::embed::worker::from_args() {
        std::process::exit(code);
    }
    let handler: Box<dyn Fn(tauri::ipc::Invoke) -> bool + Send + Sync> =
        Box::new(tauri::generate_handler![
            commands::library::open_library,
            commands::library::choose_library,
            commands::library::checking,
            commands::library::export_items,
            commands::library::inspect_drop,
            commands::library::import_files,
            commands::library::import_data,
            commands::library::libraries,
            commands::library::switch_library,
            commands::library::rename_library,
            commands::library::forget_library,
            commands::library::create_secret_library,
            commands::library::locked_library,
            commands::library::unlock_library,
            commands::library::save_item,
            commands::library::note_body,
            commands::library::sync_note,
            commands::library::search_items,
            commands::library::move_item,
            commands::library::rename_item,
            commands::library::note_left,
            commands::library::delete_item,
            commands::library::save_state,
            commands::library::tag_history,
            commands::library::save_tag_history,
            commands::library::open_history,
            commands::library::save_open_history,
            commands::library::save_tabs,
            commands::library::create_note,
            commands::library::create_folder,
            commands::library::save_tag_cover,
            commands::library::rename_tag,
            commands::library::delete_tag_cover,
            commands::library::rename_folder,
            commands::library::delete_folder,
            commands::library::relink_meta,
            commands::library::discard_meta,
            commands::plugin::run_op,
            commands::plugin::pick_plugin,
            commands::plugin::item_view,
            commands::plugin::item_details,
            commands::plugin::item_decoded,
            commands::plugin::plugin_fetch,
            commands::plugin::plugin_read,
            commands::plugin::plugin_call,
            commands::plugin::render_code,
            commands::plugin::page_call,
            commands::plugin::item_inspections,
            commands::plugin::start_job,
            commands::plugin::stop_job,
            commands::plugin::jobs,
            commands::plugin::plugin_models,
            commands::plugin::download_plugin_models,
            commands::plugin::cancel_plugin_models,
            commands::plugin::plugin_logs,
            commands::plugin::clear_plugin_logs,
            commands::plugin::plugin_log,
            commands::plugin::plugin_data,
            commands::plugin::set_plugin_data,
            commands::plugin::plugin_settings,
            commands::plugin::reload_plugins,
            commands::plugin::plugin_work,
            commands::plugin::stop_plugin_work,
            commands::plugin::hook_work,
            commands::plugin::stop_hooks,
            commands::plugin::plugins,
            commands::plugin::prepare_plugin,
            commands::plugin::prepare_update,
            commands::plugin::commit_plugin,
            commands::plugin::cancel_plugin,
            commands::plugin::plugin_latest,
            commands::plugin::set_plugin_prerelease,
            commands::plugin::set_plugin_enabled,
            commands::plugin::remove_plugin,
            commands::plugin::set_plugin_setting,
            commands::plugin::set_plugin_choice,
            commands::plugin::export_data,
            commands::plugin::item_menu,
            commands::plugin::run_item_menu,
            commands::thumb::pick_custom_thumb,
            commands::library::opened_items,
            commands::library::seen_items,
            commands::thumb::paste_custom_thumb,
            commands::thumb::clear_custom_thumb,
            commands::thumb::waveform,
            commands::thumb::link_page,
            commands::thumb::link_thumbnail,
            commands::archive::archive_entries,
            commands::archive::archive_extract,
            commands::archive::archive_text,
            commands::archive::archive_waveform,
            commands::archive::archive_thumbs,
            commands::archive::archive_stop,
            commands::ai::auto_tag,
            commands::ai::set_auto_tag,
            commands::ai::cancel_auto_tag_download,
            commands::ai::set_tag_suggest,
            commands::ai::set_content_search,
            commands::ai::prepare_content_search,
            commands::ai::search_content,
            commands::ai::near_items,
            commands::ai::record_tags,
            commands::ai::undo_tags,
            commands::ai::suggest_tags,
            commands::shell::developer,
            commands::shell::set_developer,
            commands::shell::app_settings,
            commands::shell::set_app_settings,
            commands::shell::set_window_background,
            commands::shell::pick_command,
            commands::shell::pick_dev_path,
            commands::shell::reveal_item,
            commands::shell::open_item_default,
            commands::shell::item_path,
            commands::shell::cache_usage,
            commands::shell::clear_cache,
            commands::shell::unused_plugins,
            commands::shell::remove_unused_plugins,
            commands::shell::open_url,
            commands::shell::browser_show,
            commands::shell::browser_go,
            commands::shell::browser_layer,
            commands::shell::browser_pointer,
            commands::shell::browser_shade,
            commands::shell::browser_hide,
            commands::shell::browser_close,
            commands::shell::browser_close_all,
            commands::shell::ghost_show,
            commands::shell::ghost_move,
            commands::shell::ghost_hide,
            tray::quit_app,
            shell::startup::startup_enabled,
            shell::startup::set_startup,
            remote::ipc::remote_status,
            remote::ipc::set_remote_path,
            remote::ipc::set_remote_library,
            remote::ipc::install_skill,
            remote::ipc::remove_skill,
            remote::ipc::pick_skill_dir,
            remote::ipc::add_extension,
            remote::ipc::remove_extension,
            remote::ipc::set_remote_client,
            remote::ipc::forget_remote_client,
            remote::ipc::remote_asks,
            remote::ipc::answer_remote,
            remote::ipc::take_remote_open
        ]);
    // 二重に起動したときは、動いているほうのウィンドウを出して終える
    if remote::server::running(!tray::background()) {
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(web::Pages::default())
        .register_uri_scheme_protocol("plugin", |ctx, req| {
            if !web::ours(ctx.webview_label()) {
                return commands::plugin::not_found();
            }
            commands::plugin::plugin_file(ctx.app_handle(), &req)
        })
        .register_asynchronous_uri_scheme_protocol(commands::file::SCHEME, |ctx, req, res| {
            if !web::ours(ctx.webview_label()) {
                return res.respond(commands::plugin::not_found());
            }
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                res.respond(commands::file::library_file(&app, &req))
            });
        })
        .invoke_handler(move |invoke| {
            if invoke.message.webview_ref().label() != web::MAIN {
                invoke.resolver.reject("外のページからは使えません");
                return true;
            }
            handler(invoke)
        })
        .on_window_event(|w, e| {
            // タブのウィンドウは本体の窓の JS が描くので、本体の窓と一緒に閉じる
            if w.label() == web::MAIN && matches!(e, tauri::WindowEvent::Destroyed) {
                web::close_popouts(w.app_handle());
                ghost::close(w.app_handle());
                patchouli_core::library::api::close_notes(&w.app_handle().state::<Core>());
            }
        })
        .setup(|app| {
            let path = app.path();
            let paths = Paths {
                data: path.app_data_dir()?,
                cache: path.app_cache_dir()?,
                config: path.app_config_dir()?,
            };
            let background = tray::background();
            let held = if background {
                host::Held::default()
            } else {
                host::Held::holding()
            };
            let core = Core::new(
                paths,
                host::TauriHost::new(app.handle().clone(), held.clone()),
            );
            app.manage(core.clone());
            // CLI から起動したときは窓を作らず、ライブラリだけを開いて頼まれた操作を待つ
            if background {
                app.manage(commands::library::Ahead::default());
                std::thread::spawn(move || {
                    if let Err(e) = patchouli_core::library::api::open(&core) {
                        log::warn!("ライブラリを開けない: {e}");
                    }
                });
            } else {
                app.manage(commands::library::Ahead::start(&core, held));
                tray::create_main(app.handle())?;
            }
            tray::init(app.handle())?;
            remote::server::start(app.handle());
            {
                let app = app.handle().clone();
                std::thread::spawn(move || remote::setup::refresh(&app));
            }
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, e| match e {
            tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } if tray::keep_running(app) => api.prevent_exit(),
            tauri::RunEvent::Exit => {
                patchouli_core::library::api::close_notes(&app.state::<Core>());
                patchouli_core::plugin::jobs::stop_all(&app.state::<Core>());
                patchouli_core::plugin::commands::stop_resident();
                patchouli_core::plugin::hooks::wait(tray::QUIT_WAIT);
                patchouli_core::plugin::jobs::wait(tray::QUIT_WAIT);
                patchouli_core::ai::embed::shutdown();
                patchouli_core::store::shutdown();
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => tray::show_main(app),
            _ => {}
        });
}
