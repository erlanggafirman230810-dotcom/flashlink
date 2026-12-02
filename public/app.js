const $ = (selector) => document.querySelector(selector);

const HISTORY_KEY = 'flashlink-history-v2';
const SETTINGS_KEY = 'flashlink-settings-v2';
const DB_NAME = 'flashlink-usb-store';
const STORE_NAME = 'handles';
const FIREBASE_VERSION = '13.4.0';
const API_BASE = (window.FLASHLINK_API_BASE || '').replace(/\/$/, '');

const defaultSettings = {
  autoDetect: true,
  smoothAnimations: true,
  helpfulMessages: true,
};

const state = {
  directoryHandle: null,
  connected: false,
  usbStatus: 'disconnected',
  format: 'mp3',
  videoId: null,
  pollingTimer: null,
  settings: loadSettings(),
  auth: null,
  db: null,
  authUser: null,
  firebaseReady: false,
  firebaseSdk: null,
  selectedFile: null,
};

async function apiAuthorizationHeaders() {
  if (!state.authUser || typeof state.authUser.getIdToken !== 'function') return {};
  const token = await state.authUser.getIdToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function safeJsonParse(value, fallback) {
  try { return value ? JSON.parse(value) : fallback; } catch { return fallback; }
}

function loadSettings() {
  return { ...defaultSettings, ...safeJsonParse(localStorage.getItem(SETTINGS_KEY), {}) };
}

function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  applySettings();
}

function loadHistory() {
  const data = safeJsonParse(localStorage.getItem(HISTORY_KEY), []);
  return Array.isArray(data) ? data : [];
}

function saveLocalHistory(history) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, 100)));
}

function showNotice(message, type = 'info') {
  const notice = $('#notice');
  notice.classList.remove('success', 'error');
  if (type !== 'info') notice.classList.add(type);
  $('#notice-text').textContent = message;
  notice.hidden = false;
}

function openDialog(id) {
  const dialog = document.getElementById(id);
  if (dialog && !dialog.open) dialog.showModal();
}

function closeDialog(dialog) {
  if (dialog?.open) dialog.close();
}

function setupDialogs() {
  document.querySelectorAll('[data-close-dialog]').forEach((button) => {
    button.addEventListener('click', () => closeDialog(button.closest('dialog')));
  });
  document.querySelectorAll('dialog.app-dialog').forEach((dialog) => {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) closeDialog(dialog);
    });
  });
  document.querySelectorAll('[data-open-account]').forEach((button) => {
    button.addEventListener('click', () => openDialog('account-dialog'));
  });
}

function setUsbState(status, detail = '') {
  const scene = $('#usb-scene');
  const pill = $('#usb-status-pill');
  const label = $('#usb-status-label');
  const caption = $('#scene-caption-text');
  const name = $('#usb-device-name');
  const sub = $('#usb-device-detail');
  const connectBtn = $('#connect-usb-btn');
  const testWriteBtn = $('#test-write-btn');
  const previousStatus = state.usbStatus;
  const changed = previousStatus !== status;
  state.usbStatus = status;

  if (changed) {
    scene.classList.remove('is-connected', 'is-disconnected', 'is-transferring', 'is-connecting');
    pill.classList.remove('connected', 'disconnected');
  }

  if (status === 'connected' || status === 'transferring') {
    state.connected = true;
    testWriteBtn.disabled = false;
    scene.classList.add('is-connected');
    if (status === 'transferring') scene.classList.add('is-transferring');
    pill.classList.add('connected');
    label.textContent = status === 'transferring' ? 'TRANSFERRING' : 'CONNECTED';
    caption.textContent = status === 'transferring' ? 'Data is flowing to your USB drive' : 'USB drive connected and ready';
    name.textContent = state.directoryHandle?.name || 'USB destination selected';
    sub.textContent = detail || 'Destination folder is accessible';
    connectBtn.innerHTML = '<span>✓</span> Change USB';
  } else if (status === 'permission') {
    state.connected = false;
    testWriteBtn.disabled = true;
    scene.classList.add('is-disconnected');
    pill.classList.add('disconnected');
    label.textContent = 'PERMISSION NEEDED';
    caption.textContent = 'Reconnect permission to continue';
    name.textContent = state.directoryHandle?.name || 'USB permission required';
    sub.textContent = 'Click reconnect to grant access again';
    connectBtn.innerHTML = '<span>↻</span> Reconnect';
  } else {
    state.connected = false;
    testWriteBtn.disabled = true;
    scene.classList.add('is-disconnected');
    pill.classList.add('disconnected');
    label.textContent = 'NOT CONNECTED';
    caption.textContent = 'Waiting for a USB drive';
    name.textContent = 'No drive selected';
    sub.textContent = detail || 'Connect a USB drive to continue';
    connectBtn.innerHTML = '<span>＋</span> Connect USB';
  }

  if (changed && previousStatus === 'connected' && status === 'disconnected') {
    showNotice('Akses ke folder USB terputus. Pastikan flashdisk masih terpasang, lalu sambungkan kembali jika diperlukan.', 'error');
  }
  if (changed && status === 'connected' && previousStatus !== 'transferring') {
    if (state.settings.helpfulMessages) showNotice(`Flashdisk “${state.directoryHandle?.name || 'USB drive'}” siap digunakan.`, 'success');
  }
}

