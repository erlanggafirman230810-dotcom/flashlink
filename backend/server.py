from __future__ import annotations

import asyncio
import ipaddress
import json
import os
import re
import shutil
import socket
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import unquote, urljoin, urlparse

import httpx
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel
from starlette.background import BackgroundTask

APP_DIR = Path(__file__).resolve().parent
MAX_INPUT_BYTES = int(os.getenv("FLASHLINK_MAX_INPUT_BYTES", str(1024 * 1024 * 1024)))  # 1 GiB
PROCESS_TIMEOUT_SECONDS = int(os.getenv("FLASHLINK_PROCESS_TIMEOUT", "1800"))
ALLOWED_ORIGINS = [
    item.strip()
    for item in os.getenv(
        "FLASHLINK_ALLOWED_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173,http://localhost:5500,http://127.0.0.1:5500",
    ).split(",")
    if item.strip()
]
REQUIRE_AUTH = os.getenv("FLASHLINK_REQUIRE_AUTH", "false").lower() in {"1", "true", "yes", "on"}
ALLOWED_EMAILS = {
    item.strip().lower()
    for item in os.getenv("FLASHLINK_ALLOWED_EMAILS", "").split(",")
    if item.strip()
}

YOUTUBE_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com",
    "googlevideo.com",
    "ytimg.com",
}

app = FastAPI(title="Flashlink Media Engine", version="0.3.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
    expose_headers=["Content-Disposition", "Content-Length", "X-Flashlink-Output"],
)


class ProcessUrlRequest(BaseModel):
    url: str
    format: str


class InspectRequest(BaseModel):
    url: str


def require_user(authorization: str | None = Header(default=None)):
    """Optionally require a Firebase ID token for public deployments.

    Keep FLASHLINK_REQUIRE_AUTH=false for local development. For hosted deployments,
    enable it and provide FIREBASE_SERVICE_ACCOUNT_JSON as a server-side secret.
    """
    if not REQUIRE_AUTH:
        return None
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Login dengan Google terlebih dahulu untuk menggunakan Media Engine.")

    token = authorization.split(" ", 1)[1].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Token login tidak ditemukan. Silakan login ulang.")

    try:
        import firebase_admin
        from firebase_admin import auth as firebase_auth, credentials

        if not firebase_admin._apps:
            service_account_json = os.getenv("FIREBASE_SERVICE_ACCOUNT_JSON", "").strip()
            if not service_account_json:
                raise RuntimeError("FIREBASE_SERVICE_ACCOUNT_JSON belum dikonfigurasi.")
            firebase_admin.initialize_app(credentials.Certificate(json.loads(service_account_json)))
        decoded = firebase_auth.verify_id_token(token, check_revoked=True)
    except Exception as exc:
        raise HTTPException(status_code=401, detail="Sesi Google tidak valid atau konfigurasi Firebase Admin belum benar.") from exc

    email = str(decoded.get("email", "")).lower()
    if ALLOWED_EMAILS and email not in ALLOWED_EMAILS:
        raise HTTPException(status_code=403, detail="Akun Google ini belum diizinkan menggunakan Flashlink Media Engine.")
    return {"uid": decoded.get("uid"), "email": email}


def is_youtube_host(host: str) -> bool:
    host = host.lower().rstrip(".")
    return any(host == item or host.endswith("." + item) for item in YOUTUBE_HOSTS)


def validate_http_url(raw_url: str, *, block_youtube: bool = True) -> str:
    try:
        parsed = urlparse(raw_url.strip())
    except Exception as exc:
        raise HTTPException(status_code=400, detail="URL tidak valid.") from exc

    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise HTTPException(status_code=400, detail="Gunakan URL media HTTP atau HTTPS yang valid.")
    if parsed.username or parsed.password:
        raise HTTPException(status_code=400, detail="URL yang berisi kredensial tidak diizinkan.")
    if block_youtube and is_youtube_host(parsed.hostname):
        raise HTTPException(
            status_code=422,
            detail=(
                "Link YouTube dapat digunakan untuk pratinjau metadata, tetapi aplikasi ini tidak mengambil "
                "stream/download dari YouTube. Untuk memproses video milikmu, pilih file sumber dari perangkat "
                "atau gunakan URL unduhan langsung yang memang disediakan pemilik konten."
            ),
        )
    return raw_url.strip()


def ensure_public_host(host: str, port: int) -> None:
    """Reject local/private/reserved destinations before the API fetches a remote media URL."""
    try:
        literal = ipaddress.ip_address(host)
        addresses = [literal]
    except ValueError:
        try:
            records = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
            addresses = [ipaddress.ip_address(record[4][0]) for record in records]
        except socket.gaierror as exc:
            raise HTTPException(status_code=400, detail="Host URL tidak dapat ditemukan.") from exc

    if not addresses or any(not address.is_global for address in addresses):
        raise HTTPException(status_code=400, detail="URL menuju alamat jaringan privat/lokal tidak diizinkan.")


