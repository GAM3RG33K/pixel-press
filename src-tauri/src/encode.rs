//! Native ffmpeg encode — runs the downloaded/PATH `ffmpeg` as a subprocess.
//!
//! The frontend builds the argument list (single source of truth:
//! `src/lib/ffmpeg/command-builder.ts`) and passes it along with the absolute
//! input/output paths. This module only: creates scoped temp paths under
//! `$APPDATA/tmp`, spawns ffmpeg, streams `encode-progress` events parsed from
//! its `-progress pipe:1` output, enforces cancellation, and cleans up the
//! input file when done.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Serialize)]
pub struct EncodePaths {
    pub input_path: String,
    pub output_path: String,
}

#[derive(Deserialize)]
pub struct EncodeRequest {
    pub input_path: String,
    pub output_path: String,
    /// Full argument list including input and output paths.
    pub args: Vec<String>,
    /// Input duration in seconds, used for percent progress.
    pub duration_seconds: f64,
    /// Correlation id for progress events and cancellation.
    pub request_id: String,
    /// Defaults to true (temp input flow). Set false when the input is a user's real file.
    #[serde(default = "default_delete_input")]
    pub delete_input: Option<bool>,
    /// When set, the encode is stopped and the output deleted as soon as the
    /// copy is on track to be larger than this many bytes (usually the
    /// source size), so a copy that would grow is never kept.
    #[serde(default)]
    pub max_output_bytes: Option<u64>,
}

fn default_delete_input() -> Option<bool> {
    Some(true)
}

#[derive(Serialize)]
pub struct EncodeResultJson {
    pub duration_ms: u64,
    pub exit_code: i32,
    pub size_bytes: u64,
    pub log_tail: Vec<String>,
    /// True when the encode was stopped (or its output removed) because the
    /// copy would have been larger than `max_output_bytes`.
    pub exceeded_limit: bool,
    /// Bytes written when the encode stopped, or the final size.
    pub observed_bytes: u64,
    /// Estimated final size when the encode was stopped early.
    pub projected_bytes: u64,
    /// Encode progress (0-100) when the size check tripped.
    pub stopped_at_progress: f64,
}

/// Progress (percent) after which the projected final size is considered.
const PROJECTION_MIN_PROGRESS: f64 = 20.0;

/// How far the projection must overshoot the limit before stopping early.
/// Openings are often busier than the rest (a 31-minute episode projected
/// 22% high at 20%), so the margin starts wide and narrows as the encode
/// goes on. The hard limit (bytes already written) always applies.
fn projection_margin(progress: f64) -> f64 {
    1.1 + 0.4 * (1.0 - progress / 100.0)
}

/// Decides whether an in-flight encode should stop because its copy will be
/// larger than `limit`. Returns the projected final size when it should.
pub(crate) fn exceeds_limit(written: u64, progress: f64, limit: u64) -> Option<u64> {
    if written > limit {
        let projected = if progress > 0.0 {
            (written as f64 / (progress / 100.0)) as u64
        } else {
            written
        };
        return Some(projected.max(written));
    }
    if (PROJECTION_MIN_PROGRESS..100.0).contains(&progress) {
        let projected = written as f64 / (progress / 100.0);
        if projected > limit as f64 * projection_margin(progress) {
            return Some(projected as u64);
        }
    }
    None
}

fn children() -> &'static Mutex<HashMap<String, std::process::Child>> {
    static CHILDREN: OnceLock<Mutex<HashMap<String, std::process::Child>>> = OnceLock::new();
    CHILDREN.get_or_init(|| Mutex::new(HashMap::new()))
}

fn sanitize(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned
        .chars()
        .rev()
        .take(120)
        .collect::<String>()
        .chars()
        .rev()
        .collect::<String>();
    trimmed
}

/// Creates a unique temp directory under `$APPDATA/cache` and returns the
/// input/output absolute paths inside it.
#[tauri::command]
pub fn encode_paths(
    app: AppHandle,
    input_name: String,
    output_name: String,
) -> Result<EncodePaths, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("no app data dir: {e}"))?
        .join("cache");
    let unique = format!(
        "job-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis()
    );
    let dir = base.join(unique);
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("could not create {}: {e}", dir.display()))?;
    Ok(EncodePaths {
        input_path: dir
            .join(sanitize(&input_name))
            .to_string_lossy()
            .into_owned(),
        output_path: dir
            .join(sanitize(&output_name))
            .to_string_lossy()
            .into_owned(),
    })
}