function extractYouTubeId(rawUrl) {
  try {
    const url = new URL(rawUrl.trim());
    const host = url.hostname.replace(/^www\./, '').replace(/^m\./, '');
    if (host === 'youtu.be') return url.pathname.split('/').filter(Boolean)[0] || null;
    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      if (url.pathname === '/watch') return url.searchParams.get('v');
      const parts = url.pathname.split('/').filter(Boolean);
      if (['shorts', 'embed', 'live'].includes(parts[0])) return parts[1] || null;
    }
  } catch { return null; }
  return null;
}

function isYouTubeLink(rawUrl) {
  try {
    const host = new URL(rawUrl.trim()).hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    return host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be' || host === 'youtube-nocookie.com';
  } catch { return false; }
}

function isHttpUrl(rawUrl) {
  try {
    const url = new URL(rawUrl.trim());
    return ['http:', 'https:'].includes(url.protocol) && Boolean(url.hostname);
  } catch { return false; }
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'Unknown size';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function updateVideoPreview() {
  const rawUrl = $('#youtube-url').value.trim();
  const image = $('#video-thumbnail');
  const placeholder = $('#thumbnail-placeholder');
  const duration = $('#video-duration');

  if (state.selectedFile) {
    state.videoId = null;
    image.hidden = true;
    image.removeAttribute('src');
    placeholder.hidden = false;
    placeholder.querySelector('span').textContent = 'LOCAL MEDIA FILE SELECTED';
    duration.hidden = true;
    $('#video-title').textContent = state.selectedFile.name;
    $('#video-meta').textContent = `${state.selectedFile.type || 'Media file'} · ${formatBytes(state.selectedFile.size)}`;
    $('#preview-status-text').textContent = 'Ready for media processing';
    return true;
  }

  const videoId = extractYouTubeId(rawUrl);
  state.videoId = videoId;
  if (videoId && /^[\w-]{6,}$/.test(videoId)) {
    image.src = `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;
    image.hidden = false;
    placeholder.hidden = true;
    duration.hidden = false;
    $('#video-title').textContent = 'YouTube video detected';
    $('#video-meta').textContent = `Video ID: ${videoId} · Metadata preview only`;
    $('#preview-status-text').textContent = 'YouTube link recognized';
    image.onerror = () => {
      image.hidden = true;
      placeholder.hidden = false;
      placeholder.querySelector('span').textContent = 'YOUTUBE PREVIEW';
      $('#preview-status-text').textContent = 'Thumbnail unavailable';
    };
    return true;
  }

  if (isHttpUrl(rawUrl) && !isYouTubeLink(rawUrl)) {
    image.hidden = true;
    image.removeAttribute('src');
    placeholder.hidden = false;
    placeholder.querySelector('span').textContent = 'DIRECT MEDIA URL';
    duration.hidden = true;
    $('#video-title').textContent = 'Direct media source';
    $('#video-meta').textContent = 'The media engine will verify the file type';
    $('#preview-status-text').textContent = 'URL format looks valid';
    return true;
  }

  image.hidden = true;
  image.removeAttribute('src');
  placeholder.hidden = false;
  placeholder.querySelector('span').textContent = 'PASTE A LINK OR CHOOSE A FILE';
  duration.hidden = true;
  $('#video-title').textContent = 'Your media preview will appear here';
  $('#video-meta').textContent = 'Choose a local media file or paste a source URL';
  $('#preview-status-text').textContent = 'Waiting for media source';
  return false;
}

function openHandleDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function storeDirectoryHandle(handle) {
  const db = await openHandleDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(handle, 'usb-directory');
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

async function loadDirectoryHandle() {
  const db = await openHandleDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const request = tx.objectStore(STORE_NAME).get('usb-directory');
    request.onsuccess = () => { const value = request.result || null; db.close(); resolve(value); };
    request.onerror = () => { db.close(); reject(request.error); };
  });
}

async function chooseUsbDirectory() {
  if (!('showDirectoryPicker' in window)) {
    showNotice('Browser ini belum mendukung pemilihan folder langsung. Gunakan Chrome atau Edge terbaru melalui localhost/HTTPS.', 'error');
    return;
  }
  try {
    const handle = await window.showDirectoryPicker({ id: 'flashlink-destination', mode: 'readwrite' });
    const permission = await handle.requestPermission({ mode: 'readwrite' });
    if (permission !== 'granted') {
      state.directoryHandle = handle;
      setUsbState('permission');
      showNotice('Izin tulis belum diberikan. Klik Reconnect untuk meminta izin lagi.', 'error');
      return;
    }
    state.directoryHandle = handle;
    await storeDirectoryHandle(handle);
    await probeUsb(true);
    showNotice(`USB destination “${handle.name}” siap. File uji bisa ditulis langsung ke folder yang dipilih.`, 'success');
  } catch (error) {
    if (error?.name === 'AbortError') return;
    console.error(error);
    showNotice(`Tidak bisa mengakses folder USB: ${error.message || error}`, 'error');
  }
}

async function probeUsb(fromUserAction = false) {
  if (!state.directoryHandle) {
    setUsbState('disconnected');
    return false;
  }
  try {
    let permission = await state.directoryHandle.queryPermission({ mode: 'readwrite' });
    if (permission !== 'granted' && fromUserAction) {
      permission = await state.directoryHandle.requestPermission({ mode: 'readwrite' });
    }
    if (permission !== 'granted') {
      setUsbState('permission');
      return false;
    }
    const iterator = state.directoryHandle.values();
    await iterator.next();
    setUsbState('connected');
    return true;
  } catch (error) {
    console.warn('USB probe failed:', error);
    setUsbState('disconnected', 'Drive is unavailable. Reconnect it or choose the folder again.');
    return false;
  }
}

async function restoreUsbHandle() {
  try {
    const handle = await loadDirectoryHandle();
    if (!handle) return;
    state.directoryHandle = handle;
    await probeUsb(false);
    if (!state.connected && state.settings.helpfulMessages) {
      showNotice('Folder USB sebelumnya ditemukan, tetapi browser mungkin meminta izin ulang atau drive sedang tidak terpasang.', 'info');
    }
  } catch (error) {
    console.warn('Could not restore USB handle:', error);
  }
}

async function writeTestFile() {
  if (!state.directoryHandle || !(await probeUsb(false))) {
    showNotice('USB belum siap. Hubungkan flashdisk terlebih dahulu.', 'error');
    return;
  }
  const button = $('#test-write-btn');
  button.disabled = true;
  button.textContent = 'Writing…';
  try {
    const fileHandle = await state.directoryHandle.getFileHandle('FLASHLINK-USB-TEST.txt', { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(`FLASHLINK USB TEST\nCreated: ${new Date().toLocaleString()}\nThis file confirms that the browser can write to this selected destination.\n`);
    await writable.close();
    showNotice('Berhasil! File FLASHLINK-USB-TEST.txt sudah ditulis langsung ke folder flashdisk pilihanmu.', 'success');
  } catch (error) {
    console.error(error);
    showNotice(`Gagal menulis ke USB: ${error.message || error}`, 'error');
    await probeUsb(false);
  } finally {
    button.textContent = 'Test Write';
    button.disabled = !state.connected;
  }
}

function makeHistoryEntry(status, title = 'Media processed') {
  const rawUrl = $('#youtube-url').value.trim();
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    url: rawUrl || state.selectedFile?.name || '',
    videoId: state.videoId,
    format: state.format,
    title,
    status,
    createdAt: new Date().toISOString(),
  };
}

function setProgress(label, percent = null, mode = 'transfer') {
  const container = $('#transfer-progress');
  const bar = $('#progress-bar');
  container.hidden = false;
  container.classList.toggle('processing', mode === 'processing');
  container.classList.toggle('complete', mode === 'complete');
  $('#progress-label').textContent = label;
  if (percent === null) {
    $('#progress-percent').textContent = mode === 'processing' ? 'PROCESSING' : 'STREAMING';
    bar.classList.add('indeterminate');
    bar.style.width = '34%';
  } else {
    $('#progress-percent').textContent = `${Math.round(percent)}%`;
    bar.classList.remove('indeterminate');
    bar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  }
}

function hideProgress() {
  const container = $('#transfer-progress');
  container.hidden = true;
  container.classList.remove('processing', 'complete');
  $('#progress-bar').classList.remove('indeterminate');
  $('#progress-bar').style.width = '0%';
}

function outputFilenameFromResponse(response, fallback) {
  const disposition = response.headers.get('content-disposition') || '';
  const utf8 = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8?.[1]) {
    try { return decodeURIComponent(utf8[1].replace(/^"|"$/g, '')); } catch { /* use fallback */ }
  }
  const plain = disposition.match(/filename="?([^";]+)"?/i);
  if (plain?.[1]) return plain[1].trim();
  return fallback;
}

function safeOutputFilename(name) {
  return (name || 'flashlink-output').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 150);
}

async function showYoutubeMetadataOnly(rawUrl) {
  try {
    if (!API_BASE) throw new Error('Cloud Media Engine belum dikonfigurasi. Deploy backend lalu isi URL API di public/api-config.js.');
    const response = await fetch(`${API_BASE}/api/inspect-youtube`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...await apiAuthorizationHeaders() },
      body: JSON.stringify({ url: rawUrl }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || 'Metadata YouTube tidak dapat dimuat.');
    $('#video-title').textContent = data.title || 'YouTube video detected';
    $('#video-meta').textContent = `${data.author || 'YouTube creator'} · Preview metadata`;
    $('#preview-status-text').textContent = 'Metadata loaded · not downloadable here';
    return data;
  } catch (error) {
    $('#preview-status-text').textContent = 'YouTube link recognized · metadata unavailable';
    throw error;
  }
}

async function streamResponseToUsb(response, fallbackName) {
  if (!state.directoryHandle || !(await probeUsb(false))) {
    throw new Error('USB destination tidak lagi tersedia. Hubungkan kembali flashdisk.');
  }
  const contentLength = Number(response.headers.get('content-length')) || 0;
  const filename = safeOutputFilename(outputFilenameFromResponse(response, fallbackName));
  const fileHandle = await state.directoryHandle.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  let written = 0;
  let reader;
  try {
    setUsbState('transferring', `Writing ${filename}`);
    setProgress(`Writing ${filename} to USB`, 0, 'transfer');
    if (response.body?.getReader) {
      reader = response.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        await writable.write(value);
        written += value.byteLength;
        if (contentLength > 0) {
          setProgress(`Writing ${filename} · ${formatBytes(written)} / ${formatBytes(contentLength)}`, (written / contentLength) * 100, 'transfer');
        } else {
          setProgress(`Writing ${filename} · ${formatBytes(written)}`, null, 'transfer');
        }
      }
    } else {
      const blob = await response.blob();
      await writable.write(blob);
      written = blob.size;
      setProgress(`Writing ${filename}`, 100, 'transfer');
    }
    await writable.close();
    setProgress('Transfer completed', 100, 'complete');
    setUsbState('connected', 'File saved successfully');
    return { filename, bytes: written };
  } catch (error) {
    try { await writable.abort(error); } catch { /* stream may already be closed */ }
    try { await reader?.cancel(); } catch { /* reader may already be closed */ }
    setUsbState('connected', 'Transfer interrupted');
    throw error;
  }
}

async function readApiError(response) {
  const data = await response.json().catch(() => ({}));
  return data.detail || `Media engine error (${response.status}).`;
}

async function processUrl() {
  const button = $('#process-btn');
  const rawUrl = $('#youtube-url').value.trim();
  const selectedFile = state.selectedFile;

  if (!API_BASE) {
    showNotice('Website sudah online, tetapi Cloud Media Engine belum dihubungkan. Deploy backend dan isi URL API di public/api-config.js.', 'error');
    return;
  }

  if (!selectedFile && !updateVideoPreview()) {
    showNotice('Pilih file media atau masukkan URL media yang valid terlebih dahulu.', 'error');
    $('#youtube-url').focus();
    return;
  }

  if (!selectedFile && isYouTubeLink(rawUrl)) {
    button.disabled = true;
    button.classList.add('is-loading');
    button.innerHTML = '<span class="button-spinner"></span> Inspecting';
    setProgress('Loading YouTube metadata', null, 'processing');
    try {
      const metadata = await showYoutubeMetadataOnly(rawUrl);
      await addHistoryEntry(makeHistoryEntry('YouTube metadata only · no media transfer', metadata.title || 'YouTube video preview'));
      showNotice('Metadata video berhasil diperiksa. Untuk memproses file, pilih file sumber milikmu atau URL unduhan langsung yang diizinkan pemilik konten.', 'info');
    } catch (error) {
      showNotice(`${error.message || error}. Pastikan Cloud Media Engine aktif dan kamu sudah login Google jika autentikasi diwajibkan.`, 'error');
    } finally {
      hideProgress();
      button.disabled = false;
      button.classList.remove('is-loading');
      button.innerHTML = '<span>▶</span> Process';
    }
    return;
  }

  if (!state.directoryHandle || !(await probeUsb(false))) {
    showNotice('Hubungkan flashdisk dan pastikan izin tulis masih aktif sebelum memproses media.', 'error');
    return;
  }

  if (!selectedFile && !isHttpUrl(rawUrl)) {
    showNotice('URL harus dimulai dengan http:// atau https://.', 'error');
    return;
  }

  button.disabled = true;
  button.classList.add('is-loading');
  button.innerHTML = '<span class="button-spinner"></span> Processing';
  setProgress('Preparing media engine', null, 'processing');

  try {
    let response;
    if (selectedFile) {
      const form = new FormData();
      form.append('file', selectedFile, selectedFile.name);
      form.append('format', state.format);
      setProgress(`Uploading ${selectedFile.name} to the media engine`, null, 'processing');
      response = await fetch(`${API_BASE}/api/process-upload`, { method: 'POST', headers: await apiAuthorizationHeaders(), body: form });
    } else {
      setProgress('Fetching authorized direct media source', null, 'processing');
      response = await fetch(`${API_BASE}/api/process-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...await apiAuthorizationHeaders() },
        body: JSON.stringify({ url: rawUrl, format: state.format }),
      });
    }

    if (!response.ok) throw new Error(await readApiError(response));
    const defaultBase = selectedFile ? selectedFile.name.replace(/\.[^.]+$/, '') : 'flashlink-media';
    const fallbackName = `${defaultBase}.${state.format}`;
    const result = await streamResponseToUsb(response, fallbackName);
    await addHistoryEntry(makeHistoryEntry(`Completed · ${formatBytes(result.bytes)} transferred`, result.filename));
    showNotice(`Berhasil! ${result.filename} (${formatBytes(result.bytes)}) sudah disimpan langsung ke folder flashdisk pilihanmu.`, 'success');
  } catch (error) {
    console.error('Media processing failed:', error);
    setUsbState(state.connected ? 'connected' : 'disconnected');
    showNotice(`${error.message || 'Proses gagal.'} Periksa Cloud Media Engine, login Google, dan konfigurasi FFmpeg.`, 'error');
  } finally {
    button.disabled = false;
    button.classList.remove('is-loading');
    button.innerHTML = '<span>▶</span> Process';
    window.setTimeout(hideProgress, 2500);
  }
}

