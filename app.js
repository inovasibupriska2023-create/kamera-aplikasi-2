(function () {
  'use strict';

  /* ========================================================================
     STATE & CLIENT-SIDE IN-MEMORY CACHE
     ======================================================================== */
  var isGasEnv = (typeof google !== 'undefined' && google.script && google.script.run);
  var apiBaseUrl = (window.APP_CONFIG && window.APP_CONFIG.API_URL) ? String(window.APP_CONFIG.API_URL).trim() : '';

  var state = {
    currentView: 'pengunjung',
    currentSubtab: 'loket',
    token: '',
    role: '',
    username: '',
    namaLengkap: '',
    authConfigured: true,
    selectedLoket: '',
    ptgPage: 1,
    lapPage: 1,
    lastTicket: null,
    tvTimer: null,
    tvClockTimer: null,
    tvIntervalSec: 5,
    tvAudioEnabled: false,
    tvBaselineSet: false,
    tvLastLogId: '',
    tvSpeechQueue: [],
    tvSpeaking: false,
    layananCacheMap: {},
    loketCacheMap: {},
    akunCacheMap: {},
    masterLayananList: [],
    masterLoketList: [],
    currentActiveTicketId: '',
    camStream: null,
    camStarting: false,
    camDataUrl: '',
    camSizeBytes: 0,
    cache: {
      pub: null,
      petugas: null,
      laporan: null,
      master: null,
      akun: null
    }
  };

  /* ========================================================================
     UTILITAS DOM, ESCAPING & TOAST
     ======================================================================== */
  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(val) {
    var s = String(val === null || val === undefined ? '' : val);
    return s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(message, type) {
    var box = $('toast-container');
    if (!box) return;
    var el = document.createElement('div');
    el.className = 'toast ' + (type || 'info');
    el.textContent = String(message || '');
    box.appendChild(el);
    setTimeout(function () {
      if (el && el.parentNode) {
        el.parentNode.removeChild(el);
      }
    }, 3800);
  }

  function setButtonBusy(btn, busy, busyText) {
    if (!btn) return;
    if (busy) {
      if (!btn.dataset.origHtml) {
        btn.dataset.origHtml = btn.innerHTML;
      }
      btn.disabled = true;
      btn.textContent = busyText || 'Memproses...';
    } else {
      btn.disabled = false;
      if (btn.dataset.origHtml) {
        btn.innerHTML = btn.dataset.origHtml;
        delete btn.dataset.origHtml;
      }
    }
  }

  function openModal(id) {
    var el = $(id);
    if (el) el.classList.remove('hidden');
  }

  function closeModal(id) {
    var el = $(id);
    if (el) el.classList.add('hidden');
  }

  function statusBadgeHtml(status) {
    var cls = 'status-neutral';
    if (status === 'Menunggu') cls = 'status-waiting';
    else if (status === 'Dipanggil') cls = 'status-called';
    else if (status === 'Selesai') cls = 'status-done';
    else if (status === 'Dilewati') cls = 'status-skipped';
    return '<span class="status-pill ' + cls + '">' + escapeHtml(status || '-') + '</span>';
  }

  function safeStorageGet(key) {
    try { return window.sessionStorage.getItem(key) || ''; } catch (e) { return ''; }
  }

  function safeStorageSet(key, val) {
    try { window.sessionStorage.setItem(key, val); } catch (e) {}
  }

  function safeStorageRemove(key) {
    try { window.sessionStorage.removeItem(key); } catch (e) {}
  }

  function safeLocalGet(key) {
    try { return window.localStorage.getItem(key) || ''; } catch (e) { return ''; }
  }

  function safeLocalSet(key, val) {
    try { window.localStorage.setItem(key, val); } catch (e) {}
  }

  function invalidateCache(keys) {
    for (var i = 0; i < keys.length; i++) {
      state.cache[keys[i]] = null;
    }
  }

  function getLocalTimeZoneLabel() {
    var offsetMin = -new Date().getTimezoneOffset(); // positif untuk UTC+
    if (offsetMin === 420) return 'WIB';
    if (offsetMin === 480) return 'WITA';
    if (offsetMin === 540) return 'WIT';
    var sign = offsetMin >= 0 ? '+' : '-';
    var abs = Math.abs(offsetMin);
    var hrs = Math.floor(abs / 60);
    var mins = abs % 60;
    return 'GMT' + sign + hrs + (mins > 0 ? (':' + (mins < 10 ? '0' : '') + mins) : '');
  }

  function extractTimePart(ts) {
    var s = String(ts || '');
    var parts = s.split(' ');
    return parts.length >= 2 ? parts[1].substring(0, 5) : s;
  }

  /* ========================================================================
     WRAPPER DUAL-MODE: STANDALONE FETCH (OPSI B) & GOOGLE.SCRIPT.RUN
     ======================================================================== */
  function hasBackendConnection() {
    return Boolean(isGasEnv || apiBaseUrl);
  }

  function callGas(fnName, args, onSuccess, onFailure) {
    var callArgs = Array.isArray(args) ? args : [];

    // Mode Opsi B: Frontend mandiri (GitHub Pages / Vercel) -> GAS doPost()
    // Pakai Content-Type text/plain agar bebas CORS preflight (OPTIONS).
    if (!isGasEnv && apiBaseUrl) {
      fetch(apiBaseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: fnName, args: callArgs })
      })
      .then(function (resp) {
        if (!resp.ok) throw new Error('HTTP ' + resp.status + ' dari server API.');
        return resp.text();
      })
      .then(function (txt) {
        var data = null;
        try {
          data = JSON.parse(txt);
        } catch (e) {
          throw new Error('Respons server bukan JSON valid. Pastikan API_URL mengarah ke Web App Apps Script (Execute as: Me, Anyone).');
        }
        if (data && data.ok === false && data.message && data.message.indexOf('Sesi') !== -1 && state.token) {
          handleForcedLogout(data.message);
        }
        if (typeof onSuccess === 'function') onSuccess(data);
      })
      .catch(function (err) {
        var msg = (err && err.message) ? err.message : 'Gagal menghubungi server API.';
        if (typeof onFailure === 'function') onFailure({ message: msg });
      });
      return;
    }

    if (!isGasEnv) {
      if (typeof onFailure === 'function') {
        onFailure({ message: 'Isi API_URL di config.js dengan URL Web App Google Apps Script terlebih dahulu.' });
      }
      return;
    }

    var runner = google.script.run
      .withSuccessHandler(function (res) {
        if (typeof onSuccess === 'function') onSuccess(res);
      })
      .withFailureHandler(function (err) {
        var msg = (err && err.message) ? err.message : 'Terjadi kesalahan koneksi ke server.';
        if (msg.indexOf('Sesi') !== -1 && state.token) {
          handleForcedLogout(msg);
        }
        if (typeof onFailure === 'function') onFailure({ message: msg });
      });

    runner[fnName].apply(runner, callArgs);
  }

  function handleForcedLogout(msg) {
    state.token = '';
    state.role = '';
    state.username = '';
    state.namaLengkap = '';
    safeStorageRemove('ant_session_token');
    safeStorageRemove('ant_session_role');
    safeStorageRemove('ant_session_user');
    safeStorageRemove('ant_session_name');
    invalidateCache(['petugas', 'laporan', 'master', 'akun']);
    showToast(msg || 'Sesi berakhir. Silakan login kembali.', 'warning');
    if (state.currentView === 'petugas') {
      openPetugasView(true);
    }
  }

  /* ========================================================================
     NAVIGASI UTAMA & OVERFLOW MENU
     ======================================================================== */
  function switchView(viewName) {
    if (viewName !== 'pengunjung' && viewName !== 'tv' && viewName !== 'petugas') {
      viewName = 'pengunjung';
    }
    state.currentView = viewName;

    var navbar = $('main-navbar');
    var mainEl = document.querySelector('.main-container');
    var tvEl = $('view-tv');
    var vPub = $('view-pengunjung');
    var vPtg = $('view-petugas');

    if (viewName === 'tv') {
      navbar.classList.add('hidden');
      mainEl.classList.add('hidden');
      tvEl.classList.remove('hidden');
      startTvMode();
      return;
    }

    stopTvMode();
    tvEl.classList.add('hidden');
    navbar.classList.remove('hidden');
    mainEl.classList.remove('hidden');

    vPub.classList.toggle('hidden', viewName !== 'pengunjung');
    vPtg.classList.toggle('hidden', viewName !== 'petugas');

    var navBtns = document.querySelectorAll('.nav-btn');
    for (var i = 0; i < navBtns.length; i++) {
      navBtns[i].classList.toggle('active', navBtns[i].dataset.nav === viewName);
    }

    if (viewName === 'pengunjung') {
      loadPublicOverview(false);
    } else if (viewName === 'petugas') {
      openPetugasView(false);
    }
  }

  function toggleOverflowMenu(forceOpen) {
    var menu = $('overflow-menu');
    var btn = $('btn-overflow');
    if (!menu || !btn) return;
    var willOpen = (typeof forceOpen === 'boolean') ? forceOpen : menu.classList.contains('hidden');
    menu.classList.toggle('hidden', !willOpen);
    btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  }

  function applyBranding(settings) {
    if (!settings) return;
    var nama = settings.namaInstansi || 'Pelayanan Publik Terpadu';
    var sub = settings.subjudul || 'Sistem Antrian Online';
    if ($('nav-instansi')) $('nav-instansi').textContent = nama;
    if ($('nav-subjudul')) $('nav-subjudul').textContent = sub;
    if ($('tv-instansi')) $('tv-instansi').textContent = nama;
    if ($('tv-subjudul')) $('tv-subjudul').textContent = sub;
    document.title = nama + ' — ' + sub;
  }

  /* ========================================================================
     VIEW 1: PENGUNJUNG — AMBIL ANTRIAN
     ======================================================================== */
  function loadPublicOverview(forceRefresh) {
    if (!forceRefresh && state.cache.pub) {
      renderPublicOverview(state.cache.pub);
      return;
    }

    if (!hasBackendConnection()) {
      $('pub-status-badge').textContent = 'Belum Terhubung API';
      $('pub-status-badge').className = 'status-pill status-neutral';
      $('layanan-grid').innerHTML = '<div class="panel-card" style="grid-column:1/-1;text-align:center;color:#64748B;">Tempelkan URL Web App Google Apps Script pada file <strong>config.js</strong> (<code>API_URL</code>) untuk memuat layanan antrian.</div>';
      return;
    }

    callGas('getPublicOverview', [], function (res) {
      if (!res || !res.ok) {
        showToast((res && res.message) || 'Gagal memuat data layanan.', 'error');
        return;
      }
      state.cache.pub = res;
      renderPublicOverview(res);
    }, function (err) {
      showToast(err.message, 'error');
      $('layanan-grid').innerHTML = '<div class="panel-card" style="grid-column:1/-1;text-align:center;color:#DC2626;">Gagal memuat layanan: ' + escapeHtml(err.message) + '</div>';
    });
  }

  function renderPublicOverview(data) {
    var s = data.settings || {};
    var op = data.operational || {};
    applyBranding(s);

    var badge = $('pub-status-badge');
    if (op.isOpen) {
      badge.className = 'status-pill status-open';
      badge.textContent = 'Buka — Siap Melayani';
    } else {
      badge.className = 'status-pill status-closed';
      badge.textContent = 'Tutup Sementara';
    }

    var tzLbl = op.timeZoneLabel || getLocalTimeZoneLabel();
    $('pub-jam-operasional').textContent = 'Jam operasional: ' + (op.jamBuka || '--:--') + ' – ' + (op.jamTutup || '--:--') + ' ' + tzLbl;
    $('pub-tanggal').textContent = 'Tanggal: ' + (data.tanggal || '-');
    $('pub-metric-menunggu').textContent = String(data.totalMenunggu || 0);
    $('pub-metric-selesai').textContent = String(data.totalSelesai || 0);
    $('pub-metric-layanan').textContent = String((data.layanan || []).length);

    var grid = $('layanan-grid');
    var list = data.layanan || [];
    state.layananCacheMap = {};

    if (list.length === 0) {
      grid.innerHTML = '<div class="panel-card" style="grid-column:1/-1;text-align:center;color:#64748B;">Belum ada kategori layanan aktif. Silakan atur di Panel Admin.</div>';
      return;
    }

    var html = '';
    for (var i = 0; i < list.length; i++) {
      var l = list[i];
      state.layananCacheMap[l.kodeLayanan] = l;
      var unlimited = l.kuotaHarian === 0;
      var pct = unlimited ? 15 : Math.min(100, Math.round((l.terpakai / l.kuotaHarian) * 100));
      var quotaLabel = unlimited ? ('Terpakai ' + l.terpakai + ' (Tanpa batas)') : ('Sisa ' + l.sisaKuota + ' / ' + l.kuotaHarian);
      var btnDisabled = (!op.isOpen || l.isFull);
      var btnText = !op.isOpen ? 'Tutup' : (l.isFull ? 'Kuota Penuh' : 'Ambil Nomor ' + l.kodeLayanan);

      html += '<article class="service-card">';
      html +=   '<div class="service-card-head">';
      html +=     '<div class="service-code-badge">' + escapeHtml(l.kodeLayanan) + '</div>';
      html +=     '<div class="service-now-box">';
      html +=       '<div class="service-now-label">Sedang Dilayani</div>';
      html +=       '<div class="service-now-val tabular">' + escapeHtml(l.sedangDilayani || '-') + '</div>';
      html +=     '</div>';
      html +=   '</div>';
      html +=   '<div>';
      html +=     '<h3 class="service-name">' + escapeHtml(l.namaLayanan) + '</h3>';
      html +=     '<p class="service-desc">' + escapeHtml(l.deskripsi || 'Layanan antrian publik.') + '</p>';
      html +=   '</div>';
      html +=   '<div>';
      html +=     '<div class="service-stats">';
      html +=       '<span>' + escapeHtml(quotaLabel) + '</span>';
      html +=       '<span>' + escapeHtml(String(l.menunggu)) + ' menunggu</span>';
      html +=     '</div>';
      html +=     '<div class="quota-track" style="margin-top:6px;"><div class="quota-fill' + (l.isFull ? ' full' : '') + '" style="width:' + pct + '%;"></div></div>';
      html +=   '</div>';
      html +=   '<button type="button" class="btn btn-primary btn-block" data-ambil-kode="' + escapeHtml(l.kodeLayanan) + '"' + (btnDisabled ? ' disabled' : '') + '>' + escapeHtml(btnText) + '</button>';
      html += '</article>';
    }
    grid.innerHTML = html;
  }

  /* ========================================================================
     VALIDASI 6 SYARAT + LIVE KAMERA WAJAH + KOMPRESI ADAPTIF < 500 KB
     ======================================================================== */
  var MAX_FOTO_BYTES = 512000;     // batas keras 500 KB
  var TARGET_FOTO_BYTES = 450000;  // target aman <= 450 KB agar jernih & pasti lolos

  function normalizePhoneClient(raw) {
    var s = String(raw || '').trim().replace(/[\s\-().]/g, '');
    if (s.indexOf('+62') === 0) s = '0' + s.substring(3);
    else if (s.indexOf('62') === 0 && s.length >= 10) s = '0' + s.substring(2);
    return s;
  }

  function isValidPhoneClient(phone) {
    return /^08\d{8,13}$/.test(phone) || /^0\d{9,14}$/.test(phone);
  }

  function isValidEmailClient(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || '').trim());
  }

  function updateDigitHint(inputId, hintId) {
    var inp = $(inputId);
    var hint = $(hintId);
    if (!inp || !hint) return;
    var clean = String(inp.value || '').replace(/\D/g, '').substring(0, 16);
    if (inp.value !== clean) inp.value = clean;
    hint.textContent = clean.length + '/16 digit angka';
    hint.classList.remove('valid', 'invalid');
    if (clean.length === 16) hint.classList.add('valid');
    else if (clean.length > 0) hint.classList.add('invalid');
  }

  function updatePhoneHint() {
    var raw = $('ambil-hp-input').value;
    var norm = normalizePhoneClient(raw);
    var hint = $('ambil-hp-hint');
    hint.classList.remove('valid', 'invalid');
    if (!raw.trim()) {
      hint.textContent = 'Wajib nomor aktif';
    } else if (isValidPhoneClient(norm)) {
      hint.textContent = 'Nomor valid (' + norm + ')';
      hint.classList.add('valid');
    } else {
      hint.textContent = 'Format HP/WA belum valid';
      hint.classList.add('invalid');
    }
  }

  function updateEmailHint() {
    var val = String($('ambil-email-input').value || '').trim();
    var hint = $('ambil-email-hint');
    hint.classList.remove('valid', 'invalid');
    if (!val) {
      hint.textContent = 'Wajib email aktif';
    } else if (isValidEmailClient(val)) {
      hint.textContent = 'Email valid';
      hint.classList.add('valid');
    } else {
      hint.textContent = 'Format email belum valid';
      hint.classList.add('invalid');
    }
  }

  function getAmbilFormValidation() {
    var nama = String($('ambil-nama-input').value || '').trim();
    var noKK = String($('ambil-kk-input').value || '').trim();
    var nik = String($('ambil-nik-input').value || '').trim();
    var noHP = normalizePhoneClient($('ambil-hp-input').value);
    var email = String($('ambil-email-input').value || '').trim().toLowerCase();

    var namaOk = nama.length > 0;
    var kkOk = /^\d{16}$/.test(noKK);
    var nikOk = /^\d{16}$/.test(nik);
    var hpOk = isValidPhoneClient(noHP);
    var emailOk = isValidEmailClient(email);
    var textAllOk = (namaOk && kkOk && nikOk && hpOk && emailOk);
    var fotoOk = Boolean(state.camDataUrl && state.camSizeBytes > 0 && state.camSizeBytes < MAX_FOTO_BYTES);

    var missing = [];
    if (!namaOk) missing.push('Nama');
    if (!kkOk) missing.push('No. KK (16 digit)');
    if (!nikOk) missing.push('NIK (16 digit)');
    if (!hpOk) missing.push('No. HP/WA');
    if (!emailOk) missing.push('Email');
    if (!fotoOk) missing.push('Foto Wajah');

    return {
      nama: nama, noKK: noKK, nik: nik, noHP: noHP, email: email,
      textAllOk: textAllOk, fotoOk: fotoOk, allOk: (textAllOk && fotoOk),
      missing: missing
    };
  }

  function evaluateAmbilFormState(autoStartCamera) {
    var v = getAmbilFormValidation();
    var btnSubmit = $('btn-submit-ambil');
    var camBox = $('ambil-camera-section');
    var lockedNote = $('camera-locked-overlay');
    var camControls = $('camera-controls');
    var statusText = $('camera-status-text');
    var checklist = $('ambil-checklist');
    var btnCapture = $('btn-cam-capture');
    var btnStartLive = $('btn-cam-start-live');
    var btnRetake = $('btn-cam-retake');
    var btnNative = $('btn-cam-native');
    var previewWrap = $('camera-preview-wrap');
    var liveWrap = $('camera-live-wrap');
    var sizeBadge = $('camera-size-badge');

    // Tombol Ambil Nomor Sekarang hanya aktif jika 6 syarat terpenuhi
    if (btnSubmit) btnSubmit.disabled = !v.allOk;

    if (v.allOk) {
      checklist.textContent = 'Semua 6 syarat lengkap. Silakan klik "Ambil Nomor Sekarang".';
      checklist.classList.add('complete');
    } else {
      checklist.textContent = 'Belum lengkap: ' + v.missing.join(', ');
      checklist.classList.remove('complete');
    }

    camBox.classList.remove('locked', 'ready', 'captured');
    if (!v.textAllOk) {
      camBox.classList.add('locked');
      lockedNote.classList.remove('hidden');
      camControls.classList.add('hidden');
      liveWrap.classList.add('hidden');
      previewWrap.classList.add('hidden');
      sizeBadge.classList.add('hidden');
      $('camera-error-box').classList.add('hidden');
      statusText.textContent = 'Lengkapi Nama, No. KK, NIK, No. HP/WA, dan Email untuk mengaktifkan kamera.';
      stopLiveCamera();
      return;
    }

    lockedNote.classList.add('hidden');
    camControls.classList.remove('hidden');

    if (v.fotoOk) {
      camBox.classList.add('captured');
      liveWrap.classList.add('hidden');
      previewWrap.classList.remove('hidden');
      btnCapture.classList.add('hidden');
      btnStartLive.classList.add('hidden');
      btnNative.classList.add('hidden');
      btnRetake.classList.remove('hidden');
      sizeBadge.classList.remove('hidden');
      sizeBadge.className = 'status-pill status-open';
      sizeBadge.textContent = (state.camSizeBytes / 1024).toFixed(1) + ' KB';
      statusText.textContent = 'Foto wajah berhasil diambil dan dikompresi (< 500 KB).';
      stopLiveCamera();
      return;
    }

    camBox.classList.add('ready');
    previewWrap.classList.add('hidden');
    btnRetake.classList.add('hidden');
    sizeBadge.classList.add('hidden');

    if (state.camStream) {
      liveWrap.classList.remove('hidden');
      btnCapture.classList.remove('hidden');
      btnStartLive.classList.add('hidden');
      btnNative.classList.remove('hidden');
      statusText.textContent = 'Arahkan wajah ke dalam bingkai oval lalu tekan Ambil Foto Wajah.';
    } else {
      liveWrap.classList.add('hidden');
      btnCapture.classList.add('hidden');
      btnStartLive.classList.remove('hidden');
      btnNative.classList.remove('hidden');
      statusText.textContent = 'Kamera siap! Ambil foto wajah pemohon secara jelas.';
      if (autoStartCamera && !$('modal-ambil').classList.contains('hidden')) {
        startLiveCamera();
      }
    }
  }

  function showCameraError(msg) {
    var box = $('camera-error-box');
    if (!box) return;
    if (!msg) {
      box.classList.add('hidden');
      box.textContent = '';
    } else {
      box.textContent = msg;
      box.classList.remove('hidden');
    }
  }

  function stopLiveCamera() {
    state.camStarting = false;
    if (state.camStream) {
      try {
        var tracks = state.camStream.getTracks();
        for (var i = 0; i < tracks.length; i++) {
          tracks[i].stop();
        }
      } catch (e) {}
      state.camStream = null;
    }
    var video = $('camera-video');
    if (video) {
      video.srcObject = null;
    }
  }

  function startLiveCamera() {
    if (state.camStream || state.camStarting || state.camDataUrl) return;
    var v = getAmbilFormValidation();
    if (!v.textAllOk) return;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showCameraError('Browser ini tidak mendukung kamera langsung. Silakan tekan tombol "Kamera HP / Unggah Foto".');
      return;
    }

    showCameraError('');
    state.camStarting = true;
    $('camera-status-text').textContent = 'Mengaktifkan kamera depan...';

    navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'user' },
        width: { ideal: 960 },
        height: { ideal: 1280 }
      },
      audio: false
    })
    .then(function (stream) {
      state.camStarting = false;
      var check = getAmbilFormValidation();
      if ($('modal-ambil').classList.contains('hidden') || !check.textAllOk || state.camDataUrl) {
        var tracks = stream.getTracks();
        for (var i = 0; i < tracks.length; i++) tracks[i].stop();
        return;
      }
      state.camStream = stream;
      var video = $('camera-video');
      video.srcObject = stream;
      video.play().catch(function () {});
      evaluateAmbilFormState(false);
    })
    .catch(function (err) {
      state.camStarting = false;
      var reason = (err && err.name === 'NotAllowedError')
        ? 'Izin kamera ditolak oleh browser. Izinkan akses kamera atau gunakan tombol "Kamera HP / Unggah Foto".'
        : 'Kamera langsung tidak tersedia pada perangkat ini. Gunakan tombol "Kamera HP / Unggah Foto".';
      showCameraError(reason);
      evaluateAmbilFormState(false);
    });
  }

  function dataUrlByteSize(dataUrl) {
    var parts = String(dataUrl || '').split(',');
    if (parts.length < 2) return 0;
    var b64 = parts[1];
    var padding = (b64.endsWith('==') ? 2 : (b64.endsWith('=') ? 1 : 0));
    return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
  }

  /**
   * Memotong fokus tengah rasio potret 3:4 dan mengompresi JPEG adaptif
   * hingga PASTI < 500 KB (target <= 450 KB) dengan kualitas tetap jelas.
   */
  function compressPortraitToUnder500KB(sourceEl, srcW, srcH, mirrorX) {
    var targetRatio = 3 / 4;
    var cropW = srcW;
    var cropH = srcH;
    if (srcW / srcH > targetRatio) {
      cropW = Math.round(srcH * targetRatio);
    } else {
      cropH = Math.round(srcW / targetRatio);
    }
    var sx = Math.max(0, Math.round((srcW - cropW) / 2));
    var sy = Math.max(0, Math.round((srcH - cropH) / 2));

    var maxHeights = [1024, 880, 760, 640, 540, 460];
    var qualities = [0.86, 0.80, 0.74, 0.68, 0.62, 0.56, 0.50, 0.44];
    var canvas = document.createElement('canvas');
    var ctx = canvas.getContext('2d');
    var bestUrl = '';
    var bestBytes = 0;

    for (var hIdx = 0; hIdx < maxHeights.length; hIdx++) {
      var outH = Math.min(cropH, maxHeights[hIdx]);
      var outW = Math.round(outH * targetRatio);
      canvas.width = outW;
      canvas.height = outH;
      ctx.save();
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, outW, outH);
      if (mirrorX) {
        ctx.translate(outW, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(sourceEl, sx, sy, cropW, cropH, 0, 0, outW, outH);
      ctx.restore();

      for (var qIdx = 0; qIdx < qualities.length; qIdx++) {
        var url = canvas.toDataURL('image/jpeg', qualities[qIdx]);
        var bytes = dataUrlByteSize(url);
        bestUrl = url;
        bestBytes = bytes;
        if (bytes > 0 && bytes <= TARGET_FOTO_BYTES) {
          return { dataUrl: url, bytes: bytes, canvas: canvas };
        }
      }
    }
    return { dataUrl: bestUrl, bytes: bestBytes, canvas: canvas };
  }

  function optionalCheckFacePresence(canvas) {
    var note = $('camera-face-note');
    note.classList.add('hidden');
    note.textContent = '';
    if (!('FaceDetector' in window)) return;
    try {
      var detector = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 3 });
      detector.detect(canvas).then(function (faces) {
        if (!faces || faces.length === 0) {
          note.textContent = 'Peringatan: wajah kurang terlihat jelas. Disarankan ulangi foto dengan pencahayaan cukup.';
          note.classList.remove('hidden');
        } else if (faces.length > 1) {
          note.textContent = 'Terdeteksi lebih dari 1 wajah. Mohon pastikan hanya wajah pemohon yang difoto.';
          note.classList.remove('hidden');
        }
      }).catch(function () {});
    } catch (e) {}
  }

  function applyCapturedPhotoResult(result) {
    if (!result || !result.dataUrl || result.bytes <= 0) {
      showCameraError('Gagal memproses gambar foto. Silakan coba lagi.');
      return;
    }
    if (result.bytes >= MAX_FOTO_BYTES) {
      showCameraError('Ukuran foto masih ' + (result.bytes / 1024).toFixed(0) + ' KB (harus < 500 KB). Ulangi foto dengan jarak lebih ideal.');
      return;
    }
    showCameraError('');
    state.camDataUrl = result.dataUrl;
    state.camSizeBytes = result.bytes;
    $('camera-preview-img').src = result.dataUrl;
    optionalCheckFacePresence(result.canvas);
    evaluateAmbilFormState(false);
    showToast('Foto wajah tersimpan (' + (result.bytes / 1024).toFixed(1) + ' KB).', 'success');
  }

  function captureFromLiveVideo() {
    var video = $('camera-video');
    if (!video || !video.videoWidth || !video.videoHeight) {
      showCameraError('Kamera belum siap. Tunggu sebentar lalu coba lagi.');
      return;
    }
    var result = compressPortraitToUnder500KB(video, video.videoWidth, video.videoHeight, true);
    applyCapturedPhotoResult(result);
  }

  function handleNativePhotoSelected(e) {
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    if (file.type && file.type.indexOf('image/') !== 0) {
      showCameraError('File yang dipilih harus berupa gambar/foto.');
      e.target.value = '';
      return;
    }
    var reader = new FileReader();
    reader.onload = function (ev) {
      var img = new Image();
      img.onload = function () {
        var result = compressPortraitToUnder500KB(img, img.naturalWidth || img.width, img.naturalHeight || img.height, false);
        applyCapturedPhotoResult(result);
      };
      img.onerror = function () {
        showCameraError('Gagal membaca berkas gambar. Silakan ambil foto langsung dari kamera.');
      };
      img.src = ev.target.result;
    };
    reader.onerror = function () {
      showCameraError('Gagal membuka file foto.');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  }

  function retakePhoto() {
    state.camDataUrl = '';
    state.camSizeBytes = 0;
    $('camera-preview-img').src = '';
    $('camera-face-note').classList.add('hidden');
    showCameraError('');
    evaluateAmbilFormState(true);
  }

  function resetAmbilModalState() {
    stopLiveCamera();
    state.camDataUrl = '';
    state.camSizeBytes = 0;
    $('ambil-nama-input').value = '';
    $('ambil-kk-input').value = '';
    $('ambil-nik-input').value = '';
    $('ambil-hp-input').value = '';
    $('ambil-email-input').value = '';
    $('camera-preview-img').src = '';
    $('camera-face-note').classList.add('hidden');
    showCameraError('');
    updateDigitHint('ambil-kk-input', 'ambil-kk-count');
    updateDigitHint('ambil-nik-input', 'ambil-nik-count');
    updatePhoneHint();
    updateEmailHint();
    evaluateAmbilFormState(false);
  }

  function openAmbilModal(kode) {
    var l = state.layananCacheMap[kode];
    if (!l) return;
    $('ambil-kode-input').value = l.kodeLayanan;
    $('ambil-kode-badge').textContent = l.kodeLayanan;
    $('ambil-nama-layanan').textContent = l.namaLayanan;
    $('ambil-sisa-kuota').textContent = l.kuotaHarian === 0
      ? ('Antrian menunggu saat ini: ' + l.menunggu)
      : ('Sisa kuota: ' + l.sisaKuota + ' dari ' + l.kuotaHarian + ' | ' + l.menunggu + ' menunggu');
    resetAmbilModalState();
    openModal('modal-ambil');
    setTimeout(function () { $('ambil-nama-input').focus(); }, 60);
  }

  function handleSubmitAmbil(e) {
    e.preventDefault();
    var kode = String($('ambil-kode-input').value || '').trim();
    var v = getAmbilFormValidation();

    if (!v.allOk) {
      evaluateAmbilFormState(false);
      showToast('Mohon lengkapi semua syarat: ' + v.missing.join(', '), 'warning');
      return;
    }

    var btn = $('btn-submit-ambil');
    setButtonBusy(btn, true, 'Mengunggah & mengambil...');
    callGas('ambilAntrian', [kode, v.nama, v.noKK, v.nik, v.noHP, v.email, state.camDataUrl], function (res) {
      setButtonBusy(btn, false);
      if (!res || !res.ok) {
        evaluateAmbilFormState(false);
        showToast((res && res.message) || 'Gagal mengambil nomor antrian.', 'error');
        return;
      }
      stopLiveCamera();
      closeModal('modal-ambil');
      state.camDataUrl = '';
      state.camSizeBytes = 0;
      state.lastTicket = res.ticket;
      // Simpan ke localStorage TANPA data pribadi (KK, NIK, HP, Email, Foto)
      safeLocalSet('ant_last_ticket', JSON.stringify({
        idTransaksi: res.ticket.idTransaksi,
        tanggal: res.ticket.tanggal,
        waktuAmbil: res.ticket.waktuAmbil,
        kodeLayanan: res.ticket.kodeLayanan,
        namaLayanan: res.ticket.namaLayanan,
        nomorTampil: res.ticket.nomorTampil,
        namaPengunjung: res.ticket.namaPengunjung,
        status: res.ticket.status,
        antrianDiDepan: res.ticket.antrianDiDepan,
        namaInstansi: res.ticket.namaInstansi,
        subjudul: res.ticket.subjudul
      }));
      renderLastTicketBanner();
      showTicketModal(res.ticket);
      showToast('Nomor antrian ' + res.ticket.nomorTampil + ' berhasil diambil.', 'success');

      // Optimistic update + invalidate cache
      invalidateCache(['petugas', 'laporan']);
      if (state.cache.pub && state.cache.pub.layanan) {
        state.cache.pub.totalMenunggu = (state.cache.pub.totalMenunggu || 0) + 1;
        for (var i = 0; i < state.cache.pub.layanan.length; i++) {
          var item = state.cache.pub.layanan[i];
          if (item.kodeLayanan === kode) {
            item.terpakai += 1;
            item.menunggu += 1;
            if (item.kuotaHarian > 0) {
              item.sisaKuota = Math.max(0, item.kuotaHarian - item.terpakai);
              item.isFull = item.terpakai >= item.kuotaHarian;
            }
          }
        }
        renderPublicOverview(state.cache.pub);
      }
    }, function (err) {
      setButtonBusy(btn, false);
      showToast(err.message, 'error');
    });
  }

  function renderLastTicketBanner() {
    var bar = $('last-ticket-banner');
    if (!state.lastTicket || !state.lastTicket.nomorTampil) {
      bar.classList.add('hidden');
      return;
    }
    $('last-ticket-num').textContent = state.lastTicket.nomorTampil;
    $('last-ticket-sub').textContent = state.lastTicket.namaLayanan + ' • ' + state.lastTicket.idTransaksi;
    bar.classList.remove('hidden');
  }

  function showTicketModal(t) {
    if (!t) return;
    state.lastTicket = t;
    $('tk-instansi').textContent = t.namaInstansi || $('nav-instansi').textContent;
    $('tk-subjudul').textContent = t.subjudul || $('nav-subjudul').textContent;
    $('tk-nomor').textContent = t.nomorTampil || '-';
    $('tk-layanan').textContent = t.namaLayanan || '-';
    $('tk-id').textContent = t.idTransaksi || '-';
    $('tk-nama').textContent = t.namaPengunjung || '-';
    $('tk-kk').textContent = t.noKK || '(terlindungi di sesi baru)';
    $('tk-nik').textContent = t.nik || '(terlindungi di sesi baru)';
    $('tk-hp').textContent = t.noHP || '(terlindungi di sesi baru)';
    $('tk-email').textContent = t.email || '(terlindungi di sesi baru)';
    $('tk-waktu').textContent = t.waktuAmbil || '-';
    $('tk-depan').textContent = String(t.antrianDiDepan !== undefined ? t.antrianDiDepan : 0) + ' orang';
    openModal('modal-tiket');
  }

  /* ========================================================================
     PURE-JS PDF 1.4 GENERATOR — UKURAN STRUK PRINTER THERMAL 80 MM
     (Tanpa dialog print browser & tanpa CDN eksternal)
     ======================================================================== */
  function toPdfAscii(val) {
    var s = String(val === null || val === undefined ? '' : val);
    s = s.replace(/[\u2013\u2014]/g, '-')
         .replace(/[\u2018\u2019]/g, "'")
         .replace(/[\u201C\u201D]/g, '"')
         .replace(/\u2022/g, '-')
         .replace(/[^\x20-\x7E]/g, ' ');
    return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  }

  function estimateTextWidthPt(text, fontSize, isBold) {
    var s = String(text || '');
    var widthFactor = isBold ? 0.56 : 0.51;
    var w = 0;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === ' ' || ch === 'i' || ch === 'l' || ch === 'I' || ch === '.' || ch === ',' || ch === ':' || ch === ';') {
        w += 0.29 * fontSize;
      } else if (ch === 'm' || ch === 'w' || ch === 'M' || ch === 'W') {
        w += 0.78 * fontSize;
      } else if (ch >= 'A' && ch <= 'Z') {
        w += (isBold ? 0.66 : 0.61) * fontSize;
      } else if (ch >= '0' && ch <= '9') {
        w += 0.56 * fontSize;
      } else {
        w += widthFactor * fontSize;
      }
    }
    return w;
  }

  function wrapPdfText(text, maxWidthPt, fontSize, isBold) {
    var clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return ['-'];
    var words = clean.split(' ');
    var lines = [];
    var current = '';
    for (var i = 0; i < words.length; i++) {
      var candidate = current ? (current + ' ' + words[i]) : words[i];
      if (estimateTextWidthPt(candidate, fontSize, isBold) <= maxWidthPt) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        current = words[i];
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  function padOffset10(n) {
    var s = String(n);
    while (s.length < 10) s = '0' + s;
    return s;
  }

  function buildThermalReceiptPdfBytes(t) {
    // Lebar standar resi printer thermal 80 mm = 226.77 pt
    var W = 226.77;
    var marginX = 14;
    var contentW = W - (marginX * 2);

    var instansiLines = wrapPdfText(t.namaInstansi || 'Antrian Online', contentW, 11, true);
    var subLines = wrapPdfText(t.subjudul || 'Sistem Antrian Online', contentW, 8, false);
    var layananLines = wrapPdfText(t.namaLayanan || '-', contentW, 9.5, true);
    var namaLines = wrapPdfText(t.namaPengunjung || '-', 126, 8, true);
    var emailLines = wrapPdfText(t.email || '-', 126, 8, true);
    var noteLines = wrapPdfText('Mohon simpan tiket ini dan pantau panggilan pada Layar Monitor TV ruang tunggu.', contentW, 7, false);

    // Hitung tinggi struk secara presisi dari atas ke bawah
    var H = 20;
    H += instansiLines.length * 13;
    H += subLines.length * 10;
    H += 14; // divider
    H += 12; // NOMOR ANTRIAN
    H += 42; // nomor besar
    H += layananLines.length * 12;
    H += 14; // divider
    H += 12; // ID Tiket
    H += namaLines.length * 11 + 2; // Nama
    H += 13; // No. KK
    H += 13; // NIK
    H += 13; // No. HP/WA
    H += emailLines.length * 11 + 2; // Email
    H += 13; // Waktu Ambil
    H += 13; // Antrian di depan
    H += 14; // divider
    H += noteLines.length * 9.5;
    H += 22; // margin bawah

    var cmds = [];
    var y = H - 20;

    function drawCentered(text, size, isBold, advance) {
      var font = isBold ? '/F2' : '/F1';
      var tw = estimateTextWidthPt(text, size, isBold);
      var x = Math.max(marginX, (W - tw) / 2);
      cmds.push('BT ' + font + ' ' + size + ' Tf ' + x.toFixed(2) + ' ' + y.toFixed(2) + ' Td (' + toPdfAscii(text) + ') Tj ET');
      y -= advance;
    }

    function drawDashedLine() {
      y -= 4;
      cmds.push('q 0.6 w [2 2] 0 d ' + marginX + ' ' + y.toFixed(2) + ' m ' + (W - marginX).toFixed(2) + ' ' + y.toFixed(2) + ' l S Q');
      y -= 10;
    }

    function drawRow(label, valueLines) {
      cmds.push('BT /F1 8 Tf ' + marginX + ' ' + y.toFixed(2) + ' Td (' + toPdfAscii(label) + ') Tj ET');
      for (var li = 0; li < valueLines.length; li++) {
        var val = valueLines[li];
        var vw = estimateTextWidthPt(val, 8, true);
        var vx = Math.max(marginX + 68, W - marginX - vw);
        cmds.push('BT /F2 8 Tf ' + vx.toFixed(2) + ' ' + y.toFixed(2) + ' Td (' + toPdfAscii(val) + ') Tj ET');
        y -= 11;
      }
      y -= 2;
    }

    for (var i = 0; i < instansiLines.length; i++) {
      drawCentered(instansiLines[i], 11, true, 13);
    }
    for (var j = 0; j < subLines.length; j++) {
      drawCentered(subLines[j], 8, false, 10);
    }
    drawDashedLine();

    drawCentered('NOMOR ANTRIAN', 8, true, 12);
    y -= 20;
    drawCentered(t.nomorTampil || '-', 34, true, 22);
    for (var k = 0; k < layananLines.length; k++) {
      drawCentered(layananLines[k], 9.5, true, 12);
    }
    drawDashedLine();

    drawRow('ID Tiket', [t.idTransaksi || '-']);
    drawRow('Nama', namaLines);
    drawRow('No. KK', [t.noKK || '-']);
    drawRow('NIK (KTP-el)', [t.nik || '-']);
    drawRow('No. HP/WA', [t.noHP || '-']);
    drawRow('Email', emailLines);
    drawRow('Waktu Ambil', [t.waktuAmbil || '-']);
    drawRow('Di Depan', [String(t.antrianDiDepan !== undefined ? t.antrianDiDepan : 0) + ' orang']);
    drawDashedLine();

    for (var n = 0; n < noteLines.length; n++) {
      drawCentered(noteLines[n], 7, false, 9.5);
    }

    var streamContent = cmds.join('\n');
    var objects = [
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
      '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + W.toFixed(2) + ' ' + H.toFixed(2) + '] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
      '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
      '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
      '6 0 obj\n<< /Length ' + streamContent.length + ' >>\nstream\n' + streamContent + '\nendstream\nendobj\n'
    ];

    var pdf = '%PDF-1.4\n';
    var offsets = [0];
    for (var o = 0; o < objects.length; o++) {
      offsets.push(pdf.length);
      pdf += objects[o];
    }
    var xrefStart = pdf.length;
    pdf += 'xref\n0 ' + (objects.length + 1) + '\n';
    pdf += '0000000000 65535 f \n';
    for (var x = 1; x <= objects.length; x++) {
      pdf += padOffset10(offsets[x]) + ' 00000 n \n';
    }
    pdf += 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\n';
    pdf += 'startxref\n' + xrefStart + '\n%%EOF';

    var bytes = new Uint8Array(pdf.length);
    for (var b = 0; b < pdf.length; b++) {
      bytes[b] = pdf.charCodeAt(b) & 0xFF;
    }
    return bytes;
  }

  function downloadTicketPdf() {
    var t = state.lastTicket;
    if (!t || !t.nomorTampil) {
      t = {
        namaInstansi: $('tk-instansi').textContent,
        subjudul: $('tk-subjudul').textContent,
        nomorTampil: $('tk-nomor').textContent,
        namaLayanan: $('tk-layanan').textContent,
        idTransaksi: $('tk-id').textContent,
        namaPengunjung: $('tk-nama').textContent,
        noKK: $('tk-kk').textContent,
        nik: $('tk-nik').textContent,
        noHP: $('tk-hp').textContent,
        email: $('tk-email').textContent,
        waktuAmbil: $('tk-waktu').textContent,
        antrianDiDepan: 0
      };
    }
    try {
      var pdfBytes = buildThermalReceiptPdfBytes(t);
      var blob = new Blob([pdfBytes], { type: 'application/pdf' });
      var url = URL.createObjectURL(blob);
      var safeNum = String(t.nomorTampil || 'tiket').replace(/[^A-Za-z0-9-]/g, '');
      var a = document.createElement('a');
      a.href = url;
      a.download = 'Tiket-Antrian-' + safeNum + '.pdf';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      showToast('Tiket PDF (80 mm) berhasil diunduh.', 'success');
    } catch (err) {
      showToast('Gagal membuat file PDF tiket: ' + (err && err.message ? err.message : 'Error'), 'error');
    }
  }

  function openCekModal(prefill) {
    $('cek-result-box').classList.add('hidden');
    $('cek-nomor-input').value = prefill || (state.lastTicket ? state.lastTicket.nomorTampil : '');
    openModal('modal-cek');
    if (prefill) {
      performCekNomor(prefill);
    }
  }

  function handleSubmitCek(e) {
    e.preventDefault();
    var q = String($('cek-nomor-input').value || '').trim();
    performCekNomor(q);
  }

  function performCekNomor(q) {
    if (!q) return;
    var btn = $('btn-submit-cek');
    var box = $('cek-result-box');
    setButtonBusy(btn, true, 'Cek...');
    callGas('cekStatusNomor', [q], function (res) {
      setButtonBusy(btn, false);
      box.classList.remove('hidden');
      if (!res || !res.ok) {
        box.innerHTML = '<div style="color:#DC2626;font-size:13.5px;font-weight:600;">' + escapeHtml((res && res.message) || 'Tidak ditemukan.') + '</div>';
        return;
      }
      var d = res.data;
      var html = '';
      html += '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">';
      html +=   '<div class="cek-result-num tabular">' + escapeHtml(d.nomorTampil) + '</div>';
      html +=   statusBadgeHtml(d.status);
      html += '</div>';
      html += '<div style="font-size:13px;color:#334155;font-weight:600;">' + escapeHtml(d.namaLayanan) + '</div>';
      html += '<div style="margin-top:8px;font-size:12.5px;color:#64748B;">';
      html +=   '<div>ID Tiket: <strong class="tabular">' + escapeHtml(d.idTransaksi) + '</strong></div>';
      html +=   '<div>Waktu Ambil: <strong class="tabular">' + escapeHtml(d.waktuAmbil) + '</strong></div>';
      if (d.status === 'Menunggu') {
        html += '<div>Antrian di depan: <strong class="tabular">' + escapeHtml(String(d.antrianDiDepan || 0)) + ' orang</strong></div>';
      } else if (d.namaLoket) {
        html += '<div>Loket: <strong>' + escapeHtml(d.namaLoket) + '</strong></div>';
      }
      html += '</div>';
      box.innerHTML = html;
    }, function (err) {
      setButtonBusy(btn, false);
      box.classList.remove('hidden');
      box.innerHTML = '<div style="color:#DC2626;font-size:13.5px;">' + escapeHtml(err.message) + '</div>';
    });
  }

  /* ========================================================================
     VIEW 2: LAYAR MONITOR TV + WEB SPEECH API (BAHASA INDONESIA)
     ======================================================================== */
  function startTvMode() {
    updateTvClock();
    if (state.tvClockTimer) clearInterval(state.tvClockTimer);
    state.tvClockTimer = setInterval(updateTvClock, 1000);

    state.tvBaselineSet = false;
    fetchTvState();
    scheduleTvPoll();
  }

  function stopTvMode() {
    if (state.tvTimer) {
      clearTimeout(state.tvTimer);
      state.tvTimer = null;
    }
    if (state.tvClockTimer) {
      clearInterval(state.tvClockTimer);
      state.tvClockTimer = null;
    }
  }

  function scheduleTvPoll() {
    if (state.tvTimer) clearTimeout(state.tvTimer);
    if (state.currentView !== 'tv') return;
    var ms = Math.max(3, state.tvIntervalSec || 5) * 1000;
    state.tvTimer = setTimeout(function () {
      fetchTvState();
    }, ms);
  }

  function updateTvClock() {
    try {
      var now = new Date();
      var timeStr = new Intl.DateTimeFormat('id-ID', {
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
      }).format(now).replace(/\./g, ':');
      var dateStr = new Intl.DateTimeFormat('id-ID', {
        weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
      }).format(now);
      if ($('tv-clock')) $('tv-clock').textContent = timeStr + ' ' + getLocalTimeZoneLabel();
      if ($('tv-date')) $('tv-date').textContent = dateStr;
    } catch (e) {}
  }

  function fetchTvState() {
    if (!hasBackendConnection()) {
      $('tv-hero-dest').textContent = 'Belum terhubung API (isi config.js)';
      return;
    }
    callGas('getTvState', [], function (res) {
      if (res && res.ok) {
        state.tvIntervalSec = parseInt(res.intervalTvDetik, 10) || 5;
        renderTvState(res);
      }
      scheduleTvPoll();
    }, function () {
      scheduleTvPoll();
    });
  }

  function renderTvState(data) {
    applyBranding(data.settings);
    if (data.settings && data.settings.runningText) {
      var rt = $('tv-running-text');
      if (rt.textContent !== data.settings.runningText) {
        rt.textContent = data.settings.runningText;
      }
    }

    $('tv-waiting-count').textContent = String(data.totalMenunggu || 0) + ' menunggu';

    var call = data.latestCall;
    if (call && call.idLog) {
      $('tv-hero-number').textContent = call.nomorTampil || '---';
      $('tv-hero-dest').textContent = call.namaLoket || '-';
      $('tv-hero-tag').textContent = call.jenisPanggilan === 'ULANG' ? 'PANGGILAN ULANG' : 'PANGGILAN ANTRIAN';
      $('tv-hero-sub').textContent = 'Dipanggil pukul ' + extractTimePart(call.waktuPanggil) + ' ' + (data.timeZoneLabel || getLocalTimeZoneLabel());

      if (!state.tvBaselineSet) {
        state.tvBaselineSet = true;
        state.tvLastLogId = call.idLog;
      } else if (call.idLog !== state.tvLastLogId) {
        state.tvLastLogId = call.idLog;
        triggerTvHighlightAndVoice(call);
      }
    } else {
      state.tvBaselineSet = true;
      $('tv-hero-number').textContent = '---';
      $('tv-hero-dest').textContent = 'Menunggu panggilan';
      $('tv-hero-sub').textContent = '';
    }

    var nextList = data.nextQueue || [];
    var nextBox = $('tv-next-list');
    if (nextList.length === 0) {
      nextBox.innerHTML = '<div class="tv-empty">Belum ada antrian menunggu.</div>';
    } else {
      var nh = '';
      for (var i = 0; i < nextList.length; i++) {
        nh += '<div class="tv-next-item">';
        nh +=   '<div class="tv-next-num tabular">' + escapeHtml(nextList[i].nomorTampil) + '</div>';
        nh +=   '<div class="tv-next-lay">' + escapeHtml(nextList[i].namaLayanan) + '</div>';
        nh += '</div>';
      }
      nextBox.innerHTML = nh;
    }

    var lokets = data.loketCards || [];
    var lkBox = $('tv-loket-grid');
    var lh = '';
    for (var j = 0; j < lokets.length; j++) {
      var lk = lokets[j];
      lh += '<div class="tv-loket-card">';
      lh +=   '<div class="tv-loket-name">' + escapeHtml(lk.namaLoket) + '</div>';
      lh +=   '<div class="tv-loket-num tabular">' + escapeHtml(lk.nomorTampil || '---') + '</div>';
      lh +=   '<div class="tv-loket-meta">' + escapeHtml(lk.namaLayanan || 'Standby') + '</div>';
      lh += '</div>';
    }
    lkBox.innerHTML = lh;
  }

  function triggerTvHighlightAndVoice(call) {
    var card = $('tv-hero-card');
    card.classList.remove('pulse');
    void card.offsetWidth; // force reflow
    card.classList.add('pulse');

    if (state.tvAudioEnabled) {
      var spokenNumber = formatSpokenNumber(call.nomorTampil);
      var phrase = 'Nomor antrian ' + spokenNumber + ', silakan menuju ' + String(call.namaLoket || 'loket') + '.';
      enqueueSpeech(phrase);
    }
  }

  function formatSpokenNumber(nomorTampil) {
    var digits = {
      '0': 'kosong', '1': 'satu', '2': 'dua', '3': 'tiga', '4': 'empat',
      '5': 'lima', '6': 'enam', '7': 'tujuh', '8': 'delapan', '9': 'sembilan'
    };
    var clean = String(nomorTampil || '').replace(/-/g, ' ');
    var words = [];
    for (var i = 0; i < clean.length; i++) {
      var ch = clean.charAt(i);
      if (ch === ' ') continue;
      if (digits[ch]) words.push(digits[ch]);
      else words.push(ch);
    }
    return words.join(' ');
  }

  function enqueueSpeech(text) {
    if (!('speechSynthesis' in window)) return;
    state.tvSpeechQueue.push(text);
    processSpeechQueue();
  }

  function processSpeechQueue() {
    if (state.tvSpeaking || state.tvSpeechQueue.length === 0) return;
    var text = state.tvSpeechQueue.shift();
    state.tvSpeaking = true;

    try {
      var utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'id-ID';
      utter.rate = 0.92;
      utter.pitch = 1.0;

      var voices = window.speechSynthesis.getVoices();
      for (var i = 0; i < voices.length; i++) {
        if (voices[i].lang && voices[i].lang.toLowerCase().indexOf('id') === 0) {
          utter.voice = voices[i];
          break;
        }
      }

      utter.onend = function () {
        state.tvSpeaking = false;
        setTimeout(processSpeechQueue, 350);
      };
      utter.onerror = function () {
        state.tvSpeaking = false;
        setTimeout(processSpeechQueue, 350);
      };
      window.speechSynthesis.speak(utter);
    } catch (e) {
      state.tvSpeaking = false;
    }
  }

  function toggleTvAudio() {
    state.tvAudioEnabled = !state.tvAudioEnabled;
    var btn = $('btn-tv-audio');
    var label = $('tv-audio-label');
    if (state.tvAudioEnabled) {
      btn.classList.add('active');
      label.textContent = 'Suara Aktif';
      enqueueSpeech('Suara panggilan antrian telah diaktifkan.');
      showToast('Panggilan suara Bahasa Indonesia aktif.', 'success');
    } else {
      btn.classList.remove('active');
      label.textContent = 'Aktifkan Suara';
      state.tvSpeechQueue = [];
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    }
  }

  function toggleFullscreenTv() {
    var el = document.documentElement;
    if (!document.fullscreenElement) {
      if (el.requestFullscreen) el.requestFullscreen();
    } else {
      if (document.exitFullscreen) document.exitFullscreen();
    }
  }

  /* ========================================================================
     VIEW 3: PANEL PETUGAS & ADMIN — AUTENTIKASI USER + PIN
     ======================================================================== */
  function openPetugasView(forceCheck) {
    if (state.token && !forceCheck) {
      showPetugasWorkspace();
      return;
    }

    $('petugas-workspace').classList.add('hidden');
    $('auth-setup-card').classList.add('hidden');
    $('auth-login-card').classList.add('hidden');

    if (!hasBackendConnection()) {
      $('auth-login-card').classList.remove('hidden');
      showToast('Isi API_URL di config.js terlebih dahulu untuk mengaktifkan login.', 'warning');
      return;
    }

    callGas('getAuthStatus', [], function (res) {
      state.authConfigured = Boolean(res && res.configured);
      if (!state.authConfigured) {
        $('auth-setup-card').classList.remove('hidden');
        setTimeout(function () { $('setup-admin-user').focus(); }, 60);
      } else {
        $('auth-login-card').classList.remove('hidden');
        setTimeout(function () { $('login-username-input').focus(); }, 60);
      }
    }, function (err) {
      $('auth-login-card').classList.remove('hidden');
      showToast(err.message, 'error');
    });
  }

  function handleSetupAccounts(e) {
    e.preventDefault();
    var aUser = String($('setup-admin-user').value || '').trim().toLowerCase();
    var aNama = String($('setup-admin-nama').value || '').trim();
    var aPin = String($('setup-admin-pin').value || '').trim();
    var pUser = String($('setup-petugas-user').value || '').trim().toLowerCase();
    var pNama = String($('setup-petugas-nama').value || '').trim();
    var pPin = String($('setup-petugas-pin').value || '').trim();
    var btn = $('btn-setup-pins');

    if ((pUser && !pPin) || (!pUser && pPin)) {
      showToast('Untuk membuat akun petugas awal, isi Username dan PIN Petugas sekaligus (atau kosongkan keduanya).', 'warning');
      return;
    }

    setButtonBusy(btn, true, 'Mengaktifkan...');
    callGas('setupInitialAccounts', [aUser, aNama, aPin, pUser, pNama, pPin], function (res) {
      setButtonBusy(btn, false);
      if (!res || !res.ok) {
        showToast((res && res.message) || 'Gagal mengaktifkan akun.', 'error');
        return;
      }
      state.token = res.token;
      state.role = res.role;
      state.username = (res.user && res.user.username) ? res.user.username : aUser;
      state.namaLengkap = (res.user && res.user.namaLengkap) ? res.user.namaLengkap : aNama;
      state.authConfigured = true;
      safeStorageSet('ant_session_token', state.token);
      safeStorageSet('ant_session_role', state.role);
      safeStorageSet('ant_session_user', state.username);
      safeStorageSet('ant_session_name', state.namaLengkap);
      $('form-setup-pins').reset();
      showToast(res.message, 'success');
      showPetugasWorkspace();
    }, function (err) {
      setButtonBusy(btn, false);
      showToast(err.message, 'error');
    });
  }

  function handleLoginUserPin(e) {
    e.preventDefault();
    var username = String($('login-username-input').value || '').trim().toLowerCase();
    var pin = String($('login-pin-input').value || '').trim();
    var btn = $('btn-login-pin');

    setButtonBusy(btn, true, 'Memeriksa...');
    callGas('loginWithUserPin', [username, pin], function (res) {
      setButtonBusy(btn, false);
      if (!res || !res.ok) {
        if (res && res.needSetup) {
          $('auth-login-card').classList.add('hidden');
          $('auth-setup-card').classList.remove('hidden');
        }
        showToast((res && res.message) || 'Username atau PIN salah.', 'error');
        return;
      }
      state.token = res.token;
      state.role = res.role;
      state.username = (res.user && res.user.username) ? res.user.username : username;
      state.namaLengkap = (res.user && res.user.namaLengkap) ? res.user.namaLengkap : username;
      safeStorageSet('ant_session_token', state.token);
      safeStorageSet('ant_session_role', state.role);
      safeStorageSet('ant_session_user', state.username);
      safeStorageSet('ant_session_name', state.namaLengkap);
      $('login-pin-input').value = '';
      showToast(res.message, 'success');
      showPetugasWorkspace();
    }, function (err) {
      setButtonBusy(btn, false);
      showToast(err.message, 'error');
    });
  }

  function handleLogout() {
    var tok = state.token;
    state.token = '';
    state.role = '';
    state.username = '';
    state.namaLengkap = '';
    safeStorageRemove('ant_session_token');
    safeStorageRemove('ant_session_role');
    safeStorageRemove('ant_session_user');
    safeStorageRemove('ant_session_name');
    invalidateCache(['petugas', 'laporan', 'master', 'akun']);
    if (tok && hasBackendConnection()) {
      callGas('logoutSession', [tok], function () {}, function () {});
    }
    showToast('Anda telah keluar dari panel petugas.', 'info');
    openPetugasView(true);
  }

  function updateWorkspaceUserHeader() {
    var infoEl = $('ws-user-info');
    if (!infoEl) return;
    if (state.namaLengkap || state.username) {
      infoEl.innerHTML = escapeHtml(state.namaLengkap || state.username) +
        (state.username ? ' <span class="ws-user-handle">@' + escapeHtml(state.username) + '</span>' : '');
    } else {
      infoEl.textContent = '-';
    }
  }

  function showPetugasWorkspace() {
    $('auth-setup-card').classList.add('hidden');
    $('auth-login-card').classList.add('hidden');
    $('petugas-workspace').classList.remove('hidden');

    var isAdmin = (state.role === 'ADMIN');
    var roleBadge = $('ws-role-badge');
    roleBadge.textContent = isAdmin ? 'ADMIN' : 'PETUGAS LOKET';
    roleBadge.className = 'status-pill ' + (isAdmin ? 'status-called' : 'status-open');
    updateWorkspaceUserHeader();

    var adminTabs = document.querySelectorAll('.admin-only');
    for (var i = 0; i < adminTabs.length; i++) {
      adminTabs[i].classList.toggle('hidden', !isAdmin);
    }

    switchSubtab('loket');
  }

  function switchSubtab(tabName) {
    if (tabName !== 'loket' && state.role !== 'ADMIN') {
      tabName = 'loket';
    }
    state.currentSubtab = tabName;

    var tabBtns = document.querySelectorAll('.subtab');
    for (var i = 0; i < tabBtns.length; i++) {
      tabBtns[i].classList.toggle('active', tabBtns[i].dataset.subtab === tabName);
    }

    var panels = ['loket', 'laporan', 'layanan', 'masterloket', 'kelolapetugas', 'pengaturan'];
    for (var j = 0; j < panels.length; j++) {
      var el = $('subtab-' + panels[j]);
      if (el) el.classList.toggle('hidden', panels[j] !== tabName);
    }

    if (tabName === 'loket') {
      loadPetugasDashboard(false);
    } else if (tabName === 'laporan') {
      loadLaporan(false);
    } else if (tabName === 'kelolapetugas') {
      loadPetugasAkun(false);
    } else if (tabName === 'layanan' || tabName === 'masterloket' || tabName === 'pengaturan') {
      loadMasterAdmin(false);
    }
  }

  /* ========================================================================
     SUBTAB 1: PETUGAS LOKET & ANTRIAN
     ======================================================================== */
  function loadPetugasDashboard(forceRefresh) {
    if (!forceRefresh && state.cache.petugas) {
      renderPetugasDashboard(state.cache.petugas);
      return;
    }

    var params = {
      kodeLoket: state.selectedLoket || safeLocalGet('ant_selected_loket') || '',
      search: String($('ptg-search').value || '').trim(),
      status: String($('ptg-filter-status').value || 'SEMUA'),
      kodeLayanan: String($('ptg-filter-layanan').value || 'SEMUA'),
      page: state.ptgPage,
      limit: 10
    };

    callGas('getPetugasDashboard', [state.token, params], function (res) {
      if (!res || !res.ok) {
        showToast((res && res.message) || 'Gagal memuat dashboard.', 'error');
        return;
      }
      if (res.user) {
        state.username = res.user.username || state.username;
        state.namaLengkap = res.user.namaLengkap || state.namaLengkap;
        safeStorageSet('ant_session_user', state.username);
        safeStorageSet('ant_session_name', state.namaLengkap);
        updateWorkspaceUserHeader();
      }
      state.cache.petugas = res;
      state.masterLayananList = res.layanan || [];
      state.masterLoketList = res.loket || [];
      renderPetugasDashboard(res);
    }, function (err) {
      showToast(err.message, 'error');
    });
  }

  function renderPetugasDashboard(data) {
    applyBranding(data.settings);

    // Populate dropdown loket tugas
    var lkSelect = $('select-loket-tugas');
    var activeLokets = (data.loket || []).filter(function (l) { return l.aktif; });
    var prevVal = state.selectedLoket || safeLocalGet('ant_selected_loket');
    var validChoice = '';
    var lkHtml = '';
    for (var i = 0; i < activeLokets.length; i++) {
      var lk = activeLokets[i];
      if (lk.kodeLoket === prevVal) validChoice = lk.kodeLoket;
      lkHtml += '<option value="' + escapeHtml(lk.kodeLoket) + '">' + escapeHtml(lk.namaLoket) + ' (' + escapeHtml(lk.layananDilayaniText) + ')</option>';
    }
    lkSelect.innerHTML = lkHtml;
    if (!validChoice && activeLokets.length > 0) {
      validChoice = activeLokets[0].kodeLoket;
    }
    if (validChoice) {
      lkSelect.value = validChoice;
      state.selectedLoket = validChoice;
      safeLocalSet('ant_selected_loket', validChoice);
    }

    // Populate dropdown filter layanan (pertahankan nilai terpilih)
    var laySelect = $('ptg-filter-layanan');
    var curLay = laySelect.value || 'SEMUA';
    var layHtml = '<option value="SEMUA">Semua Layanan</option>';
    for (var j = 0; j < (data.layanan || []).length; j++) {
      var ly = data.layanan[j];
      layHtml += '<option value="' + escapeHtml(ly.kodeLayanan) + '">' + escapeHtml(ly.kodeLayanan) + ' — ' + escapeHtml(ly.namaLayanan) + '</option>';
    }
    laySelect.innerHTML = layHtml;
    laySelect.value = curLay;

    // Juga sinkronkan filter laporan
    var lapLay = $('lap-layanan');
    if (lapLay && lapLay.options.length <= 1) {
      lapLay.innerHTML = layHtml;
    }
    var lapLok = $('lap-loket');
    if (lapLok && lapLok.options.length <= 1) {
      var llh = '<option value="SEMUA">Semua Loket</option>';
      for (var k = 0; k < (data.loket || []).length; k++) {
        llh += '<option value="' + escapeHtml(data.loket[k].kodeLoket) + '">' + escapeHtml(data.loket[k].namaLoket) + '</option>';
      }
      lapLok.innerHTML = llh;
    }

    // Tanggal default laporan
    if ($('lap-tgl-dari') && !$('lap-tgl-dari').value) $('lap-tgl-dari').value = data.tanggal || '';
    if ($('lap-tgl-sampai') && !$('lap-tgl-sampai').value) $('lap-tgl-sampai').value = data.tanggal || '';

    // Metrik
    var m = data.metrics || {};
    $('ptg-m-menunggu').textContent = String(m.menunggu || 0);
    $('ptg-m-dipanggil').textContent = String(m.dipanggil || 0);
    $('ptg-m-selesai').textContent = String(m.selesai || 0);
    $('ptg-m-dilewati').textContent = String(m.dilewati || 0);

    // Caller card
    var cur = data.currentTicket;
    var selectedText = lkSelect.options[lkSelect.selectedIndex] ? lkSelect.options[lkSelect.selectedIndex].text : 'Loket';
    $('caller-loket-label').textContent = 'Nomor Aktif • ' + selectedText;
    if (cur && cur.idTransaksi) {
      state.currentActiveTicketId = cur.idTransaksi;
      $('caller-active-num').textContent = cur.nomorTampil;
      $('caller-active-meta').textContent = cur.namaLayanan + (cur.namaPengunjung ? ' • ' + cur.namaPengunjung : '') + ' (Dipanggil ' + cur.jumlahPanggil + '×)';
      $('btn-call-recall').disabled = false;
      $('btn-call-done').disabled = false;
      $('btn-call-skip').disabled = false;
    } else {
      state.currentActiveTicketId = '';
      $('caller-active-num').textContent = '---';
      $('caller-active-meta').textContent = 'Belum ada nomor yang sedang dipanggil pada loket ini.';
      $('btn-call-recall').disabled = true;
      $('btn-call-done').disabled = true;
      $('btn-call-skip').disabled = true;
    }

    // Tabel Antrian
    var tbody = $('ptg-table-body');
    var items = data.items || [];
    if (items.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">Tidak ada data antrian yang cocok.</td></tr>';
    } else {
      var html = '';
      for (var r = 0; r < items.length; r++) {
        var it = items[r];
        html += '<tr>';
        html +=   '<td><div class="cell-primary tabular">' + escapeHtml(it.nomorTampil) + '</div><div class="cell-sub tabular">' + escapeHtml(it.idTransaksi) + '</div></td>';
        html +=   '<td>' + escapeHtml(it.namaLayanan) + '</td>';
        html +=   '<td><div class="cell-primary">' + escapeHtml(it.namaPengunjung || '-') + '</div>';
        if (it.noKK || it.nik) {
          html += '<div class="cell-sub tabular">KK: ' + escapeHtml(it.noKK || '-') + '</div>';
          html += '<div class="cell-sub tabular">NIK: ' + escapeHtml(it.nik || '-') + '</div>';
        }
        if (it.noHP || it.email) {
          html += '<div class="cell-sub tabular">WA: ' + escapeHtml(it.noHP || '-') + '</div>';
          html += '<div class="cell-sub">' + escapeHtml(it.email || '-') + '</div>';
        }
        html +=   '</td>';
        html +=   '<td>' + statusBadgeHtml(it.status) + '</td>';
        html +=   '<td>' + escapeHtml(it.namaLoket || '-') + '</td>';
        html +=   '<td class="tabular">' + escapeHtml(extractTimePart(it.waktuAmbil)) + '</td>';
        html +=   '<td><div class="row-actions">';
        if (it.hasFoto && it.fotoFileId) {
          html += '<button type="button" class="btn btn-secondary btn-sm" data-view-foto="' + escapeHtml(it.fotoFileId) + '" data-view-foto-label="' + escapeHtml(it.nomorTampil + ' — ' + (it.namaPengunjung || '')) + '">Foto</button>';
        }
        if (it.status === 'Menunggu' || it.status === 'Dilewati') {
          html += '<button type="button" class="btn btn-primary btn-sm" data-tiket-id="' + escapeHtml(it.idTransaksi) + '" data-tiket-aksi="PANGGIL">Panggil</button>';
        }
        if (it.status === 'Dipanggil') {
          html += '<button type="button" class="btn btn-secondary btn-sm" data-tiket-id="' + escapeHtml(it.idTransaksi) + '" data-tiket-aksi="RECALL">Ulang</button>';
          html += '<button type="button" class="btn btn-success btn-sm" data-tiket-id="' + escapeHtml(it.idTransaksi) + '" data-tiket-aksi="SELESAI">Selesai</button>';
        }
        if (it.status === 'Menunggu' || it.status === 'Dipanggil') {
          html += '<button type="button" class="btn btn-ghost btn-sm" data-tiket-id="' + escapeHtml(it.idTransaksi) + '" data-tiket-aksi="LEWATI">Lewati</button>';
        }
        html +=   '</div></td>';
        html += '</tr>';
      }
      tbody.innerHTML = html;
    }

    renderPagination('ptg-pagination', data.pagination, 'ptg');
  }

  function renderPagination(containerId, pg, prefix) {
    var box = $(containerId);
    if (!box || !pg) return;
    var html = '<span>Halaman ' + pg.page + ' dari ' + pg.totalPages + ' (' + pg.totalRows + ' data)</span>';
    html += '<div class="pagination-btns">';
    html +=   '<button type="button" class="btn btn-secondary btn-sm" data-pg-prefix="' + prefix + '" data-pg-target="' + (pg.page - 1) + '"' + (pg.page <= 1 ? ' disabled' : '') + '>Sebelumnya</button>';
    html +=   '<button type="button" class="btn btn-secondary btn-sm" data-pg-prefix="' + prefix + '" data-pg-target="' + (pg.page + 1) + '"' + (pg.page >= pg.totalPages ? ' disabled' : '') + '>Berikutnya</button>';
    html += '</div>';
    box.innerHTML = html;
  }

  function handleCallNext() {
    var btn = $('btn-call-next');
    var kLoket = state.selectedLoket;
    if (!kLoket) {
      showToast('Pilih loket tugas terlebih dahulu.', 'warning');
      return;
    }
    setButtonBusy(btn, true, 'Memanggil...');
    callGas('panggilAntrianBerikutnya', [state.token, kLoket], function (res) {
      setButtonBusy(btn, false);
      if (!res || !res.ok) {
        showToast((res && res.message) || 'Tidak ada antrian menunggu.', 'warning');
        return;
      }
      showToast(res.message, 'success');
      invalidateCache(['pub', 'petugas', 'laporan']);
      loadPetugasDashboard(true);
    }, function (err) {
      setButtonBusy(btn, false);
      showToast(err.message, 'error');
    });
  }

  function handleTicketAction(idTransaksi, aksi, btn) {
    if (!idTransaksi) return;
    if (btn) setButtonBusy(btn, true, '...');
    callGas('aksiTiketAntrian', [state.token, idTransaksi, aksi, state.selectedLoket], function (res) {
      if (btn) setButtonBusy(btn, false);
      if (!res || !res.ok) {
        showToast((res && res.message) || 'Aksi gagal diproses.', 'error');
        return;
      }
      showToast(res.message, 'success');
      invalidateCache(['pub', 'petugas', 'laporan']);
      loadPetugasDashboard(true);
    }, function (err) {
      if (btn) setButtonBusy(btn, false);
      showToast(err.message, 'error');
    });
  }

  /* ========================================================================
     SUBTAB 2: LAPORAN & EXPORT CSV (ADMIN)
     ======================================================================== */
  function getLaporanFilterParams() {
    return {
      tanggalDari: String($('lap-tgl-dari').value || '').trim(),
      tanggalSampai: String($('lap-tgl-sampai').value || '').trim(),
      kodeLayanan: String($('lap-layanan').value || 'SEMUA'),
      kodeLoket: String($('lap-loket').value || 'SEMUA'),
      status: String($('lap-status').value || 'SEMUA'),
      search: String($('lap-search').value || '').trim(),
      page: state.lapPage,
      limit: 15
    };
  }

  function loadLaporan(forceRefresh) {
    if (!forceRefresh && state.cache.laporan) {
      renderLaporan(state.cache.laporan);
      return;
    }
    var params = getLaporanFilterParams();
    var btn = $('btn-lap-filter');
    setButtonBusy(btn, true, 'Memuat...');
    callGas('getLaporanData', [state.token, params], function (res) {
      setButtonBusy(btn, false);
      if (!res || !res.ok) {
        showToast((res && res.message) || 'Gagal memuat laporan.', 'error');
        return;
      }
      state.cache.laporan = res;
      renderLaporan(res);
    }, function (err) {
      setButtonBusy(btn, false);
      showToast(err.message, 'error');
    });
  }

  function renderLaporan(data) {
    var sm = data.summary || {};
    $('lap-m-total').textContent = String(sm.total || 0);
    $('lap-m-selesai').textContent = String(sm.selesai || 0);
    $('lap-m-aktif').textContent = String((sm.menunggu || 0) + (sm.dipanggil || 0));
    $('lap-m-dilewati').textContent = String(sm.dilewati || 0);

    var tbody = $('lap-table-body');
    var items = data.items || [];
    if (items.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">Tidak ada data pada rentang filter ini.</td></tr>';
    } else {
      var html = '';
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        html += '<tr>';
        html +=   '<td><div class="cell-primary tabular">' + escapeHtml(it.idTransaksi) + '</div><div class="cell-sub tabular">' + escapeHtml(it.tanggal) + '</div></td>';
        html +=   '<td class="cell-primary tabular">' + escapeHtml(it.nomorTampil) + '</td>';
        html +=   '<td>' + escapeHtml(it.namaLayanan) + '</td>';
        html +=   '<td><div class="cell-primary">' + escapeHtml(it.namaPengunjung || '-') + '</div>';
        if (it.noKK || it.nik) {
          html += '<div class="cell-sub tabular">KK: ' + escapeHtml(it.noKK || '-') + '</div>';
          html += '<div class="cell-sub tabular">NIK: ' + escapeHtml(it.nik || '-') + '</div>';
        }
        if (it.noHP || it.email) {
          html += '<div class="cell-sub tabular">WA: ' + escapeHtml(it.noHP || '-') + '</div>';
          html += '<div class="cell-sub">' + escapeHtml(it.email || '-') + '</div>';
        }
        if (it.hasFoto && it.fotoFileId) {
          html += '<div style="margin-top:4px;"><button type="button" class="btn btn-secondary btn-sm" data-view-foto="' + escapeHtml(it.fotoFileId) + '" data-view-foto-label="' + escapeHtml(it.nomorTampil + ' — ' + (it.namaPengunjung || '')) + '">Lihat Foto</button></div>';
        }
        html +=   '</td>';
        html +=   '<td>' + statusBadgeHtml(it.status) + '</td>';
        html +=   '<td><div class="cell-primary">' + escapeHtml(it.namaLoket || '-') + '</div>';
        if (it.petugasNama) {
          html += '<div class="cell-sub">' + escapeHtml(it.petugasNama) + '</div>';
        }
        html +=   '</td>';
        html +=   '<td class="tabular"><div class="cell-sub">Ambil: ' + escapeHtml(extractTimePart(it.waktuAmbil)) + '</div>';
        if (it.waktuSelesai) {
          html += '<div class="cell-sub">Selesai: ' + escapeHtml(extractTimePart(it.waktuSelesai)) + '</div>';
        }
        html +=   '</td>';
        html += '</tr>';
      }
      tbody.innerHTML = html;
    }

    renderPagination('lap-pagination', data.pagination, 'lap');
  }

  function openFotoPreviewModal(fileId, label) {
    if (!fileId) return;
    $('modal-foto-title').textContent = 'Foto Wajah Pemohon';
    $('foto-preview-meta').textContent = (label || '') + ' • Memuat foto dari Drive...';
    $('foto-preview-img').classList.add('hidden');
    $('foto-preview-img').src = '';
    openModal('modal-foto-preview');

    callGas('getFotoPemohonBase64', [state.token, fileId], function (res) {
      if (!res || !res.ok) {
        $('foto-preview-meta').textContent = (res && res.message) || 'Foto tidak dapat dimuat.';
        return;
      }
      $('foto-preview-meta').textContent = (label || res.fileName || '') + ' • ' + res.sizeKB + ' KB';
      $('foto-preview-img').src = res.dataUrl;
      $('foto-preview-img').classList.remove('hidden');
    }, function (err) {
      $('foto-preview-meta').textContent = err.message;
    });
  }

  function handleExportCsv() {
    var btn = $('btn-export-csv');
    var params = getLaporanFilterParams();
    setButtonBusy(btn, true, 'Menyiapkan...');
    callGas('exportLaporanCsv', [state.token, params], function (res) {
      setButtonBusy(btn, false);
      if (!res || !res.ok) {
        showToast((res && res.message) || 'Gagal export CSV.', 'error');
        return;
      }
      var blob = new Blob([res.csvContent], { type: 'text/csv;charset=utf-8;' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = res.filename || 'laporan-antrian.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      showToast('File CSV berhasil diunduh.', 'success');
    }, function (err) {
      setButtonBusy(btn, false);
      showToast(err.message, 'error');
    });
  }

  /* ========================================================================
     SUBTAB 3–5: MASTER LAYANAN, MASTER LOKET & PENGATURAN (ADMIN)
     ======================================================================== */
  function loadMasterAdmin(forceRefresh) {
    if (!forceRefresh && state.cache.master) {
      renderMasterAdmin(state.cache.master);
      return;
    }
    callGas('getMasterAdminData', [state.token], function (res) {
      if (!res || !res.ok) {
        showToast((res && res.message) || 'Gagal memuat master data.', 'error');
        return;
      }
      state.cache.master = res;
      state.masterLayananList = res.layanan || [];
      state.masterLoketList = res.loket || [];
      renderMasterAdmin(res);
    }, function (err) {
      showToast(err.message, 'error');
    });
  }

  function renderMasterAdmin(data) {
    // Master Layanan
    var lyBody = $('layanan-table-body');
    var lays = data.layanan || [];
    state.layananCacheMap = {};
    if (lays.length === 0) {
      lyBody.innerHTML = '<tr><td colspan="7" class="empty-cell">Belum ada layanan.</td></tr>';
    } else {
      var lh = '';
      for (var i = 0; i < lays.length; i++) {
        var ly = lays[i];
        state.layananCacheMap[ly.kodeLayanan] = ly;
        lh += '<tr>';
        lh +=   '<td><span class="service-code-badge" style="min-width:34px;height:34px;font-size:14px;">' + escapeHtml(ly.kodeLayanan) + '</span></td>';
        lh +=   '<td class="cell-primary">' + escapeHtml(ly.namaLayanan) + '</td>';
        lh +=   '<td>' + escapeHtml(ly.deskripsi || '-') + '</td>';
        lh +=   '<td class="tabular">' + (ly.kuotaHarian === 0 ? 'Tanpa batas' : escapeHtml(String(ly.kuotaHarian))) + '</td>';
        lh +=   '<td class="tabular">' + escapeHtml(String(ly.urutan)) + '</td>';
        lh +=   '<td>' + (ly.aktif ? '<span class="status-pill status-open">Aktif</span>' : '<span class="status-pill status-closed">Nonaktif</span>') + '</td>';
        lh +=   '<td><button type="button" class="btn btn-secondary btn-sm" data-edit-layanan="' + escapeHtml(ly.kodeLayanan) + '">Edit</button></td>';
        lh += '</tr>';
      }
      lyBody.innerHTML = lh;
    }

    // Master Loket
    var lkBody = $('loket-table-body');
    var lks = data.loket || [];
    state.loketCacheMap = {};
    if (lks.length === 0) {
      lkBody.innerHTML = '<tr><td colspan="6" class="empty-cell">Belum ada loket.</td></tr>';
    } else {
      var kh = '';
      for (var j = 0; j < lks.length; j++) {
        var lk = lks[j];
        state.loketCacheMap[lk.kodeLoket] = lk;
        kh += '<tr>';
        kh +=   '<td class="cell-primary tabular">' + escapeHtml(lk.kodeLoket) + '</td>';
        kh +=   '<td class="cell-primary">' + escapeHtml(lk.namaLoket) + '</td>';
        kh +=   '<td>' + escapeHtml(lk.layananDilayaniText || '-') + '</td>';
        kh +=   '<td>' + escapeHtml(lk.keterangan || '-') + '</td>';
        kh +=   '<td>' + (lk.aktif ? '<span class="status-pill status-open">Aktif</span>' : '<span class="status-pill status-closed">Nonaktif</span>') + '</td>';
        kh +=   '<td><button type="button" class="btn btn-secondary btn-sm" data-edit-loket="' + escapeHtml(lk.kodeLoket) + '">Edit</button></td>';
        kh += '</tr>';
      }
      lkBody.innerHTML = kh;
    }

    // Pengaturan
    var s = data.settings || {};
    applyBranding(s);
    $('set-nama-instansi').value = s.namaInstansi || '';
    $('set-subjudul').value = s.subjudul || '';
    $('set-jam-buka').value = s.jamBuka || '08:00';
    $('set-jam-tutup').value = s.jamTutup || '16:00';
    if ($('set-zona-waktu')) $('set-zona-waktu').value = s.zonaWaktu || 'AUTO';
    $('set-status-manual').value = s.statusManual || 'OTOMATIS';
    $('set-interval-tv').value = s.intervalTvDetik || '5';
    $('set-running-text').value = s.runningText || '';
  }

  function openLayananModal(kode) {
    var existing = kode ? state.layananCacheMap[kode] : null;
    $('modal-layanan-title').textContent = existing ? ('Edit Layanan ' + existing.kodeLayanan) : 'Tambah Layanan Baru';
    $('lay-kode').value = existing ? existing.kodeLayanan : '';
    $('lay-kode').readOnly = Boolean(existing);
    $('lay-urutan').value = existing ? existing.urutan : ((state.masterLayananList.length || 0) + 1);
    $('lay-nama').value = existing ? existing.namaLayanan : '';
    $('lay-deskripsi').value = existing ? existing.deskripsi : '';
    $('lay-kuota').value = existing ? existing.kuotaHarian : 100;
    $('lay-aktif').value = existing ? (existing.aktif ? 'YA' : 'TIDAK') : 'YA';
    openModal('modal-layanan');
  }

  function handleSaveLayanan(e) {
    e.preventDefault();
    var btn = $('btn-save-layanan');
    var payload = {
      kodeLayanan: String($('lay-kode').value || '').trim().toUpperCase(),
      urutan: parseInt($('lay-urutan').value, 10) || 1,
      namaLayanan: String($('lay-nama').value || '').trim(),
      deskripsi: String($('lay-deskripsi').value || '').trim(),
      kuotaHarian: parseInt($('lay-kuota').value, 10) || 0,
      aktif: $('lay-aktif').value === 'YA'
    };
    setButtonBusy(btn, true, 'Menyimpan...');
    callGas('saveLayanan', [state.token, payload], function (res) {
      setButtonBusy(btn, false);
      if (!res || !res.ok) {
        showToast((res && res.message) || 'Gagal menyimpan layanan.', 'error');
        return;
      }
      closeModal('modal-layanan');
      showToast(res.message, 'success');
      invalidateCache(['pub', 'petugas', 'master']);
      loadMasterAdmin(true);
    }, function (err) {
      setButtonBusy(btn, false);
      showToast(err.message, 'error');
    });
  }

  function openLoketModal(kode) {
    var existing = kode ? state.loketCacheMap[kode] : null;
    $('modal-loket-title').textContent = existing ? ('Edit ' + existing.namaLoket) : 'Tambah Loket Baru';
    $('lkt-kode').value = existing ? existing.kodeLoket : '';
    $('lkt-nama').value = existing ? existing.namaLoket : '';
    $('lkt-layanan').value = existing ? (existing.layananDilayani || []).join(',') : '';
    $('lkt-ket').value = existing ? existing.keterangan : '';
    $('lkt-aktif').value = existing ? (existing.aktif ? 'YA' : 'TIDAK') : 'YA';
    openModal('modal-loket');
  }

  function handleSaveLoket(e) {
    e.preventDefault();
    var btn = $('btn-save-loket');
    var payload = {
      kodeLoket: String($('lkt-kode').value || '').trim(),
      namaLoket: String($('lkt-nama').value || '').trim(),
      layananDilayani: String($('lkt-layanan').value || '').trim().toUpperCase(),
      keterangan: String($('lkt-ket').value || '').trim(),
      aktif: $('lkt-aktif').value === 'YA'
    };
    setButtonBusy(btn, true, 'Menyimpan...');
    callGas('saveLoket', [state.token, payload], function (res) {
      setButtonBusy(btn, false);
      if (!res || !res.ok) {
        showToast((res && res.message) || 'Gagal menyimpan loket.', 'error');
        return;
      }
      closeModal('modal-loket');
      showToast(res.message, 'success');
      invalidateCache(['petugas', 'master']);
      loadMasterAdmin(true);
    }, function (err) {
      setButtonBusy(btn, false);
      showToast(err.message, 'error');
    });
  }

  function handleSaveSettings(e) {
    e.preventDefault();
    var btn = $('btn-save-settings');
    var payload = {
      namaInstansi: String($('set-nama-instansi').value || '').trim(),
      subjudul: String($('set-subjudul').value || '').trim(),
      jamBuka: String($('set-jam-buka').value || '').trim(),
      jamTutup: String($('set-jam-tutup').value || '').trim(),
      zonaWaktu: $('set-zona-waktu') ? String($('set-zona-waktu').value || 'AUTO') : 'AUTO',
      statusManual: String($('set-status-manual').value || 'OTOMATIS'),
      intervalTvDetik: String($('set-interval-tv').value || '5'),
      runningText: String($('set-running-text').value || '').trim()
    };
    setButtonBusy(btn, true, 'Menyimpan...');
    callGas('saveSettings', [state.token, payload], function (res) {
      setButtonBusy(btn, false);
      if (!res || !res.ok) {
        showToast((res && res.message) || 'Gagal menyimpan pengaturan.', 'error');
        return;
      }
      applyBranding(res.settings);
      showToast(res.message, 'success');
      invalidateCache(['pub', 'petugas', 'master']);
    }, function (err) {
      setButtonBusy(btn, false);
      showToast(err.message, 'error');
    });
  }

  /* ========================================================================
     SUBTAB 4B: KELOLA AKUN PETUGAS & ADMIN
     ======================================================================== */
  function loadPetugasAkun(forceRefresh) {
    if (!forceRefresh && state.cache.akun) {
      renderPetugasAkun(state.cache.akun);
      return;
    }
    callGas('getPetugasList', [state.token], function (res) {
      if (!res || !res.ok) {
        showToast((res && res.message) || 'Gagal memuat daftar akun.', 'error');
        return;
      }
      state.cache.akun = res;
      renderPetugasAkun(res);
    }, function (err) {
      showToast(err.message, 'error');
    });
  }

  function renderPetugasAkun(data) {
    var tbody = $('petugas-akun-table-body');
    var list = data.petugas || [];
    state.akunCacheMap = {};
    if (list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">Belum ada akun terdaftar.</td></tr>';
      return;
    }
    var html = '';
    for (var i = 0; i < list.length; i++) {
      var u = list[i];
      state.akunCacheMap[u.username] = u;
      var roleBadge = u.role === 'ADMIN'
        ? '<span class="status-pill status-called">ADMIN</span>'
        : '<span class="status-pill status-neutral">PETUGAS</span>';
      var statusBadge = u.aktif
        ? '<span class="status-pill status-open">Aktif</span>'
        : '<span class="status-pill status-closed">Nonaktif</span>';
      html += '<tr>';
      html +=   '<td class="cell-primary tabular">@' + escapeHtml(u.username) + '</td>';
      html +=   '<td>' + escapeHtml(u.namaLengkap || '-') + '</td>';
      html +=   '<td>' + roleBadge + '</td>';
      html +=   '<td>' + statusBadge + '</td>';
      html +=   '<td class="tabular">' + escapeHtml(u.dibuatPada || '-') + '</td>';
      html +=   '<td><button type="button" class="btn btn-secondary btn-sm" data-edit-akun="' + escapeHtml(u.username) + '">Edit / Reset PIN</button></td>';
      html += '</tr>';
    }
    tbody.innerHTML = html;
  }

  function openPetugasAkunModal(username) {
    var existing = username ? state.akunCacheMap[username] : null;
    $('modal-petugas-akun-title').textContent = existing ? ('Edit Akun @' + existing.username) : 'Tambah Akun Petugas';
    $('akun-is-edit').value = existing ? '1' : '0';
    $('akun-username').value = existing ? existing.username : '';
    $('akun-username').readOnly = Boolean(existing);
    $('akun-nama').value = existing ? existing.namaLengkap : '';
    $('akun-role').value = existing ? existing.role : 'PETUGAS';
    $('akun-aktif').value = existing ? (existing.aktif ? 'YA' : 'TIDAK') : 'YA';
    $('akun-pin').value = '';
    $('akun-pin').required = !existing;
    $('akun-pin-label').textContent = existing ? 'PIN Baru (kosongkan jika tidak diubah)' : 'PIN (4–8 digit angka)';
    $('akun-pin-hint').textContent = existing
      ? 'Isi hanya jika ingin mereset PIN akun ini.'
      : 'Wajib diisi (4–8 digit angka) untuk akun baru.';
    openModal('modal-petugas-akun');
    setTimeout(function () {
      if (existing) $('akun-nama').focus();
      else $('akun-username').focus();
    }, 60);
  }

  function handleSavePetugasAkun(e) {
    e.preventDefault();
    var isEdit = ($('akun-is-edit').value === '1');
    var username = String($('akun-username').value || '').trim().toLowerCase();
    var namaLengkap = String($('akun-nama').value || '').trim();
    var role = String($('akun-role').value || 'PETUGAS');
    var aktif = ($('akun-aktif').value === 'YA');
    var pin = String($('akun-pin').value || '').trim();

    if (!/^[a-z0-9._-]{3,30}$/.test(username)) {
      showToast('Username harus 3–30 karakter (huruf kecil, angka, titik, strip, atau underscore, tanpa spasi).', 'warning');
      return;
    }
    if (!isEdit && !/^\d{4,8}$/.test(pin)) {
      showToast('PIN akun baru wajib 4–8 digit angka.', 'warning');
      return;
    }
    if (isEdit && pin && !/^\d{4,8}$/.test(pin)) {
      showToast('PIN baru harus 4–8 digit angka.', 'warning');
      return;
    }

    var btn = $('btn-save-petugas-akun');
    setButtonBusy(btn, true, 'Menyimpan...');
    callGas('savePetugasAccount', [state.token, {
      isEdit: isEdit,
      username: username,
      namaLengkap: namaLengkap,
      role: role,
      aktif: aktif,
      pin: pin
    }], function (res) {
      setButtonBusy(btn, false);
      if (!res || !res.ok) {
        showToast((res && res.message) || 'Gagal menyimpan akun.', 'error');
        return;
      }
      closeModal('modal-petugas-akun');
      if (res.updatedSelf) {
        state.namaLengkap = namaLengkap;
        safeStorageSet('ant_session_name', state.namaLengkap);
        updateWorkspaceUserHeader();
      }
      showToast(res.message, 'success');
      state.cache.akun = { ok: true, petugas: res.petugas || [] };
      renderPetugasAkun(state.cache.akun);
    }, function (err) {
      setButtonBusy(btn, false);
      showToast(err.message, 'error');
    });
  }

  function handleChangePin(e) {
    e.preventDefault();
    var btn = $('btn-change-pin');
    var oldPin = String($('pin-old-value').value || '').trim();
    var newPin = String($('pin-new-value').value || '').trim();
    setButtonBusy(btn, true, 'Memperbarui...');
    callGas('changeOwnPin', [state.token, oldPin, newPin], function (res) {
      setButtonBusy(btn, false);
      if (!res || !res.ok) {
        showToast((res && res.message) || 'Gagal memperbarui PIN.', 'error');
        return;
      }
      $('pin-old-value').value = '';
      $('pin-new-value').value = '';
      showToast(res.message, 'success');
    }, function (err) {
      setButtonBusy(btn, false);
      showToast(err.message, 'error');
    });
  }

  /* ========================================================================
     EVENT BINDING & EVENT DELEGATION (ANTI-SYNTAXERROR)
     ======================================================================== */
  function bindEvents() {
    // Navbar & Brand
    $('brand-home').addEventListener('click', function () { switchView('pengunjung'); });
    var navBtns = document.querySelectorAll('.nav-btn');
    for (var i = 0; i < navBtns.length; i++) {
      navBtns[i].addEventListener('click', function () {
        switchView(this.dataset.nav);
      });
    }

    // Overflow Menu
    $('btn-overflow').addEventListener('click', function (e) {
      e.stopPropagation();
      toggleOverflowMenu();
    });
    document.addEventListener('click', function (e) {
      if (!$('overflow-menu').classList.contains('hidden') && !e.target.closest('.overflow-wrap')) {
        toggleOverflowMenu(false);
      }
    });
    $('ov-cek-nomor').addEventListener('click', function () { toggleOverflowMenu(false); openCekModal(''); });
    $('ov-refresh').addEventListener('click', function () {
      toggleOverflowMenu(false);
      if (state.currentView === 'pengunjung') loadPublicOverview(true);
      else if (state.currentView === 'petugas' && state.token) {
        invalidateCache(['petugas', 'laporan', 'master', 'akun']);
        switchSubtab(state.currentSubtab);
      }
      showToast('Data sedang disegarkan...', 'info');
    });
    $('ov-tv-fullscreen').addEventListener('click', function () {
      toggleOverflowMenu(false);
      switchView('tv');
      if (document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(function () {});
      }
    });

    // Pengunjung actions
    $('btn-open-cek').addEventListener('click', function () { openCekModal(''); });
    $('btn-refresh-pub').addEventListener('click', function () { loadPublicOverview(true); });
    $('btn-show-last-ticket').addEventListener('click', function () { showTicketModal(state.lastTicket); });
    $('btn-check-last-ticket').addEventListener('click', function () {
      openCekModal(state.lastTicket ? state.lastTicket.nomorTampil : '');
    });
    $('layanan-grid').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-ambil-kode]');
      if (btn && !btn.disabled) {
        openAmbilModal(btn.dataset.ambilKode);
      }
    });

    // Forms modal & validasi real-time 6 syarat + kamera wajah
    $('ambil-nama-input').addEventListener('input', function () {
      evaluateAmbilFormState(true);
    });
    $('ambil-kk-input').addEventListener('input', function () {
      updateDigitHint('ambil-kk-input', 'ambil-kk-count');
      evaluateAmbilFormState(true);
    });
    $('ambil-nik-input').addEventListener('input', function () {
      updateDigitHint('ambil-nik-input', 'ambil-nik-count');
      evaluateAmbilFormState(true);
    });
    $('ambil-hp-input').addEventListener('input', function () {
      updatePhoneHint();
      evaluateAmbilFormState(true);
    });
    $('ambil-email-input').addEventListener('input', function () {
      updateEmailHint();
      evaluateAmbilFormState(true);
    });
    $('btn-cam-capture').addEventListener('click', captureFromLiveVideo);
    $('btn-cam-start-live').addEventListener('click', startLiveCamera);
    $('btn-cam-native').addEventListener('click', function () {
      $('camera-file-input').click();
    });
    $('camera-file-input').addEventListener('change', handleNativePhotoSelected);
    $('btn-cam-retake').addEventListener('click', retakePhoto);

    $('form-ambil-antrian').addEventListener('submit', handleSubmitAmbil);
    $('form-cek-nomor').addEventListener('submit', handleSubmitCek);
    $('btn-print-ticket').addEventListener('click', downloadTicketPdf);

    // Delegation tombol Lihat Foto (Petugas & Laporan)
    document.addEventListener('click', function (e) {
      var fotoBtn = e.target.closest('[data-view-foto]');
      if (fotoBtn) {
        openFotoPreviewModal(fotoBtn.dataset.viewFoto, fotoBtn.dataset.viewFotoLabel || '');
        return;
      }
    });

    // Tutup modal via tombol [data-close-modal] atau klik backdrop
    document.addEventListener('click', function (e) {
      var closeBtn = e.target.closest('[data-close-modal]');
      if (closeBtn) {
        if (closeBtn.dataset.closeModal === 'modal-ambil') stopLiveCamera();
        closeModal(closeBtn.dataset.closeModal);
        return;
      }
      if (e.target.classList && e.target.classList.contains('modal-backdrop')) {
        if (e.target.id === 'modal-ambil') stopLiveCamera();
        e.target.classList.add('hidden');
      }
    });

    // TV actions
    $('btn-tv-audio').addEventListener('click', toggleTvAudio);
    $('btn-tv-fullscreen').addEventListener('click', toggleFullscreenTv);
    $('btn-tv-back').addEventListener('click', function () {
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(function () {});
      }
      switchView('pengunjung');
    });

    // Auth forms
    $('form-setup-pins').addEventListener('submit', handleSetupAccounts);
    $('form-login-pin').addEventListener('submit', handleLoginUserPin);
    $('btn-logout').addEventListener('click', handleLogout);

    // Workspace header & subtabs
    $('select-loket-tugas').addEventListener('change', function () {
      state.selectedLoket = this.value;
      safeLocalSet('ant_selected_loket', state.selectedLoket);
      invalidateCache(['petugas']);
      loadPetugasDashboard(true);
    });
    $('btn-refresh-ws').addEventListener('click', function () {
      invalidateCache(['petugas', 'laporan', 'master', 'akun']);
      switchSubtab(state.currentSubtab);
    });
    var subtabBtns = document.querySelectorAll('.subtab');
    for (var s = 0; s < subtabBtns.length; s++) {
      subtabBtns[s].addEventListener('click', function () {
        switchSubtab(this.dataset.subtab);
      });
    }

    // Caller buttons
    $('btn-call-next').addEventListener('click', handleCallNext);
    $('btn-call-recall').addEventListener('click', function () {
      handleTicketAction(state.currentActiveTicketId, 'RECALL', this);
    });
    $('btn-call-done').addEventListener('click', function () {
      handleTicketAction(state.currentActiveTicketId, 'SELESAI', this);
    });
    $('btn-call-skip').addEventListener('click', function () {
      handleTicketAction(state.currentActiveTicketId, 'LEWATI', this);
    });

    // Petugas filter & tabel delegation
    $('btn-ptg-apply-filter').addEventListener('click', function () {
      state.ptgPage = 1;
      invalidateCache(['petugas']);
      loadPetugasDashboard(true);
    });
    $('ptg-filter-status').addEventListener('change', function () {
      state.ptgPage = 1;
      invalidateCache(['petugas']);
      loadPetugasDashboard(true);
    });
    $('ptg-filter-layanan').addEventListener('change', function () {
      state.ptgPage = 1;
      invalidateCache(['petugas']);
      loadPetugasDashboard(true);
    });
    $('ptg-search').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        state.ptgPage = 1;
        invalidateCache(['petugas']);
        loadPetugasDashboard(true);
      }
    });
    $('ptg-table-body').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-tiket-id]');
      if (btn && !btn.disabled) {
        handleTicketAction(btn.dataset.tiketId, btn.dataset.tiketAksi, btn);
      }
    });

    // Pagination delegation (Petugas & Laporan)
    document.addEventListener('click', function (e) {
      var pgBtn = e.target.closest('[data-pg-prefix]');
      if (!pgBtn || pgBtn.disabled) return;
      var targetPage = parseInt(pgBtn.dataset.pgTarget, 10) || 1;
      if (pgBtn.dataset.pgPrefix === 'ptg') {
        state.ptgPage = targetPage;
        invalidateCache(['petugas']);
        loadPetugasDashboard(true);
      } else if (pgBtn.dataset.pgPrefix === 'lap') {
        state.lapPage = targetPage;
        invalidateCache(['laporan']);
        loadLaporan(true);
      }
    });

    // Admin Laporan
    $('form-laporan-filter').addEventListener('submit', function (e) {
      e.preventDefault();
      state.lapPage = 1;
      invalidateCache(['laporan']);
      loadLaporan(true);
    });
    $('btn-export-csv').addEventListener('click', handleExportCsv);

    // Admin Master Layanan
    $('btn-add-layanan').addEventListener('click', function () { openLayananModal(''); });
    $('layanan-table-body').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-edit-layanan]');
      if (btn) openLayananModal(btn.dataset.editLayanan);
    });
    $('form-layanan').addEventListener('submit', handleSaveLayanan);

    // Admin Master Loket
    $('btn-add-loket').addEventListener('click', function () { openLoketModal(''); });
    $('loket-table-body').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-edit-loket]');
      if (btn) openLoketModal(btn.dataset.editLoket);
    });
    $('form-loket').addEventListener('submit', handleSaveLoket);

    // Admin Kelola Akun Petugas
    $('btn-add-petugas').addEventListener('click', function () { openPetugasAkunModal(''); });
    $('petugas-akun-table-body').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-edit-akun]');
      if (btn) openPetugasAkunModal(btn.dataset.editAkun);
    });
    $('form-petugas-akun').addEventListener('submit', handleSavePetugasAkun);

    // Admin Settings & PIN
    $('form-settings').addEventListener('submit', handleSaveSettings);
    $('form-change-pin').addEventListener('submit', handleChangePin);
  }

  /* ========================================================================
     INISIALISASI SAAT HALAMAN DIBUKA
     ======================================================================== */
  function init() {
    if (!hasBackendConnection()) {
      $('preview-banner').classList.remove('hidden');
    }

    // Pulihkan sesi login jika tab masih aktif
    state.token = safeStorageGet('ant_session_token');
    state.role = safeStorageGet('ant_session_role');
    state.username = safeStorageGet('ant_session_user');
    state.namaLengkap = safeStorageGet('ant_session_name');

    // Pulihkan info tiket terakhir jika tanggalnya sama
    try {
      var savedTicket = safeLocalGet('ant_last_ticket');
      if (savedTicket) {
        var parsed = JSON.parse(savedTicket);
        var todayLocal = new Intl.DateTimeFormat('en-CA').format(new Date());
        if (parsed && parsed.tanggal === todayLocal) {
          state.lastTicket = parsed;
          renderLastTicketBanner();
        }
      }
    } catch (e) {}

    bindEvents();

    // Dukung routing ?page=tv / ?page=petugas baik di GAS maupun GitHub Pages/Vercel
    var initialPage = (document.body.getAttribute('data-initial-page') || 'pengunjung').toLowerCase();
    try {
      var sp = new URLSearchParams(window.location.search || '');
      var qp = (sp.get('page') || '').toLowerCase().trim();
      if (qp === 'pengunjung' || qp === 'tv' || qp === 'petugas') {
        initialPage = qp;
      }
    } catch (e2) {}
    switchView(initialPage);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