def safe_filename(value: str, fallback: str = "flashlink-media") -> str:
    value = unquote(value or "").replace("\\", "/").split("/")[-1]
    value = re.sub(r"[\x00-\x1f<>:\"/\\|?*]+", "_", value).strip(" ._")
    value = re.sub(r"\s+", " ", value)
    if not value or value in {".", ".."}:
        value = fallback
    return value[:140]


def get_url_filename(url: str, response: httpx.Response) -> str:
    disposition = response.headers.get("content-disposition", "")
    match = re.search(r"filename\*=UTF-8''([^;]+)", disposition, re.I)
    if match:
        return safe_filename(match.group(1))
    match = re.search(r'filename="?([^";]+)', disposition, re.I)
    if match:
        return safe_filename(match.group(1))
    name = Path(urlparse(url).path).name
    return safe_filename(name, "remote-media")


def get_ffmpeg_tools() -> tuple[str, str]:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if not ffmpeg or not ffprobe:
        raise HTTPException(
            status_code=503,
            detail="FFmpeg belum terpasang. Install FFmpeg dan pastikan ffmpeg serta ffprobe tersedia di PATH.",
        )
    return ffmpeg, ffprobe


def inspect_streams(source: Path, ffprobe: str) -> set[str]:
    result = subprocess.run(
        [ffprobe, "-v", "error", "-show_entries", "stream=codec_type", "-of", "json", str(source)],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    if result.returncode != 0:
        raise HTTPException(status_code=422, detail="File sumber bukan media yang dapat dibaca FFmpeg.")
    try:
        data = json.loads(result.stdout or "{}")
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=422, detail="Metadata media tidak dapat dibaca.") from exc
    return {stream.get("codec_type") for stream in data.get("streams", [])}


def transcode_media(source: Path, output: Path, output_format: str) -> None:
    ffmpeg, ffprobe = get_ffmpeg_tools()
    streams = inspect_streams(source, ffprobe)
    if output_format == "mp3" and "audio" not in streams:
        raise HTTPException(status_code=422, detail="File sumber tidak memiliki audio. Pilih file lain atau format MP4.")
    if output_format == "mp4" and "video" not in streams:
        raise HTTPException(status_code=422, detail="File sumber tidak memiliki video. Pilih MP3 untuk file audio.")

    if output_format == "mp3":
        command = [
            ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", str(source),
            "-map", "0:a:0", "-vn", "-codec:a", "libmp3lame", "-q:a", "2", str(output),
        ]
    else:
        command = [
            ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", str(source),
            "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast",
            "-crf", "23", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(output),
        ]

    try:
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=PROCESS_TIMEOUT_SECONDS,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise HTTPException(status_code=408, detail="Proses media melewati batas waktu. Coba file yang lebih kecil.") from exc

    if result.returncode != 0 or not output.exists() or output.stat().st_size == 0:
        detail = (result.stderr or "FFmpeg gagal memproses file.").strip()[-1200:]
        raise HTTPException(status_code=422, detail=f"Pemrosesan media gagal: {detail}")


def prepare_response(temp_dir: str, output: Path, filename: str, output_format: str) -> FileResponse:
    media_type = "audio/mpeg" if output_format == "mp3" else "video/mp4"
    return FileResponse(
        path=output,
        media_type=media_type,
        filename=filename,
        headers={"X-Flashlink-Output": output_format},
        background=BackgroundTask(shutil.rmtree, temp_dir, ignore_errors=True),
    )