async function pasteFromClipboard() {
  try {
    if (!navigator.clipboard?.readText) throw new Error('Clipboard API unavailable');
    const text = await navigator.clipboard.readText();
    state.selectedFile = null;
    $('#media-file-input').value = '';
    $('#selected-file-label').textContent = 'Or choose a media file you own / are authorized to use.';
    $('#clear-file-btn').hidden = true;
    $('#youtube-url').value = text;
    updateVideoPreview();
    showNotice('Link berhasil ditempel dari clipboard.', 'success');
  } catch {
    const text = window.prompt('Paste YouTube URL di sini:');
    if (text !== null) {
      state.selectedFile = null;
      $('#media-file-input').value = '';
      $('#selected-file-label').textContent = 'Or choose a media file you own / are authorized to use.';
      $('#clear-file-btn').hidden = true;
      $('#youtube-url').value = text;
      updateVideoPreview();
      showNotice('Link sudah dimasukkan. Periksa kembali sebelum menekan Process.', 'info');
    }
  }
}

function setupFormatOptions() {
  document.querySelectorAll('.format-option').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('.format-option').forEach((item) => {
        item.classList.remove('selected');
        item.setAttribute('aria-pressed', 'false');
      });
      button.classList.add('selected');
      button.setAttribute('aria-pressed', 'true');
      state.format = button.dataset.format;
      if (state.settings.helpfulMessages) showNotice(`Output format dipilih: ${state.format.toUpperCase()}.`, 'info');
    });
  });
}