/// Runs ffmpeg with the given argument list, streaming `encode-progress`
/// events (`{ requestId, progress }`, progress 0-100) parsed from stdout.
#[tauri::command]
pub async fn encode_video(
    app: AppHandle,
    request: EncodeRequest,
) -> Result<EncodeResultJson, String> {
    if let Some(parent) = std::path::Path::new(&request.output_path).parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("could not create {}: {e}", parent.display()))?;
        }
    }

    let ffmpeg = crate::resolve_exe(&app, "ffmpeg").ok_or_else(|| {
        "ffmpeg not found (download via setup, or install it on PATH)".to_string()
    })?;

    // stdout carries the `-progress` key=value stream; stderr carries the log.
    let mut args = request.args.clone();
    args.splice(
        0..0,
        [
            "-hide_banner".to_string(),
            "-progress".to_string(),
            "pipe:1".to_string(),
            "-y".to_string(),
        ],
    );

    let started = std::time::Instant::now();
    let mut child = Command::new(&ffmpeg)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("ffmpeg spawn failed ({e}) — path: {ffmpeg}"))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "ffmpeg stdout unavailable".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "ffmpeg stderr unavailable".to_string())?;
    let request_id = request.request_id.clone();
    let duration = request.duration_seconds;

    {
        let mut guard = children()
            .lock()
            .map_err(|_| "encode registry poisoned".to_string())?;
        guard.insert(request_id.clone(), child);
    }

    // Drain stderr into a bounded ring buffer for diagnostics.
    let log_handle = std::thread::spawn(move || {
        let mut tail: Vec<String> = Vec::new();
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            if tail.len() >= 160 {
                tail.remove(0);
            }
            tail.push(line);
        }
        tail
    });

    let app_for_progress = app.clone();
    let progress_request_id = request_id.clone();
    let max_output_bytes = request.max_output_bytes;
    // (observed bytes, projected bytes, progress) when the size guard trips.
    let progress_handle = std::thread::spawn(move || -> Option<(u64, u64, f64)> {
        let mut progress = 0.0_f64;
        let mut tripped: Option<(u64, u64, f64)> = None;
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(value) = line
                .strip_prefix("out_time_us=")
                .or_else(|| line.strip_prefix("out_time_ms="))
            {
                if let Ok(micros) = value.trim().parse::<i64>() {
                    if duration > 0.0 {
                        let seconds = micros as f64 / 1_000_000.0;
                        progress = ((seconds / duration) * 100.0).clamp(0.0, 100.0);
                        let _ = app_for_progress.emit(
                            "encode-progress",
                            serde_json::json!({ "requestId": progress_request_id, "progress": progress }),
                        );
                    }
                }
            } else if let Some(value) = line.strip_prefix("total_size=") {
                if let (Some(limit), Ok(written), None) =
                    (max_output_bytes, value.trim().parse::<u64>(), tripped)
                {
                    if let Some(projected) = exceeds_limit(written, progress, limit) {
                        tripped = Some((written, projected, progress));
                        // Stop ffmpeg now; the wait loop sees the child gone.
                        let _ = abort_encode(progress_request_id.clone());
                    }
                }
            }
        }
        tripped
    });

    // Wait for the child while holding it out of the registry when finished.
    let mut status: Option<std::process::ExitStatus> = None;
    {
        loop {
            let mut guard = children()
                .lock()
                .map_err(|_| "encode registry poisoned".to_string())?;
            match guard.get_mut(&request_id) {
                Some(child) => match child.try_wait() {
                    Ok(Some(s)) => {
                        status = Some(s);
                        let _ = guard.remove(&request_id);
                        break;
                    }
                    Ok(None) => {
                        drop(guard);
                        std::thread::sleep(std::time::Duration::from_millis(60));
                    }
                    Err(e) => {
                        let _ = guard.remove(&request_id);
                        return Err(format!("ffmpeg wait failed: {e}"));
                    }
                },
                None => {
                    // Child was killed via abort_encode (which reaped it) — we
                    // report abort instead of pretending the encode succeeded.
                    drop(guard);
                    break;
                }
            }
        }
    }

    let tripped = progress_handle.join().unwrap_or(None);
    let log_tail = log_handle.join().unwrap_or_default();

    // Best-effort cleanup of the input temp file; the output is left for the frontend.
    if request.delete_input.unwrap_or(true) {
        let _ = std::fs::remove_file(&request.input_path);
    }

    let size_bytes = std::fs::metadata(&request.output_path)
        .map(|m| m.len())
        .unwrap_or(0);
    let exit_code = status.and_then(|s| s.code()).unwrap_or(-1);

    // A copy that ended up (or was heading to be) larger than the limit is never kept.
    let finished_too_big = exit_code == 0
        && request.max_output_bytes.is_some_and(|limit| size_bytes > limit);
    if tripped.is_some() || finished_too_big {
        let _ = std::fs::remove_file(&request.output_path);
        let (observed, projected, at) = tripped.unwrap_or((size_bytes, size_bytes, 100.0));
        return Ok(EncodeResultJson {
            duration_ms: started.elapsed().as_millis() as u64,
            exit_code,
            size_bytes: 0,
            log_tail,
            exceeded_limit: true,
            observed_bytes: observed,
            projected_bytes: projected,
            stopped_at_progress: at,
        });
    }

    Ok(EncodeResultJson {
        duration_ms: started.elapsed().as_millis() as u64,
        exit_code,
        size_bytes,
        log_tail,
        exceeded_limit: false,
        observed_bytes: size_bytes,
        projected_bytes: size_bytes,
        stopped_at_progress: 100.0,
    })
}