async def save_upload(upload: UploadFile, destination: Path) -> str:
    total = 0
    with destination.open("wb") as output:
        while True:
            chunk = await upload.read(1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > MAX_INPUT_BYTES:
                raise HTTPException(status_code=413, detail="File terlalu besar. Batas input saat ini 1 GiB.")
            output.write(chunk)
    if total == 0:
        raise HTTPException(status_code=400, detail="File yang dipilih kosong.")
    return upload.filename or "uploaded-media"


async def download_remote_media(raw_url: str, destination: Path) -> str:
    current_url = validate_http_url(raw_url)
    timeout = httpx.Timeout(connect=15, read=60, write=30, pool=15)
    total = 0

    async with httpx.AsyncClient(timeout=timeout, follow_redirects=False, headers={"User-Agent": "FlashlinkStudio/0.3 media-fetch"}) as client:
        for redirect_count in range(6):
            parsed = urlparse(current_url)
            port = parsed.port or (443 if parsed.scheme == "https" else 80)
            ensure_public_host(parsed.hostname or "", port)
            async with client.stream("GET", current_url) as response:
                if response.status_code in {301, 302, 303, 307, 308}:
                    location = response.headers.get("location")
                    if not location:
                        raise HTTPException(status_code=400, detail="Redirect URL tidak lengkap.")
                    current_url = validate_http_url(urljoin(current_url, location))
                    continue
                if response.status_code >= 400:
                    raise HTTPException(status_code=400, detail=f"Sumber media menolak permintaan (HTTP {response.status_code}).")

                content_type = response.headers.get("content-type", "").split(";", 1)[0].lower()
                if not (content_type.startswith("audio/") or content_type.startswith("video/") or content_type == "application/octet-stream"):
                    raise HTTPException(status_code=415, detail=f"URL tersebut bukan file audio/video yang dapat diproses (Content-Type: {content_type or 'unknown'}).")

                content_length = response.headers.get("content-length")
                if content_length and int(content_length) > MAX_INPUT_BYTES:
                    raise HTTPException(status_code=413, detail="File sumber melebihi batas 1 GiB.")

                with destination.open("wb") as output:
                    async for chunk in response.aiter_bytes(1024 * 1024):
                        total += len(chunk)
                        if total > MAX_INPUT_BYTES:
                            raise HTTPException(status_code=413, detail="File sumber melebihi batas 1 GiB.")
                        output.write(chunk)
                if total == 0:
                    raise HTTPException(status_code=400, detail="File sumber kosong.")
                return get_url_filename(current_url, response)

        raise HTTPException(status_code=400, detail="Terlalu banyak redirect saat mengambil sumber media.")


def make_temp_workspace() -> tuple[str, Path, Path]:
    temp_dir = tempfile.mkdtemp(prefix="flashlink-")
    root = Path(temp_dir)
    return temp_dir, root / "source.bin", root / "converted-output"


@app.get("/api/health")
async def health():
    ffmpeg_ok = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))
    return {
        "ok": True,
        "service": "Flashlink Media Engine",
        "version": "0.3.0",
        "ffmpeg_available": ffmpeg_ok,
        "auth_required": REQUIRE_AUTH,
        "max_input_bytes": MAX_INPUT_BYTES,
    }


@app.post("/api/inspect-youtube")
async def inspect_youtube(payload: InspectRequest, user=Depends(require_user)):
    raw_url = payload.url.strip()
    parsed = urlparse(raw_url)
    if not parsed.hostname or not is_youtube_host(parsed.hostname):
        raise HTTPException(status_code=400, detail="Masukkan URL YouTube yang valid untuk inspeksi metadata.")
    try:
        async with httpx.AsyncClient(timeout=15, follow_redirects=True) as client:
            response = await client.get("https://www.youtube.com/oembed", params={"url": raw_url, "format": "json"})
        if response.status_code != 200:
            raise HTTPException(status_code=404, detail="Metadata video tidak tersedia. Periksa apakah video bersifat publik.")
        data = response.json()
        return {
            "ok": True,
            "title": data.get("title", "YouTube video"),
            "author": data.get("author_name", "YouTube creator"),
            "thumbnail_url": data.get("thumbnail_url"),
            "downloadable": False,
            "message": "Metadata tersedia. Untuk transfer, pilih file sumber milikmu atau URL unduhan langsung yang diizinkan pemilik konten.",
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Tidak dapat mengambil metadata YouTube: {exc}") from exc


@app.post("/api/process-upload")
async def process_upload(
    file: UploadFile = File(...),
    format: str = Form(...),
    user=Depends(require_user),
):
    output_format = format.lower().strip()
    if output_format not in {"mp3", "mp4"}:
        raise HTTPException(status_code=400, detail="Format output harus MP3 atau MP4.")
    get_ffmpeg_tools()
    temp_dir, source_path, output_base = make_temp_workspace()
    try:
        original_name = safe_filename(await save_upload(file, source_path))
        output_path = output_base.with_suffix(f".{output_format}")
        await asyncio.to_thread(transcode_media, source_path, output_path, output_format)
        output_name = safe_filename(Path(original_name).stem, "flashlink-media") + f".{output_format}"
        return prepare_response(temp_dir, output_path, output_name, output_format)
    except Exception:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise
    finally:
        await file.close()


@app.post("/api/process-url")
async def process_url(payload: ProcessUrlRequest, user=Depends(require_user)):
    output_format = payload.format.lower().strip()
    if output_format not in {"mp3", "mp4"}:
        raise HTTPException(status_code=400, detail="Format output harus MP3 atau MP4.")
    raw_url = validate_http_url(payload.url)
    get_ffmpeg_tools()
    temp_dir, source_path, output_base = make_temp_workspace()
    try:
        original_name = safe_filename(await download_remote_media(raw_url, source_path))
        output_path = output_base.with_suffix(f".{output_format}")
        await asyncio.to_thread(transcode_media, source_path, output_path, output_format)
        output_name = safe_filename(Path(original_name).stem, "flashlink-media") + f".{output_format}"
        return prepare_response(temp_dir, output_path, output_name, output_format)
    except Exception:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("server:app", host="127.0.0.1", port=int(os.getenv("PORT", "8000")), reload=False)