function renderHistory() {
  const list = $('#history-list');
  const history = loadHistory();
  $('#history-count').textContent = `${history.length} ${history.length === 1 ? 'activity' : 'activities'}`;
  list.replaceChildren();

  if (!history.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = '<span class="empty-icon">◷</span><b>Belum ada aktivitas</b><p>Link yang kamu periksa akan muncul di sini.</p>';
    list.append(empty);
    return;
  }

  history.forEach((entry) => {
    const item = document.createElement('article');
    item.className = 'history-item';
    const thumb = document.createElement('div');
    thumb.className = 'history-thumb';
    if (entry.videoId) {
      const img = document.createElement('img');
      img.src = `https://i.ytimg.com/vi/${encodeURIComponent(entry.videoId)}/default.jpg`;
      img.alt = '';
      img.onerror = () => { img.remove(); thumb.textContent = '▶'; };
      thumb.append(img);
    } else thumb.textContent = '▶';

    const copy = document.createElement('div');
    copy.className = 'history-copy';
    const title = document.createElement('b');
    title.textContent = entry.title || 'YouTube link checked';
    const meta = document.createElement('span');
    meta.textContent = `${(entry.format || 'mp3').toUpperCase()} · ${formatDate(entry.createdAt)}`;
    const url = document.createElement('small');
    url.textContent = entry.url || '';
    const status = document.createElement('em');
    status.textContent = entry.status || 'Checked';
    copy.append(title, meta, url, status);

    const remove = document.createElement('button');
    remove.className = 'history-delete';
    remove.type = 'button';
    remove.title = 'Hapus item history ini';
    remove.setAttribute('aria-label', 'Hapus item history');
    remove.textContent = '×';
    remove.addEventListener('click', () => deleteHistoryEntry(entry.id));
    item.append(thumb, copy, remove);
    list.append(item);
  });
}