/// Kills the ffmpeg child registered under `request_id`, if any.
#[tauri::command]
pub fn abort_encode(request_id: String) -> Result<bool, String> {
    let mut guard = children()
        .lock()
        .map_err(|_| "encode registry poisoned".to_string())?;
    if let Some(mut child) = guard.remove(&request_id) {
        let _ = child.kill();
        let _ = child.wait();
        Ok(true)
    } else {
        Ok(false)
    }
}

/// Returns the `-encoders` listing from the native ffmpeg, for capability detection.
#[tauri::command]
pub fn ffmpeg_encoders(app: AppHandle) -> Result<String, String> {
    let ffmpeg = crate::resolve_exe(&app, "ffmpeg").ok_or_else(|| {
        "ffmpeg not found (download via setup, or install it on PATH)".to_string()
    })?;
    let output = Command::new(&ffmpeg)
        .args(["-hide_banner", "-encoders"])
        .output()
        .map_err(|e| format!("ffmpeg -encoders spawn failed: {e}"))?;
    // ffmpeg prints the encoder table on stdout; keep stdout only.
    let mut buf = Vec::new();
    let _ = output.stdout.take(1 << 22).read_to_end(&mut buf);
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

/// Removes a temp directory created by `encode_paths` (best effort).
#[tauri::command]
pub fn cleanup_encode_dir(path: String) -> Result<bool, String> {
    let p = std::path::Path::new(&path);
    if p.is_dir() && p.to_string_lossy().contains("cache") {
        std::fs::remove_dir_all(p).map_err(|e| format!("cleanup {path}: {e}"))?;
        return Ok(true);
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::exceeds_limit;

    #[test]
    fn hard_limit_trips_as_soon_as_written_bytes_pass_it() {
        assert!(exceeds_limit(1_001, 5.0, 1_000).is_some());
        assert!(exceeds_limit(1_000, 5.0, 1_000).is_none());
    }

    #[test]
    fn projection_waits_for_enough_progress() {
        // 30% of the limit after 10% of the video projects 3x, but too early to trust.
        assert!(exceeds_limit(300, 10.0, 1_000).is_none());
        // At 25% progress the projection (1.5x) clears the 1.4x margin.
        assert_eq!(exceeds_limit(375, 25.0, 1_000), Some(1_500));
    }

    #[test]
    fn projection_needs_a_clear_margin() {
        // Projected 1.3x at 25%: could still settle under the limit, keep going.
        assert!(exceeds_limit(325, 25.0, 1_000).is_none());
        // Projected 1.3x at 75%: the margin has narrowed to 1.2x, stop.
        assert!(exceeds_limit(975, 75.0, 1_000).is_some());
    }
}
