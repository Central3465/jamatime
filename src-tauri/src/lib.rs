mod db;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(db::Db::new())
        .setup(|app| {
            #[cfg(target_os = "linux")]
            linux_media::enable(app)?;
            let _ = app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![db::db_open, db::db_execute, db::db_select, db::db_export])
        .run(tauri::generate_context!())
        .expect("error while running JamTime");
}

/// WebKitGTK disables getUserMedia and rejects permission requests unless the
/// host app opts in. The page only calls getUserMedia after the user presses
/// "Start listening", so granting the WebView-level request here does not
/// make the microphone start silently.
#[cfg(target_os = "linux")]
mod linux_media {
    use tauri::Manager;
    use webkit2gtk::{PermissionRequestExt, SettingsExt, UserMediaPermissionRequest, WebViewExt};
    use webkit2gtk::glib::prelude::ObjectExt;

    pub fn enable(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
        if let Some(window) = app.get_webview_window("main") {
            window.with_webview(|wv| {
                let view = wv.inner();
                if let Some(settings) = WebViewExt::settings(&view) {
                    settings.set_enable_media_stream(true);
                    settings.set_enable_webaudio(true);
                }
                view.connect_permission_request(|_, req| {
                    if req.is::<UserMediaPermissionRequest>() {
                        req.allow();
                        return true;
                    }
                    false
                });
            })?;
        }
        Ok(())
    }
}