function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  return new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

async function deleteHistoryEntry(id) {
  saveLocalHistory(loadHistory().filter((entry) => entry.id !== id));
  if (state.authUser && state.db) {
    try {
      const { doc, deleteDoc } = state.firebaseSdk.firestore;
      await deleteDoc(doc(state.db, 'users', state.authUser.uid, 'history', id));
    } catch (error) { console.warn('Cloud delete failed:', error); }
  }
  renderHistory();
  showNotice('Satu item history berhasil dihapus.', 'success');
}

async function clearHistory() {
  const history = loadHistory();
  if (!history.length) {
    showNotice('History sudah kosong.', 'info');
    return;
  }
  if (!window.confirm('Hapus seluruh history Flashlink? Tindakan ini tidak dapat dibatalkan.')) return;
  saveLocalHistory([]);
  let cloudClearFailed = false;
  if (state.authUser && state.db) {
    try {
      const { collection, getDocs, deleteDoc } = state.firebaseSdk.firestore;
      const snapshot = await getDocs(collection(state.db, 'users', state.authUser.uid, 'history'));
      await Promise.all(snapshot.docs.map((item) => deleteDoc(item.ref)));
    } catch (error) {
      cloudClearFailed = true;
      console.error('Cloud history clear failed:', error);
    }
  }
  renderHistory();
  if (cloudClearFailed) {
    showNotice('History lokal berhasil dihapus, tetapi penghapusan cloud belum berhasil. Coba lagi setelah koneksi pulih.', 'error');
  } else {
    showNotice('Seluruh history berhasil dihapus dari penyimpanan lokal' + (state.authUser ? ' dan cloud.' : '.'), 'success');
  }
}

async function clearTemporaryCache() {
  let deleted = 0;
  try {
    if ('caches' in window) {
      const names = await caches.keys();
      const appCaches = names.filter((name) => name.startsWith('flashlink-'));
      const results = await Promise.all(appCaches.map((name) => caches.delete(name)));
      deleted = results.filter(Boolean).length;
    }
    sessionStorage.removeItem('flashlink-temp');
    localStorage.removeItem('flashlink-preview-cache');
    $('#youtube-url').value = '';
    updateVideoPreview();
    showNotice(`Cache sementara dibersihkan (${deleted} cache aplikasi). History, pengaturan, akun, dan izin USB tidak dihapus.`, 'success');
  } catch (error) {
    console.error(error);
    showNotice(`Cache tidak dapat dibersihkan sepenuhnya: ${error.message || error}`, 'error');
  }
}

function applySettings() {
  document.body.classList.toggle('reduce-motion', !state.settings.smoothAnimations);
  $('#auto-detect-toggle').checked = state.settings.autoDetect;
  $('#motion-toggle').checked = state.settings.smoothAnimations;
  $('#tips-toggle').checked = state.settings.helpfulMessages;
}

function resetSettings() {
  state.settings = { ...defaultSettings };
  saveSettings();
  showNotice('Pengaturan dikembalikan ke default.', 'success');
}

function updateBrowserSupport() {
  const supported = window.isSecureContext && 'showDirectoryPicker' in window;
  $('#browser-support').textContent = supported
    ? 'USB folder access supported in this browser.'
    : 'Limited support. Use the latest Chrome or Edge on HTTPS / localhost.';
  $('#browser-support').classList.toggle('support-good', supported);
}

function startUsbPolling() {
  if (state.pollingTimer) window.clearInterval(state.pollingTimer);
  state.pollingTimer = window.setInterval(() => {
    if (state.settings.autoDetect && state.directoryHandle && document.visibilityState === 'visible') {
      probeUsb(false);
    }
  }, 2500);
}

function setActiveNav(target) {
  document.querySelectorAll('.nav-link').forEach((link) => link.classList.toggle('active', link.dataset.nav === target));
}

function setupNavigation() {
  $('#open-history-btn').addEventListener('click', () => { renderHistory(); openDialog('history-dialog'); setActiveNav('history'); });
  $('#open-settings-btn').addEventListener('click', () => { applySettings(); openDialog('settings-dialog'); setActiveNav('settings'); });
  $('#open-help-btn').addEventListener('click', () => { openDialog('help-dialog'); setActiveNav('help'); });
  $('#profile-btn').addEventListener('click', () => openDialog('account-dialog'));
  document.querySelector('[data-nav="home"]').addEventListener('click', () => setActiveNav('home'));
  document.querySelectorAll('dialog.app-dialog').forEach((dialog) => {
    dialog.addEventListener('close', () => setActiveNav('home'));
  });
}

function setupSettings() {
  $('#auto-detect-toggle').addEventListener('change', (event) => {
    state.settings.autoDetect = event.target.checked;
    saveSettings();
    showNotice(event.target.checked ? 'Automatic USB check diaktifkan.' : 'Automatic USB check dijeda. Status USB tidak akan diperiksa berkala.', 'info');
  });
  $('#motion-toggle').addEventListener('change', (event) => {
    state.settings.smoothAnimations = event.target.checked;
    saveSettings();
    showNotice(event.target.checked ? 'Smooth 3D animations diaktifkan.' : 'Animasi dikurangi sesuai pengaturan.', 'info');
  });
  $('#tips-toggle').addEventListener('change', (event) => {
    state.settings.helpfulMessages = event.target.checked;
    saveSettings();
    showNotice(event.target.checked ? 'Helpful messages diaktifkan.' : 'Helpful messages dinonaktifkan.', 'info');
  });
  $('#reset-settings-btn').addEventListener('click', resetSettings);
}

function firebaseConfigIsReady(config) {
  return Boolean(config && config.apiKey && config.authDomain && config.projectId && config.appId && !Object.values(config).some((value) => typeof value === 'string' && value.includes('YOUR_')));
}

async function setupFirebase() {
  const config = window.FLASHLINK_FIREBASE_CONFIG || {};
  if (!firebaseConfigIsReady(config)) {
    $('#account-status-copy').textContent = 'Google Sign-In belum diaktifkan oleh pemilik aplikasi. History tetap tersimpan secara lokal.';
    $('#account-sync-status').textContent = 'Local history is active · cloud not configured';
    $('#google-signin-btn').title = 'Firebase config diperlukan untuk mengaktifkan Google Sign-In';
    return;
  }

  try {
    const [appSdk, authSdk, firestoreSdk] = await Promise.all([
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-auth.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-firestore.js`),
    ]);
    const app = appSdk.getApps().length ? appSdk.getApp() : appSdk.initializeApp(config);
    state.auth = authSdk.getAuth(app);
    state.db = firestoreSdk.getFirestore(app);
    state.firebaseSdk = { auth: authSdk, firestore: firestoreSdk };
    state.firebaseReady = true;

    authSdk.onAuthStateChanged(state.auth, async (user) => {
      state.authUser = user;
      updateAccountUi();
      if (user) await syncHistoryFromCloud();
    });
  } catch (error) {
    console.error('Firebase setup failed:', error);
    $('#account-status-copy').textContent = 'Firebase belum dapat dihubungkan. Periksa konfigurasi dan koneksi internet.';
    $('#account-sync-status').textContent = 'Cloud connection unavailable';
  }
}

function updateAccountUi() {
  const user = state.authUser;
  const avatar = $('#avatar-label');
  if (user) {
    const initial = (user.displayName || user.email || 'U').trim().charAt(0).toUpperCase();
    avatar.textContent = initial;
    $('#account-status-title').textContent = user.displayName || 'Google account connected';
    $('#account-status-copy').textContent = user.email || 'Your account is connected. History sync is enabled.';
    $('#google-signin-btn').hidden = true;
    $('#google-signout-btn').hidden = false;
    $('#account-sync-status').textContent = 'Signed in · syncing history';
  } else {
    avatar.textContent = 'G';
    $('#account-status-title').textContent = 'Continue with Google';
    $('#account-status-copy').textContent = state.firebaseReady ? 'Login untuk menyinkronkan riwayat ke akun Google kamu.' : 'Google Sign-In belum dikonfigurasi. History lokal tetap aktif.';
    $('#google-signin-btn').hidden = false;
    $('#google-signout-btn').hidden = true;
    if (!state.firebaseReady) $('#account-sync-status').textContent = 'Local history is active · cloud not configured';
  }
}

async function signInWithGoogle() {
  if (!state.firebaseReady || !state.auth) {
    showNotice('Google Login belum aktif. Pemilik aplikasi perlu mengisi firebase-config.js dan mengaktifkan Google provider di Firebase Console.', 'error');
    $('#account-status-copy').textContent = 'Setup diperlukan: isi firebase-config.js, aktifkan Google provider, dan deploy Firestore rules.';
    return;
  }
  try {
    const { GoogleAuthProvider, signInWithPopup } = state.firebaseSdk.auth;
    await signInWithPopup(state.auth, new GoogleAuthProvider());
    showNotice('Berhasil masuk dengan Google. History akan disinkronkan.', 'success');
  } catch (error) {
    console.error(error);
    const message = error.code === 'auth/popup-closed-by-user' ? 'Jendela login ditutup sebelum selesai.' : (error.message || 'Google Sign-In gagal.');
    showNotice(message, 'error');
  }
}

async function signOutGoogle() {
  if (!state.auth) return;
  try {
    await state.firebaseSdk.auth.signOut(state.auth);
    showNotice('Kamu sudah keluar. History lokal tetap tersimpan di browser ini.', 'success');
  } catch (error) {
    showNotice(`Gagal keluar: ${error.message || error}`, 'error');
  }
}

async function syncHistoryFromCloud() {
  if (!state.authUser || !state.db) return;
  try {
    const { collection, getDocs, doc, setDoc } = state.firebaseSdk.firestore;
    const historyRef = collection(state.db, 'users', state.authUser.uid, 'history');
    const snapshot = await getDocs(historyRef);
    const cloudEntries = snapshot.docs.map((item) => item.data());
    const localEntries = loadHistory();
    const cloudIds = new Set(cloudEntries.map((entry) => entry.id));
    await Promise.all(localEntries.filter((entry) => !cloudIds.has(entry.id)).map((entry) =>
      setDoc(doc(state.db, 'users', state.authUser.uid, 'history', entry.id), entry)
    ));
    const merged = new Map();
    [...cloudEntries, ...localEntries].forEach((entry) => merged.set(entry.id, entry));
    const sorted = [...merged.values()].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    saveLocalHistory(sorted);
    renderHistory();
    $('#account-sync-status').textContent = 'History synced with Google';
  } catch (error) {
    console.error('History sync failed:', error);
    $('#account-sync-status').textContent = 'Sync unavailable · local history is safe';
  }
}

function setupAccount() {
  $('#google-signin-btn').addEventListener('click', signInWithGoogle);
  $('#google-signout-btn').addEventListener('click', signOutGoogle);
  $('#clear-history-btn').addEventListener('click', clearHistory);
  $('#clear-cache-btn').addEventListener('click', clearTemporaryCache);
}

$('#connect-usb-btn').addEventListener('click', async () => {
  if (state.directoryHandle) {
    const permission = await state.directoryHandle.queryPermission({ mode: 'readwrite' }).catch(() => 'denied');
    if (permission !== 'granted') {
      const restored = await probeUsb(true);
      if (restored) {
        showNotice('Akses ke USB berhasil dipulihkan.', 'success');
        return;
      }
    }
  }
  await chooseUsbDirectory();
});
$('#process-btn').addEventListener('click', processUrl);
$('#paste-btn').addEventListener('click', pasteFromClipboard);
$('#youtube-url').addEventListener('input', () => {
  if (state.selectedFile) {
    state.selectedFile = null;
    $('#media-file-input').value = '';
    $('#selected-file-label').textContent = 'Or choose a media file you own / are authorized to use.';
    $('#clear-file-btn').hidden = true;
  }
  updateVideoPreview();
});
$('#notice-close').addEventListener('click', () => { $('#notice').hidden = true; });
$('#test-write-btn').addEventListener('click', writeTestFile);

$('#choose-file-btn').addEventListener('click', () => $('#media-file-input').click());
$('#media-file-input').addEventListener('change', (event) => {
  const file = event.target.files?.[0] || null;
  state.selectedFile = file;
  $('#selected-file-label').textContent = file ? `${file.name} · ${formatBytes(file.size)}` : 'Or choose a media file you own / are authorized to use.';
  $('#clear-file-btn').hidden = !file;
  if (file) {
    $('#youtube-url').value = '';
    showNotice(`File “${file.name}” siap diproses. Pilih MP3 atau MP4, lalu tekan Process.`, 'success');
  }
  updateVideoPreview();
});
$('#clear-file-btn').addEventListener('click', () => {
  state.selectedFile = null;
  $('#media-file-input').value = '';
  $('#selected-file-label').textContent = 'Or choose a media file you own / are authorized to use.';
  $('#clear-file-btn').hidden = true;
  updateVideoPreview();
});

setupFormatOptions();
setupDialogs();
setupNavigation();
setupSettings();
setupAccount();
applySettings();
renderHistory();
updateBrowserSupport();
startUsbPolling();

async function checkMediaEngine() {
  if (!API_BASE) {
    showNotice('Frontend Vercel siap. Cloud Media Engine belum dihubungkan; deploy backend dan isi URL API di public/api-config.js.', 'info');
    return;
  }
  try {
    const response = await fetch(`${API_BASE}/api/health`, { cache: 'no-store' });
    if (!response.ok) throw new Error('Media Engine returned an error.');
    const health = await response.json();
    if (!health.ffmpeg_available) {
      showNotice('Media Engine terhubung, tetapi FFmpeg belum terpasang. Install FFmpeg lalu restart API.', 'error');
    } else {
      showNotice('Media Engine siap. Pilih file media atau URL unduhan langsung yang diizinkan, lalu proses ke USB.', 'success');
    }
  } catch {
    showNotice('Media Engine belum berjalan. Jalankan start-api.bat di folder project, lalu refresh halaman ini.', 'info');
  }
}

(async function init() {
  if (!window.isSecureContext) {
    showNotice('Untuk akses folder USB, jalankan aplikasi di localhost atau HTTPS. File System Access API tidak aktif pada HTTP biasa.', 'error');
  } else if (!('showDirectoryPicker' in window)) {
    showNotice('Browser ini tidak mendukung akses folder langsung. Gunakan Chrome atau Edge versi terbaru.', 'error');
  }
  await restoreUsbHandle();
  await setupFirebase();
  await checkMediaEngine();
})();

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.settings.autoDetect && state.directoryHandle) probeUsb(false);
});
