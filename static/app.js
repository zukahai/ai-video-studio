// 23zô AI Studio — Frontend State & Logic
const state = {
  currentTab: 'dashboard',
  authenticated: false,
  email: null,
  // Video Studio state
  videoRatio: '16:9',
  videoDuration: 5,
  videoStyle: 'Điện ảnh HD Hollywood',
  isContinuation: false,
  videoSessionId: null,
  sceneIndex: 1,
  storyboard: [], // [{ scene: 1, url: '/outputs/...', prompt: '...', duration: 5 }]
  videoImages: [], // Multi-image array: [{ id, local_path, url, name }]
  get videoImageFile() {
    return this.videoImages.length > 0 ? this.videoImages[0].local_path : null;
  },
  // Image Studio state
  aspectRatio: '1:1',
  imageFiles: [],  // Multi-image array: [{ id, local_path, url, name }]
  get imageFile() {
    return this.imageFiles.length > 0 ? this.imageFiles[0].local_path : null;
  },
  lastGeneratedImageUrl: null,
  // Chat state
  chatSessionId: null,
  // Gallery cache
  galleryItems: [],
  galleryFilter: 'all',
  // Dashboard Lazy Scroll state
  dashboardFilter: 'all',
  dashboardRenderedCount: 0,
  dashboardPageSize: 8,
  dashboardLoadingMore: false,
};

const TAB_TITLES = {
  dashboard: 'Tổng quan hệ thống (Dashboard)',
  video: '23zô AI Video Studio — Sản xuất & Nối tiếp Cảnh quay',
  movie: 'Tạo Phim AI — Tự động Đạo diễn & Sản xuất Phim',
  image: '23zô AI Image Studio — Sáng tạo Hình ảnh 8K',
  chat: 'Trợ lý Đạo diễn & Biên kịch 23zô AI',
  gallery: 'Thư viện Tác phẩm 23zô AI',
  telegram: 'Thông báo Telegram Bot',
  log: 'Nhật ký Hoạt động (Log)',
  characters: 'Kho & Quản lý Nhân vật',
  voices: 'Quản lý Giọng nói & Nghe thử',
  accounts: 'Quản lý Tài khoản MuseAI & Thứ tự Ưu tiên',
};

document.addEventListener('DOMContentLoaded', () => {
  // 1. Restore storyboard cache from localStorage
  const hasCachedStoryboard = restoreStoryboardCache();

  // 2. Restore active tab, mode, ratio, duration, style from URL query params
  restoreFromUrlParams();
  toggleAutoProduceAfterPortraits(isAutoProduceEnabled());
  toggleAutoDrawCharacters(isAutoDrawCharactersEnabled(), false);
  toggleMovieNarration(isMovieNarrationEnabled());
  loadTelegramSettings();

  // 3. If storyboard was restored, render it and prepare next scene view
  if (hasCachedStoryboard && state.storyboard.length > 0) {
    renderStoryboard();
    const lastItem = state.storyboard[state.storyboard.length - 1];
    const player = document.getElementById('video-player');
    if (player && lastItem && lastItem.url) {
      player.src = lastItem.url;
      document.getElementById('video-download-btn').href = lastItem.url;
      document.getElementById('video-idle-state')?.classList.add('hidden');
      document.getElementById('video-result-container')?.classList.remove('hidden');
    }
    // If user is on video tab or entered with seq mode, keep continuity ready
    if (state.isContinuation) {
      setVideoMode(true, false);
    }
  }

  initThemeSystem();
  initWorkspaces();
  initChatInputEnhancements();
  checkBrowserVpnUsa(false);
  checkAuthStatus();
  setupDropzones();
  setupDashboardLazyScroll();
  setupMovieHubLazyScroll();
  restoreMovieStateCache();
  loadMovieProjectsList();
  loadDashboardAndGallery();
  loadCharacterLibrary();
});

window.addEventListener('popstate', () => {
  restoreFromUrlParams();
});

// Update URL parameters without reloading
function updateUrlParams() {
  try {
    const url = new URL(window.location.href);
    url.searchParams.set('tab', state.currentTab);

    if (state.currentTab === 'video') {
      url.searchParams.set('mode', state.isContinuation ? 'seq' : 'single');
      if (state.videoRatio) url.searchParams.set('ratio', state.videoRatio);
      if (state.videoDuration) url.searchParams.set('duration', state.videoDuration);
      if (state.videoStyle) url.searchParams.set('style', state.videoStyle);
    } else if (state.currentTab === 'image') {
      if (state.aspectRatio) url.searchParams.set('ratio', state.aspectRatio);
      url.searchParams.delete('mode');
      url.searchParams.delete('style');
      url.searchParams.delete('duration');
      url.searchParams.delete('movie');
    } else if (state.currentTab === 'movie') {
      if (_movieViewMode === 'detail' && movieState.id) {
        url.searchParams.set('movie', movieState.id);
      } else {
        url.searchParams.delete('movie');
      }
      url.searchParams.delete('mode');
      url.searchParams.delete('style');
      url.searchParams.delete('duration');
    } else {
      url.searchParams.delete('mode');
      url.searchParams.delete('ratio');
      url.searchParams.delete('style');
      url.searchParams.delete('duration');
      url.searchParams.delete('movie');
    }

    window.history.replaceState({}, '', url.pathname + url.search);
    localStorage.setItem('h_ai_last_tab', state.currentTab);
  } catch (err) {
    console.warn('Lỗi lưu URL params:', err);
  }
}

// ==================== MODERN CUSTOM MODAL SYSTEM (REPLACES BROWSER ALERT/CONFIRM) ====================
function customAlert(message, title = 'Thông báo', type = 'info') {
  return new Promise(resolve => {
    const modal = document.getElementById('custom-dialog-modal');
    if (!modal) {
      window.alert(message);
      return resolve();
    }
    const titleEl = document.getElementById('dialog-title');
    const msgEl = document.getElementById('dialog-message');
    const iconContainer = document.getElementById('dialog-icon-container');
    const iconEl = document.getElementById('dialog-icon');
    const btnCancel = document.getElementById('dialog-btn-cancel');
    const btnConfirm = document.getElementById('dialog-btn-confirm');

    titleEl.innerText = title;
    msgEl.innerText = message;
    btnCancel.classList.add('hidden');
    btnConfirm.innerText = 'Đã hiểu';
    btnConfirm.className = 'px-4 py-1.5 rounded-md bg-[#0078d4] hover:bg-[#1f8ad2] text-white text-xs font-semibold transition cursor-pointer shadow-none border border-transparent';

    if (type === 'error') {
      iconContainer.className = 'w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-400/30 flex items-center justify-center text-rose-400 shrink-0';
      iconEl.setAttribute('data-lucide', 'alert-circle');
    } else if (type === 'success') {
      iconContainer.className = 'w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-400/30 flex items-center justify-center text-emerald-400 shrink-0';
      iconEl.setAttribute('data-lucide', 'check-circle-2');
    } else {
      iconContainer.className = 'w-10 h-10 rounded-xl bg-cyan-500/15 border border-cyan-400/30 flex items-center justify-center text-cyan-400 shrink-0';
      iconEl.setAttribute('data-lucide', 'info');
    }
    lucide.createIcons();

    modal.classList.remove('hidden');

    const handleConfirm = () => {
      modal.classList.add('hidden');
      btnConfirm.removeEventListener('click', handleConfirm);
      resolve();
    };
    btnConfirm.addEventListener('click', handleConfirm);
  });
}

function customConfirm(message, title = 'Xác nhận thao tác', confirmText = 'Đồng ý', cancelText = 'Huỷ bỏ', isDanger = false) {
  return new Promise(resolve => {
    const modal = document.getElementById('custom-dialog-modal');
    if (!modal) {
      const res = window.confirm(message);
      return resolve(res);
    }
    const titleEl = document.getElementById('dialog-title');
    const msgEl = document.getElementById('dialog-message');
    const iconContainer = document.getElementById('dialog-icon-container');
    const iconEl = document.getElementById('dialog-icon');
    const btnCancel = document.getElementById('dialog-btn-cancel');
    const btnConfirm = document.getElementById('dialog-btn-confirm');

    titleEl.innerText = title;
    msgEl.innerText = message;
    btnCancel.classList.remove('hidden');
    btnCancel.innerText = cancelText;
    btnConfirm.innerText = confirmText;

    if (isDanger) {
      iconContainer.className = 'w-9 h-9 rounded-lg bg-rose-500/15 border border-rose-400/30 flex items-center justify-center text-rose-400 shrink-0';
      iconEl.setAttribute('data-lucide', 'alert-triangle');
      btnConfirm.className = 'px-4 py-1.5 rounded-md bg-[#c52f2f] hover:bg-[#a82222] text-white text-xs font-semibold transition cursor-pointer shadow-none border border-transparent';
    } else {
      iconContainer.className = 'w-9 h-9 rounded-lg bg-blue-500/15 border border-blue-400/30 flex items-center justify-center text-[#38bdf8] shrink-0';
      iconEl.setAttribute('data-lucide', 'help-circle');
      btnConfirm.className = 'px-4 py-1.5 rounded-md bg-[#0078d4] hover:bg-[#1f8ad2] text-white text-xs font-semibold transition cursor-pointer shadow-none border border-transparent';
    }
    lucide.createIcons();

    modal.classList.remove('hidden');

    const handleConfirm = () => {
      modal.classList.add('hidden');
      cleanup();
      resolve(true);
    };
    const handleCancel = () => {
      modal.classList.add('hidden');
      cleanup();
      resolve(false);
    };
    const cleanup = () => {
      btnConfirm.removeEventListener('click', handleConfirm);
      btnCancel.removeEventListener('click', handleCancel);
    };

    btnConfirm.addEventListener('click', handleConfirm);
    btnCancel.addEventListener('click', handleCancel);
  });
}

// Lightbox Image Preview
function openImagePreviewModal(url, caption = '', e) {
  if (e && e.stopPropagation) e.stopPropagation();
  const modal = document.getElementById('image-preview-modal');
  const imgEl = document.getElementById('preview-modal-img');
  const captionEl = document.getElementById('preview-modal-caption');
  const downloadLink = document.getElementById('preview-download-link');
  if (!modal || !imgEl) return;

  imgEl.src = url;
  if (captionEl) captionEl.innerText = caption || 'Ảnh tham chiếu nhân vật';
  if (downloadLink) {
    downloadLink.href = url;
    downloadLink.setAttribute('download', (caption || 'character_image').replace(/[^a-zA-Z0-9_\-]/g, '_') + '.png');
  }
  modal.classList.remove('hidden');
  lucide.createIcons();
}

function closeImagePreviewModal() {
  const modal = document.getElementById('image-preview-modal');
  if (modal) modal.classList.add('hidden');
}

// Auto produce toggle state (default true)
function isAutoProduceEnabled() {
  const val = localStorage.getItem('h_ai_movie_auto_produce');
  return val !== 'false';
}

function toggleAutoProduceAfterPortraits(enabled) {
  localStorage.setItem('h_ai_movie_auto_produce', enabled ? 'true' : 'false');
  const t1 = document.getElementById('movie-auto-produce-toggle');
  const t2 = document.getElementById('movie-auto-produce-toggle-bottom');
  if (t1) t1.checked = enabled;
  if (t2) t2.checked = enabled;
}

// Auto draw AI characters when script is ready (default true)
function isAutoDrawCharactersEnabled() {
  const val = localStorage.getItem('h_ai_movie_auto_draw_chars');
  return val !== 'false';
}

function toggleAutoDrawCharacters(enabled, triggerIfReady = true) {
  localStorage.setItem('h_ai_movie_auto_draw_chars', enabled ? 'true' : 'false');
  const t = document.getElementById('movie-auto-draw-chars-toggle');
  if (t) t.checked = enabled;

  if (enabled && triggerIfReady) {
    const charsNeedingImages = (movieState.characters || []).filter(
      c => !c._isGenerating && (!c.images || c.images.length === 0)
    );
    if (charsNeedingImages.length > 0) {
      showToast('✨ Đang tự động vẽ 3 ảnh chuẩn cho các nhân vật còn thiếu ảnh...');
      autoGenerateMissingCharacterPortraits(charsNeedingImages);
    } else if ((movieState.characters || []).length === 0) {
      const script = (document.getElementById('movie-script-input')?.value || '').trim();
      if (script) {
        analyzeAndBreakdownScript();
      }
    }
  }
}

function isMovieNarrationEnabled() {
  return localStorage.getItem('h_ai_movie_narration') === 'true';
}

function toggleMovieNarration(enabled) {
  localStorage.setItem('h_ai_movie_narration', enabled ? 'true' : 'false');
  const t = document.getElementById('movie-narration-toggle');
  if (t) t.checked = enabled;
}

// Close preview modal on Esc
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeImagePreviewModal();
    closeStudioSettingsModal();
    const dlg = document.getElementById('custom-dialog-modal');
    if (dlg && !dlg.classList.contains('hidden')) {
      const cancelBtn = document.getElementById('dialog-btn-cancel');
      if (cancelBtn && !cancelBtn.classList.contains('hidden')) {
        cancelBtn.click();
      } else {
        document.getElementById('dialog-btn-confirm')?.click();
      }
    }
  }
});

// Restore active tab and options from URL or localStorage
function restoreFromUrlParams() {
  try {
    const params = new URLSearchParams(window.location.search);
    const hash = (window.location.hash || '').replace('#', '').trim();
    
    // 1. Tab parameter (only from URL param/hash, default to dashboard/Home without last-tab cache)
    let targetTab = params.get('tab') || hash;
    if (!targetTab || !TAB_TITLES[targetTab]) {
      targetTab = 'dashboard';
    }

    // 2. Mode parameter
    const mode = params.get('mode');
    if (mode === 'seq' || mode === 'sequential') {
      setVideoMode(true, false);
    } else if (mode === 'single') {
      setVideoMode(false, false);
    }

    // 3. Ratio parameter
    const ratio = params.get('ratio') || params.get('aspect');
    if (ratio && ['16:9', '9:16', '1:1', '21:9', '4:3'].includes(ratio)) {
      if (targetTab === 'image') {
        setAspectRatio(ratio, false);
      } else {
        setVideoRatio(ratio, false);
      }
    }

    // 4. Style parameter
    const style = params.get('style');
    if (style) {
      setVideoStyle(style, false);
    }

    // 5. Duration parameter
    const duration = parseInt(params.get('duration') || params.get('sec') || localStorage.getItem('h_ai_duration') || localStorage.getItem('haiai_duration') || '5', 10);
    if (!isNaN(duration) && duration > 0) {
      setVideoDuration(duration, false);
    } else {
      setVideoDuration(5, false);
    }

    // Switch to target tab
    switchTab(targetTab, false);
    if (targetTab === 'movie') {
      const urlMovieId = params.get('movie');
      if (urlMovieId) {
        showMovieEditor(urlMovieId);
      } else {
        showMovieHub(false);
      }
    }
  } catch (err) {
    console.warn('Lỗi đọc URL params:', err);
    switchTab('dashboard', false);
  }
}

// Navigation
function toggleSidebarCollapse(forceState) {
  const sidebar = document.getElementById('left-sidebar');
  if (!sidebar) return;
  const shouldCollapse = typeof forceState === 'boolean'
    ? forceState
    : !sidebar.classList.contains('sidebar-collapsed');
  sidebar.classList.toggle('sidebar-collapsed', shouldCollapse);
  const btn = document.getElementById('sidebar-collapse-btn');
  const icon = document.getElementById('sidebar-collapse-icon');
  if (btn) btn.title = shouldCollapse ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên';
  if (icon) {
    icon.setAttribute('data-lucide', shouldCollapse ? 'panel-left-open' : 'panel-left-close');
    if (window.lucide) lucide.createIcons();
  }
  try { localStorage.setItem('studio_sidebar_collapsed', shouldCollapse ? '1' : '0'); } catch (_) {}
}

document.addEventListener('DOMContentLoaded', () => {
  try {
    if (localStorage.getItem('studio_sidebar_collapsed') === '1') {
      toggleSidebarCollapse(true);
    }
  } catch (_) {}
});

function switchTab(tabId, syncUrl = true) {
  state.currentTab = tabId;
  document.querySelectorAll('.tab-view').forEach(el => el.classList.add('hidden'));

  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.classList.remove(
      'text-white',
      'bg-[#37373d]',
      'font-semibold'
    );
    btn.classList.add('text-[#cccccc]', 'hover:text-white', 'hover:bg-[#2a2d2e]', 'font-medium');
  });

  const activeView = document.getElementById(`view-${tabId}`);
  const activeBtn = document.getElementById(`tab-btn-${tabId}`);
  if (activeView) activeView.classList.remove('hidden');
  if (activeBtn) {
    activeBtn.classList.remove('text-[#cccccc]', 'hover:text-white', 'hover:bg-[#2a2d2e]', 'font-medium');
    activeBtn.classList.add(
      'text-white',
      'bg-[#37373d]',
      'font-semibold'
    );
  }

  const titleEl = document.getElementById('page-header-title');
  if (titleEl && TAB_TITLES[tabId]) {
    titleEl.innerText = TAB_TITLES[tabId];
  }

  if (tabId === 'dashboard' || tabId === 'gallery') {
    loadDashboardAndGallery();
  }
  if (tabId === 'chat') {
    loadChatHistory(false);
  }
  if (tabId === 'telegram') {
    loadTelegramSettings();
  }
  if (tabId === 'log') {
    loadActivityLogs(true);
  }
  if (tabId === 'characters') {
    loadCharacterLibrary();
  }
  if (tabId === 'voices') {
    loadVoicesManager();
  }
  if (tabId === 'accounts') {
    loadAccountsManager(true);
  } else {
    document.getElementById('accounts-secret-settings')?.classList.add('hidden');
  }
  if (tabId === 'movie') {
    showMovieHub(false);
    renderMovieHubGrid(true);
    loadMovieProjectsList();
  } else {
    updateMoviePageTitle();
  }
  if (tabId === 'gallery') {
    renderGalleryGrid();
  }
  lucide.createIcons();

  if (syncUrl) {
    updateUrlParams();
  }
}

function startSequentialFromDashboard() {
  switchTab('video');
  setVideoMode(true);
}

// Auth Status & UI updater
function applyAuthData(data) {
  if (!data) return;
  const dot = document.getElementById('status-dot');
  const text = document.getElementById('status-text');
  const btnText = document.getElementById('auth-btn-text');

  state.authenticated = !!(data.authenticated && data.is_alive);
  state.email = data.email || null;
  state.quota = data.quota || {};

  // Calculate or extract VIP token string (e.g. "31,098 tỷ")
  const calculateVipTokens = () => {
    if (data.quota && data.quota.vip_tokens) return data.quota.vip_tokens;
    const add = (data.usage && data.usage.additional_tokens) || {};
    if (add.vip_tokens) return add.vip_tokens;
    if (add.label || add.tokens_left) {
      const raw = (add.label || add.tokens_left).replace(/\u00a0/g, ' ').trim();
      const m = raw.match(/còn\s+([\d.,]+\s*(?:triệu|tỷ|nghìn|k|m|b)?(?:\s*token)?)/i);
      if (m && m[1]) return m[1].replace(/token/i, '').trim();
    }
    return '982 triệu';
  };

  const vipTokens = calculateVipTokens();

  // Update tokens on Header & Sidebar & Dashboard (Ảnh 1 & Stats Card)
  const headerTokens = document.getElementById('header-quota-tokens');
  if (headerTokens) headerTokens.innerText = vipTokens;

  const statTokens = document.getElementById('stat-tokens');
  if (statTokens) statTokens.innerText = vipTokens;

  const viewerIdEl = document.getElementById('sidebar-viewer-id');
  if (viewerIdEl && data.viewer_id) {
    viewerIdEl.innerText = data.viewer_id;
    viewerIdEl.title = `Viewer ID: ${data.viewer_id}`;
  }

  // Update Usage Component (Exact live data: Gói miễn phí & Token bổ sung / Token VIP)
  if (data.usage) {
    const free = data.usage.free_plan || {};
    const add = data.usage.additional_tokens || {};

    // Dashboard Usage Card
    const uFreeName = document.getElementById('usage-free-name');
    if (uFreeName && free.name) uFreeName.innerText = free.name;

    const uFreePercent = document.getElementById('usage-free-percent');
    if (uFreePercent) uFreePercent.innerText = free.label || `Đã dùng ${free.used_percent || 0}%`;

    const uFreeReset = document.getElementById('usage-free-reset');
    if (uFreeReset) uFreeReset.innerText = free.subtitle || 'Giới hạn hàng tuần sẽ đặt lại sớm';

    const uFreeBar = document.getElementById('usage-free-bar');
    if (uFreeBar) uFreeBar.style.width = `${free.used_percent || 0}%`;

    const uAddTokensVip = document.getElementById('usage-add-tokens-vip');
    if (uAddTokensVip) uAddTokensVip.innerText = vipTokens;

    const uAddTokens = document.getElementById('usage-add-tokens');
    if (uAddTokens) uAddTokens.innerText = `Token VIP: ${vipTokens}`;

    const uAddSub = document.getElementById('usage-add-subtitle');
    if (uAddSub) uAddSub.innerText = add.subtitle || 'Không bao giờ hết hạn';

    const uCtaLabel = document.getElementById('usage-cta-label');
    if (uCtaLabel && data.usage.cta_label) uCtaLabel.innerText = data.usage.cta_label;

    // Sidebar Mini Usage
    const sFreeName = document.getElementById('sidebar-free-name');
    if (sFreeName && free.name) sFreeName.innerText = free.name;

    const sFreePercent = document.getElementById('sidebar-free-percent');
    if (sFreePercent) sFreePercent.innerText = free.label || `Đã dùng ${free.used_percent || 0}%`;

    const sFreeReset = document.getElementById('sidebar-free-reset');
    if (sFreeReset) sFreeReset.innerText = free.subtitle || 'Giới hạn hàng tuần';

    const sFreeBar = document.getElementById('sidebar-free-bar');
    if (sFreeBar) sFreeBar.style.width = `${free.used_percent || 0}%`;

    // Sidebar Token VIP (Compact & Details)
    const sTokensVip = document.getElementById('sidebar-tokens-vip');
    if (sTokensVip) sTokensVip.innerText = vipTokens;

    const sTokensVipCompact = document.getElementById('sidebar-tokens-vip-compact');
    if (sTokensVipCompact) {
      const rawVip = String(vipTokens || '').trim();
      let compactVip = rawVip;
      if (rawVip.includes('/')) {
        const parts = rawVip.split('/');
        const leftPart = (parts[0] || '').trim();
        const rightPart = (parts[1] || '').trim();
        const unitMatch = rightPart.match(/(tỷ|triệu|nghìn|k|m|b)/i);
        const leftHasUnit = /(tỷ|triệu|nghìn|k|m|b)/i.test(leftPart);
        compactVip = (!leftHasUnit && unitMatch) ? `${leftPart} ${unitMatch[1]}` : leftPart;
      }
      sTokensVipCompact.innerText = compactVip.replace(/\s+/g, ' ').trim();
    }

    const remPct = typeof add.remaining_percent === 'number'
      ? add.remaining_percent
      : (add.total_quota_tokens > 0 && typeof add.total_tokens === 'number'
          ? Math.round((add.total_tokens / add.total_quota_tokens) * 1000) / 10
          : 100);
    const clampedRemPct = Math.max(0, Math.min(100, remPct));

    const headerQuotaBadge = document.getElementById('header-quota-badge');
    const headerQuotaBg = document.getElementById('header-quota-progress-bg');
    if (headerQuotaBg) {
      headerQuotaBg.style.width = `${clampedRemPct}%`;
      if (clampedRemPct < 20) {
        headerQuotaBg.className = 'absolute inset-y-0 left-0 bg-gradient-to-r from-rose-500/30 to-red-500/25 border-r border-rose-400/40 transition-all duration-500 pointer-events-none';
      } else if (clampedRemPct < 50) {
        headerQuotaBg.className = 'absolute inset-y-0 left-0 bg-gradient-to-r from-amber-500/25 to-yellow-500/25 border-r border-amber-400/40 transition-all duration-500 pointer-events-none';
      } else {
        headerQuotaBg.className = 'absolute inset-y-0 left-0 bg-gradient-to-r from-sky-500/25 via-cyan-500/20 to-emerald-500/25 border-r border-emerald-400/40 transition-all duration-500 pointer-events-none';
      }
    }
    if (headerQuotaBadge) {
      headerQuotaBadge.title = `Còn ${clampedRemPct}% token (${vipTokens})`;
    }

    const hourglassBadge = document.getElementById('sidebar-hourglass-badge');
    if (hourglassBadge) {
      hourglassBadge.innerHTML = renderHourglassGaugeHtml(clampedRemPct);
      hourglassBadge.title = `Còn ${clampedRemPct}% token (${vipTokens})`;
    }

    const weeklyRemEl = document.getElementById('sidebar-weekly-rem-pct');
    if (weeklyRemEl) {
      const wRem = Math.max(0, Math.min(100, Math.round((100 - (Number(free.used_percent) || 0)) * 10) / 10));
      weeklyRemEl.innerText = `Tuần ${wRem}%`;
      weeklyRemEl.title = `Token theo tuần còn ${wRem}% (${free.subtitle || 'Giới hạn hàng tuần'})`;
      if (wRem <= 15) {
        weeklyRemEl.className = 'text-[10px] px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30 font-bold whitespace-nowrap';
      } else if (wRem < 50) {
        weeklyRemEl.className = 'text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 font-bold whitespace-nowrap';
      } else {
        weeklyRemEl.className = 'text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/25 font-bold whitespace-nowrap';
      }
    }

    const sAddSub = document.getElementById('sidebar-add-sub');
    if (sAddSub) sAddSub.innerText = add.subtitle || 'Không bao giờ hết hạn';
  }

  const accountsCountEl = document.getElementById('sidebar-accounts-count');
  const quotaRowEl = document.getElementById('sidebar-quota-row');
  const accountsFooterRowEl = document.getElementById('sidebar-accounts-footer-row');
  const savedCount = (_accountsState && Array.isArray(_accountsState.accounts)) ? _accountsState.accounts.length : 0;
  const hasAnyAccount = !!(data.authenticated || data.email || savedCount > 0);
  state.hasAnyAccount = hasAnyAccount;

  if (dot && text) {
    if (state.authenticated) {
      dot.className = 'w-2.5 h-2.5 rounded-full bg-emerald-400 shadow-sm shadow-emerald-400 shrink-0';
      const rawEmail = data.email || 'Đã kết nối 23zô AI Cloud';
      const shortName = rawEmail.includes('@') ? rawEmail.split('@')[0] : rawEmail;
      text.innerText = shortName.toUpperCase();
      text.title = rawEmail;
      text.className = 'text-xs font-bold text-emerald-300 truncate';
      if (btnText) btnText.innerText = 'Đổi tài khoản';
      if (accountsCountEl) accountsCountEl.classList.remove('hidden');
      if (quotaRowEl) quotaRowEl.classList.remove('hidden');
      if (accountsFooterRowEl) accountsFooterRowEl.classList.remove('hidden');
    } else if (hasAnyAccount) {
      dot.className = 'w-2.5 h-2.5 rounded-full bg-rose-400 animate-pulse shrink-0';
      const rawEmail = data.email || '';
      const shortName = rawEmail.includes('@') ? rawEmail.split('@')[0] : rawEmail;
      text.innerText = shortName ? `${shortName.toUpperCase()} (Hết hạn)` : 'TK chính hết hạn';
      text.title = rawEmail ? `${rawEmail} - Hết hạn / Cần chọn TK khác hoặc đăng nhập lại` : 'Tài khoản chính hết hạn';
      text.className = 'text-xs font-semibold text-rose-300 truncate';
      if (btnText) btnText.innerText = 'Đổi tài khoản';
      if (accountsCountEl) accountsCountEl.classList.remove('hidden');
      if (quotaRowEl) quotaRowEl.classList.add('hidden');
      if (accountsFooterRowEl) accountsFooterRowEl.classList.remove('hidden');
    } else {
      dot.className = 'w-2.5 h-2.5 rounded-full bg-amber-400 animate-pulse shrink-0';
      text.innerText = 'Đăng nhập';
      text.title = 'Bấm để đăng nhập tài khoản';
      text.className = 'text-xs font-semibold text-amber-300 truncate';
      if (btnText) btnText.innerText = 'Đăng nhập OTP';
      if (accountsCountEl) accountsCountEl.classList.add('hidden');
      if (quotaRowEl) quotaRowEl.classList.add('hidden');
      if (accountsFooterRowEl) accountsFooterRowEl.classList.add('hidden');
    }
  }
  if (typeof updateSidebarBrandSubtitle === 'function') updateSidebarBrandSubtitle();
}

function canProceedWithAccount() {
  if (state.authenticated || state.hasAnyAccount) return true;
  const savedCount = (_accountsState && Array.isArray(_accountsState.accounts)) ? _accountsState.accounts.length : 0;
  return savedCount > 0;
}

function renderHourglassGaugeHtml(remainingPct) {
  const pct = Math.max(0, Math.min(100, Number(remainingPct) || 0));
  let color = '#10b981'; // emerald (>=75%)
  if (pct < 20) {
    color = '#ef4444'; // rose (<20%)
  } else if (pct < 45) {
    color = '#f59e0b'; // amber (20-44%)
  } else if (pct < 75) {
    color = '#38bdf8'; // sky (45-74%)
  }

  // Top bulb holds remaining % sand (y: 4 -> 11.4, height: 7.4)
  const topH = (pct / 100) * 7.4;
  const topY = 11.4 - topH;
  // Bottom bulb holds used % sand (y: 12.6 -> 20, height: 7.4)
  const botH = ((100 - pct) / 100) * 7.4;
  const botY = 20 - botH;

  return `
    <svg width="16" height="16" viewBox="0 0 24 24" class="shrink-0 drop-shadow-sm" aria-label="Đồng hồ cát ${Math.round(pct)}%">
      <defs>
        <clipPath id="hg-top-clip">
          <path d="M7 4 H17 C17 7.3 13.8 9.8 12 11.4 C10.2 9.8 7 7.3 7 4 Z"/>
        </clipPath>
        <clipPath id="hg-bot-clip">
          <path d="M12 12.6 C13.8 14.2 17 16.7 17 20 H7 C7 16.7 10.2 14.2 12 12.6 Z"/>
        </clipPath>
      </defs>
      <rect x="6" y="${topY.toFixed(2)}" width="12" height="${topH.toFixed(2)}" fill="${color}" opacity="0.92" clip-path="url(#hg-top-clip)"/>
      <rect x="6" y="${botY.toFixed(2)}" width="12" height="${botH.toFixed(2)}" fill="${color}" opacity="0.35" clip-path="url(#hg-bot-clip)"/>
      ${pct > 0 && pct < 100 ? `<line x1="12" y1="11.4" x2="12" y2="19.5" stroke="${color}" stroke-width="0.9" stroke-dasharray="1.2 1.2" opacity="0.8"/>` : ''}
      <path d="M6.5 3.5 H17.5 C17.5 7.5 14 10.2 12.6 12 C14 13.8 17.5 16.5 17.5 20.5 H6.5 C6.5 16.5 10 13.8 11.4 12 C10 10.2 6.5 7.5 6.5 3.5 Z" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/>
      <line x1="5" y1="3" x2="19" y2="3" stroke="${color}" stroke-width="2" stroke-linecap="round"/>
      <line x1="5" y1="21" x2="19" y2="21" stroke="${color}" stroke-width="2" stroke-linecap="round"/>
    </svg>
    <span class="font-bold text-[10px] leading-none" style="color:${color}">${Math.round(pct)}%</span>
  `;
}

async function checkAuthStatus(force = false) {
  // 1. Instant cache hydrate to eliminate any perceived loading delay
  try {
    const cachedRaw = localStorage.getItem('h_ai_auth_cache');
    if (cachedRaw) {
      const cachedData = JSON.parse(cachedRaw);
      applyAuthData(cachedData);
    }
  } catch (e) {
    console.warn('Lỗi đọc auth cache:', e);
  }

  // 2. Refresh live data from server asynchronously
  try {
    const url = force ? '/api/auth/status?force=true' : '/api/auth/status';
    const res = await fetch(url);
    const data = await res.json();
    if (data) {
      try {
        localStorage.setItem('h_ai_auth_cache', JSON.stringify(data));
      } catch (e) {}
      applyAuthData(data);
    }
  } catch (err) {
    console.error('Lỗi kiểm tra kết nối:', err);
  }
}

let _authSyncInFlight = false;
async function pollActiveAccountSync() {
  if (_authSyncInFlight || document.hidden) return;
  _authSyncInFlight = true;
  try {
    const prevEmail = state.email || null;
    const res = await fetch('/api/auth/status');
    if (!res.ok) return;
    const data = await res.json();
    if (!data) return;
    try {
      localStorage.setItem('h_ai_auth_cache', JSON.stringify(data));
    } catch (e) {}
    applyAuthData(data);
    if (data.email && data.email !== prevEmail) {
      const accTab = document.getElementById('tab-accounts');
      if (accTab && !accTab.classList.contains('hidden') && typeof loadAccountsManager === 'function') {
        loadAccountsManager(false);
      }
    }
  } catch (e) {
    // ignore transient poll errors
  } finally {
    _authSyncInFlight = false;
  }
}
setInterval(pollActiveAccountSync, 3000);

function toggleSidebarQuotaDetails(e) {
  if (e && e.stopPropagation) e.stopPropagation();
  const details = document.getElementById('sidebar-quota-details');
  const chevron = document.getElementById('sidebar-quota-chevron');
  if (!details) return;
  const isHidden = details.classList.contains('hidden');
  if (isHidden) {
    details.classList.remove('hidden');
    if (chevron) chevron.classList.add('rotate-180');
  } else {
    details.classList.add('hidden');
    if (chevron) chevron.classList.remove('rotate-180');
  }
}

function openAuthModal(e) {
  if (e && e.stopPropagation) e.stopPropagation();
  document.getElementById('auth-modal')?.classList.remove('hidden');
  _hideAllAuthSteps();
  document.getElementById('otp-step-1')?.classList.remove('hidden');
  ['auth-email-input', 'auth-otp-input', 'auth-password-input', 'auth-2fa-code-input'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  _authTwoFactorMethods = [];
  _authSelected2faMethod = null;
  hideModalMsg();
  document.getElementById('auth-email-input')?.focus();
}

function closeAuthModal() {
  document.getElementById('auth-modal')?.classList.add('hidden');
  _hideAllAuthSteps();
  document.getElementById('otp-step-1')?.classList.remove('hidden');
  hideModalMsg();
}

function showModalMsg(text, isError = true) {
  const msg = document.getElementById('modal-msg');
  msg.innerText = text;
  msg.className = `p-3 rounded-xl text-xs font-medium ${
    isError ? 'bg-rose-500/10 border border-rose-500/20 text-rose-300' : 'bg-emerald-500/10 border border-emerald-500/20 text-emerald-300'
  }`;
  msg.classList.remove('hidden');
}

function hideModalMsg() {
  document.getElementById('modal-msg').classList.add('hidden');
}

function parseQuickAccountLine(raw) {
  const parts = String(raw || '').trim().split('|').map(s => s.trim());
  if (parts.length >= 2 && parts[0].includes('@') && parts[1]) {
    return {
      email: parts[0],
      password: parts[1],
      totpSecret: parts[2] || '',
      extra: parts[3] || '',
    };
  }
  return null;
}

function _base32ToBytes(base32) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleaned = String(base32 || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (let i = 0; i < cleaned.length; i++) {
    const idx = alphabet.indexOf(cleaned[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

async function generateTotpCode(secret) {
  const keyBytes = _base32ToBytes(secret);
  if (!keyBytes.length) throw new Error('Mã 2FA Secret không hợp lệ.');

  const counter = Math.floor(Date.now() / 1000 / 30);
  const counterBuf = new ArrayBuffer(8);
  const view = new DataView(counterBuf);
  view.setUint32(0, Math.floor(counter / 0x100000000), false);
  view.setUint32(4, counter >>> 0, false);

  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );
  const hmac = new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, counterBuf));
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 1000000).padStart(6, '0');
}

async function _loginSingleQuickAccount(quick, onStatus) {
  const email = quick.email;
  if (onStatus) onStatus('Đang khởi tạo phiên...');
  const res = await fetch('/api/auth/request-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, region: 'US' }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || 'Không thể gửi mã OTP.');

  if (onStatus) onStatus('Đang đăng nhập mật khẩu...');
  const pwdRes = await fetch('/api/auth/verify-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: quick.password }),
  });
  const pwdData = await pwdRes.json();
  if (!pwdRes.ok) throw new Error(pwdData.detail || 'Đăng nhập bằng mật khẩu thất bại.');

  if (pwdData.status === 'two_factor_required') {
    const methods = Array.isArray(pwdData.methods) ? pwdData.methods : [];
    if (!quick.totpSecret || methods.length === 0) {
      return { status: 'two_factor_required', methods };
    }
    const totpMethod = methods.find(m => m.method_type !== 'SMS' && m.method_type !== 'RECOVERY_CODES') || methods[0];
    if (onStatus) onStatus('Đang lấy mã 2FA & xác thực...');
    const code2fa = await generateTotpCode(quick.totpSecret);
    const tfaRes = await fetch('/api/auth/verify-two-factor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method_id: totpMethod.method_id || '', code: code2fa }),
    });
    const tfaData = await tfaRes.json();
    if (!tfaRes.ok) {
      const err = new Error(tfaData.detail || `Xác thực 2FA thất bại (mã vừa tạo: ${code2fa}).`);
      err.twoFactorMethods = methods;
      throw err;
    }
    if (tfaData.status === 'two_factor_required') {
      return { status: 'two_factor_required', methods: tfaData.methods || methods };
    }
  }

  return { status: 'success' };
}

async function requestOtp() {
  const rawInput = document.getElementById('auth-email-input').value.trim();
  const lines = rawInput.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length === 0) {
    showModalMsg('Vui lòng nhập email hoặc dán danh sách email|mật khẩu|2fa.');
    return;
  }

  const btn = document.getElementById('btn-request-otp');
  const orig = btn.innerHTML;
  btn.disabled = true;
  hideModalMsg();

  // Chế độ nhập nhiều tài khoản (từ 2 dòng trở lên)
  if (lines.length > 1) {
    const parsedList = [];
    for (let i = 0; i < lines.length; i++) {
      const q = parseQuickAccountLine(lines[i]);
      if (!q || !q.email || !q.email.includes('@') || !q.password) {
        showModalMsg(`Dòng ${i + 1} không hợp lệ (cần dạng email|mật khẩu|2fa): ${lines[i]}`);
        btn.disabled = false;
        btn.innerHTML = orig;
        return;
      }
      parsedList.push(q);
    }

    const okEmails = [];
    const failedList = [];
    const concurrency = Math.min(4, parsedList.length);
    let cursor = 0;
    let doneCount = 0;

    const updateBatchBtn = () => {
      btn.innerHTML = `<span class="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span><span>Đang đăng nhập song song: ${doneCount}/${parsedList.length} (${concurrency} luồng)...</span>`;
    };
    updateBatchBtn();

    try {
      const worker = async () => {
        while (cursor < parsedList.length) {
          const q = parsedList[cursor++];
          if (!q) continue;
          try {
            const res = await fetch('/api/auth/quick-login', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                email: q.email,
                password: q.password,
                totp_secret: q.totpSecret || null,
                region: 'US',
              }),
            });
            const data = await res.json();
            if (!res.ok) {
              throw new Error(data.detail || 'Đăng nhập thất bại');
            }
            okEmails.push(q.email);
          } catch (err) {
            failedList.push(`${q.email} (${err.message || 'Lỗi'})`);
          }
          doneCount++;
          updateBatchBtn();
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => worker()));

      if (failedList.length === 0) {
        showModalMsg(`Đã đăng nhập thành công ${okEmails.length}/${parsedList.length} tài khoản!`, false);
        onAuthLoginSuccess();
        return;
      }

      if (okEmails.length > 0) {
        if (typeof checkAuthStatus === 'function') checkAuthStatus(true);
        if (typeof loadMuseAccounts === 'function') loadMuseAccounts();
        if (typeof loadAccountsManager === 'function') loadAccountsManager(true);
      }
      showModalMsg(`Thành công ${okEmails.length}/${parsedList.length}. Lỗi: ${failedList.join(' | ')}`, okEmails.length > 0 && failedList.length === 0);
    } finally {
      btn.disabled = false;
      btn.innerHTML = orig;
    }
    return;
  }

  // Chế độ 1 tài khoản (email thường hoặc email|pass|2fa)
  const singleLine = lines[0];
  const quick = parseQuickAccountLine(singleLine);
  const email = quick ? quick.email : singleLine;

  if (!email || !email.includes('@')) {
    showModalMsg('Vui lòng nhập địa chỉ email hợp lệ (hoặc dạng email|mật khẩu|2fa).');
    btn.disabled = false;
    btn.innerHTML = orig;
    return;
  }

  btn.innerHTML = `<span class="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span><span>${quick ? 'Đang khởi tạo phiên...' : 'Đang gửi mã...'}</span>`;

  try {
    if (quick) {
      const result = await _loginSingleQuickAccount(quick, (stepMsg) => {
        btn.innerHTML = `<span class="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span><span>${stepMsg}</span>`;
      });
      if (result.status === 'two_factor_required') {
        showTwoFactorSelectStep(result.methods || []);
        return;
      }
      onAuthLoginSuccess();
      return;
    }

    const res = await fetch('/api/auth/request-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, region: 'US' }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không thể gửi mã OTP.');

    document.getElementById('otp-step-1').classList.add('hidden');
    document.getElementById('otp-step-2').classList.remove('hidden');
    showModalMsg(`Đã gửi mã OTP tới ${email}. Vui lòng kiểm tra hộp thư!`, false);
    document.getElementById('auth-otp-input')?.focus();
  } catch (err) {
    if (err.twoFactorMethods) {
      showTwoFactorSelectStep(err.twoFactorMethods);
    }
    showModalMsg(err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = orig;
  }
}

function restoreExpiredAccount(email) {
  if (!email) return;
  openAuthModal();
  const emailInput = document.getElementById('auth-email-input');
  if (emailInput) {
    emailInput.value = email;
    emailInput.focus();
  }
}

function _hideAllAuthSteps() {
  ['otp-step-1', 'otp-step-2', 'auth-password-step', 'auth-2fa-select-step', 'auth-2fa-code-step'].forEach(id => {
    document.getElementById(id)?.classList.add('hidden');
  });
}

let _authTwoFactorMethods = [];
let _authSelected2faMethod = null;

function backToStep1() {
  _hideAllAuthSteps();
  document.getElementById('otp-step-1')?.classList.remove('hidden');
  hideModalMsg();
}

function switchToPasswordLogin() {
  _hideAllAuthSteps();
  document.getElementById('auth-password-step')?.classList.remove('hidden');
  hideModalMsg();
  document.getElementById('auth-password-input')?.focus();
}

function switchToOtpLogin() {
  _hideAllAuthSteps();
  document.getElementById('otp-step-2')?.classList.remove('hidden');
  hideModalMsg();
  document.getElementById('auth-otp-input')?.focus();
}

function toggleAuthPasswordVisibility() {
  const inp = document.getElementById('auth-password-input');
  if (!inp) return;
  inp.type = inp.type === 'password' ? 'text' : 'password';
}

function onAuthLoginSuccess() {
  showModalMsg('Kết nối 23zô AI thành công!', false);
  setTimeout(() => {
    closeAuthModal();
    initThemeSystem();
    initWorkspaces();
    initChatInputEnhancements();
    checkBrowserVpnUsa(false);
    checkAuthStatus(true);
    refreshActiveAccountMascot(true);
    loadAccountsManager(true);
  }, 900);
}

function showTwoFactorSelectStep(methods) {
  _authTwoFactorMethods = Array.isArray(methods) ? methods : [];
  _hideAllAuthSteps();
  const listEl = document.getElementById('auth-2fa-methods-list');
  if (listEl) {
    if (_authTwoFactorMethods.length === 0) {
      listEl.innerHTML = '<div class="p-3 text-xs text-slate-400">Không tìm thấy phương thức xác thực 2FA khả dụng.</div>';
    } else {
      listEl.innerHTML = _authTwoFactorMethods.map((m, idx) => {
        const mid = escapeHtml(m.method_id || '');
        const label = escapeHtml(m.label || m.method_type || 'Ứng dụng xác thực');
        return `
          <label class="flex items-center justify-between px-3.5 py-3 hover:bg-white/[0.04] cursor-pointer transition">
            <span class="text-xs font-medium text-slate-200">${label}</span>
            <input type="radio" name="auth-2fa-method" value="${mid}" ${idx === 0 ? 'checked' : ''} class="accent-sky-500 w-4 h-4 cursor-pointer">
          </label>`;
      }).join('');
    }
  }
  document.getElementById('auth-2fa-select-step')?.classList.remove('hidden');
  hideModalMsg();
}

async function proceedTwoFactorMethod() {
  const checked = document.querySelector('input[name="auth-2fa-method"]:checked');
  const methodId = checked ? checked.value : (_authTwoFactorMethods[0]?.method_id || '');
  const methodObj = _authTwoFactorMethods.find(m => m.method_id === methodId) || _authTwoFactorMethods[0];
  if (!methodObj) {
    showModalMsg('Vui lòng chọn một phương thức xác thực.');
    return;
  }
  _authSelected2faMethod = methodObj;

  if (methodObj.method_type === 'SMS') {
    const btn = document.getElementById('btn-2fa-select-next');
    const orig = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span><span>Đang gửi mã...</span>`;
    try {
      const res = await fetch('/api/auth/two-factor/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method_id: methodObj.method_id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Không thể gửi mã SMS.');
    } catch (err) {
      showModalMsg(err.message);
      btn.disabled = false;
      btn.innerHTML = orig;
      return;
    }
    btn.disabled = false;
    btn.innerHTML = orig;
  }

  _hideAllAuthSteps();
  const titleEl = document.getElementById('auth-2fa-code-title');
  const descEl = document.getElementById('auth-2fa-code-desc');
  const inpEl = document.getElementById('auth-2fa-code-input');
  if (methodObj.method_type === 'RECOVERY_CODES') {
    if (titleEl) titleEl.innerText = 'Nhập mã khôi phục';
    if (descEl) descEl.innerText = 'Nhập một trong các mã khôi phục 2FA đã lưu của tài khoản Meta.';
  } else if (methodObj.method_type === 'SMS') {
    if (titleEl) titleEl.innerText = 'Nhập mã xác nhận SMS';
    if (descEl) descEl.innerText = `Nhập mã xác thực gồm ${methodObj.code_length || 6} chữ số đã gửi về số điện thoại của bạn.`;
  } else {
    if (titleEl) titleEl.innerText = 'Đi đến ứng dụng xác thực';
    if (descEl) descEl.innerText = `Nhập mã gồm ${methodObj.code_length || 6} chữ số cho tài khoản này từ ứng dụng xác thực 2 yếu tố (như Duo Mobile hoặc Google Authenticator).`;
  }
  if (inpEl) inpEl.value = '';
  document.getElementById('auth-2fa-code-step')?.classList.remove('hidden');
  hideModalMsg();
  inpEl?.focus();
}

function backToTwoFactorSelect() {
  showTwoFactorSelectStep(_authTwoFactorMethods);
}

async function verifyOtp() {
  const code = document.getElementById('auth-otp-input').value.trim();
  if (!code || code.length < 4) {
    showModalMsg('Vui lòng nhập mã OTP hợp lệ.');
    return;
  }

  const btn = document.getElementById('btn-verify-otp');
  const orig = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `<span class="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span><span>Đang xác thực...</span>`;
  hideModalMsg();

  try {
    const res = await fetch('/api/auth/verify-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ otp_code: code }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Xác nhận OTP thất bại.');

    if (data.status === 'two_factor_required') {
      showTwoFactorSelectStep(data.methods || []);
      return;
    }
    onAuthLoginSuccess();
  } catch (err) {
    showModalMsg(err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = orig;
  }
}

async function verifyPasswordLogin() {
  const pwd = document.getElementById('auth-password-input')?.value || '';
  if (!pwd) {
    showModalMsg('Vui lòng nhập mật khẩu.');
    return;
  }

  const btn = document.getElementById('btn-verify-password');
  const orig = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `<span class="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span><span>Đang đăng nhập...</span>`;
  hideModalMsg();

  try {
    const res = await fetch('/api/auth/verify-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pwd }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Đăng nhập bằng mật khẩu thất bại.');

    if (data.status === 'two_factor_required') {
      showTwoFactorSelectStep(data.methods || []);
      return;
    }
    onAuthLoginSuccess();
  } catch (err) {
    showModalMsg(err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = orig;
  }
}

async function verifyTwoFactorCode() {
  const code = (document.getElementById('auth-2fa-code-input')?.value || '').trim();
  if (!code) {
    showModalMsg('Vui lòng nhập mã xác thực 2FA.');
    return;
  }
  const methodId = _authSelected2faMethod?.method_id || '';
  const btn = document.getElementById('btn-verify-2fa');
  const orig = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `<span class="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span><span>Đang xác thực...</span>`;
  hideModalMsg();

  try {
    const res = await fetch('/api/auth/verify-two-factor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method_id: methodId, code }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Xác thực 2FA thất bại.');

    if (data.status === 'two_factor_required') {
      showTwoFactorSelectStep(data.methods || []);
      return;
    }
    onAuthLoginSuccess();
  } catch (err) {
    showModalMsg(err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = orig;
  }
}

// Video Mode & Options (Single vs Sequential Continuation)
function setVideoMode(isSeq, syncUrl = true) {
  state.isContinuation = isSeq;
  const btnSingle = document.getElementById('mode-btn-single');
  const btnSeq = document.getElementById('mode-btn-seq');
  const banner = document.getElementById('seq-mode-banner');
  const promptInput = document.getElementById('video-prompt');
  const btnGenText = document.getElementById('btn-generate-video-text');
  const label = document.getElementById('video-prompt-label');

  if (isSeq) {
    if (btnSeq) btnSeq.className = 'py-2.5 px-3 rounded-lg text-xs font-bold flex items-center justify-center space-x-1.5 transition bg-gradient-to-r from-cyan-600 to-indigo-600 text-white shadow';
    if (btnSingle) btnSingle.className = 'py-2.5 px-3 rounded-lg text-xs font-bold flex items-center justify-center space-x-1.5 transition text-slate-400 hover:text-white';
    if (banner) banner.classList.remove('hidden');

    const nextSceneNum = state.storyboard.length + 1;
    state.sceneIndex = nextSceneNum;
    const badge = document.getElementById('seq-badge-title');
    if (badge) {
      badge.innerText =
        nextSceneNum === 1
          ? 'Chuỗi Phim Nối Tiếp — Bắt đầu Cảnh #1 (Mở đầu)'
          : `Đang nối tiếp Cảnh #${nextSceneNum} (Từ Cảnh #${nextSceneNum - 1})`;
    }

    if (label) label.innerHTML = `Diễn biến Cảnh #${nextSceneNum} <span class="text-rose-400">*</span>`;
    if (promptInput) {
      promptInput.placeholder =
        nextSceneNum === 1
          ? 'Nhập Cảnh mở đầu #1 (VD: Chàng hiệp sĩ đứng trước cổng thành cổ trong đêm mưa bão)...'
          : `Nhập diễn biến tiếp theo cho Cảnh #${nextSceneNum} (VD: Hiệp sĩ rút thanh kiếm phát sáng bước vào bên trong đại sảnh)...`;
    }
    if (btnGenText) btnGenText.innerText = `Quay Cảnh Nối Tiếp #${nextSceneNum}`;
  } else {
    if (btnSingle) btnSingle.className = 'py-2.5 px-3 rounded-lg text-xs font-bold flex items-center justify-center space-x-1.5 transition bg-sky-600 text-white shadow shadow-sky-600/30';
    if (btnSeq) btnSeq.className = 'py-2.5 px-3 rounded-lg text-xs font-bold flex items-center justify-center space-x-1.5 transition text-slate-400 hover:text-white';
    if (banner) banner.classList.add('hidden');
    if (label) label.innerHTML = `Nội dung cảnh quay <span class="text-rose-400">*</span>`;
    if (promptInput) promptInput.placeholder = 'Nhập ý tưởng của bạn (VD: Một phi hành gia bước đi trên hành tinh băng giá, nhìn thấy phế tích cổ đại phát sáng)...';
    if (btnGenText) btnGenText.innerText = 'Sản xuất Video Chuyên Nghiệp';
  }

  if (syncUrl) {
    updateUrlParams();
  }
}


// ==================== STORYBOARD LOCAL STORAGE CACHE ====================
function saveStoryboardCache() {
  try {
    const data = {
      storyboard: state.storyboard || [],
      sessionId: state.videoSessionId || null,
      updatedAt: Date.now(),
    };
    localStorage.setItem('h_ai_storyboard_cache', JSON.stringify(data));
  } catch (err) {
    console.warn('Lỗi lưu storyboard cache:', err);
  }
}

function restoreStoryboardCache() {
  try {
    const raw = localStorage.getItem('h_ai_storyboard_cache');
    if (!raw) return false;
    const data = JSON.parse(raw);
    if (data && Array.isArray(data.storyboard) && data.storyboard.length > 0) {
      state.storyboard = data.storyboard;
      state.videoSessionId = data.sessionId || null;
      state.sceneIndex = state.storyboard.length + 1;
      return true;
    }
  } catch (err) {
    console.warn('Lỗi đọc storyboard cache:', err);
  }
  return false;
}

// User requested button: "Làm sạch các phân cảnh" -> resets storyboard and allows creating scene 1 fresh
async function clearStoryboardScenes() {
  if (state.storyboard && state.storyboard.length > 0) {
    const count = state.storyboard.length;
    const confirmed = await customConfirm(`Bạn có chắc chắn muốn làm sạch toàn bộ ${count} phân cảnh đã lưu và bắt đầu lại từ Cảnh #1 không?`, "Làm sạch phân cảnh", "Làm sạch", "Huỷ", true);
    if (!confirmed) return;
  }

  state.storyboard = [];
  state.videoSessionId = null;
  state.sceneIndex = 1;

  try {
    localStorage.removeItem('h_ai_storyboard_cache');
  } catch (e) {}

  // Reset video player to idle state
  const player = document.getElementById('video-player');
  if (player) {
    player.pause();
    player.src = '';
  }
  document.getElementById('video-result-container')?.classList.add('hidden');
  document.getElementById('video-idle-state')?.classList.remove('hidden');

  renderStoryboard();
  setVideoMode(true); // Switch to Scene #1 creation mode

  const promptInput = document.getElementById('video-prompt');
  if (promptInput) {
    promptInput.value = '';
    promptInput.focus();
  }
}

function resetSequentialChain() {
  clearStoryboardScenes();
}

function prepareNextScene() {
  setVideoMode(true);
  const promptEl = document.getElementById('video-prompt');
  if (promptEl) {
    promptEl.value = '';
    promptEl.focus();
  }
}

function setVideoRatio(ratio, syncUrl = true) {
  state.videoRatio = ratio;
  ['16:9', '9:16', '1:1', '21:9', '4:3'].forEach(r => {
    const btn = document.getElementById(`vratio-${r.replace(':', '-')}`);
    if (!btn) return;
    if (r === ratio) {
      btn.className = 'vratio-btn border border-sky-400 bg-sky-500/20 text-white rounded-xl py-2.5 px-2 text-[11px] font-bold flex flex-col items-center space-y-1.5 transition shadow-sm shadow-sky-500/30';
    } else {
      btn.className = 'vratio-btn border border-surface-600 bg-surface-900 text-slate-400 hover:text-white rounded-xl py-2.5 px-2 text-[11px] font-bold flex flex-col items-center space-y-1.5 transition';
    }
  });
  const badge = document.getElementById('active-ratio-badge');
  if (badge) badge.innerText = `Khung hình: ${ratio}`;

  if (syncUrl) {
    updateUrlParams();
  }
}

function setVideoDuration(seconds, syncUrl = true) {
  seconds = parseInt(seconds, 10);
  if (isNaN(seconds) || seconds < 5) seconds = 5;
  if (seconds > 300) seconds = 300;
  state.videoDuration = seconds;

  // Update display badges
  const display = document.getElementById('video-duration-display');
  if (display) display.innerText = `${seconds} giây`;

  const monitorBadge = document.getElementById('active-duration-badge');
  if (monitorBadge) monitorBadge.innerText = `Thời lượng: ${seconds}s`;

  // Update preset buttons (5s, 8s, 10s, 15s, 20s)
  const presets = [5, 8, 10, 15, 20];
  const isPreset = presets.includes(seconds);

  presets.forEach(sec => {
    const btn = document.getElementById(`vduration-${sec}`);
    if (!btn) return;
    if (sec === seconds) {
      btn.className = 'vduration-btn py-2 px-1 rounded-xl border border-sky-400 bg-sky-500/20 text-white text-xs font-bold transition flex items-center justify-center shadow-sm shadow-sky-500/30';
    } else {
      btn.className = 'vduration-btn py-2 px-1 rounded-xl border border-surface-600 bg-surface-900 text-slate-400 hover:text-white text-xs font-bold transition flex items-center justify-center';
    }
  });

  // Custom button & input
  const customBtn = document.getElementById('vduration-custom-btn');
  const customInput = document.getElementById('vduration-custom-input');
  if (customBtn) {
    if (!isPreset) {
      customBtn.className = 'vduration-btn py-2 px-1 rounded-xl border border-sky-400 bg-sky-500/20 text-white text-[11px] font-bold transition flex items-center justify-center shadow-sm shadow-sky-500/30';
    } else {
      customBtn.className = 'vduration-btn py-2 px-1 rounded-xl border border-surface-600 bg-surface-900 text-slate-400 hover:text-white text-[11px] font-bold transition flex items-center justify-center';
    }
  }

  if (customInput && !isPreset) {
    customInput.value = seconds;
  }

  localStorage.setItem('h_ai_duration', seconds);

  if (syncUrl) {
    updateUrlParams();
  }
}

function handleCustomDuration(val) {
  let num = parseInt(val, 10);
  if (!isNaN(num)) {
    if (num > 300) num = 300;
    setVideoDuration(num, true);
  }
}

function focusCustomDuration() {
  const input = document.getElementById('vduration-custom-input');
  if (input) {
    input.focus();
    if (!input.value) {
      input.value = state.videoDuration || 5;
    }
    setVideoDuration(input.value, true);
  }
}

function setVideoStyle(styleName, syncUrl = true) {
  if (!styleName) return;

  // Normalize style name (handles URL decode and partial words)
  const norm = styleName.toLowerCase().trim();
  let matchedStyle = styleName;

  if (norm.includes('hoạt hình') || norm.includes('anime') || norm.includes('pixar')) {
    matchedStyle = 'Hoạt hình 3D Pixar / Anime';
  } else if (norm.includes('điện ảnh') || norm.includes('hollywood')) {
    matchedStyle = 'Điện ảnh HD Hollywood';
  } else if (norm.includes('siêu thực') || norm.includes('real')) {
    matchedStyle = 'Siêu thực tế Photorealistic';
  } else if (norm.includes('cyber') || norm.includes('neon')) {
    matchedStyle = 'Cyberpunk Sci-Fi Neon';
  } else if (norm.includes('tvc') || norm.includes('quảng cáo')) {
    matchedStyle = 'TVC Quảng cáo thương mại';
  }

  state.videoStyle = matchedStyle;

  const map = {
    'Điện ảnh HD Hollywood': 'vstyle-hollywood',
    'Siêu thực tế Photorealistic': 'vstyle-real',
    'Hoạt hình 3D Pixar / Anime': 'vstyle-anime',
    'Cyberpunk Sci-Fi Neon': 'vstyle-cyber',
    'TVC Quảng cáo thương mại': 'vstyle-tvc',
  };

  Object.entries(map).forEach(([name, id]) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (name === matchedStyle) {
      el.className = 'vstyle-btn text-xs px-3 py-1.5 rounded-lg border border-sky-400 bg-sky-500/20 text-white font-semibold transition shadow-sm shadow-sky-500/30';
    } else {
      el.className = 'vstyle-btn text-xs px-3 py-1.5 rounded-lg border border-surface-600 bg-surface-900 text-slate-300 hover:text-white transition';
    }
  });

  if (syncUrl) {
    updateUrlParams();
  }
}

function setAspectRatio(ratio, syncUrl = true) {
  state.aspectRatio = ratio;
  ['1:1', '16:9', '9:16', '21:9', '4:3'].forEach(r => {
    const btn = document.getElementById(`ratio-${r.replace(':', '-')}`);
    if (!btn) return;
    if (r === ratio) {
      btn.className = 'ratio-btn border border-sky-400 bg-sky-500/20 text-white rounded-xl py-2.5 px-2 text-[11px] font-bold flex flex-col items-center space-y-1.5 transition shadow-sm shadow-sky-500/30';
    } else {
      btn.className = 'ratio-btn border border-surface-600 bg-surface-900 text-slate-400 hover:text-white rounded-xl py-2.5 px-2 text-[11px] font-bold flex flex-col items-center space-y-1.5 transition';
    }
  });

  if (syncUrl) {
    updateUrlParams();
  }
}

// Upload Reference Image
function setupDropzones() {
  ['video', 'image'].forEach(type => {
    const dropzone = document.getElementById(`${type}-dropzone`);
    const input = document.getElementById(type === 'video' ? 'video-image-input' : 'image-file-input');
    if (!dropzone || !input) return;

    dropzone.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      input.click();
    });

    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('border-indigo-500');
    });

    dropzone.addEventListener('dragleave', () => {
      dropzone.classList.remove('border-indigo-500');
    });

    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('border-indigo-500');
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        uploadReferenceImages(e.dataTransfer.files, type);
      }
    });
  });
}

function handleImageUpload(event, type) {
  if (event.target.files && event.target.files.length > 0) {
    uploadReferenceImages(event.target.files, type);
  }
}

// Upload One or Multiple Reference Images
async function uploadReferenceImages(files, type) {
  const fileArray = Array.from(files).filter(f => f.type && f.type.startsWith('image/'));
  if (fileArray.length === 0) return;

  const uploadPromises = fileArray.map(async (file) => {
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch('/api/upload', {
      method: 'POST',
      body: formData,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Upload thất bại.');
    return {
      id: 'img_' + Math.random().toString(36).substring(2, 9),
      local_path: data.local_path,
      url: data.url,
      name: file.name || 'image.png',
    };
  });

  try {
    const uploaded = await Promise.all(uploadPromises);
    if (type === 'video') {
      state.videoImages.push(...uploaded);
    } else {
      state.imageFiles.push(...uploaded);
    }
    renderImageThumbnails(type);

    const totalCount = (type === 'video' ? state.videoImages : state.imageFiles).length;
    showToast(`Đã thêm ${uploaded.length} ảnh! (Hiện có ${totalCount} ảnh tham chiếu)`);
  } catch (err) {
    await customAlert('Lỗi tải ảnh lên: ' + err.message, 'Lỗi tải ảnh', 'error');
  }
}

// Render Multi-image Thumbnails Grid
function renderImageThumbnails(type) {
  const isVideo = type === 'video';
  const list = isVideo ? state.videoImages : state.imageFiles;
  const container = document.getElementById(isVideo ? 'video-image-preview-container' : 'image-file-preview-container');
  const badge = document.getElementById(isVideo ? 'video-images-count-badge' : 'image-images-count-badge');
  const countText = document.getElementById(isVideo ? 'video-images-count-text' : 'image-images-count-text');
  const prompt = document.getElementById(isVideo ? 'video-upload-prompt' : 'image-upload-prompt');
  const input = document.getElementById(isVideo ? 'video-image-input' : 'image-file-input');

  if (!container) return;

  if (list.length === 0) {
    container.classList.add('hidden');
    container.innerHTML = '';
    if (badge) badge.classList.add('hidden');
    if (prompt) prompt.classList.remove('hidden');
    if (input) input.value = '';
    return;
  }

  container.classList.remove('hidden');
  if (badge) {
    badge.classList.remove('hidden');
    if (countText) countText.innerText = `${list.length} ảnh`;
  }

  // Thumbnails Grid
  container.innerHTML = list.map((item, index) => `
    <div class="relative group rounded-xl overflow-hidden border border-white/20 bg-surface-900 shadow-md">
      <img src="${item.url}" alt="Ảnh tham chiếu #${index + 1}" class="w-20 h-20 object-cover rounded-xl transition duration-200 group-hover:scale-105">
      <div class="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition flex items-center justify-center">
        <!-- Nút xoá góc trên bên phải -->
        <button type="button" onclick="removeSingleImage('${type}', '${item.id}', event)" class="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/70 hover:bg-rose-600 text-rose-300 hover:text-white flex items-center justify-center shadow transition cursor-pointer z-10 hover:scale-110 active:scale-95" title="Xóa ảnh này">
          <i data-lucide="trash-2" class="w-3 h-3"></i>
        </button>
        <!-- Nút xem ở giữa -->
        <button type="button" onclick="openImagePreviewModal('${item.url}', 'Ảnh tham chiếu #${index + 1}', event)" class="w-7 h-7 rounded-full bg-white/20 hover:bg-cyan-500 text-white flex items-center justify-center shadow backdrop-blur-xs transition cursor-pointer hover:scale-110 active:scale-95" title="Xem ảnh lớn">
          <i data-lucide="eye" class="w-3.5 h-3.5"></i>
        </button>
      </div>
      <span class="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-black/70 text-[9px] font-mono text-white/90">#${index + 1}</span>
    </div>
  `).join('') + `
    <!-- Plus box to add more images -->
    <button type="button" onclick="document.getElementById('${isVideo ? 'video-image-input' : 'image-file-input'}').click()" class="w-20 h-20 rounded-xl border-2 border-dashed border-white/20 hover:border-indigo-400 hover:bg-indigo-500/10 flex flex-col items-center justify-center text-slate-400 hover:text-white transition group">
      <i data-lucide="plus" class="w-5 h-5 ${isVideo ? 'text-indigo-400' : 'text-purple-400'} group-hover:scale-110 transition"></i>
      <span class="text-[10px] mt-1 font-semibold">Thêm ảnh</span>
    </button>
  `;

  lucide.createIcons();
}

function removeSingleImage(type, id, event) {
  if (event) event.stopPropagation();
  if (type === 'video') {
    state.videoImages = state.videoImages.filter(img => img.id !== id);
  } else {
    state.imageFiles = state.imageFiles.filter(img => img.id !== id);
  }
  renderImageThumbnails(type);
}

function clearAllImages(type, event) {
  if (event) event.stopPropagation();
  if (type === 'video') {
    state.videoImages = [];
  } else {
    state.imageFiles = [];
  }
  renderImageThumbnails(type);
}

// Backward-compatible removeImage
function removeImage(type) {
  clearAllImages(type);
}

// Toast Notification
function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = 'glass-card border border-indigo-500/40 text-white shadow-2xl px-4 py-3 rounded-xl flex items-center space-x-2.5 text-xs font-semibold backdrop-blur-md transition-all duration-300 transform translate-y-2 opacity-0 pointer-events-auto bg-surface-800/95';
  toast.innerHTML = `
    <span class="w-6 h-6 rounded-lg bg-indigo-500/20 text-indigo-400 flex items-center justify-center shrink-0">
      <i data-lucide="clipboard-check" class="w-4 h-4"></i>
    </span>
    <span class="text-slate-100">${message}</span>
  `;
  container.appendChild(toast);
  lucide.createIcons();

  requestAnimationFrame(() => {
    toast.classList.remove('translate-y-2', 'opacity-0');
  });

  setTimeout(() => {
    toast.classList.add('opacity-0', 'translate-y-2');
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

// Global Ctrl + V Image Paste Handler (Supports continuous multi-image pasting)
window.addEventListener('paste', handleGlobalPaste);

function handleGlobalPaste(event) {
  if (event._charPasteHandled || event._chatPasteHandled) return;
  if (state.currentTab !== 'video' && state.currentTab !== 'image') return;
  const items = (event.clipboardData || event.originalEvent?.clipboardData)?.items;
  if (!items) return;

  const files = [];
  for (const item of items) {
    if (item.type && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }

  if (files.length === 0) return;

  event.preventDefault();

  let targetType = 'video';
  if (state.currentTab === 'image') {
    targetType = 'image';
  } else if (state.currentTab === 'video') {
    targetType = 'video';
  } else {
    targetType = 'video';
    switchTab('video');
  }

  // Flash target dropzone border
  const dropzone = document.getElementById(`${targetType}-dropzone`);
  if (dropzone) {
    dropzone.classList.add('border-indigo-400', 'bg-indigo-500/20');
    setTimeout(() => {
      dropzone.classList.remove('border-indigo-400', 'bg-indigo-500/20');
    }, 1000);
  }

  uploadReferenceImages(files, targetType);
}

// VIDEO GENERATION
let videoTimerInterval = null;

async function generateVideo() {
  const prompt = document.getElementById('video-prompt').value.trim();
  if (!prompt) {
    await customAlert('Vui lòng nhập mô tả cảnh quay.', 'Thiếu thông tin');
    return;
  }

  if (!canProceedWithAccount()) {
    openAuthModal();
    return;
  }

  const btn = document.getElementById('btn-generate-video');
  btn.disabled = true;

  document.getElementById('video-idle-state').classList.add('hidden');
  document.getElementById('video-result-container').classList.add('hidden');
  document.getElementById('video-loading-state').classList.remove('hidden');
  document.getElementById('video-timer').classList.remove('hidden');

  let seconds = 0;
  const timerEl = document.getElementById('timer-seconds');
  timerEl.innerText = '0';
  if (videoTimerInterval) clearInterval(videoTimerInterval);
  videoTimerInterval = setInterval(() => {
    seconds++;
    timerEl.innerText = seconds;
    if (seconds === 15) {
      document.getElementById('video-progress-text').innerText = '23zô AI Director đang thiết lập góc máy & đồng nhất nhân vật...';
    } else if (seconds === 50) {
      document.getElementById('video-progress-text').innerText = 'Đang kết xuất chuyển động 4K và tổng hợp âm thanh vòm...';
    } else if (seconds === 110) {
      document.getElementById('video-progress-text').innerText = 'Đang hoàn thiện hậu kỳ và đóng gói MP4...';
    }
  }, 1000);

  try {
    const currentSceneNumber = state.isContinuation ? state.storyboard.length + 1 : 1;

    const prevStoryboardUrl = (state.isContinuation && state.storyboard.length > 0)
      ? (state.storyboard[state.storyboard.length - 1].url || null)
      : null;

    const payload = {
      prompt: prompt,
      image_paths: state.videoImages.length > 0 ? state.videoImages.map(img => img.local_path) : (state.videoImageFile ? [state.videoImageFile] : []),
      aspect_ratio: state.videoRatio,
      duration: state.videoDuration || 5,
      is_continuation: state.isContinuation && (state.videoSessionId !== null || prevStoryboardUrl !== null),
      previous_video_url: prevStoryboardUrl,
      session_id: state.videoSessionId,
      scene_index: currentSceneNumber,
      style_preset: state.videoStyle,
      output_category: 'videos',
      timeout: 600.0,
    };

    const res = await fetch('/api/video/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không thể tạo video.');

    if (data.session_id) {
      state.videoSessionId = data.session_id;
    }

    if (data.videos && data.videos.length > 0) {
      const videoUrl = data.videos[0];
      const player = document.getElementById('video-player');
      player.src = videoUrl;
      document.getElementById('video-download-btn').href = videoUrl;

      // Update storyboard chain
      if (!state.isContinuation) {
        state.storyboard = [{ scene: 1, url: videoUrl, prompt: prompt, duration: state.videoDuration || 5 }];
      } else {
        state.storyboard.push({
          scene: state.storyboard.length + 1,
          url: videoUrl,
          prompt: prompt,
          duration: state.videoDuration || 5,
        });
      }
      saveStoryboardCache();
      renderStoryboard();
      if (state.isContinuation) {
        setVideoMode(true);
      }

      document.getElementById('video-loading-state').classList.add('hidden');
      document.getElementById('video-result-container').classList.remove('hidden');
      player.play().catch(() => {});
      loadDashboardAndGallery();
      sendTelegramNotification('single_video_done', `🎬 [23zô AI Studio] Đã tạo xong Video đơn lẻ (Cảnh #${currentSceneNumber}, ${state.videoDuration || 5}s).`);

      // Cập nhật lại Quota & Token live ngay sau khi tạo video xong
      checkAuthStatus(true).catch(e => console.warn('Cập nhật quota thất bại:', e));
    } else {
      throw new Error('Không nhận được video trả về.');
    }
  } catch (err) {
    await customAlert('Lỗi tạo video: ' + err.message, 'Lỗi tạo video', 'error');
    document.getElementById('video-loading-state').classList.add('hidden');
    document.getElementById('video-idle-state').classList.remove('hidden');
  } finally {
    clearInterval(videoTimerInterval);
    btn.disabled = false;
  }
}

let draggedSceneIndex = null;

async function deleteScene(index, event) {
  if (event) event.stopPropagation();
  const item = state.storyboard[index];
  if (!item) return;

  const desc = item.prompt ? (item.prompt.length > 35 ? item.prompt.substring(0, 35) + '...' : item.prompt) : '';
  const confirmed = await customConfirm(`Bạn có chắc chắn muốn xóa Cảnh #${item.scene} ${desc ? '("' + desc + '") ' : ''}khỏi chuỗi phim không?`, 'Xóa phân cảnh', 'Xóa', 'Huỷ', true);
  if (!confirmed) return;

  state.storyboard.splice(index, 1);
  state.storyboard.forEach((s, i) => {
    s.scene = i + 1;
  });
  saveStoryboardCache();

  if (state.storyboard.length === 0) {
    resetSequentialChain();
  } else {
    // Switch player to preview nearest remaining scene
    const nextIdx = Math.min(index, state.storyboard.length - 1);
    const nextItem = state.storyboard[nextIdx];
    const player = document.getElementById('video-player');
    if (player && nextItem) {
      player.src = nextItem.url;
      const dl = document.getElementById('video-download-btn');
      if (dl) dl.href = nextItem.url;
    }
  }
  renderStoryboard();
}

function moveScene(index, delta, event) {
  if (event) event.stopPropagation();
  const newIndex = index + delta;
  if (newIndex < 0 || newIndex >= state.storyboard.length) return;

  const item = state.storyboard.splice(index, 1)[0];
  state.storyboard.splice(newIndex, 0, item);
  state.storyboard.forEach((s, i) => {
    s.scene = i + 1;
  });
  saveStoryboardCache();
  renderStoryboard();
}

function handleSceneDragStart(e, index) {
  draggedSceneIndex = index;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', index);
  e.currentTarget.classList.add('opacity-40', 'scale-95');
}

function handleSceneDragOver(e) {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const card = e.currentTarget;
  card.classList.add('border-cyan-400', 'ring-2', 'ring-cyan-400/50');
}

function handleSceneDragLeave(e) {
  e.currentTarget.classList.remove('border-cyan-400', 'ring-2', 'ring-cyan-400/50');
}

function handleSceneDrop(e, targetIndex) {
  e.preventDefault();
  e.currentTarget.classList.remove('border-cyan-400', 'ring-2', 'ring-cyan-400/50');
  if (draggedSceneIndex === null || draggedSceneIndex === targetIndex) return;

  const item = state.storyboard.splice(draggedSceneIndex, 1)[0];
  state.storyboard.splice(targetIndex, 0, item);
  state.storyboard.forEach((s, i) => {
    s.scene = i + 1;
  });
  draggedSceneIndex = null;
  saveStoryboardCache();
  renderStoryboard();
}

function handleSceneDragEnd(e) {
  draggedSceneIndex = null;
  document.querySelectorAll('.storyboard-card').forEach(el => {
    el.classList.remove('opacity-40', 'scale-95', 'border-cyan-400', 'ring-2', 'ring-cyan-400/50');
  });
}

function previewSceneVideo(index) {
  const item = state.storyboard[index];
  if (!item) return;
  const player = document.getElementById('video-player');
  if (player) {
    player.src = item.url;
    player.play().catch(() => {});
  }
  const dl = document.getElementById('video-download-btn');
  if (dl) dl.href = item.url;
}

function triggerDownload(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

async function mergeAndDownloadStoryboard() {
  if (!state.storyboard || state.storyboard.length === 0) {
    await customAlert('Không có phân cảnh nào trong chuỗi Storyboard để ghép.', 'Chưa có phân cảnh');
    return;
  }

  const btn = document.getElementById('btn-merge-storyboard');
  const btnText = document.getElementById('merge-btn-text');
  const originalText = btnText ? btnText.innerText : 'Ghép & Tải Toàn Bộ Phim';

  // If only 1 scene, download it directly
  if (state.storyboard.length === 1) {
    const singleUrl = state.storyboard[0].url;
    triggerDownload(singleUrl, `23zô AI_Scene_1_${Date.now()}.mp4`);
    return;
  }

  try {
    if (btn) btn.disabled = true;
    if (btnText) btnText.innerText = `Đang ghép ${state.storyboard.length} cảnh...`;

    const res = await fetch('/api/video/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video_urls: state.storyboard.map(s => s.url),
        output_category: 'videos',
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || 'Không thể ghép video.');
    }

    // Set player to preview full merged movie
    const player = document.getElementById('video-player');
    if (player && data.url) {
      player.src = data.url;
      player.play().catch(() => {});
      const dl = document.getElementById('video-download-btn');
      if (dl) dl.href = data.url;
    }

    // Automatically trigger browser download
    const filename = data.filename || `23zô AI_FullMovie_${state.storyboard.length}Scenes_${Date.now()}.mp4`;
    triggerDownload(data.url, filename);

    await customAlert(`🎬 Đã ghép thành công ${state.storyboard.length} phân cảnh thành 1 bộ phim hoàn chỉnh!\nTrình phát đang chiếu phim ghép và file đang được tự động tải về.`, 'Ghép phim thành công', 'success');
  } catch (err) {
    await customAlert('Lỗi ghép phim: ' + err.message, 'Lỗi ghép phim', 'error');
  } finally {
    if (btn) btn.disabled = false;
    if (btnText) btnText.innerText = originalText;
  }
}

function renderStoryboard() {
  const container = document.getElementById('storyboard-container');
  const list = document.getElementById('storyboard-list');
  const countEl = document.getElementById('storyboard-count');

  const statScenes = document.getElementById('stat-scenes');
  if (statScenes) statScenes.innerText = `${state.storyboard.length} cảnh`;

  if (state.storyboard.length === 0) {
    container.classList.add('hidden');
    return;
  }

  container.classList.remove('hidden');
  if (countEl) countEl.innerText = `· ${state.storyboard.length} cảnh liên kết`;
  list.innerHTML = '';

  state.storyboard.forEach((item, index) => {
    const card = document.createElement('div');
    card.draggable = true;
    card.dataset.index = index;
    card.ondragstart = (e) => handleSceneDragStart(e, index);
    card.ondragover = (e) => handleSceneDragOver(e);
    card.ondragleave = (e) => handleSceneDragLeave(e);
    card.ondrop = (e) => handleSceneDrop(e, index);
    card.ondragend = (e) => handleSceneDragEnd(e);

    const isFirst = index === 0;
    const isLast = index === state.storyboard.length - 1;

    card.className = 'storyboard-card shrink-0 w-52 p-2.5 rounded-xl bg-surface-900 hover:bg-surface-800 border border-cyan-500/30 text-left space-y-2 transition cursor-grab active:cursor-grabbing select-none group relative shadow-md';
    card.innerHTML = `
      <div class="flex items-center justify-between">
        <div class="flex items-center space-x-1.5">
          <span class="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-300">CẢNH #${item.scene}</span>
          ${item.duration ? `<span class="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-surface-800 text-cyan-300 border border-white/10">${item.duration}s</span>` : ''}
        </div>
        <div class="flex items-center space-x-1">
          ${!isFirst ? `
            <button type="button" title="Chuyển sang trái" onclick="moveScene(${index}, -1, event)" class="p-1 rounded hover:bg-surface-700 text-slate-400 hover:text-white transition">
              <i data-lucide="chevron-left" class="w-3.5 h-3.5"></i>
            </button>
          ` : ''}
          ${!isLast ? `
            <button type="button" title="Chuyển sang phải" onclick="moveScene(${index}, 1, event)" class="p-1 rounded hover:bg-surface-700 text-slate-400 hover:text-white transition">
              <i data-lucide="chevron-right" class="w-3.5 h-3.5"></i>
            </button>
          ` : ''}
          <button type="button" title="Xóa phân cảnh này" onclick="deleteScene(${index}, event)" class="p-1 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 transition">
            <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
          </button>
        </div>
      </div>
      <div onclick="previewSceneVideo(${index})" class="cursor-pointer space-y-1">
        <p class="text-[11px] text-slate-300 line-clamp-2 leading-tight">${escapeHtml(item.prompt || 'Không có mô tả')}</p>
        <div class="flex items-center space-x-1 text-[10px] text-cyan-400 group-hover:text-cyan-300">
          <i data-lucide="play" class="w-3 h-3 fill-current"></i>
          <span>Bấm để xem thử</span>
        </div>
      </div>
    `;
    list.appendChild(card);
  });
  lucide.createIcons();
}

// IMAGE GENERATION
async function generateImage() {
  const prompt = document.getElementById('image-prompt').value.trim();
  if (!prompt) {
    await customAlert('Vui lòng nhập mô tả bức ảnh.', 'Thiếu thông tin');
    return;
  }

  if (!canProceedWithAccount()) {
    openAuthModal();
    return;
  }

  const btn = document.getElementById('btn-generate-image');
  btn.disabled = true;

  document.getElementById('image-idle-state').classList.add('hidden');
  document.getElementById('image-result-container').classList.add('hidden');
  document.getElementById('image-loading-state').classList.remove('hidden');

  try {
    const payload = {
      prompt: prompt,
      image_paths: state.imageFiles.length > 0 ? state.imageFiles.map(img => img.local_path) : (state.imageFile ? [state.imageFile] : []),
      aspect_ratio: state.aspectRatio,
      output_category: 'images',
    };

    const res = await fetch('/api/image/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không thể tạo ảnh.');

    if (data.images && data.images.length > 0) {
      const imgUrl = data.images[0];
      state.lastGeneratedImageUrl = imgUrl;
      document.getElementById('image-result').src = imgUrl;
      document.getElementById('image-download-btn').href = imgUrl;

      document.getElementById('image-loading-state').classList.add('hidden');
      document.getElementById('image-result-container').classList.remove('hidden');
      loadDashboardAndGallery();
      sendTelegramNotification('image_done', `🎨 [23zô AI Studio] Đã vẽ xong Ảnh nghệ thuật mới.`);

      // Cập nhật lại Quota & Token live ngay sau khi tạo ảnh xong
      checkAuthStatus(true).catch(e => console.warn('Cập nhật quota thất bại:', e));
    } else {
      throw new Error('Không nhận được ảnh trả về.');
    }
  } catch (err) {
    await customAlert('Lỗi tạo ảnh: ' + err.message, 'Lỗi tạo ảnh', 'error');
    document.getElementById('image-loading-state').classList.add('hidden');
    document.getElementById('image-idle-state').classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
}

function useImageForVideo() {
  const prompt = document.getElementById('image-prompt').value.trim();
  switchTab('video');
  if (prompt) {
    document.getElementById('video-prompt').value = prompt;
  }
}

// CHAT ASSISTANT
let chatPendingImages = [];

function autoResizeChatInput(el) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
}

function renderChatPendingImages() {
  const wrap = document.getElementById('chat-pending-images');
  if (!wrap) return;
  if (!chatPendingImages.length) {
    wrap.innerHTML = '';
    wrap.classList.add('hidden');
    return;
  }
  wrap.classList.remove('hidden');
  wrap.innerHTML = chatPendingImages.map((img, idx) => `
    <div class="relative group w-16 h-16 rounded-lg overflow-hidden border border-[#3c3c3c] bg-[#1e1e1e] shrink-0">
      <img src="${img.url}" alt="${escapeHtml(img.name || 'image')}" class="w-full h-full object-cover">
      <button type="button" onclick="removeChatPendingImage(${idx})" class="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/80 text-white text-[10px] leading-none flex items-center justify-center hover:bg-rose-600 cursor-pointer" title="Xóa ảnh">×</button>
    </div>
  `).join('');
}

function removeChatPendingImage(idx) {
  chatPendingImages.splice(idx, 1);
  renderChatPendingImages();
}

async function handleChatImageSelect(files) {
  if (!files || !files.length) return;
  for (const file of Array.from(files)) {
    if (!file.type || !file.type.startsWith('image/')) continue;
    const fd = new FormData();
    fd.append('file', file, file.name || `pasted_${Date.now()}.png`);
    try {
      const res = await fetch('/api/upload', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Upload thất bại');
      chatPendingImages.push({
        url: data.url,
        local_path: data.local_path,
        name: data.filename || file.name,
      });
      renderChatPendingImages();
    } catch (err) {
      showToast('Không thể tải ảnh lên: ' + err.message, 'error');
    }
  }
}

function initChatInputEnhancements() {
  const input = document.getElementById('chat-input');
  if (!input) return;
  input.addEventListener('input', () => autoResizeChatInput(input));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendChatMessage(e);
    }
  });
  input.addEventListener('paste', (e) => {
    const items = e.clipboardData && e.clipboardData.items ? Array.from(e.clipboardData.items) : [];
    const imageFiles = items
      .filter(it => it.kind === 'file' && it.type.startsWith('image/'))
      .map(it => it.getAsFile())
      .filter(Boolean);
    if (imageFiles.length > 0) {
      e._chatPasteHandled = true;
      e.preventDefault();
      e.stopPropagation();
      handleChatImageSelect(imageFiles);
    }
  });
}

async function sendChatMessage(e) {
  if (e) e.preventDefault();
  const input = document.getElementById('chat-input');
  const rawText = input ? input.value.trim() : '';
  const attached = [...chatPendingImages];
  if (!rawText && attached.length === 0) return;
  const text = rawText || 'Phân tích hoặc hỗ trợ tôi với các ảnh đính kèm.';

  if (!canProceedWithAccount()) {
    openAuthModal();
    return;
  }

  const container = document.getElementById('chat-messages');

  const imgsHtml = attached.length > 0
    ? `<div class="flex flex-wrap gap-2 mb-2">${attached.map(im => `<img src="${im.url}" class="max-h-36 rounded-lg border border-white/20 object-cover">`).join('')}</div>`
    : '';

  const userBubble = document.createElement('div');
  userBubble.className = 'flex items-start justify-end space-x-3';
  userBubble.innerHTML = `
    <div class="bg-gradient-to-r from-sky-500 to-blue-600 rounded-2xl rounded-tr-none p-3.5 max-w-xl text-sm text-white shadow shadow-sky-600/25">
      ${imgsHtml}
      <div class="whitespace-pre-wrap leading-relaxed">${escapeHtml(text)}</div>
    </div>
    <div class="w-8 h-8 rounded-xl bg-surface-700 text-slate-300 flex items-center justify-center shrink-0 border border-white/10">
      <i data-lucide="user" class="w-4 h-4"></i>
    </div>
  `;
  container.appendChild(userBubble);
  if (input) {
    input.value = '';
    input.style.height = 'auto';
  }
  chatPendingImages = [];
  renderChatPendingImages();
  container.scrollTop = container.scrollHeight;
  lucide.createIcons();

  const typingBubble = document.createElement('div');
  typingBubble.className = 'flex items-start space-x-3';
  typingBubble.innerHTML = `
    <div class="w-8 h-8 rounded-xl bg-sky-500/20 text-sky-400 flex items-center justify-center shrink-0 border border-sky-400/30">
      <i data-lucide="sparkles" class="w-4 h-4"></i>
    </div>
    <div class="bg-surface-800 border border-white/[0.06] rounded-2xl rounded-tl-none p-3.5 max-w-xl text-sm text-slate-400 flex items-center space-x-2">
      <span class="w-2 h-2 rounded-full bg-sky-400 animate-ping"></span>
      <span>23zô AI đang biên kịch...</span>
    </div>
  `;
  container.appendChild(typingBubble);
  container.scrollTop = container.scrollHeight;
  lucide.createIcons();

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: text,
        image_paths: attached.map(im => im.local_path || im.url),
        session_id: state.chatSessionId,
      }),
    });
    const data = await res.json();
    typingBubble.remove();

    if (!res.ok) throw new Error(data.detail || 'Lỗi kết nối.');
    if (data.session_id) state.chatSessionId = data.session_id;

    renderChatAssistantBubble(container, data.reply, data.images || [], data.videos || []);
    container.scrollTop = container.scrollHeight;
    lucide.createIcons();
  } catch (err) {
    typingBubble.remove();
    const errorBubble = document.createElement('div');
    errorBubble.className = 'text-xs text-rose-400 p-2 text-center';
    errorBubble.innerText = 'Lỗi: ' + err.message;
    container.appendChild(errorBubble);
  }
}

let _chatHistoryLoaded = false;

function renderChatUserBubble(container, text, images = []) {
  const imgsHtml = images.length > 0
    ? `<div class="flex flex-wrap gap-2 mb-2">${images.map(u => `<img src="${u}" onclick="openImagePreviewModal('${u}', 'Ảnh đã gửi')" class="max-h-44 rounded-lg border border-white/20 object-cover cursor-pointer">`).join('')}</div>`
    : '';
  const userBubble = document.createElement('div');
  userBubble.className = 'flex items-start justify-end space-x-3';
  userBubble.innerHTML = `
    <div class="bg-gradient-to-r from-sky-500 to-blue-600 rounded-2xl rounded-tr-none p-3.5 max-w-xl text-sm text-white shadow shadow-sky-600/25">
      ${imgsHtml}
      ${text ? `<div class="whitespace-pre-wrap leading-relaxed">${escapeHtml(text)}</div>` : ''}
    </div>
    <div class="w-8 h-8 rounded-xl bg-surface-700 text-slate-300 flex items-center justify-center shrink-0 border border-white/10">
      <i data-lucide="user" class="w-4 h-4"></i>
    </div>
  `;
  container.appendChild(userBubble);
}

function formatChatMarkdown(rawText) {
  let html = escapeHtml(String(rawText || ''));
  // Fenced code blocks
  html = html.replace(/```(?:\w+)?\n?([\s\S]*?)```/g, (_, code) =>
    `<pre class="my-2 p-3 rounded-xl bg-[#141414] border border-white/10 text-xs font-mono text-slate-200 overflow-x-auto whitespace-pre">${code.trim()}</pre>`
  );
  // Inline code
  html = html.replace(/`([^`\n]+)`/g, '<code class="px-1.5 py-0.5 rounded bg-[#141414] text-sky-300 font-mono text-xs border border-white/10">$1</code>');
  // Headings
  html = html.replace(/^### (.+)$/gm, '<div class="font-bold text-sm text-white mt-2 mb-1">$1</div>');
  html = html.replace(/^## (.+)$/gm, '<div class="font-bold text-base text-white mt-2 mb-1">$1</div>');
  html = html.replace(/^# (.+)$/gm, '<div class="font-extrabold text-base text-white mt-2 mb-1">$1</div>');
  // Bold & italic
  html = html.replace(/\*\*([^*\n]+)\*\*/g, '<strong class="font-bold text-white">$1</strong>');
  html = html.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em class="italic text-slate-300">$2</em>');
  // Bullet points
  html = html.replace(/^- (.+)$/gm, '<div class="flex items-start space-x-2 pl-1"><span class="text-sky-400 mt-0.5">•</span><span class="flex-1">$1</span></div>');
  // Line breaks
  html = html.replace(/\n/g, '<br>');
  return html;
}

function selectChatImageOption(index, imageUrl) {
  const input = document.getElementById('chat-input');
  if (!input) return;
  input.value = `Mình chọn mẫu số ${index + 1} nhé!`;
  sendChatMessage();
}

function renderChatAssistantBubble(container, replyText, images = [], videos = []) {
  const hasMultipleChoices = images.length >= 2;
  const imgsHtml = images.length > 0
    ? `<div class="grid ${hasMultipleChoices ? 'grid-cols-2' : 'grid-cols-1'} gap-2.5 pt-1">${images.map((u, idx) => `
        <div class="relative group rounded-xl overflow-hidden border border-white/10 bg-black/20 flex flex-col">
          <div class="relative">
            <img src="${u}" onclick="openImagePreviewModal('${u}', 'Ảnh từ 23zô AI Chat')" class="w-full max-h-64 rounded-t-xl object-contain bg-white/5 cursor-pointer">
            ${hasMultipleChoices ? `<span class="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-black/75 text-white text-[11px] font-bold border border-white/20">#${idx + 1}</span>` : ''}
            <a href="${u}" download class="absolute bottom-1.5 right-1.5 px-2 py-1 rounded-md bg-black/75 text-white text-[10px] font-semibold opacity-0 group-hover:opacity-100 transition">Tải về</a>
          </div>
          ${hasMultipleChoices ? `
            <button type="button" onclick="selectChatImageOption(${idx}, '${escapeHtml(u)}')" class="w-full py-1.5 px-2.5 bg-[#0078d4]/20 hover:bg-[#0078d4] text-[#38bdf8] hover:text-white text-xs font-bold border-t border-white/10 transition flex items-center justify-center space-x-1 cursor-pointer">
              <i data-lucide="check-circle-2" class="w-3.5 h-3.5"></i>
              <span>Chọn mẫu #${idx + 1}</span>
            </button>
          ` : ''}
        </div>
      `).join('')}</div>`
    : '';
  const vidsHtml = videos.length > 0
    ? `<div class="space-y-2 pt-1">${videos.map(u => `<video src="${u}" controls playsinline class="w-full max-h-64 rounded-xl bg-black border border-white/10"></video>`).join('')}</div>`
    : '';

  const botBubble = document.createElement('div');
  botBubble.className = 'flex items-start space-x-3';
  botBubble.innerHTML = `
    <div class="w-8 h-8 rounded-xl bg-indigo-600/20 text-indigo-400 flex items-center justify-center shrink-0 border border-indigo-500/30">
      <i data-lucide="sparkles" class="w-4 h-4"></i>
    </div>
    <div class="bg-surface-800 border border-white/[0.06] rounded-2xl rounded-tl-none p-4 max-w-2xl text-sm text-slate-200 space-y-3">
      ${replyText ? `<div class="leading-relaxed space-y-1">${formatChatMarkdown(replyText)}</div>` : ''}
      ${imgsHtml}
      ${vidsHtml}
    </div>
  `;
  container.appendChild(botBubble);
}

async function loadChatHistory(force = false) {
  if (_chatHistoryLoaded && !force) return;
  const container = document.getElementById('chat-messages');
  if (!container) return;
  try {
    const res = await fetch('/api/chat/history?limit=60');
    if (!res.ok) return;
    const data = await res.json();
    _chatHistoryLoaded = true;
    if (data.session_id) state.chatSessionId = data.session_id;
    const msgs = Array.isArray(data.messages) ? data.messages : [];
    if (msgs.length === 0) return;

    container.innerHTML = '';
    for (const m of msgs) {
      if (m.role === 'user') {
        renderChatUserBubble(container, m.text || '', m.images || []);
      } else {
        renderChatAssistantBubble(container, m.text || '', m.images || [], m.videos || []);
      }
    }
    container.scrollTop = container.scrollHeight;
    if (window.lucide) lucide.createIcons();
  } catch (err) {
    console.warn('loadChatHistory failed:', err);
  }
}

function clearChat() {
  state.chatSessionId = null;
  document.getElementById('chat-messages').innerHTML = `
    <div class="flex items-start space-x-3">
      <div class="w-8 h-8 rounded-xl bg-indigo-600/20 text-indigo-400 flex items-center justify-center shrink-0 border border-indigo-500/30">
        <i data-lucide="sparkles" class="w-4 h-4"></i>
      </div>
      <div class="bg-surface-800 border border-white/[0.06] rounded-2xl rounded-tl-none p-4 max-w-2xl text-sm text-slate-200 leading-relaxed">
        Cuộc trò chuyện đã được làm mới. Hãy nhập ý tưởng kịch bản của bạn!
      </div>
    </div>
  `;
  lucide.createIcons();
}

function useAsVideoPrompt(text) {
  switchTab('video');
  document.getElementById('video-prompt').value = text;
}

function useAsImagePrompt(text) {
  switchTab('image');
  document.getElementById('image-prompt').value = text;
}

// DASHBOARD & GALLERY
async function loadDashboardAndGallery() {
  try {
    const res = await fetch('/api/gallery');
    const data = await res.json();
    state.galleryItems = data.items || [];
    state.galleryMovies = data.movies || [];
    state.galleryCounts = data.counts || {};

    // Update Stats
    if (data.stats) {
      document.getElementById('stat-videos').innerText = data.stats.videos;
      document.getElementById('stat-images').innerText = data.stats.images;
      document.getElementById('stat-storage').innerText = `${data.stats.storage_mb} MB`;
      document.getElementById('sidebar-gallery-count').innerText = data.stats.total;
    }

    updateGalleryFilterBadges();
    renderDashboardRecent();
    renderDashboardVideos();
    if (state.currentTab === 'gallery') {
      renderGalleryGrid();
    }
  } catch (err) {
    console.error('Lỗi tải dữ liệu:', err);
  }
}

function updateGalleryFilterBadges() {
  const counts = state.galleryCounts || {};
  const labels = {
    all: 'Tất cả',
    movie: 'Phim',
    video: 'Video',
    image: 'Ảnh',
    character: 'Nhân vật',
    chat: 'Chat',
    upload: 'Upload',
  };
  Object.entries(labels).forEach(([key, label]) => {
    const btn = document.getElementById(`gfilter-${key}`);
    if (!btn) return;
    const n = counts[key];
    btn.innerText = typeof n === 'number' ? `${label} (${n})` : label;
  });
}

function loadGallery() {
  loadDashboardAndGallery();
}

function filterGallery(filterType) {
  state.galleryFilter = filterType;
  ['all', 'movie', 'video', 'image', 'character', 'chat', 'upload'].forEach(f => {
    const btn = document.getElementById(`gfilter-${f}`);
    if (!btn) return;
    if (f === filterType) {
      btn.className = 'gfilter-btn px-3 py-1.5 rounded-lg text-xs font-semibold bg-sky-600 text-white shadow-sm shadow-sky-600/30 cursor-pointer';
    } else {
      btn.className = 'gfilter-btn px-3 py-1.5 rounded-lg text-xs font-semibold bg-surface-800 text-slate-300 hover:text-white cursor-pointer';
    }
  });
  renderGalleryGrid();
}

// ==================== DASHBOARD LAZY SCROLL FEED ====================
let dashboardObserver = null;

function filterDashboard(filterType) {
  state.dashboardFilter = filterType;
  ['all', 'video', 'image'].forEach(f => {
    const btn = document.getElementById(`dbfilter-${f}`);
    if (!btn) return;
    if (f === filterType) {
      btn.className = 'dbfilter-btn px-3 py-1.5 rounded-lg text-xs font-semibold bg-sky-600 text-white shadow-sm shadow-sky-600/30 transition';
    } else {
      btn.className = 'dbfilter-btn px-3 py-1.5 rounded-lg text-xs font-semibold bg-surface-800 text-slate-300 hover:text-white transition';
    }
  });
  renderDashboardLazy(true);
}

function getFilteredDashboardItems() {
  return state.galleryItems.filter(it =>
    state.dashboardFilter === 'all' ? true : it.type === state.dashboardFilter
  );
}

function renderDashboardLazy(reset = false) {
  const grid = document.getElementById('dashboard-recent-grid');
  const counter = document.getElementById('dashboard-items-counter');
  const spinner = document.getElementById('dashboard-lazy-spinner');
  const endEl = document.getElementById('dashboard-lazy-end');
  if (!grid) return;

  const items = getFilteredDashboardItems();

  if (counter) {
    counter.innerText = `· ${items.length} tác phẩm`;
  }

  if (reset) {
    state.dashboardRenderedCount = 0;
    grid.innerHTML = '';
  }

  if (items.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full py-12 text-center text-slate-500 text-xs space-y-2">
        <i data-lucide="film" class="w-8 h-8 mx-auto text-slate-600"></i>
        <p>Chưa có sản phẩm nào trong danh mục này.</p>
      </div>
    `;
    if (spinner) spinner.classList.add('hidden');
    if (endEl) endEl.classList.add('hidden');
    lucide.createIcons();
    return;
  }

  const nextCount = Math.min(items.length, state.dashboardRenderedCount + state.dashboardPageSize);
  const chunk = items.slice(state.dashboardRenderedCount, nextCount);

  chunk.forEach(item => {
    grid.appendChild(createMediaCard(item));
  });

  state.dashboardRenderedCount = nextCount;
  lucide.createIcons();

  if (state.dashboardRenderedCount >= items.length) {
    if (spinner) spinner.classList.add('hidden');
    if (endEl) endEl.classList.remove('hidden');
  } else {
    if (endEl) endEl.classList.add('hidden');
    if (spinner) spinner.classList.add('hidden');
  }
}

function loadMoreDashboardItems() {
  if (state.dashboardLoadingMore) return;
  const items = getFilteredDashboardItems();
  if (state.dashboardRenderedCount >= items.length) return;

  state.dashboardLoadingMore = true;
  const spinner = document.getElementById('dashboard-lazy-spinner');
  if (spinner) spinner.classList.remove('hidden');

  setTimeout(() => {
    renderDashboardLazy(false);
    state.dashboardLoadingMore = false;
  }, 250);
}

function setupDashboardLazyScroll() {
  const sentinel = document.getElementById('dashboard-lazy-sentinel');
  const scrollContainer = document.querySelector('main');

  if (sentinel && 'IntersectionObserver' in window) {
    dashboardObserver = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting && state.currentTab === 'dashboard') {
          loadMoreDashboardItems();
        }
      });
    }, {
      root: scrollContainer,
      rootMargin: '120px',
      threshold: 0.1,
    });
    dashboardObserver.observe(sentinel);
  }

  // Fallback scroll listener on main container
  if (scrollContainer) {
    scrollContainer.addEventListener('scroll', () => {
      if (state.currentTab !== 'dashboard') return;
      const threshold = 180;
      if (scrollContainer.scrollHeight - scrollContainer.scrollTop - scrollContainer.clientHeight <= threshold) {
        loadMoreDashboardItems();
      }
    });
  }
}

function formatDurationCompact(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return `${s} giây`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${m} phút ${rem} giây` : `${m} phút`;
}

let _movieViewMode = 'hub';
let _movieHubVisibleCount = 12;
const MOVIE_HUB_BATCH_SIZE = 12;
let _movieHubObserver = null;

function renderMovieCardHtml(p, options = {}) {
  const showDelete = Boolean(options.showDelete);
  const rendered = p.rendered_count || 0;
  const totalScenes = p.scene_count || 0;
  const totalDur = p.total_duration_sec || 0;
  const renderedDur = p.rendered_duration_sec || 0;
  const durSec = renderedDur > 0 ? renderedDur : totalDur;
  const durText = durSec > 0 ? formatDurationCompact(durSec) : '';
  const isCompleted = totalScenes > 0 && rendered === totalScenes;
  const thumbSrc = p.thumbnail_url
    ? (p.thumbnail_url.endsWith('.mp4')
        ? `/api/video/thumbnail?url=${encodeURIComponent(p.thumbnail_url)}`
        : p.thumbnail_url)
    : '';
  const thumbHtml = thumbSrc
    ? `<img src="${escapeHtml(thumbSrc)}" loading="lazy" decoding="async" alt="${escapeHtml(p.title || 'Phim')}" onerror="this.style.display='none'" class="w-full h-full object-cover group-hover:scale-105 transition duration-300">`
    : `<div class="w-full h-full bg-[#1e1e1e] flex items-center justify-center text-[#38bdf8]/70">
         <i data-lucide="clapperboard" class="w-8 h-8"></i>
       </div>`;

  const charPalette = ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#f472b6', '#fb7185', '#2dd4bf'];
  const rawDetail = Array.isArray(p.characters_detail) && p.characters_detail.length > 0
    ? p.characters_detail
    : (Array.isArray(p.characters_summary) ? p.characters_summary.map(n => ({ name: n, color: '', avatar_url: null })) : []);
  const totalChars = p.character_count || rawDetail.length;
  const visibleChars = rawDetail.slice(0, 4);
  const extraChars = Math.max(0, totalChars - visibleChars.length);
  const charsHtml = visibleChars.length > 0
    ? `<div class="flex flex-wrap items-center gap-1.5 pt-0.5">
         ${visibleChars.map((ch, idx) => {
           const hex = (ch.color && /^#[0-9a-fA-F]{6}$/.test(ch.color)) ? ch.color : charPalette[idx % charPalette.length];
           const avatar = ch.avatar_url
             ? `<img src="${escapeHtml(ch.avatar_url)}" loading="lazy" decoding="async" alt="${escapeHtml(ch.name)}" onerror="this.style.display='none'" class="w-4 h-4 rounded-full object-cover shrink-0 border border-white/25">`
             : `<span class="w-2 h-2 rounded-full shrink-0" style="background:${hex}"></span>`;
           return `<span class="inline-flex items-center space-x-1 text-[10px] font-medium pl-1 pr-2 py-0.5 rounded-full" style="background:${hex}1f; border:1px solid ${hex}55; color:${hex}">
             ${avatar}
             <span class="truncate max-w-[95px]">${escapeHtml(ch.name)}</span>
           </span>`;
         }).join('')}
         ${extraChars > 0 ? `<span class="text-[10px] px-1.5 py-0.5 rounded-full bg-sky-500/15 border border-sky-400/25 text-sky-300 font-semibold">+${extraChars}</span>` : ''}
       </div>`
    : '';
  const loglineHtml = p.logline
    ? `<p class="text-[11px] text-slate-400 leading-relaxed line-clamp-2">${escapeHtml(p.logline)}</p>`
    : '';

  return `
    <div onclick="openMovieFromDashboard('${escapeHtml(p.id)}')" class="glass-card rounded-2xl overflow-hidden shadow-lg group hover:border-sky-400/40 transition cursor-pointer flex flex-col">
      <div class="aspect-video bg-black/60 flex items-center justify-center overflow-hidden relative shrink-0">
        ${thumbHtml}
        <button type="button" onclick="event.stopPropagation(); openMovieCoverModal('${escapeHtml(p.id)}')" title="Chọn hoặc tạo ảnh đại diện phim" class="absolute top-2 left-2 p-1.5 rounded-lg bg-black/70 hover:bg-black/90 border border-white/15 text-slate-200 hover:text-amber-300 opacity-85 group-hover:opacity-100 transition cursor-pointer">
          <i data-lucide="image" class="w-3.5 h-3.5"></i>
        </button>
        <div class="absolute top-2 right-2 flex items-center space-x-1">
          <span class="text-[10px] px-2 py-0.5 rounded bg-black/75 border border-white/10 text-slate-200 font-semibold">${escapeHtml(p.aspectRatio || '16:9')}</span>
          ${showDelete ? `<button type="button" onclick="deleteMovieProject('${escapeHtml(p.id)}', event)" title="Xoá phim này" class="p-1 rounded bg-black/75 hover:bg-rose-600/90 border border-white/15 text-slate-200 hover:text-white opacity-0 group-hover:opacity-100 transition cursor-pointer"><i data-lucide="trash-2" class="w-3 h-3"></i></button>` : ''}
        </div>
      </div>
      <div class="p-3.5 flex-1 flex flex-col justify-between gap-2.5">
        <div class="space-y-1.5">
          <div class="font-bold text-[13px] text-white leading-snug break-words">${escapeHtml(p.title || 'Phim chưa đặt tên')}</div>
          ${loglineHtml}
          ${charsHtml}
        </div>
        <div class="flex items-center justify-between pt-2 border-t border-white/[0.06] text-[11px]">
          <div class="flex items-center space-x-1.5 min-w-0">
            <span class="${isCompleted ? 'text-emerald-400' : 'text-sky-400'} font-semibold">${rendered}/${totalScenes} cảnh</span>
            ${durText ? `<span class="text-slate-500">•</span><span class="text-slate-300 font-medium" title="Thời lượng phim">${durText}</span>` : ''}
          </div>
          ${p.merged_video_url
            ? `<button type="button" onclick="event.stopPropagation(); openMergedMoviePlayer('${escapeHtml(p.merged_video_url)}', '${escapeHtml(p.title || 'Phim')}')" class="px-3 py-1.5 rounded-lg bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-white font-bold shadow-md shadow-emerald-500/25 flex items-center space-x-1.5 transition cursor-pointer">
                 <i data-lucide="play" class="w-3 h-3 fill-current"></i>
                 <span>Xem phim</span>
               </button>`
            : `<span class="text-slate-400 group-hover:text-white transition font-medium">Mở phim</span>`
          }
        </div>
      </div>
    </div>
  `;
}

function renderDashboardMovies() {
  const grid = document.getElementById('dashboard-movies-grid');
  if (!grid) return;

  const movies = (movieProjectsState.list || []).slice(0, 4);
  if (movies.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full py-8 text-center text-slate-500 text-xs glass-card rounded-2xl">
        Chưa có dự án phim nào. Bấm <button type="button" onclick="switchTab('movie'); createNewMovieProject(true);" class="text-sky-400 hover:underline font-semibold cursor-pointer">Tạo Phim AI</button> để bắt đầu!
      </div>
    `;
    return;
  }

  grid.innerHTML = movies.map(p => renderMovieCardHtml(p, { showDelete: false })).join('');
  if (window.lucide) lucide.createIcons();
}

function _getFilteredMovieHubList() {
  const q = (document.getElementById('movie-hub-search')?.value || '').trim().toLowerCase();
  const list = movieProjectsState.list || [];
  if (!q) return list;
  return list.filter(p => {
    const title = (p.title || '').toLowerCase();
    const logline = (p.logline || '').toLowerCase();
    const chars = (p.characters_summary || []).join(' ').toLowerCase();
    return title.includes(q) || logline.includes(q) || chars.includes(q);
  });
}

function renderMovieHubGrid(resetCount = false) {
  const grid = document.getElementById('movie-hub-grid');
  const countEl = document.getElementById('movie-hub-count');
  const statusEl = document.getElementById('movie-hub-lazy-status');
  if (!grid) return;

  if (resetCount) {
    _movieHubVisibleCount = MOVIE_HUB_BATCH_SIZE;
  }

  const filtered = _getFilteredMovieHubList();
  if (countEl) {
    countEl.innerText = `${filtered.length} phim`;
  }

  if (filtered.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full py-12 text-center glass-card rounded-2xl space-y-3">
        <p class="text-xs text-slate-400">Không tìm thấy dự án phim nào phù hợp.</p>
        <button type="button" onclick="createNewMovieProject(true)" class="px-4 py-2 bg-[#0078d4] hover:bg-[#1f8ad2] text-white rounded-lg text-xs font-bold inline-flex items-center space-x-1.5 cursor-pointer">
          <i data-lucide="plus" class="w-4 h-4"></i>
          <span>Tạo Phim Mới</span>
        </button>
      </div>
    `;
    if (statusEl) statusEl.innerText = '';
    if (window.lucide) lucide.createIcons();
    return;
  }

  const visible = filtered.slice(0, _movieHubVisibleCount);
  grid.innerHTML = visible.map(p => renderMovieCardHtml(p, { showDelete: true })).join('');

  if (statusEl) {
    if (visible.length < filtered.length) {
      statusEl.innerText = `Đang hiện ${visible.length}/${filtered.length} phim — cuộn xuống để xem thêm...`;
    } else {
      statusEl.innerText = `Đã hiển thị tất cả ${filtered.length} phim`;
    }
  }
  if (window.lucide) lucide.createIcons();
}

function loadMoreMovieHubCards() {
  if (state.currentTab !== 'movie' || _movieViewMode !== 'hub') return;
  const filtered = _getFilteredMovieHubList();
  if (_movieHubVisibleCount >= filtered.length) return;
  _movieHubVisibleCount = Math.min(filtered.length, _movieHubVisibleCount + MOVIE_HUB_BATCH_SIZE);
  renderMovieHubGrid(false);
}

function setupMovieHubLazyScroll() {
  const sentinel = document.getElementById('movie-hub-lazy-sentinel');
  const scrollContainer = document.querySelector('main');

  if (sentinel && 'IntersectionObserver' in window) {
    _movieHubObserver = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting && state.currentTab === 'movie' && _movieViewMode === 'hub') {
          loadMoreMovieHubCards();
        }
      });
    }, {
      root: scrollContainer,
      rootMargin: '160px',
      threshold: 0.05,
    });
    _movieHubObserver.observe(sentinel);
  }

  if (scrollContainer) {
    scrollContainer.addEventListener('scroll', () => {
      if (state.currentTab !== 'movie' || _movieViewMode !== 'hub') return;
      if (scrollContainer.scrollHeight - scrollContainer.scrollTop - scrollContainer.clientHeight <= 200) {
        loadMoreMovieHubCards();
      }
    });
  }
}

function showMovieHub(updateUrl = true) {
  _movieViewMode = 'hub';
  document.getElementById('movie-hub-view')?.classList.remove('hidden');
  document.getElementById('movie-editor-view')?.classList.add('hidden');
  renderMovieHubGrid(true);
  if (updateUrl) {
    updateUrlParams();
  }
  if (window.lucide) lucide.createIcons();
}

async function showMovieEditor(projectId = null) {
  _movieViewMode = 'detail';
  document.getElementById('movie-hub-view')?.classList.add('hidden');
  document.getElementById('movie-editor-view')?.classList.remove('hidden');
  if (projectId) {
    await switchMovieProject(projectId, true);
  } else {
    renderMovieCharacters();
    renderMovieScenes();
    renderCharacterLegend();
    renderMovieProjectsRibbon();
    updateMovieActiveDisplay();
    updateUrlParams();
  }
  healMovieCharactersCache().then(() => {
    if (isAutoDrawCharactersEnabled()) {
      const charsNeedingImages = (movieState.characters || []).filter(
        c => !c._isGenerating && (!c.images || c.images.length === 0)
      );
      if (charsNeedingImages.length > 0) {
        autoGenerateMissingCharacterPortraits(charsNeedingImages);
      }
    }
  });
  if (window.lucide) lucide.createIcons();
}

function openMovieFromDashboard(projectId) {
  if (state.currentTab !== 'movie') {
    switchTab('movie', false);
  }
  showMovieEditor(projectId || null);
}

function renderDashboardVideos() {
  const grid = document.getElementById('dashboard-videos-grid');
  if (!grid) return;

  const videos = (state.galleryItems || []).filter(it => it.type === 'video').slice(0, 4);
  if (videos.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full py-8 text-center text-slate-500 text-xs glass-card rounded-2xl">
        Chưa có video nào được tạo.
      </div>
    `;
    return;
  }

  grid.innerHTML = '';
  videos.forEach(item => {
    grid.appendChild(createMediaCard(item));
  });
  if (window.lucide) lucide.createIcons();
}

function renderDashboardRecent() {
  renderDashboardLazy(true);
}

let _galleryRenderedCount = 0;
const GALLERY_PAGE_SIZE = 36;

function renderGalleryGrid(reset = true) {
  const grid = document.getElementById('gallery-grid');
  if (!grid) return;

  const f = state.galleryFilter || 'all';
  let items = [];
  if (f === 'movie') {
    items = (state.galleryMovies || []).slice();
  } else if (f === 'all') {
    const movies = state.galleryMovies || [];
    const media = (state.galleryItems || []).filter(it => it.category !== 'movie');
    items = [...movies, ...media];
  } else {
    items = (state.galleryItems || []).filter(it => it.category === f);
  }

  if (items.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full py-16 text-center text-slate-500 space-y-2">
        <i data-lucide="film" class="w-10 h-10 mx-auto text-slate-600"></i>
        <p class="text-sm">Chưa có tác phẩm nào trong danh mục này.</p>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  if (reset) {
    _galleryRenderedCount = 0;
    grid.innerHTML = '';
  } else {
    const oldBtn = document.getElementById('gallery-load-more-wrap');
    if (oldBtn) oldBtn.remove();
  }

  const nextCount = Math.min(items.length, _galleryRenderedCount + GALLERY_PAGE_SIZE);
  const chunk = items.slice(_galleryRenderedCount, nextCount);
  chunk.forEach(item => {
    grid.appendChild(item.type === 'movie' ? createMovieGalleryCard(item) : createMediaCard(item));
  });
  _galleryRenderedCount = nextCount;

  if (_galleryRenderedCount < items.length) {
    const moreWrap = document.createElement('div');
    moreWrap.id = 'gallery-load-more-wrap';
    moreWrap.className = 'col-span-full flex justify-center pt-4';
    moreWrap.innerHTML = `
      <button type="button" onclick="renderGalleryGrid(false)" class="px-5 py-2 rounded-xl bg-surface-800 hover:bg-surface-700 text-xs font-semibold text-slate-200 border border-white/10 transition cursor-pointer">
        Tải thêm (${_galleryRenderedCount}/${items.length})
      </button>
    `;
    grid.appendChild(moreWrap);
  }
  lucide.createIcons();
}

function playMediaCardVideo(btn, url) {
  const container = btn?.parentElement;
  if (!container) return;
  container.innerHTML = `<video src="${escapeHtml(url)}" class="w-full h-full object-contain bg-black" controls autoplay playsinline></video>`;
}

function createMediaCard(item) {
  const card = document.createElement('div');
  card.className = 'glass-card rounded-2xl overflow-hidden shadow-lg group hover:border-sky-400/40 transition flex flex-col justify-between';

  const mediaHtml = item.type === 'video'
    ? `<div class="aspect-video bg-black flex items-center justify-center relative overflow-hidden">
         <img src="/api/video/thumbnail?url=${encodeURIComponent(item.url)}" loading="lazy" decoding="async" alt="${escapeHtml(item.name || 'Video')}" onerror="this.style.display='none'" class="w-full h-full object-cover">
         <button type="button" onclick="playMediaCardVideo(this, '${escapeHtml(item.url)}')" title="Phát video" class="absolute inset-0 flex items-center justify-center bg-black/25 hover:bg-black/40 transition cursor-pointer group/play">
           <span class="w-11 h-11 rounded-full bg-black/70 border border-white/25 flex items-center justify-center text-white group-hover/play:scale-110 transition shadow-lg">
             <i data-lucide="play" class="w-5 h-5 fill-current ml-0.5"></i>
           </span>
         </button>
       </div>`
    : `<div class="aspect-video bg-black/50 flex items-center justify-center overflow-hidden">
         <img src="${item.url}" loading="lazy" decoding="async" class="w-full h-full object-cover group-hover:scale-105 transition duration-300">
       </div>`;

  const catLabels = {
    movie: 'Phim',
    video: 'Video',
    image: 'Ảnh',
    character: 'Nhân vật',
    chat: 'Chat',
    upload: 'Upload',
  };
  const catText = catLabels[item.category] || (item.type === 'video' ? 'Video' : 'Ảnh');

  card.innerHTML = `
    ${mediaHtml}
    <div class="p-3.5 space-y-2">
      <div class="flex items-center justify-between text-xs gap-2">
        <span class="font-semibold text-slate-200 truncate" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
        <span class="text-slate-400 text-[10px] shrink-0">${item.size_mb} MB</span>
      </div>
      <div class="flex items-center justify-between pt-1 gap-1.5 flex-wrap">
        <span class="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-md ${
          item.type === 'video' ? 'bg-sky-500/20 text-sky-300 border border-sky-500/30' : 'bg-teal-500/20 text-teal-300 border border-teal-500/30'
        }">
          ${catText}
        </span>
        <div class="flex items-center space-x-1.5">
          <button onclick="openGallerySyncModal({ item_type: 'media', url: '${escapeHtml(item.url)}', title: '${escapeHtml(item.name)}' })" type="button" title="Đồng bộ sang không gian khác" class="px-2 py-1 rounded-lg bg-[#0078d4]/20 hover:bg-[#0078d4] text-[#38bdf8] hover:text-white border border-[#0078d4]/40 text-xs font-semibold flex items-center space-x-1 transition cursor-pointer">
            <i data-lucide="folder-sync" class="w-3 h-3"></i>
            <span>Đồng bộ</span>
          </button>
          ${item.type === 'video' ? `
            <button onclick="continueFromVideoUrl('${escapeHtml(item.url)}')" type="button" title="Tạo cảnh nối tiếp từ video này" class="px-2 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 text-xs font-semibold flex items-center space-x-1 transition cursor-pointer">
              <i data-lucide="link-2" class="w-3 h-3"></i>
              <span>Nối tiếp</span>
            </button>
          ` : ''}
          <a href="${escapeHtml(item.url)}" download class="px-2 py-1 rounded-lg bg-surface-700 hover:bg-surface-600 text-slate-200 text-xs font-medium flex items-center space-x-1 transition" title="Tải về">
            <i data-lucide="download" class="w-3 h-3"></i>
          </a>
        </div>
      </div>
    </div>
  `;
  return card;
}

function createMovieGalleryCard(mov) {
  const card = document.createElement('div');
  card.className = 'glass-card rounded-2xl overflow-hidden shadow-lg group hover:border-amber-400/40 transition flex flex-col justify-between';
  const thumbHtml = mov.cover_image_url
    ? `<img src="${escapeHtml(mov.cover_image_url)}" loading="lazy" decoding="async" class="w-full h-full object-cover group-hover:scale-105 transition duration-300">`
    : mov.merged_video_url
      ? `<img src="/api/video/thumbnail?url=${encodeURIComponent(mov.merged_video_url)}" loading="lazy" decoding="async" class="w-full h-full object-cover">`
      : `<div class="w-full h-full flex items-center justify-center bg-[#181b20] text-amber-400/60"><i data-lucide="film" class="w-10 h-10"></i></div>`;

  card.innerHTML = `
    <div class="aspect-video bg-black/50 relative overflow-hidden">
      ${thumbHtml}
      <span class="absolute top-2 left-2 text-[10px] font-bold px-2 py-0.5 rounded-md bg-amber-500/90 text-slate-950 shadow">PHIM (${mov.rendered_count}/${mov.scene_count} cảnh)</span>
    </div>
    <div class="p-3.5 space-y-2">
      <div class="flex items-center justify-between text-xs gap-2">
        <span class="font-bold text-white truncate" title="${escapeHtml(mov.title)}">${escapeHtml(mov.title)}</span>
        <span class="text-slate-400 text-[10px] shrink-0">${mov.size_mb} MB</span>
      </div>
      <div class="flex items-center justify-between pt-1 gap-1.5">
        <button type="button" onclick="switchTab('movie'); setTimeout(() => openMovieProjectById && openMovieProjectById('${escapeHtml(mov.id)}'), 100)" class="px-2.5 py-1 rounded-lg bg-surface-700 hover:bg-surface-600 text-slate-200 text-xs font-semibold flex items-center space-x-1 transition cursor-pointer">
          <i data-lucide="external-link" class="w-3 h-3"></i>
          <span>Mở phim</span>
        </button>
        <button type="button" onclick="openGallerySyncModal({ item_type: 'movie', project_id: '${escapeHtml(mov.id)}', title: '${escapeHtml(mov.title)}' })" class="px-2.5 py-1 rounded-lg bg-[#0078d4]/20 hover:bg-[#0078d4] text-[#38bdf8] hover:text-white border border-[#0078d4]/40 text-xs font-semibold flex items-center space-x-1 transition cursor-pointer" title="Đồng bộ phim cùng toàn bộ ảnh & video liên quan sang không gian khác">
          <i data-lucide="folder-sync" class="w-3 h-3"></i>
          <span>Đồng bộ</span>
        </button>
      </div>
    </div>
  `;
  return card;
}


function continueFromVideoUrl(url) {
  switchTab('video');
  if (state.storyboard.length === 0) {
    state.storyboard = [{ scene: 1, url: url, prompt: 'Cảnh khởi đầu', duration: state.videoDuration || 5 }];
    saveStoryboardCache();
  }
  const player = document.getElementById('video-player');
  if (player) {
    player.src = url;
    document.getElementById('video-download-btn').href = url;
    document.getElementById('video-idle-state')?.classList.add('hidden');
    document.getElementById('video-result-container')?.classList.remove('hidden');
  }
  renderStoryboard();
  setVideoMode(true);
  const promptEl = document.getElementById('video-prompt');
  if (promptEl) {
    promptEl.value = '';
    promptEl.focus();
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}


// ============================================================================
// ==================== 23zô AI AUTO MOVIE STUDIO ENGINE =========================
// ============================================================================

const MOVIE_PALETTE = [
  '#ef4444', // Red (e.g. Bà lão)
  '#3b82f6', // Electric Blue (e.g. Hiệp sĩ)
  '#10b981', // Emerald Green
  '#f59e0b', // Amber
  '#8b5cf6', // Purple
  '#ec4899', // Pink
  '#06b6d4', // Cyan
  '#f97316', // Orange
  '#14b8a6', // Teal
  '#a855f7', // Violet
];

const movieProjectsState = {
  list: [],
  currentId: null,
  isLoading: false,
  syncTimeout: null,
};

const movieState = {
  id: null,
  title: 'Kịch bản Phim Mới',
  logline: '',
  script: '',
  stylePreset: 'Điện ảnh HD Hollywood',
  aspectRatio: '16:9',
  targetScenes: 'auto',
  characters: [], // [{ id, name, description, color, images: [{ id, local_path, url, name }] }]
  scenes: [], // [{ scene_index, situation, dialogue, duration, characters_involved: [], prompt, status: 'idle'|'generating'|'done', video_url: null }]
  sessionId: null,
  createdAt: null,
  updatedAt: null,
  isGenerating: false,
  currentGeneratingIndex: -1,
  shouldStop: false,
  // Cinema Theater
  theaterCurrentIndex: 0,
  theaterIsPlaying: false,
};

// ==================== MOVIE PROJECTS PERSISTENCE & MANAGEMENT ====================

function _reconcileMovieScenesFromServer(serverScenes) {
  if (!Array.isArray(serverScenes) || !Array.isArray(movieState.scenes)) return false;
  const byIdx = new Map();
  serverScenes.forEach(s => {
    if (s && s.scene_index != null) byIdx.set(s.scene_index, s);
  });
  let changed = false;
  movieState.scenes.forEach((localSc, idx) => {
    if (!localSc) return;
    const srvSc = byIdx.get(localSc.scene_index) || serverScenes[idx];
    if (srvSc && srvSc.video_url && !localSc.video_url) {
      localSc.video_url = srvSc.video_url;
      localSc.status = 'done';
      changed = true;
    }
  });
  if (changed) {
    try {
      const cached = localStorage.getItem('h_ai_movie_studio_cache');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && parsed.id === movieState.id) {
          parsed.scenes = movieState.scenes;
          localStorage.setItem('h_ai_movie_studio_cache', JSON.stringify(parsed));
        }
      }
    } catch (_) {}
    renderMovieScenes();
  }
  return changed;
}

async function syncMissingMovieScenesFromServer() {
  if (!movieState.id || !Array.isArray(movieState.scenes)) return;
  const hasMissing = movieState.scenes.some((sc, idx) => idx < (movieState.currentGeneratingIndex || 0) && !sc.video_url);
  if (!hasMissing) return;
  try {
    const res = await fetch(`/api/movie/projects/${encodeURIComponent(movieState.id)}`);
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.project && Array.isArray(data.project.scenes)) {
      _reconcileMovieScenesFromServer(data.project.scenes);
    }
  } catch (_) {}
}

// Debounced background sync to server
function debouncedSyncMovieProjectToServer() {
  if (movieProjectsState.syncTimeout) clearTimeout(movieProjectsState.syncTimeout);
  movieProjectsState.syncTimeout = setTimeout(() => {
    saveCurrentMovieProject(false);
  }, 1200);
}

function isEmptyMovieDraft() {
  const hasScript = !!(movieState.script && movieState.script.trim().length > 0);
  const hasChars = Array.isArray(movieState.characters) && movieState.characters.length > 0;
  const hasScenes = Array.isArray(movieState.scenes) && movieState.scenes.length > 0;
  const hasLogline = !!(movieState.logline && movieState.logline.trim().length > 0);
  const hasCustomTitle = !!(movieState.title && movieState.title.trim() && movieState.title.trim() !== 'Kịch bản Phim Mới');
  return !hasScript && !hasChars && !hasScenes && !hasLogline && !hasCustomTitle;
}

function saveMovieStateCache() {
  try {
    const alreadySavedOnServer = !!(movieState.id && movieProjectsState.list.some(p => p.id === movieState.id));
    if (isEmptyMovieDraft() && !alreadySavedOnServer) {
      updateMovieActiveDisplay();
      return;
    }

    const data = {
      id: movieState.id,
      title: movieState.title,
      logline: movieState.logline,
      script: movieState.script,
      stylePreset: movieState.stylePreset,
      aspectRatio: movieState.aspectRatio,
      targetScenes: movieState.targetScenes,
      characters: movieState.characters,
      scenes: movieState.scenes,
      sessionId: movieState.sessionId,
      createdAt: movieState.createdAt || Date.now(),
      updatedAt: Date.now(),
    };
    localStorage.setItem('h_ai_movie_studio_cache', JSON.stringify(data));
    if (movieState.id) {
      localStorage.setItem('h_ai_current_movie_id', movieState.id);
    }
    updateMovieActiveDisplay();
    debouncedSyncMovieProjectToServer();
  } catch (err) {
    console.warn('Lỗi lưu cache tạo phim:', err);
  }
}

function restoreMovieStateCache() {
  try {
    const raw = localStorage.getItem('h_ai_movie_studio_cache');
    if (!raw) return false;
    const data = JSON.parse(raw);
    if (!data) return false;

    movieState.id = data.id || null;
    movieState.title = data.title || 'Kịch bản Phim Mới';
    movieState.logline = data.logline || '';
    movieState.script = data.script || '';
    movieState.stylePreset = (data.stylePreset === 'Điện ảnh 4K Hollywood' ? 'Điện ảnh HD Hollywood' : data.stylePreset) || 'Điện ảnh HD Hollywood';
    movieState.aspectRatio = data.aspectRatio || '16:9';
    movieState.targetScenes = data.targetScenes || 'auto';
    movieState.characters = Array.isArray(data.characters) ? data.characters : [];
    movieState.scenes = Array.isArray(data.scenes) ? data.scenes : [];
    movieState.sessionId = data.sessionId || null;
    movieState.createdAt = data.createdAt || null;
    movieState.updatedAt = data.updatedAt || null;

    // Restore UI Inputs
    const scriptInput = document.getElementById('movie-script-input');
    if (scriptInput && movieState.script) scriptInput.value = movieState.script;

    const styleSelect = document.getElementById('movie-style-select');
    if (styleSelect && movieState.stylePreset) styleSelect.value = movieState.stylePreset;

    const ratioSelect = document.getElementById('movie-ratio-select');
    if (ratioSelect && movieState.aspectRatio) ratioSelect.value = movieState.aspectRatio;

    const scenesTarget = document.getElementById('movie-scenes-target');
    if (scenesTarget && movieState.targetScenes) scenesTarget.value = String(movieState.targetScenes);

    renderMovieCharacters();
    renderMovieScenes();
    renderCharacterLegend();
    healMovieCharactersCache();
    updateMovieActiveDisplay();
    return true;
  } catch (err) {
    console.warn('Lỗi đọc cache tạo phim:', err);
  }
  return false;
}

async function loadMovieProjectsList(autoSelectId = null) {
  try {
    movieProjectsState.isLoading = true;
    const res = await fetch('/api/movie/projects');
    const data = await res.json();
    if (res.ok && data.status === 'success') {
      movieProjectsState.list = data.projects || [];
      renderMovieProjectsRibbon();
      renderDashboardMovies();
      if (state.currentTab === 'movie' && _movieViewMode === 'hub') {
        renderMovieHubGrid(false);
      }
      updateMovieLibraryCount();

      // Determine which movie to load
      let targetId = autoSelectId;
      if (!targetId) {
        const urlParams = new URLSearchParams(window.location.search);
        const urlMovieId = urlParams.get('movie');
        if (urlMovieId && movieProjectsState.list.some(p => p.id === urlMovieId)) {
          targetId = urlMovieId;
        } else {
          const savedId = localStorage.getItem('h_ai_current_movie_id');
          if (savedId && movieProjectsState.list.some(p => p.id === savedId)) {
            targetId = savedId;
          } else if (movieProjectsState.list.length > 0 && !movieState.id) {
            targetId = movieProjectsState.list[0].id;
          }
        }
      }

      if (targetId && targetId !== movieState.id) {
        await switchMovieProject(targetId, false);
      } else {
        updateMovieActiveDisplay();
      }
    }
  } catch (err) {
    console.warn('Lỗi tải danh sách dự án phim:', err);
  } finally {
    movieProjectsState.isLoading = false;
  }
}

function updateMovieLibraryCount() {
  const countEl = document.getElementById('btn-movie-library-count');
  if (countEl) {
    countEl.innerText = `Tất Cả Phim (${movieProjectsState.list.length})`;
  }
  const totalEl = document.getElementById('movie-library-total-label');
  if (totalEl) {
    totalEl.innerText = `${movieProjectsState.list.length} bộ phim`;
  }
}

function updateMovieActiveDisplay() {
  const titleEl = document.getElementById('current-movie-title-display');
  const badgeEl = document.getElementById('current-movie-badge');
  const loglineEl = document.getElementById('current-movie-logline-display');
  const posterImgEl = document.getElementById('current-movie-poster-img');
  const posterFallbackEl = document.getElementById('current-movie-poster-fallback');

  if (titleEl) titleEl.innerText = movieState.title || 'Kịch bản Phim Mới';
  if (loglineEl) loglineEl.innerText = movieState.logline || (movieState.script ? movieState.script.slice(0, 100) + '...' : 'Chưa có tóm tắt cốt truyện');
  if (badgeEl) {
    const rendered = movieState.scenes.filter(s => s.video_url || s.status === 'done').length;
    badgeEl.innerText = `${rendered}/${movieState.scenes.length} cảnh • ${movieState.characters.length} nhân vật`;
  }

  if (posterImgEl && posterFallbackEl) {
    let posterSrc = movieState.cover_image_url || '';
    if (!posterSrc) {
      const charWithImg = (movieState.characters || []).find(c => c.images && c.images[0] && c.images[0].url);
      if (charWithImg) {
        posterSrc = charWithImg.images[0].url;
      } else {
        const sceneWithVid = (movieState.scenes || []).find(s => s.video_url);
        if (sceneWithVid) {
          posterSrc = `/api/video/thumbnail?url=${encodeURIComponent(sceneWithVid.video_url)}`;
        }
      }
    }
    if (posterSrc) {
      posterImgEl.src = posterSrc;
      posterImgEl.classList.remove('hidden');
      posterFallbackEl.classList.add('hidden');
    } else {
      posterImgEl.removeAttribute('src');
      posterImgEl.classList.add('hidden');
      posterFallbackEl.classList.remove('hidden');
    }
  }
}

function renderMovieProjectsRibbon() {
  const container = document.getElementById('movie-projects-ribbon');
  if (!container) return;

  if (movieProjectsState.list.length === 0) {
    container.innerHTML = `
      <div class="text-xs text-slate-500 py-3 px-3 italic">
        Chưa có phim nào được lưu. Bấm "+ Phim Mới" hoặc nhập kịch bản để bắt đầu.
      </div>
    `;
    return;
  }

  let html = '';
  movieProjectsState.list.forEach(p => {
    const isActive = (p.id === movieState.id || p.id === movieProjectsState.currentId);
    const activeClass = isActive
      ? 'border-[#0078d4] bg-[#2a2d2e] text-white shadow-sm ring-1 ring-[#0078d4]/40'
      : 'border-[#333333] bg-[#252526] text-[#cccccc] hover:text-white hover:bg-[#2d2d2d] hover:border-[#3c3c3c]';

    const rendered = p.rendered_count || 0;
    const totalScenes = p.scene_count || 0;
    const isCompleted = rendered === totalScenes && totalScenes > 0;
    const sceneBadge = totalScenes > 0
      ? `<span class="text-[10px] px-2 py-0.5 rounded ${isCompleted ? 'bg-emerald-950/40 text-emerald-400 border border-emerald-700/40 font-medium' : 'bg-[#0078d4]/15 text-[#38bdf8] border border-[#0078d4]/30 font-medium'} flex items-center space-x-1 shrink-0">
          <i data-lucide="${isCompleted ? 'check-circle-2' : 'clapperboard'}" class="w-3 h-3"></i>
          <span>${rendered}/${totalScenes} cảnh</span>
        </span>`
      : `<span class="text-[10px] px-2 py-0.5 rounded bg-[#1e1e1e] text-[#9d9d9d] border border-[#333333] shrink-0">0 cảnh</span>`;

    const thumbHtml = p.thumbnail_url
      ? (p.thumbnail_url.endsWith('.mp4')
          ? `<video src="${p.thumbnail_url}" preload="none" class="w-full h-full object-cover" muted loop playsinline></video>`
          : `<img src="${p.thumbnail_url}" alt="${escapeHtml(p.title || '')}" class="w-full h-full object-cover group-hover:scale-105 transition duration-300">`
        )
      : `<div class="w-full h-full bg-[#1e1e1e] flex items-center justify-center text-[#38bdf8]/70 group-hover:text-[#38bdf8] transition">
          <i data-lucide="film" class="w-7 h-7"></i>
        </div>`;

    html += `
      <div onclick="switchMovieProject('${p.id}')" class="flex items-center space-x-3.5 p-3 rounded-xl border transition-all duration-200 cursor-pointer shrink-0 min-w-[310px] max-w-[370px] group ${activeClass}">
        <!-- Big Thumbnail (w-16 h-16) -->
        <div class="relative w-16 h-16 rounded-lg overflow-hidden shrink-0 border border-[#3c3c3c] bg-[#1e1e1e]">
          ${thumbHtml}
          ${isActive ? `<div class="absolute bottom-1 right-1 w-2.5 h-2.5 rounded-full bg-[#0078d4] ring-2 ring-[#1e1e1e]" title="Phim đang mở"></div>` : ''}
        </div>

        <!-- Movie Details -->
        <div class="min-w-0 flex-1 pr-1">
          <div class="flex items-center justify-between space-x-1">
            <h4 class="text-sm font-bold truncate ${isActive ? 'text-white' : 'text-[#e0e0e0] group-hover:text-white transition'}">${escapeHtml(p.title || 'Phim Mới')}</h4>
            ${isActive ? `<span class="text-[9px] px-1.5 py-0.5 rounded bg-[#0078d4]/20 text-[#38bdf8] border border-[#0078d4]/40 font-semibold uppercase tracking-wider shrink-0">Đang mở</span>` : ''}
          </div>
          
          <p class="text-[11px] text-[#9d9d9d] truncate mt-0.5 leading-tight">${escapeHtml(p.logline || 'Chưa có tóm tắt cốt truyện')}</p>
          
          <div class="flex items-center space-x-2 mt-2">
            ${sceneBadge}
            <span class="text-[10px] text-[#cccccc] font-medium px-2 py-0.5 rounded bg-[#1e1e1e] border border-[#333333] flex items-center space-x-1 shrink-0">
              <i data-lucide="users" class="w-3 h-3 text-[#9cdcfe]"></i>
              <span>${p.character_count || 0} n.vật</span>
            </span>
          </div>
        </div>
      </div>
    `;
  });

  container.innerHTML = html;
  lucide.createIcons();
}

async function switchMovieProject(projectId, updateUrl = true) {
  if (!projectId) return;
  try {
    const res = await fetch(`/api/movie/projects/${projectId}`);
    const data = await res.json();
    if (!res.ok || data.status !== 'success') {
      throw new Error(data.detail || 'Không thể tải dự án phim.');
    }

    const p = data.project;
    movieState.id = p.id;
    movieProjectsState.currentId = p.id;
    movieState.title = p.title || 'Kịch bản Phim Mới';
    movieState.logline = p.logline || '';
    movieState.script = p.script || '';
    movieState.stylePreset = (p.stylePreset === 'Điện ảnh 4K Hollywood' ? 'Điện ảnh HD Hollywood' : p.stylePreset) || 'Điện ảnh HD Hollywood';
    movieState.aspectRatio = p.aspectRatio || '16:9';
    movieState.targetScenes = p.targetScenes || 'auto';
    movieState.characters = Array.isArray(p.characters) ? p.characters : [];
    movieState.scenes = Array.isArray(p.scenes) ? p.scenes : [];
    movieState.sessionId = p.sessionId || null;
    movieState.merged_video_url = p.merged_video_url || null;
    movieState.cover_image_url = p.cover_image_url || null;
    movieState.createdAt = p.createdAt || Date.now();
    movieState.updatedAt = p.updatedAt || Date.now();
    updateWatchMergedMovieBtn();

    // Update form elements
    const scriptInput = document.getElementById('movie-script-input');
    if (scriptInput) scriptInput.value = movieState.script || '';

    const styleSelect = document.getElementById('movie-style-select');
    if (styleSelect && movieState.stylePreset) styleSelect.value = movieState.stylePreset;

    const ratioSelect = document.getElementById('movie-ratio-select');
    if (ratioSelect && movieState.aspectRatio) ratioSelect.value = movieState.aspectRatio;

    const scenesTarget = document.getElementById('movie-scenes-target');
    if (scenesTarget && movieState.targetScenes) scenesTarget.value = String(movieState.targetScenes);

    localStorage.setItem('h_ai_current_movie_id', p.id);
    localStorage.setItem('h_ai_movie_studio_cache', JSON.stringify(p));

    renderMovieCharacters();
    renderMovieScenes();
    renderCharacterLegend();
    await healMovieCharactersCache();
    renderMovieProjectsRibbon();
    updateMovieActiveDisplay();

    if (isAutoDrawCharactersEnabled()) {
      const charsNeedingImages = (movieState.characters || []).filter(
        c => !c._isGenerating && (!c.images || c.images.length === 0)
      );
      if (charsNeedingImages.length > 0) {
        autoGenerateMissingCharacterPortraits(charsNeedingImages);
      }
    }

    if (updateUrl) {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', 'movie');
      url.searchParams.set('movie', p.id);
      window.history.replaceState({}, '', url);
    }
  } catch (err) {
    console.error('Lỗi chuyển dự án phim:', err);
  }
}

async function saveCurrentMovieProject(showToast = true) {
  const alreadySavedOnServer = !!(movieState.id && movieProjectsState.list.some(p => p.id === movieState.id));
  if (isEmptyMovieDraft() && !alreadySavedOnServer) {
    if (showToast) {
      await customAlert('Phim mới chưa có kịch bản, nhân vật hay phân cảnh nào để lưu.', 'Chưa có thay đổi');
    }
    return;
  }

  const saveBtnText = document.getElementById('btn-save-movie-text');
  const originalText = saveBtnText ? saveBtnText.innerText : 'Lưu Phim';
  try {
    if (showToast && saveBtnText) saveBtnText.innerText = 'Đang lưu...';

    const payload = {
      id: movieState.id,
      title: movieState.title || 'Kịch bản Phim Mới',
      logline: movieState.logline || '',
      script: movieState.script || '',
      stylePreset: movieState.stylePreset || 'Điện ảnh HD Hollywood',
      aspectRatio: movieState.aspectRatio || '16:9',
      targetScenes: movieState.targetScenes || 'auto',
      characters: movieState.characters || [],
      scenes: movieState.scenes || [],
      sessionId: movieState.sessionId || null,
      merged_video_url: movieState.merged_video_url || null,
      cover_image_url: movieState.cover_image_url || null,
      createdAt: movieState.createdAt || Date.now(),
      updatedAt: Date.now(),
    };

    const res = await fetch('/api/movie/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const data = await res.json();
    if (!res.ok || data.status !== 'success') {
      throw new Error(data.detail || 'Lưu thất bại');
    }

    const saved = data.project;
    movieState.id = saved.id;
    movieProjectsState.currentId = saved.id;
    localStorage.setItem('h_ai_current_movie_id', saved.id);
    _reconcileMovieScenesFromServer(saved.scenes);

    // Update list entry or prepend
    const existingIdx = movieProjectsState.list.findIndex(p => p.id === saved.id);
    const summary = {
      id: saved.id,
      title: saved.title,
      logline: saved.logline,
      stylePreset: saved.stylePreset,
      aspectRatio: saved.aspectRatio,
      targetScenes: saved.targetScenes,
      character_count: saved.characters.length,
      characters_summary: saved.characters.map(c => c.name).filter(Boolean).slice(0, 5),
      scene_count: saved.scenes.length,
      rendered_count: saved.scenes.filter(s => s.video_url || s.status === 'done').length,
      thumbnail_url: saved.characters[0]?.images[0]?.url || saved.scenes.find(s => s.video_url)?.video_url || null,
      createdAt: saved.createdAt,
      updatedAt: saved.updatedAt,
    };

    if (existingIdx >= 0) {
      movieProjectsState.list[existingIdx] = summary;
    } else {
      movieProjectsState.list.unshift(summary);
    }

    renderMovieProjectsRibbon();
    updateMovieActiveDisplay();
    updateMovieLibraryCount();

    if (showToast) {
      if (saveBtnText) saveBtnText.innerText = 'Đã lưu ✓';
      setTimeout(() => {
        if (saveBtnText) saveBtnText.innerText = originalText;
      }, 1500);
      showToast('Đã lưu dự án phim thành công!');
    }
  } catch (err) {
    console.error('Lỗi lưu dự án phim:', err);
    if (showToast) await customAlert('Lỗi lưu phim: ' + err.message, 'Lỗi lưu phim', 'error');
  } finally {
    if (!showToast && saveBtnText) saveBtnText.innerText = originalText;
  }
}

async function createNewMovieProject(fromHub = false) {
  if (!fromHub && (movieState.characters.length > 0 || movieState.scenes.length > 0)) {
    const ok = await customConfirm('Tạo một dự án phim mới? Phim hiện tại của bạn đã được lưu an toàn trong danh sách.', 'Tạo Phim Mới', 'Tạo phim mới', 'Đóng');
    if (!ok) return;
  }

  const newId = `mov_${Date.now()}`;
  movieState.id = newId;
  movieProjectsState.currentId = newId;
  movieState.title = 'Kịch bản Phim Mới';
  movieState.logline = '';
  movieState.script = '';
  movieState.characters = [];
  movieState.scenes = [];
  movieState.sessionId = null;
  movieState.targetScenes = 'auto';
  movieState.merged_video_url = null;
  movieState.cover_image_url = null;
  movieState.createdAt = Date.now();
  movieState.updatedAt = Date.now();

  const scriptInput = document.getElementById('movie-script-input');
  if (scriptInput) scriptInput.value = '';
  const scenesTarget = document.getElementById('movie-scenes-target');
  if (scenesTarget) scenesTarget.value = 'auto';

  localStorage.setItem('h_ai_current_movie_id', newId);
  localStorage.removeItem('h_ai_movie_studio_cache');

  await showMovieEditor(null);
  closeMovieLibraryModal();

  const url = new URL(window.location.href);
  url.searchParams.set('tab', 'movie');
  url.searchParams.set('movie', newId);
  window.history.replaceState({}, '', url);

  if (scriptInput) scriptInput.focus();
  showToast('Đã tạo dự án phim mới! Nhập kịch bản để bắt đầu.');
}

async function deleteMovieProject(projectId, event = null) {
  if (event) event.stopPropagation();
  const proj = movieProjectsState.list.find(p => p.id === projectId);
  const pName = proj ? proj.title : 'bộ phim này';

  const ok = await customConfirm(`Bạn có chắc chắn muốn xoá ${pName} không? Toàn bộ thiết lập của phim này sẽ bị xoá khỏi danh mục.`, "Xác nhận xoá phim", "Xoá phim", "Huỷ", true);
  if (!ok) return;

  try {
    const res = await fetch(`/api/movie/projects/${projectId}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Không thể xoá');

    movieProjectsState.list = movieProjectsState.list.filter(p => p.id !== projectId);
    renderMovieProjectsRibbon();
    renderDashboardMovies();
    renderMovieHubGrid(false);
    updateMovieLibraryCount();
    renderMovieLibraryCards();

    if (movieState.id === projectId) {
      if (movieProjectsState.list.length > 0) {
        await switchMovieProject(movieProjectsState.list[0].id);
      } else {
        await createNewMovieProject();
      }
    }
    showToast(`Đã xoá ${pName}`);
  } catch (err) {
    await customAlert('Lỗi xoá dự án: ' + err.message, 'Lỗi', 'error');
  }
}

// Movie Library Modal
function openMovieLibraryModal() {
  const modal = document.getElementById('movie-library-modal');
  if (!modal) return;
  modal.classList.remove('hidden');
  renderMovieLibraryCards();
  lucide.createIcons();
}

function closeMovieLibraryModal() {
  const modal = document.getElementById('movie-library-modal');
  if (modal) modal.classList.add('hidden');
}

function renderMovieLibraryCards(filterQuery = '') {
  const container = document.getElementById('movie-library-cards-container');
  if (!container) return;

  let filtered = movieProjectsState.list;
  if (filterQuery) {
    const q = filterQuery.toLowerCase();
    filtered = filtered.filter(p =>
      (p.title && p.title.toLowerCase().includes(q)) ||
      (p.logline && p.logline.toLowerCase().includes(q)) ||
      (p.characters_summary && p.characters_summary.some(c => c.toLowerCase().includes(q)))
    );
  }

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="text-center py-12 text-slate-500 space-y-2">
        <i data-lucide="film" class="w-10 h-10 mx-auto opacity-40"></i>
        <p class="text-sm">Không tìm thấy bộ phim nào phù hợp.</p>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  let html = '';
  filtered.forEach(p => {
    const isActive = (p.id === movieState.id);
    const rendered = p.rendered_count || 0;
    const totalScenes = p.scene_count || 0;
    const dateStr = p.updatedAt ? new Date(p.updatedAt).toLocaleDateString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '';

    const thumbHtml = p.thumbnail_url
      ? (p.thumbnail_url.endsWith('.mp4')
          ? `<div class="w-16 h-16 rounded-xl bg-surface-900 border border-white/10 flex items-center justify-center shrink-0 text-cyan-400"><i data-lucide="video" class="w-6 h-6"></i></div>`
          : `<img src="${p.thumbnail_url}" alt="${p.title}" class="w-16 h-16 rounded-xl object-cover border border-white/10 shrink-0">`
        )
      : `<div class="w-16 h-16 rounded-xl bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center shrink-0 text-cyan-400 font-bold text-sm"><i data-lucide="clapperboard" class="w-6 h-6"></i></div>`;

    html += `
      <div onclick="switchMovieProject('${p.id}'); closeMovieLibraryModal();" class="p-4 rounded-xl border ${isActive ? 'border-cyan-400 bg-cyan-950/40 ring-1 ring-cyan-400/40' : 'border-white/[0.08] bg-surface-900 hover:bg-surface-850 hover:border-white/20'} flex flex-wrap items-center justify-between gap-4 transition cursor-pointer group">
        <div class="flex items-center space-x-4 min-w-0">
          ${thumbHtml}
          <div class="min-w-0">
            <div class="flex items-center space-x-2">
              <h4 class="font-bold text-sm text-white group-hover:text-cyan-300 transition truncate">${p.title || 'Phim Mới'}</h4>
              ${isActive ? '<span class="px-2 py-0.5 rounded-full text-[9px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/40">Đang mở</span>' : ''}
            </div>
            <p class="text-xs text-slate-400 truncate max-w-[480px] mt-0.5">${p.logline || 'Chưa có tóm tắt cốt truyện'}</p>
            <div class="flex items-center space-x-3 text-[11px] text-slate-500 mt-1.5 flex-wrap">
              <span class="text-slate-300 font-semibold">${p.character_count || 0} nhân vật</span>
              <span>•</span>
              <span class="text-cyan-400 font-semibold">Đã quay ${rendered}/${totalScenes} cảnh</span>
              ${(p.rendered_duration_sec || p.total_duration_sec) ? `<span>•</span><span class="text-slate-300 font-medium">${formatDurationCompact(p.rendered_duration_sec > 0 ? p.rendered_duration_sec : p.total_duration_sec)}</span>` : ''}
              <span>•</span>
              <span>Cập nhật: ${dateStr}</span>
            </div>
          </div>
        </div>

        <div class="flex items-center space-x-2 shrink-0" onclick="event.stopPropagation()">
          <button onclick="switchMovieProject('${p.id}'); closeMovieLibraryModal();" type="button" class="px-3 py-1.5 rounded-lg bg-surface-800 hover:bg-cyan-600 text-slate-200 hover:text-white border border-white/10 text-xs font-semibold flex items-center space-x-1 transition">
            <i data-lucide="folder-open" class="w-3.5 h-3.5"></i>
            <span>Mở phim</span>
          </button>
          <button onclick="deleteMovieProject('${p.id}', event)" type="button" title="Xoá phim này" class="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/20 transition cursor-pointer">
            <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
          </button>
        </div>
      </div>
    `;
  });

  container.innerHTML = html;
  lucide.createIcons();
}

function filterMovieLibrary(query) {
  renderMovieLibraryCards(query);
}

// Sample Script
function loadSampleScript() {
  const sample = `Ngày xửa ngày xưa, ở bìa rừng tuyết trắng có một Bà lão sống trong túp lều gỗ. Một đêm bão tuyết mù mịt, Bà lão đang ngồi sưởi ấm bên bếp lửa thì có tiếng gõ cửa dồn dập.
Khi Bà lão mở cửa, một Chàng hiệp sĩ bị thương nặng ngã vào hiên nhà, trên tay ôm chặt một Quả trứng rồng hoàng kim phát sáng rực rỡ.
Chàng hiệp sĩ cầu xin Bà lão bảo vệ quả trứng trước Đội quân bóng tối. Bà lão đưa Chàng hiệp sĩ vào nhà, lấy thảo dược chữa lành vết thương và cùng nhau chuẩn bị chiến đấu.`;

  const scriptInput = document.getElementById('movie-script-input');
  if (scriptInput) {
    scriptInput.value = sample;
    movieState.script = sample;
    saveMovieStateCache();
  }
}

function onMovieStyleChange(val) {
  movieState.stylePreset = val;
  saveMovieStateCache();
}

function onMovieRatioChange(val) {
  movieState.aspectRatio = val;
  saveMovieStateCache();
}

// ==================== SCRIPT ANALYSIS & BREAKDOWN ====================
async function analyzeAndBreakdownScript() {
  const scriptInput = document.getElementById('movie-script-input');
  const script = scriptInput ? scriptInput.value.trim() : '';

  if (!script) {
    await customAlert('Vui lòng nhập cốt truyện hoặc kịch bản bạn muốn làm phim.', 'Thiếu kịch bản');
    if (scriptInput) scriptInput.focus();
    return;
  }

  const btn = document.getElementById('btn-breakdown-script');
  const btnText = document.getElementById('btn-breakdown-text');
  const originalText = btnText ? btnText.innerText : 'Phân Tích Kịch Bản';

  try {
    if (btn) {
      btn.disabled = true;
      btn.classList.remove('bg-[#0078d4]', 'hover:bg-[#1f8ad2]', 'cursor-pointer');
      btn.classList.add('bg-rose-600', 'cursor-not-allowed', 'opacity-90');
    }
    if (btnText) btnText.innerText = 'Đang phân tích kịch bản & nhân vật...';

    const style = document.getElementById('movie-style-select')?.value || 'Điện ảnh HD Hollywood';
    const ratio = document.getElementById('movie-ratio-select')?.value || '16:9';
    const scenesSelectVal = document.getElementById('movie-scenes-target')?.value || 'auto';
    const targetScenes = scenesSelectVal === 'auto' ? 'auto' : (parseInt(scenesSelectVal, 10) || 'auto');

    movieState.script = script;
    movieState.stylePreset = style;
    movieState.aspectRatio = ratio;
    movieState.targetScenes = targetScenes;

    // Check if user directly input/pasted a Movie JSON structure
    let directData = null;
    try {
      if ((script.startsWith('{') && script.endsWith('}')) || (script.includes('"characters"') && script.includes('"scenes"'))) {
        const match = script.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]);
          if (parsed && (Array.isArray(parsed.characters) || Array.isArray(parsed.scenes))) {
            directData = parsed;
          }
        }
      }
    } catch (e) {}

    let result = null;
    if (directData) {
      result = directData;
    } else {
      const res = await fetch('/api/movie/breakdown', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          script: script,
          style_preset: style,
          aspect_ratio: ratio,
          target_scenes: targetScenes,
          enable_narration: isMovieNarrationEnabled(),
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Không thể phân tích kịch bản.');
      result = data.data || {};
    }

    movieState.title = result.title || 'Phim Điện Ảnh 23zô AI';
    movieState.logline = result.logline || '';

    // Assign characters with distinct colors
    const characters = Array.isArray(result.characters) ? result.characters : [];
    characters.forEach((char, idx) => {
      if (!char.id) char.id = `char_${idx + 1}`;
      if (!char.color) char.color = MOVIE_PALETTE[idx % MOVIE_PALETTE.length];
      if (!Array.isArray(char.images)) char.images = [];
    });
    movieState.characters = characters;

    // Assign scenes
    const scenes = Array.isArray(result.scenes) ? result.scenes : [];
    scenes.forEach((sc, idx) => {
      sc.scene_index = idx + 1;
      sc.status = 'idle';
      sc.video_url = null;
      if (!sc.duration) sc.duration = 8;
      if (!Array.isArray(sc.characters_involved)) sc.characters_involved = [];
    });
    movieState.scenes = scenes;
    movieState.sessionId = null; // Fresh movie session

    // Ensure dedicated project ID
    const titleSlug = (movieState.title || 'phim').toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 16);
    movieState.id = `mov_${titleSlug}_${Date.now()}`;
    movieProjectsState.currentId = movieState.id;

    saveMovieStateCache();
    saveCurrentMovieProject(false);
    syncMovieCharactersToLibrary(movieState.characters);
    renderMovieCharacters();
    renderMovieScenes();
    renderCharacterLegend();

    sendTelegramNotification('breakdown_done', `📝 [23zô AI Studio] Phân tích xong kịch bản "${movieState.title}": ${characters.length} nhân vật, ${scenes.length} phân cảnh.`);

    const autoDrawEnabled = isAutoDrawCharactersEnabled();
    // Auto-generate 3 standard character portraits for any character missing images
    const charsNeedingImages = movieState.characters.filter(c => !c.images || c.images.length === 0);
    if (autoDrawEnabled && charsNeedingImages.length > 0) {
      autoGenerateMissingCharacterPortraits(charsNeedingImages);
    }

    const drawNote = autoDrawEnabled
      ? 'Hệ thống đang tự động vẽ 3 ảnh chuẩn cho các nhân vật.'
      : 'Bạn đang tắt tự động vẽ nhân vật AI — bạn có thể bấm "AI Tạo 3 Ảnh" hoặc tải ảnh lên cho từng nhân vật.';
    await customAlert('🎬 Phân tích kịch bản thành công!\nĐã trích xuất ' + characters.length + ' nhân vật và ' + scenes.length + ' phân cảnh chi tiết.\n' + drawNote + '\nKhi quay từng cảnh, hệ thống sẽ tự động đính kèm ảnh của nhân vật tương ứng để giữ nguyên đặc trưng tạo hình!', 'Phân Tích Thành Công', 'success');
  } catch (err) {
    await customAlert('Lỗi phân tích kịch bản: ' + err.message, 'Lỗi phân tích', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove('bg-rose-600', 'cursor-not-allowed', 'opacity-90');
      btn.classList.add('bg-[#0078d4]', 'hover:bg-[#1f8ad2]', 'cursor-pointer');
    }
    if (btnText) btnText.innerText = originalText;
    lucide.createIcons();
  }
}

async function clearMovieProject() {
  if (movieState.characters.length > 0 || movieState.scenes.length > 0) {
    const ok = await customConfirm('Bạn có chắc muốn làm sạch toàn bộ kịch bản, nhân vật và phân cảnh hiện tại để bắt đầu mới?', 'Làm sạch kịch bản', 'Làm sạch', 'Huỷ', true);
    if (!ok) return;
  }
  movieState.script = '';
  movieState.title = '';
  movieState.logline = '';
  movieState.characters = [];
  movieState.scenes = [];
  movieState.sessionId = null;
  movieState.targetScenes = 'auto';
  const scriptInput = document.getElementById('movie-script-input');
  if (scriptInput) scriptInput.value = '';
  const scenesTarget = document.getElementById('movie-scenes-target');
  if (scenesTarget) scenesTarget.value = 'auto';

  saveMovieStateCache();
  renderMovieCharacters();
  renderMovieScenes();
  renderCharacterLegend();
  lucide.createIcons();
}

// ==================== CHARACTER MANAGEMENT ====================
function renderCharacterLegend() {
  const container = document.getElementById('movie-characters-legend');
  if (!container) return;

  if (movieState.characters.length === 0) {
    container.innerHTML = `<span class="text-[11px] text-slate-500 italic">Chưa có nhân vật nào. Nhập kịch bản hoặc bấm "+ Thêm nhân vật".</span>`;
    return;
  }

  container.innerHTML = `
    <span class="text-[11px] font-semibold text-slate-400 mr-1 flex items-center shrink-0">
      <i data-lucide="tag" class="w-3 h-3 mr-1 text-cyan-400"></i> Bảng màu nhân vật:
    </span>
  `;

  movieState.characters.forEach(char => {
    const pill = document.createElement('span');
    pill.className = 'inline-flex items-center space-x-1.5 px-2 py-0.5 rounded-full text-[11px] font-bold border transition';
    pill.style.color = char.color;
    pill.style.backgroundColor = `${char.color}18`;
    pill.style.borderColor = `${char.color}44`;
    pill.innerHTML = `
      <span class="w-2 h-2 rounded-full" style="background-color: ${char.color}"></span>
      <span>${escapeHtml(char.name)}</span>
    `;
    container.appendChild(pill);
  });
  lucide.createIcons();
}

// Auto-recover broken or 404 character portrait URLs
async function handleCharacterImageError(imgEl, charId, imgIdx) {
  imgEl.onerror = null; // Prevent loop
  const char = movieState.characters.find(c => c.id === charId);
  if (!char) return;

  try {
    const res = await fetch(`/api/movie/existing_character_images?name=${encodeURIComponent(char.name)}`);
    const data = await res.json();
    if (data.status === 'success' && data.images && data.images.length > 0) {
      const existingUrls = char.images.map(x => x.url);
      const replacement = data.images.find(x => !existingUrls.includes(x.url)) || data.images[0];
      if (replacement && char.images[imgIdx]) {
        char.images[imgIdx].url = replacement.url;
        char.images[imgIdx].local_path = replacement.local_path;
        char.images[imgIdx].name = replacement.name;
        imgEl.src = replacement.url;
        saveMovieStateCache();
        renderMovieScenes();
        return;
      }
    }
  } catch (e) {}

  imgEl.src = '/static/favicon.png';
  imgEl.classList.add('opacity-40');
}

// Auto-heal movie characters images from existing files on disk
async function healMovieCharactersCache() {
  let changed = false;
  for (const char of movieState.characters) {
    const hasBroken = Array.isArray(char.images) && char.images.some(img => !img.url || img.url.includes("char_nguoi_em_") || img.url.includes("char_nguoi_anh_") || img.url.includes("char_vo_nguoi_em_"));
    const isEmpty = !Array.isArray(char.images) || char.images.length === 0;
    if (hasBroken || isEmpty) {
      try {
        const res = await fetch(`/api/movie/existing_character_images?name=${encodeURIComponent(char.name)}`);
        const data = await res.json();
        if (data.status === 'success' && data.images && data.images.length > 0) {
          char.images = data.images.slice(0, 3).map((img, i) => ({
            id: `img_${char.id}_${i+1}`,
            name: `Ảnh ${i+1}: ${['Cận cảnh mặt', 'Bán thân 3/4', 'Toàn thân đứng'][i] || 'Tham chiếu'}`,
            url: img.url,
            local_path: img.local_path,
          }));
          changed = true;
        }
      } catch (e) {}
    }
  }
  if (changed) {
    saveMovieStateCache();
    renderMovieCharacters();
    renderMovieScenes();
  }
}

function renderMovieCharacters() {
  const container = document.getElementById('movie-characters-list');
  const countBadge = document.getElementById('movie-char-count-badge');
  if (!container) return;

  if (countBadge) countBadge.innerText = `${movieState.characters.length} nhân vật`;

  if (movieState.characters.length === 0) {
    container.innerHTML = `
      <div class="py-8 text-center text-slate-500 text-xs space-y-1">
        <i data-lucide="users" class="w-8 h-8 mx-auto text-slate-600"></i>
        <p>Chưa có nhân vật nào. Bấm <b>Phân Tích Kịch Bản</b> hoặc <b>+ Thêm nhân vật</b>.</p>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  container.innerHTML = '';

  movieState.characters.forEach((char, idx) => {
    const card = document.createElement('div');
    card.className = 'p-3.5 rounded-lg bg-[#252526] border border-[#333333] hover:border-[#3c3c3c] focus-within:border-[#0078d4] transition space-y-3 outline-none';
    card.dataset.charId = char.id;
    card.tabIndex = 0;
    card.onmouseenter = () => { window._hoveredCharacterId = char.id; };
    card.onmouseleave = () => { if (window._hoveredCharacterId === char.id) window._hoveredCharacterId = null; };
    card.onpaste = (e) => handleCharacterPaste(e, char.id);

    // Render character image thumbnails with angle badge labels
    let imagesHtml = '';
    const imgCount = char.images ? char.images.length : 0;
    if (imgCount > 0) {
      imagesHtml = `
        <div class="flex flex-wrap gap-2 pt-1 pb-1">
          ${char.images.map((img, imgIdx) => `
            <div class="relative group rounded-xl overflow-hidden border bg-surface-950 p-1 flex flex-col items-center shadow-sm" style="border-color: ${char.color}55">
              <div class="relative w-16 h-16 rounded-lg overflow-hidden bg-black/40 cursor-pointer" onclick="openImagePreviewModal('${img.url}', '${escapeHtml(char.name)} - ${escapeHtml(img.name || '')}')">
                <img src="${img.url}" class="w-full h-full object-cover" onerror="handleCharacterImageError(this, '${char.id}', ${imgIdx})">
                <!-- Hover Overlay with Xem (Preview) centered & Xoá (Delete) top-right -->
                <div class="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition flex items-center justify-center">
                  <!-- Nút xoá góc trên bên phải -->
                  <button type="button" onclick="deleteCharacterImage('${char.id}', ${imgIdx}, event)" title="Xóa ảnh này" class="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/70 hover:bg-rose-600 text-rose-300 hover:text-white flex items-center justify-center shadow transition cursor-pointer z-10 hover:scale-110 active:scale-95">
                    <i data-lucide="trash-2" class="w-3 h-3"></i>
                  </button>
                  <!-- Nút xem ở giữa -->
                  <button type="button" onclick="openImagePreviewModal('${img.url}', '${escapeHtml(char.name)} - ${escapeHtml(img.name || '')}', event)" title="Xem ảnh lớn" class="w-7 h-7 rounded-full bg-white/20 hover:bg-cyan-500 text-white flex items-center justify-center shadow backdrop-blur-xs transition cursor-pointer hover:scale-110 active:scale-95">
                    <i data-lucide="eye" class="w-3.5 h-3.5"></i>
                  </button>
                </div>
              </div>
              <span class="text-[9px] text-slate-300 font-bold mt-1 px-1 text-center truncate max-w-[68px]" title="${escapeHtml(img.name || '')}">${escapeHtml(img.name || `Ảnh #${imgIdx + 1}`)}</span>
            </div>
          `).join('')}
        </div>
      `;
    }

    const isGeneratingPortraits = char._isGenerating;

    card.innerHTML = `
      <div class="flex items-center justify-between">
        <div class="flex items-center space-x-2.5 flex-1 min-w-0 mr-2">
          <!-- Color Swatch Button -->
          <div class="relative group cursor-pointer" title="Bấm để đổi màu nhân vật">
            <input type="color" value="${char.color}" onchange="changeCharacterColor('${char.id}', this.value)" class="absolute inset-0 opacity-0 cursor-pointer w-full h-full">
            <span class="w-6 h-6 rounded-full block border-2 border-white/40 shadow-sm" style="background-color: ${char.color}"></span>
          </div>

          <input type="text" value="${escapeHtml(char.name)}" oninput="updateCharacterName('${char.id}', this.value)" placeholder="Tên nhân vật..." class="bg-surface-950 border border-surface-600 focus:border-cyan-400 rounded-lg px-2.5 py-1 text-xs font-bold text-white focus:outline-none flex-1">
          ${imgCount >= 3 ? '<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 whitespace-nowrap">✓ Đủ 3 góc</span>' : ''}
        </div>

        <button type="button" onclick="deleteCharacter('${char.id}')" title="Xóa nhân vật" class="p-1 rounded-lg hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 transition">
          <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
        </button>
      </div>

      <div>
        <label class="block text-[10px] font-semibold text-slate-400 mb-1">Mô tả ngoại hình & phục trang (để tạo ảnh chuẩn):</label>
        <textarea rows="4" oninput="updateCharacterDesc('${char.id}', this.value)" placeholder="Chi tiết ngoại hình, độ tuổi, khuôn mặt, áo quần..." class="w-full bg-surface-950/80 border border-surface-600 focus:border-cyan-400 rounded-lg p-2 text-xs text-slate-200 focus:outline-none resize-y leading-relaxed">${escapeHtml(char.description || '')}</textarea>
      </div>

      <div class="space-y-1.5">
        <label class="text-[10px] font-semibold text-[#9cdcfe] flex items-center space-x-1">
          <i data-lucide="mic" class="w-3 h-3"></i>
          <span>Giọng nói đặc trưng (đồng bộ xuyên suốt phim):</span>
        </label>
        <div class="flex items-center space-x-1.5">
          <select id="char-voice-select-${char.id}" onchange="selectCharacterVoicePreset('${char.id}', this.value)" class="flex-1 min-w-0 bg-surface-950/90 border border-surface-600 focus:border-cyan-400 rounded-lg px-2 py-1.5 text-xs text-slate-200 focus:outline-none cursor-pointer">
            ${buildVoiceOptionsHtml(char.voice_name)}
          </select>
          <button type="button" onclick="previewMuseVoice('char-voice-select-${char.id}', this, true)" class="px-2.5 py-1.5 rounded-lg bg-[#2d2d2d] hover:bg-[#37373d] text-[#38bdf8] hover:text-white border border-[#3c3c3c] text-[11px] font-semibold flex items-center space-x-1 shrink-0 transition cursor-pointer" title="Nghe thử giọng đọc mẫu">
            <i data-lucide="volume-2" class="w-3.5 h-3.5"></i>
            <span>Nghe thử</span>
          </button>
        </div>
        <input id="char-voice-input-${char.id}" type="text" value="${escapeHtml(char.voice_prompt || '')}" oninput="updateCharacterVoice('${char.id}', this.value)" placeholder="VD: Fluid Hammock — Casual (Nam) hoặc mô tả giọng tùy chỉnh..." class="w-full bg-surface-950/80 border border-surface-600 focus:border-cyan-400 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none">
      </div>

      <!-- Reference Images & Paste Zone -->
      <div class="space-y-1.5">
        <div class="flex items-center justify-between text-[10px] text-slate-400">
          <div class="flex items-center space-x-1.5">
            <span>Ảnh tham chiếu (${imgCount}/3 ảnh chuẩn):</span>
            ${isGeneratingPortraits ? `<span class="text-cyan-300 animate-pulse font-bold flex items-center space-x-1"><i data-lucide="loader-2" class="w-3 h-3 animate-spin"></i><span>${char._genStatusText || 'Đang tạo...'}</span></span>` : ''}
          </div>
          <span class="text-cyan-400 font-semibold">Ctrl + V để dán ảnh</span>
        </div>

        ${imagesHtml}

        <div id="char-dropzone-${char.id}" tabindex="0" onpaste="handleCharacterPaste(event, '${char.id}')" class="border border-dashed border-surface-600 hover:border-cyan-400 rounded-lg p-2 text-center bg-surface-950/50 hover:bg-surface-950 transition cursor-pointer flex items-center justify-between px-3">
          <input type="file" id="char-file-${char.id}" accept="image/*" multiple class="hidden" onchange="handleCharacterUpload(event, '${char.id}')">
          <div onclick="document.getElementById('char-file-${char.id}').click()" class="flex items-center space-x-2 text-left">
            <i data-lucide="image-plus" class="w-4 h-4 text-cyan-400 shrink-0"></i>
            <span class="text-[11px] text-slate-300">Bấm chọn ảnh hoặc bấm <kbd class="px-1 py-0.5 rounded bg-surface-800 text-[10px] text-cyan-300 font-mono">Ctrl+V</kbd> dán</span>
          </div>
          <div class="flex items-center space-x-1.5 shrink-0">
            <button type="button" onclick="openCharLibraryPickerModal('${char.id}')" title="Thêm ảnh từ nhân vật đã tạo (Kho nhân vật)" class="w-7 h-7 rounded-md bg-[#2d2d2d] hover:bg-[#37373d] text-[#4ec9b0] hover:text-white border border-[#3c3c3c] flex items-center justify-center transition cursor-pointer">
              <i data-lucide="plus" class="w-4 h-4"></i>
            </button>
            <button type="button" onclick="generateAll3CharacterPortraits('${char.id}')" id="btn-gen-char-${char.id}" ${isGeneratingPortraits ? 'disabled' : ''} class="px-2.5 py-1.5 rounded-md bg-[#0078d4] hover:bg-[#1f8ad2] disabled:opacity-50 text-white text-[10px] font-semibold flex items-center space-x-1 shrink-0 transition cursor-pointer">
              <i data-lucide="${isGeneratingPortraits ? 'loader-2' : 'sparkles'}" class="w-3.5 h-3.5 ${isGeneratingPortraits ? 'animate-spin' : ''}"></i>
              <span>${isGeneratingPortraits ? (char._genStatusText || 'Đang vẽ...') : (imgCount >= 3 ? 'AI Vẽ Lại 3 Ảnh' : 'AI Tạo 3 Ảnh')}</span>
            </button>
          </div>
        </div>
      </div>
    `;

    container.appendChild(card);
  });

  lucide.createIcons();
}

function addNewCharacter() {
  const idx = movieState.characters.length + 1;
  const newColor = MOVIE_PALETTE[(idx - 1) % MOVIE_PALETTE.length];
  movieState.characters.push({
    id: `char_${Date.now()}`,
    name: `Nhân vật #${idx}`,
    description: `Trang phục và phong thái chuẩn điện ảnh ${movieState.stylePreset}.`,
    voice_prompt: '',
    color: newColor,
    images: [],
  });
  saveMovieStateCache();
  renderMovieCharacters();
  renderCharacterLegend();
  renderMovieScenes(); // update highlights
}

async function deleteCharacter(charId) {
  const char = movieState.characters.find(c => c.id === charId);
  if (!char) return;
  const ok = await customConfirm(`Bạn có chắc chắn muốn xóa nhân vật "${char.name}" không?`, 'Xoá nhân vật', 'Xoá', 'Huỷ', true);
  if (!ok) return;

  movieState.characters = movieState.characters.filter(c => c.id !== charId);
  saveMovieStateCache();
  renderMovieCharacters();
  renderCharacterLegend();
  renderMovieScenes();
}

function updateCharacterName(charId, newName) {
  const char = movieState.characters.find(c => c.id === charId);
  if (char) {
    char.name = newName.trim() || 'Nhân vật';
    saveMovieStateCache();
    renderCharacterLegend();
    renderMovieScenes();
  }
}

function updateCharacterDesc(charId, newDesc) {
  const char = movieState.characters.find(c => c.id === charId);
  if (char) {
    char.description = newDesc;
    saveMovieStateCache();
  }
}

// ==================== VOICE CATALOG & PREVIEW ====================
const MUSE_VOICES_MALE = [
  'Questioning Satchel — Curious',
  'Kindhearted Jetty — Confident',
  'Tenacious Mooring — Resolute',
  'Zealous Harbor — Booming',
  'Helio — Friendly',
  'Neighborly Syrup — Fast',
  'Boomy Mountain — Regal',
  'Engaging Plum — Engaging',
  'Fluid Hammock — Casual',
  'Gruff Brick — Easy',
  'Loud Gravel — Raspy',
  'Polished Coin — Professional',
  'Satiny Moon — Soothing',
  'Husky Campfire — Warm',
  'Warm Pebble — Professional',
  'Burnished Trophy — Enthusiastic',
  'Confident Trumpet — Storyteller',
  'Wise Lighthouse — Wise',
  'Calm Bridge — Uneasy',
  'Intense Cymbal — Villain',
  'Tender Cushion — Warm',
  'Blustery Gong — Reedy',
  'Solemn Pillar — Warm',
  'Neighborly Gate — Friendly',
  'Rumpled Armchair — Avuncular',
  'Wry Noodle — Relaxed',
  'Prudent Seed — Businesslike',
  'Grumpy Cloud — Husky',
  'Thoughtful Boot — Thoughtful',
  'Snooty Chalk — Clear',
  'Chatty Porch — Chatty',
  'Smooth Handshake — Warm',
  'Gracious Scarf — Helpful',
  'Affirming Hearth — Helpful',
  'Piqued Gravel — Intrigued',
  'Paternal Toolbox — Compassionate',
  'Lofty Throne — Candid',
  'Caring Umbrella — Caring',
  'Surprised Firework — Irritated',
  'Cranky Sandpaper — Raspy',
  'Cozy Booth — Husky',
  'Weary Suitcase — Raspy',
  'Loyal Backpack — Helpful',
  'Resonant Lantern — Didactic',
  'Nervy Eggshell — Nasal',
  'Gentle Towel — Growling',
  'Nervy Windsock — Thin',
  'Plainspoken Megaphone — Matter-of-fact',
  'Startled Popcorn — Expressive',
  'Upbeat Buoy — Enthusiastic',
];

const MUSE_VOICES_FEMALE = [
  'Glad Kite — Measured',
  'Aria — Warm',
  'Soothing Ribbon — Polished',
  'Lilting Swing — Light',
  'Bubbly Pompom — Energetic',
  'Cheeky Bubble — Bright',
  'Homespun Basket — Kindly',
  'Coppery Crown — Queen',
  'Dynamic Sparkler — Dynamic',
  'Zippy Cork — Bright',
  'Regal Icicle — Queen',
  'Mellow Saxophone — Friendly',
  'Sunny Apricot — Friendly',
  'Spirited Firecracker — Enthusiastic',
  'Playful Whistle — Nervous',
  'Giddy Confetti — Bright',
  'Jovial Cello — Friendly',
  'Measured Clock — Warm',
  'Huffy Kettle — Airy',
  'Teasing Pin — Friendly',
  'Breezy Skateboard — Youthful',
  'Quizzical Doorway — Intrigued',
  'Decisive Hammer — Sharp-edged',
  'Quick Scissors — Bright',
  'Concerned Cushion — Concerned',
  'Practical Map — Nasal',
  'Curious Ladder — Curious',
  'Questioning Candle — Questioning',
  'Harried Postcard — Raspy',
  'Precise Window — Professional',
  'Direct Thorn — Warm',
  'Composed Pendulum — Reassuring',
  'Engaged Bench — Interested',
  'Doting Cradle — Loving',
  'Peppery Flare — Clear',
  'Lively Cave — Dark',
  'Mysterious Candle — Fortune Teller',
  'Nurturing Meadow — Gentle',
  'Tranquil Saucer — Princess',
  'Astute Quill — Wise',
  'Wistful Charm — Smoky',
  'Moody Archway — Smooth',
  'Elegant Pendant — Smooth',
  'Homey Slipper — Warm',
  'Restful Harbor — Soothing',
  'Sparkling Kite — Energetic',
  'Animated Cymbal — Intense',
  'Tranquil Basket — Animated',
  'Eager Feather — Nervous',
  'Giggly Bell — Energetic',
];

let _cachedVoiceSlugs = new Set();
let _cachedVoiceDetails = {};
let _voicePreviewAudio = null;
let _voicePreviewBtn = null;
let _voicesManagerFilter = 'all';

function updateVoicesCountBadges() {
  const total = MUSE_VOICES_MALE.length + MUSE_VOICES_FEMALE.length;
  const cachedCount = _cachedVoiceSlugs.size;
  const sideEl = document.getElementById('sidebar-voices-count');
  if (sideEl) sideEl.innerText = `${cachedCount}/${total}`;
  const badgeEl = document.getElementById('voices-cached-badge');
  if (badgeEl) badgeEl.innerText = `Đã lưu: ${cachedCount} / ${total}`;
}

async function loadCachedVoicesList() {
  try {
    const res = await fetch('/api/voices/cached');
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data.cached)) {
      _cachedVoiceSlugs = new Set(data.cached);
    }
    _cachedVoiceDetails = data.details || {};
    updateVoicesCountBadges();
  } catch (_) {}
}
loadCachedVoicesList();

async function loadVoicesManager() {
  await loadCachedVoicesList();
  renderVoicesManagerGrid();
}

function setVoicesFilter(filter) {
  _voicesManagerFilter = filter || 'all';
  ['all', 'male', 'female', 'cached'].forEach(f => {
    const btn = document.getElementById(`voices-filter-${f}`);
    if (!btn) return;
    if (f === _voicesManagerFilter) {
      btn.className = 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#0078d4] text-white cursor-pointer';
    } else if (f === 'cached') {
      btn.className = 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#1e1e1e] text-emerald-300 border border-[#3c3c3c] hover:border-emerald-500/50 cursor-pointer';
    } else {
      btn.className = 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#1e1e1e] text-slate-300 border border-[#3c3c3c] hover:text-white cursor-pointer';
    }
  });
  renderVoicesManagerGrid();
}

function renderVoicesManagerGrid() {
  const grid = document.getElementById('voices-manager-grid');
  if (!grid) return;

  const q = (document.getElementById('voices-search-input')?.value || '').trim().toLowerCase();
  const allVoices = [
    ...MUSE_VOICES_MALE.map(label => ({ label, gender: 'Nam', genderKey: 'male' })),
    ...MUSE_VOICES_FEMALE.map(label => ({ label, gender: 'Nữ', genderKey: 'female' })),
  ].map(item => {
    const parts = item.label.split('—');
    const name = (parts[0] || item.label).trim();
    const tone = (parts[1] || '').trim();
    const slug = _voiceSlugClient(name);
    const isCached = _cachedVoiceSlugs.has(slug);
    const detail = _cachedVoiceDetails[slug] || null;
    return { ...item, name, tone, slug, isCached, detail };
  });

  const filtered = allVoices.filter(v => {
    if (_voicesManagerFilter === 'male' && v.genderKey !== 'male') return false;
    if (_voicesManagerFilter === 'female' && v.genderKey !== 'female') return false;
    if (_voicesManagerFilter === 'cached' && !v.isCached) return false;
    if (q && !v.label.toLowerCase().includes(q) && !v.slug.includes(q)) return false;
    return true;
  });

  updateVoicesCountBadges();

  if (!filtered.length) {
    grid.innerHTML = `<div class="col-span-full py-10 text-center text-xs text-slate-400 border border-dashed border-[#3c3c3c] rounded-xl">Không tìm thấy giọng đọc phù hợp.</div>`;
    return;
  }

  grid.innerHTML = filtered.map(v => {
    const genderBadge = v.genderKey === 'male'
      ? `<span class="text-[10px] px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30 font-semibold">Nam</span>`
      : `<span class="text-[10px] px-2 py-0.5 rounded-full bg-pink-500/15 text-pink-300 border border-pink-500/30 font-semibold">Nữ</span>`;
    const cacheBadge = v.isCached
      ? `<span class="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold" title="Đã lưu tại static/voice_previews/${v.slug}.mp3">✓ Đã lưu</span>`
      : `<span class="text-[10px] px-2 py-0.5 rounded-full bg-slate-700/50 text-slate-400 border border-slate-600/40">Chưa tải</span>`;
    const sizeLabel = v.detail?.size_bytes ? `${Math.round(v.detail.size_bytes / 1024)} KB` : '';

    return `
      <div class="rounded-xl p-4 bg-[#252526] border ${v.isCached ? 'border-emerald-500/30' : 'border-[#333333]'} flex flex-col justify-between gap-3">
        <div class="space-y-1.5">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <div class="text-sm font-bold text-white truncate">${escapeHtml(v.name)}</div>
              <div class="text-[11px] text-amber-300/90 font-medium">${escapeHtml(v.tone || 'Mặc định')}</div>
            </div>
            <div class="flex items-center space-x-1 shrink-0">
              ${genderBadge}
              ${cacheBadge}
            </div>
          </div>
          <div class="text-[10px] text-slate-500 font-mono truncate">static/voice_previews/${v.slug}.mp3 ${sizeLabel ? `(${sizeLabel})` : ''}</div>
        </div>
        <div class="flex items-center justify-between gap-2 pt-1 border-t border-white/[0.05]">
          <button type="button" onclick="previewMuseVoice('${escapeHtml(v.name)}', this, false)" class="flex-1 px-3 py-1.5 rounded-lg bg-[#2d2d2d] hover:bg-[#37373d] text-[#38bdf8] hover:text-white border border-[#3c3c3c] text-xs font-semibold flex items-center justify-center space-x-1.5 transition cursor-pointer">
            <i data-lucide="volume-2" class="w-3.5 h-3.5"></i>
            <span>Nghe thử</span>
          </button>
          ${v.isCached ? `<button type="button" onclick="deleteCachedVoicePreview('${v.slug}')" title="Xóa file đã lưu để tạo lại" class="px-2.5 py-1.5 rounded-lg bg-[#1e1e1e] hover:bg-rose-500/15 text-slate-400 hover:text-rose-300 border border-[#3c3c3c] text-xs transition cursor-pointer"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>` : ''}
        </div>
      </div>
    `;
  }).join('');

  if (window.lucide) lucide.createIcons();
}

async function deleteCachedVoicePreview(slug) {
  try {
    const res = await fetch(`/api/voices/preview/${encodeURIComponent(slug)}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Không xóa được file giọng.');
    _cachedVoiceSlugs.delete(slug);
    delete _cachedVoiceDetails[slug];
    updateVoicesCountBadges();
    renderVoicesManagerGrid();
    showToast('Đã xóa bản nghe thử đã lưu.', 'info');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function _voiceSlugClient(label) {
  return String(label || '')
    .split('—')[0]
    .split('(')[0]
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function findMatchingVoicePreset(voicePrompt) {
  const raw = String(voicePrompt || '').trim();
  if (!raw) return '';
  const all = [
    ...MUSE_VOICES_MALE.map(v => `${v} (Nam)`),
    ...MUSE_VOICES_FEMALE.map(v => `${v} (Nữ)`),
  ];
  const exact = all.find(v => v.toLowerCase() === raw.toLowerCase());
  if (exact) return exact;
  const rawBase = raw.split('—')[0].split('(')[0].trim().toLowerCase();
  const byBase = all.find(v => v.split('—')[0].trim().toLowerCase() === rawBase);
  return byBase || '';
}

function buildVoiceOptionsHtml(currentVoicePrompt) {
  const matched = findMatchingVoicePreset(currentVoicePrompt);
  const renderOpt = (label, genderTag) => {
    const val = `${label} (${genderTag})`;
    const slug = _voiceSlugClient(label);
    const cachedMark = _cachedVoiceSlugs.has(slug) ? ' ✓' : '';
    const sel = matched === val ? ' selected' : '';
    return `<option value="${escapeHtml(val)}"${sel}>${escapeHtml(label)}${cachedMark}</option>`;
  };
  return `
    <option value="">-- Chọn giọng đọc mẫu (Nam / Nữ) --</option>
    <optgroup label="🎙️ Giọng Nam (${MUSE_VOICES_MALE.length})">
      ${MUSE_VOICES_MALE.map(v => renderOpt(v, 'Nam')).join('')}
    </optgroup>
    <optgroup label="🎙️ Giọng Nữ (${MUSE_VOICES_FEMALE.length})">
      ${MUSE_VOICES_FEMALE.map(v => renderOpt(v, 'Nữ')).join('')}
    </optgroup>
  `;
}

function selectCharacterVoicePreset(charId, val) {
  const char = movieState.characters.find(c => c.id === charId);
  if (char) {
    char.voice_name = val || '';
    saveMovieStateCache();
  }
}

function selectLibraryVoicePreset(itemId, val) {
  const item = characterLibraryState.items.find(x => x.id === itemId);
  if (item) {
    item.voice_name = val || '';
  }
}

function _resetVoicePreviewBtn(btn) {
  if (!btn) return;
  btn.disabled = false;
  btn.innerHTML = `<i data-lucide="volume-2" class="w-3.5 h-3.5"></i><span>Nghe thử</span>`;
  if (window.lucide) lucide.createIcons();
}

async function previewMuseVoice(voicePromptOrId, btnEl, isInputId = false) {
  const raw = isInputId
    ? (document.getElementById(voicePromptOrId)?.value || '').trim()
    : String(voicePromptOrId || '').trim();
  const cleanName = raw.split('—')[0].split('(')[0].trim();

  if (!cleanName) {
    showToast('Vui lòng chọn một giọng đọc trước khi nghe thử.', 'error');
    return;
  }

  // Toggle stop if clicking the currently playing button
  if (_voicePreviewAudio && _voicePreviewBtn === btnEl && !_voicePreviewAudio.paused) {
    _voicePreviewAudio.pause();
    _voicePreviewAudio = null;
    _resetVoicePreviewBtn(btnEl);
    _voicePreviewBtn = null;
    return;
  }

  if (_voicePreviewAudio) {
    _voicePreviewAudio.pause();
    _voicePreviewAudio = null;
    if (_voicePreviewBtn) _resetVoicePreviewBtn(_voicePreviewBtn);
  }

  const slug = _voiceSlugClient(cleanName);

  const startPlayback = async (audioSrc, fromCache, isNewlyGenerated = false) => {
    const srcWithBust = isNewlyGenerated ? `${audioSrc}?t=${Date.now()}` : audioSrc;
    const audio = new Audio(srcWithBust);
    _voicePreviewAudio = audio;
    _voicePreviewBtn = btnEl;

    if (btnEl) {
      btnEl.disabled = false;
      btnEl.innerHTML = `<i data-lucide="square" class="w-3.5 h-3.5"></i><span>Dừng</span>`;
      if (window.lucide) lucide.createIcons();
    }

    audio.onended = () => {
      if (_voicePreviewAudio === audio) {
        _voicePreviewAudio = null;
        _resetVoicePreviewBtn(_voicePreviewBtn);
        _voicePreviewBtn = null;
      }
    };
    audio.onerror = () => {
      if (_voicePreviewAudio === audio) {
        _voicePreviewAudio = null;
        _resetVoicePreviewBtn(_voicePreviewBtn);
        _voicePreviewBtn = null;
      }
      showToast('Không phát được file âm thanh.', 'error');
    };
    await audio.play();
    showToast(
      fromCache
        ? `🔊 Đang phát giọng ${cleanName} (đã lưu sẵn)`
        : `🔊 Đã tạo & lưu giọng ${cleanName} từ MuseAI`,
      'success'
    );
  };

  // Fast path: if already cached locally, play static file immediately without backend round-trip
  if (slug && _cachedVoiceSlugs.has(slug)) {
    try {
      await startPlayback(`/static/voice_previews/${slug}.mp3`, true, false);
      return;
    } catch (_) {
      // Fall through to POST /api/voices/preview if static file is missing
      _cachedVoiceSlugs.delete(slug);
    }
  }

  if (btnEl) {
    btnEl.disabled = true;
    btnEl.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>Đang tải...</span>`;
    if (window.lucide) lucide.createIcons();
  }

  try {
    const res = await fetch('/api/voices/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ voice_name: cleanName }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không lấy được giọng nghe thử.');

    if (data.slug) {
      _cachedVoiceSlugs.add(data.slug);
      updateVoicesCountBadges();
      if (!data.cached) {
        loadVoicesManager();
      }
    }
    await startPlayback(data.audio_url, Boolean(data.cached), !data.cached);
  } catch (err) {
    _resetVoicePreviewBtn(btnEl);
    showToast(err.message || 'Lỗi nghe thử giọng đọc.', 'error');
  }
}

function updateCharacterVoice(charId, newVoice) {
  const char = movieState.characters.find(c => c.id === charId);
  if (char) {
    char.voice_prompt = newVoice;
    saveMovieStateCache();
  }
}

function changeCharacterColor(charId, newColor) {
  const char = movieState.characters.find(c => c.id === charId);
  if (char) {
    char.color = newColor;
    saveMovieStateCache();
    renderMovieCharacters();
    renderCharacterLegend();
    renderMovieScenes();
  }
}

// Character Image Upload & Paste
async function handleCharacterUpload(e, charId) {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;
  await uploadFilesForCharacter(files, charId);
}

async function handleCharacterPaste(e, charId) {
  if (e._charPasteHandled) return;
  const clipboardData = e.clipboardData || window.clipboardData;
  if (!clipboardData) return;

  const files = [];
  const items = clipboardData.items || [];
  for (let i = 0; i < items.length; i++) {
    if (items[i].type && items[i].type.indexOf('image') !== -1) {
      const blob = items[i].getAsFile();
      if (blob) files.push(blob);
    }
  }
  if (files.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
    for (const f of clipboardData.files) {
      if (f.type && f.type.indexOf('image') !== -1) files.push(f);
    }
  }

  if (files.length > 0) {
    e._charPasteHandled = true;
    e.preventDefault();
    e.stopPropagation();
    showToast('📋 Đang tải ảnh vừa dán lên...');
    await uploadFilesForCharacter(files, charId);
  }
}

document.addEventListener('paste', (e) => {
  if (e._charPasteHandled) return;
  const movieTab = document.getElementById('tab-movie');
  if (!movieTab || movieTab.classList.contains('hidden')) return;
  const targetCharId =
    window._hoveredCharacterId ||
    (movieState.characters && movieState.characters.length === 1 ? movieState.characters[0].id : null);
  if (targetCharId) {
    handleCharacterPaste(e, targetCharId);
  }
});

async function uploadFilesForCharacter(files, charId) {
  const char = movieState.characters.find(c => c.id === charId);
  if (!char) return;

  for (const file of files) {
    const formData = new FormData();
    formData.append('file', file);
    try {
      const res = await fetch('/api/upload', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (res.ok && data.url) {
        if (!char.images) char.images = [];
        char.images.push({
          id: `img_${Date.now()}_${Math.random()}`,
          local_path: data.local_path,
          url: data.url,
          name: file.name,
        });
      }
    } catch (err) {
      console.warn('Lỗi tải ảnh nhân vật:', err);
    }
  }
  saveMovieStateCache();
  renderMovieCharacters();
  const updatedChar = movieState.characters.find(c => c.id === charId);
  if (updatedChar) syncMovieCharactersToLibrary([updatedChar]);
}

async function deleteCharacterImage(charId, imgIdx, e) {
  if (e) e.stopPropagation();
  const char = movieState.characters.find(c => c.id === charId);
  if (!char || !char.images || !char.images[imgIdx]) return;
  const imgName = char.images[imgIdx].name || `Ảnh #${imgIdx + 1}`;
  const charName = char.name || 'nhân vật';

  const confirmed = await customConfirm(
    `Bạn có chắc chắn muốn xoá ${imgName} của nhân vật "${charName}" không?`,
    'Xác nhận xoá ảnh',
    'Xoá ảnh',
    'Huỷ',
    true
  );
  if (!confirmed) return;

  char.images.splice(imgIdx, 1);
  saveMovieStateCache();
  renderMovieCharacters();
  renderMovieScenes();
  showToast('Đã xoá ảnh tham chiếu thành công.');
}

// AI Generate 3 Standard Character Portraits (Cận mặt, Bán thân, Toàn thân)
async function generateAll3CharacterPortraits(charId) {
  const char = movieState.characters.find(c => c.id === charId);
  if (!char) return;

  const btn = document.getElementById(`btn-gen-char-${charId}`);
  if (btn) btn.disabled = true;

  char._isGenerating = true;
  if (!Array.isArray(char.images)) char.images = [];

  const angles = [
    { index: 1, name: "Ảnh 1: Cận Cảnh Mặt" },
    { index: 2, name: "Ảnh 2: Bán Thân 3/4" },
    { index: 3, name: "Ảnh 3: Toàn Thân Đứng" }
  ];

  try {
    for (const ang of angles) {
      char._genStatusText = `${ang.name}...`;
      renderMovieCharacters();

      const res = await fetch('/api/movie/generate_character_portrait', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          character_id: char.id,
          character_name: char.name,
          character_description: char.description || '',
          style_preset: movieState.stylePreset,
          angle_index: ang.index,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `Không thể tạo ${ang.name}`);

      if (data.image) {
        // Remove old image with same angle name if any
        char.images = char.images.filter(x => !(x.name && x.name.includes(`Ảnh ${ang.index}:`)));
        char.images.push(data.image);
        saveMovieStateCache();
        renderMovieCharacters();
        renderMovieScenes();
      }
    }
  } catch (err) {
    await customAlert(`Lỗi tạo 3 ảnh cho "${char.name}": ` + err.message, "Lỗi tạo ảnh nhân vật", "error");
  } finally {
    delete char._isGenerating;
    delete char._genStatusText;
    renderMovieCharacters();
    syncMovieCharactersToLibrary([char]);
  }
}

// Automatic background generation of 3 portraits for new script characters
let _isAutoDrawingCharacters = false;
async function autoGenerateMissingCharacterPortraits(charsList) {
  if (_isAutoDrawingCharacters) return;
  _isAutoDrawingCharacters = true;
  try {
    for (const char of charsList) {
      if (!char._isGenerating && (!char.images || char.images.length === 0)) {
        await generateAll3CharacterPortraits(char.id);
      }
    }

    sendTelegramNotification('characters_done', `🖼️ [23zô AI Studio] Đã vẽ xong ảnh chuẩn cho các nhân vật của phim "${movieState.title}".`);

    // Check if auto-produce movie is enabled
    if (isAutoProduceEnabled() && movieState.scenes.length > 0 && !movieState.isGenerating) {
      showToast('✨ Đã tạo xong tất cả ảnh nhân vật! Đang tự động bắt đầu sản xuất phim...', 'success');
      setTimeout(() => {
        startAutoMovieGeneration();
      }, 1500);
    }
  } finally {
    _isAutoDrawingCharacters = false;
  }
}

function getInvolvedCharacterVoices(scene) {
  const voices = {};
  const charNames = (scene.characters_involved || []).map(s => (s || '').trim().toLowerCase());
  const diagLower = (scene.dialogue || '').toLowerCase();
  const sitLower = (scene.situation || '').toLowerCase();

  movieState.characters.forEach(char => {
    const vn = (char.voice_name || '').trim();
    const vp = (char.voice_prompt || '').trim();
    const combined = (vn && vp) ? `[Giọng Muse: ${vn}] ${vp}` : (vn || vp);
    if (!combined) return;
    const cName = (char.name || '').trim().toLowerCase();
    if (!cName) return;
    const isMatched =
      charNames.includes(cName) ||
      charNames.some(cn => cn.includes(cName) || cName.includes(cn)) ||
      diagLower.includes(cName) ||
      sitLower.includes(cName);
    if (isMatched) {
      voices[char.name] = combined;
    }
  });
  return voices;
}

// Helper: Collect primary reference images for a scene's involved characters + custom scene images (capped to max 3 images to prevent Noise framing overflow)
function getInvolvedCharacterImages(scene) {
  const involved = [];
  const customList = Array.isArray(scene.custom_images) ? scene.custom_images : [];
  customList.forEach((img, customIdx) => {
    const p = img.local_path || img.path || img.url;
    if (p && !involved.some(x => x.path === p)) {
      involved.push({
        path: p,
        url: img.url || img.local_path || img.path,
        name: img.name || 'Ảnh đính kèm',
        charName: 'Ảnh cảnh',
        color: '#38bdf8',
        isCustom: true,
        customIdx,
      });
    }
  });

  const charNames = (scene.characters_involved || []).map(s => (s || '').trim().toLowerCase());

  const matchedChars = movieState.characters.filter(char => {
    const cName = (char.name || '').trim().toLowerCase();
    return charNames.includes(cName) || 
           charNames.some(cn => cn.includes(cName) || cName.includes(cn)) ||
           (charNames.length === 0 && (
             (scene.situation || '').toLowerCase().includes(cName) ||
             (scene.dialogue || '').toLowerCase().includes(cName)
           ));
  });

  const maxPerChar = matchedChars.length > 1 ? 1 : 2;

  matchedChars.forEach(char => {
    if (Array.isArray(char.images) && char.images.length > 0) {
      const selected = char.images.slice(0, maxPerChar);
      selected.forEach(img => {
        const p = img.local_path || img.url;
        if (p && !involved.some(x => x.path === p)) {
          involved.push({
            path: p,
            url: img.url || img.local_path,
            name: img.name || 'Ảnh tham chiếu',
            charName: char.name,
            color: char.color || '#06b6d4'
          });
        }
      });
    }
  });

  // If still empty and there are characters with images, include at most 2 available character images
  if (involved.length === 0 && movieState.characters.length > 0) {
    movieState.characters.forEach(char => {
      if (Array.isArray(char.images) && char.images.length > 0 && involved.length < 2) {
        const img = char.images[0];
        const p = img.local_path || img.url;
        if (p && !involved.some(x => x.path === p)) {
          involved.push({
            path: p,
            url: img.url || img.local_path,
            name: img.name || 'Ảnh tham chiếu',
            charName: char.name,
            color: char.color || '#06b6d4'
          });
        }
      }
    });
  }

  return involved.slice(0, 3);
}

function triggerMovieSceneImagePicker(sceneIdx) {
  const inp = document.getElementById(`movie-scene-file-${sceneIdx}`);
  if (inp) inp.click();
}

async function handleMovieSceneImageFiles(sceneIdx, files) {
  const scene = movieState.scenes[sceneIdx];
  if (!scene || !files || !files.length) return;
  if (!Array.isArray(scene.custom_images)) scene.custom_images = [];

  let added = 0;
  for (const file of Array.from(files)) {
    if (!file.type || !file.type.startsWith('image/')) continue;
    const fd = new FormData();
    fd.append('file', file, file.name || `scene_${sceneIdx + 1}_${Date.now()}.png`);
    try {
      const res = await fetch('/api/upload', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Upload thất bại');
      scene.custom_images.push({
        url: data.url,
        local_path: data.local_path,
        path: data.local_path || data.url,
        name: data.filename || file.name || 'Ảnh đính kèm',
      });
      added++;
    } catch (err) {
      showToast('Không thể tải ảnh lên: ' + err.message, 'error');
    }
  }

  if (added > 0) {
    saveMovieStateCache();
    renderMovieScenes();
    showToast(`✅ Đã thêm ${added} ảnh vào Cảnh #${scene.scene_index || sceneIdx + 1}`);
  }
}

async function handleMovieScenePaste(event, sceneIdx) {
  const items = event?.clipboardData?.items;
  if (!items) return;
  const imageFiles = [];
  for (const item of Array.from(items)) {
    if (item.kind === 'file' && item.type && item.type.startsWith('image/')) {
      const f = item.getAsFile();
      if (f) imageFiles.push(f);
    }
  }
  if (imageFiles.length > 0) {
    event.preventDefault();
    await handleMovieSceneImageFiles(sceneIdx, imageFiles);
  }
}

function removeMovieSceneCustomImage(sceneIdx, customIdx) {
  const scene = movieState.scenes[sceneIdx];
  if (!scene || !Array.isArray(scene.custom_images)) return;
  scene.custom_images.splice(customIdx, 1);
  saveMovieStateCache();
  renderMovieScenes();
}

// ==================== CHARACTER NAME HIGHLIGHTING ====================
// User requirement: "tên mỗi nhân vật cho một màu riêng để lúc hiện ở kịch bản cho dễ nhìn, ví dụ bà lão là tên màu đỏ thì ở kịch bản từng promt mà có nhắc tới bà lão thì chữ bà lão đó cũng màu đó"
function highlightCharacterNamesInText(text) {
  if (!text) return '';
  let formatted = escapeHtml(text);

  // Sort characters by longest name first to avoid partial overlap replacement
  const sortedChars = [...movieState.characters].sort((a, b) => b.name.length - a.name.length);

  sortedChars.forEach(char => {
    if (!char.name || char.name.length < 2) return;
    const escapedName = escapeHtml(char.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(\\b${escapedName}\\b|@${escapedName})`, 'gi');

    formatted = formatted.replace(regex, (match) => {
      return `<span class="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-bold mx-0.5" style="color: ${char.color}; background-color: ${char.color}22; border: 1px solid ${char.color}55;">${match}</span>`;
    });
  });

  return formatted;
}

// ==================== SCENE STORYBOARD RENDERING ====================
function renderMovieScenes() {
  const container = document.getElementById('movie-scenes-container');
  const countBadge = document.getElementById('movie-scenes-count-badge');
  const durText = document.getElementById('movie-total-duration-text');
  const renderedText = document.getElementById('movie-rendered-count-text');

  if (!container) return;

  const totalScenes = movieState.scenes.length;
  const renderedCount = movieState.scenes.filter(s => s.video_url).length;
  const totalDuration = movieState.scenes.reduce((sum, s) => sum + (parseInt(s.duration, 10) || 8), 0);

  if (countBadge) countBadge.innerText = `${totalScenes} cảnh`;
  if (durText) durText.innerText = `${totalDuration}s`;
  if (renderedText) renderedText.innerText = `${renderedCount}/${totalScenes} cảnh`;
  syncMovieStartSceneSelect();
  if (typeof renderMovieScenesManagerList === 'function') {
    const mgrModal = document.getElementById('movie-scenes-manager-modal');
    const activeIsMgrTextarea = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.managerSceneIdx !== undefined;
    if (mgrModal && !mgrModal.classList.contains('hidden') && !activeIsMgrTextarea) {
      renderMovieScenesManagerList();
    }
  }
  updateMoviePageTitle();
  renderMovieProgressScenesStrip();

  if (totalScenes === 0) {
    container.innerHTML = `
      <div class="py-16 text-center text-slate-500 text-xs space-y-2">
        <i data-lucide="clapperboard" class="w-10 h-10 mx-auto text-slate-600"></i>
        <p class="text-sm">Chưa có phân cảnh nào.</p>
        <p class="text-slate-400">Hãy nhập kịch bản bên trái rồi bấm <b>Phân Tích Kịch Bản</b> để tạo phân cảnh tự động.</p>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  container.innerHTML = '';

  movieState.scenes.forEach((scene, idx) => {
    const card = document.createElement('div');
    const isGenerating = scene.status === 'generating';
    const isDone = scene.status === 'done' || Boolean(scene.video_url);

    card.className = `p-4 rounded-xl bg-[#252526] border transition space-y-3 relative ${
      isGenerating
        ? 'border-[#0078d4] ring-1 ring-[#0078d4]/40'
        : isDone
        ? 'border-emerald-500/35 bg-[#252526]'
        : 'border-[#333333] hover:border-[#3c3c3c]'
    }`;

    // Characters involved tags & reference images
    const refImages = getInvolvedCharacterImages(scene);
    const charTags = (scene.characters_involved || []).map(name => {
      const char = movieState.characters.find(c => c.name.toLowerCase() === name.toLowerCase());
      const color = char ? char.color : '#38bdf8';
      return `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold" style="color: ${color}; background-color: ${color}22; border: 1px solid ${color}44;">@${escapeHtml(name)}</span>`;
    }).join(' ');

    // Video Player / Preview (no eager network load on scene cards; click to play so modal/theater gets full priority)
    let mediaSection = '';
    if (scene.video_url) {
      mediaSection = `
        <div class="relative rounded-xl overflow-hidden bg-surface-950 border border-white/10 py-6 px-4 flex items-center justify-center group cursor-pointer hover:border-cyan-400/50 transition" onclick="playInlineSceneVideo(this, '${escapeHtml(scene.video_url)}')">
          <div class="flex items-center space-x-3">
            <div class="w-10 h-10 rounded-full bg-cyan-500/20 border border-cyan-400/40 text-cyan-300 flex items-center justify-center group-hover:scale-110 transition">
              <i data-lucide="play" class="w-4 h-4 fill-current ml-0.5"></i>
            </div>
            <div class="text-left">
              <div class="text-xs font-bold text-slate-200 group-hover:text-white">Bấm để phát video Cảnh #${scene.scene_index}</div>
              <div class="text-[10px] text-slate-400">Không tải trước để ưu tiên tốc độ cho Rạp phim &amp; Xem nhanh</div>
            </div>
          </div>
        </div>
      `;
    } else if (isGenerating) {
      mediaSection = `
        <div class="rounded-xl overflow-hidden bg-cyan-950/30 border border-cyan-400/40 py-6 text-center space-y-2">
          <div class="w-8 h-8 border-3 border-cyan-400 border-t-transparent rounded-full animate-spin mx-auto"></div>
          <p class="text-xs font-bold text-cyan-300">Đang sản xuất cảnh này...</p>
        </div>
      `;
    }

    card.innerHTML = `
      <!-- Scene Card Header -->
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center space-x-2">
          <span class="text-xs font-extrabold uppercase px-2.5 py-1 rounded-lg bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">CẢNH #${scene.scene_index}</span>
          <div class="flex items-center space-x-1">
            ${charTags}
          </div>
        </div>

        <div class="flex items-center space-x-1.5">
          <!-- Duration selector (tối đa 10 giây) -->
          <select onchange="updateSceneDuration(${idx}, this.value)" class="bg-surface-950 border border-surface-600 focus:border-cyan-400 rounded-lg px-2 py-1 text-xs text-cyan-300 font-bold focus:outline-none cursor-pointer">
            <option value="5" ${scene.duration == 5 ? 'selected' : ''}>5 giây</option>
            <option value="6" ${scene.duration == 6 ? 'selected' : ''}>6 giây</option>
            <option value="8" ${scene.duration == 8 ? 'selected' : ''}>8 giây</option>
            <option value="10" ${(scene.duration >= 10) ? 'selected' : ''}>10 giây</option>
          </select>

          <!-- Reorder & Action buttons -->
          <button type="button" title="Chuyển lên" onclick="moveMovieScene(${idx}, -1)" ${idx === 0 ? 'disabled' : ''} class="p-1 rounded hover:bg-surface-800 text-slate-400 hover:text-white disabled:opacity-30 transition">
            <i data-lucide="chevron-up" class="w-4 h-4"></i>
          </button>
          <button type="button" title="Chuyển xuống" onclick="moveMovieScene(${idx}, 1)" ${idx === totalScenes - 1 ? 'disabled' : ''} class="p-1 rounded hover:bg-surface-800 text-slate-400 hover:text-white disabled:opacity-30 transition">
            <i data-lucide="chevron-down" class="w-4 h-4"></i>
          </button>
          <button type="button" title="Xóa phân cảnh" onclick="deleteMovieScene(${idx})" class="p-1 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 transition">
            <i data-lucide="trash-2" class="w-4 h-4"></i>
          </button>
        </div>
      </div>

      ${mediaSection}

      <!-- Situation / Tình huống (Colored representation) -->
      <div class="space-y-1">
        <label class="text-[11px] font-semibold text-slate-400 flex items-center justify-between">
          <span>Tình huống & Bối cảnh:</span>
          <span class="text-[10px] text-cyan-400">Gõ @ để gắn thẻ nhân vật</span>
        </label>
        <div class="p-2.5 rounded-xl bg-surface-950/80 border border-white/[0.06] text-xs text-slate-200 leading-relaxed min-h-[38px] cursor-text" onclick="focusSceneEditable(this, 'situation', ${idx})">
          ${highlightCharacterNamesInText(scene.situation || 'Chưa có tình huống')}
        </div>
      </div>

      <!-- Dialogue / Lời thoại (Colored representation) -->
      <div class="space-y-1">
        <label class="text-[11px] font-semibold text-amber-300/80 flex items-center space-x-1">
          <i data-lucide="message-square" class="w-3 h-3 text-amber-400"></i>
          <span>Lời thoại / Thuyết minh:</span>
        </label>
        <div class="p-2.5 rounded-xl bg-amber-950/20 border border-amber-500/20 text-xs text-amber-200 leading-relaxed min-h-[36px] cursor-text" onclick="focusSceneEditable(this, 'dialogue', ${idx})">
          ${highlightCharacterNamesInText(scene.dialogue || 'Không có thoại')}
        </div>
      </div>

      <!-- Attached Character Reference Images for Consistency -->
      <div tabindex="0" onpaste="handleMovieScenePaste(event, ${idx})" class="p-2 rounded-xl bg-surface-950/70 border border-white/[0.05] focus:border-cyan-500/40 focus:outline-none flex items-center justify-between text-[11px] gap-2">
        <div class="flex items-center space-x-2 overflow-hidden flex-1 min-w-0">
          <span class="text-cyan-400 font-bold flex items-center space-x-1 shrink-0">
            <i data-lucide="camera" class="w-3.5 h-3.5"></i>
            <span>Gửi kèm ảnh (${refImages.length} ảnh):</span>
          </span>
          <div class="flex items-center space-x-1.5 overflow-x-auto py-0.5">
            ${refImages.length > 0 ? refImages.map(img => `
              <div class="relative group/img w-7 h-7 rounded-md border shrink-0 overflow-hidden cursor-pointer hover:ring-1 hover:ring-cyan-400 transition" onclick="openImagePreviewModal('${img.url}', '${escapeHtml(img.charName)} - ${escapeHtml(img.name)}')" style="border-color: ${img.color || '#06b6d4'}" title="${escapeHtml(img.name)} (${escapeHtml(img.charName)}) - Bấm để xem ảnh lớn">
                <img src="${img.url}" class="w-full h-full object-cover">
                ${img.isCustom ? `<button type="button" onclick="event.stopPropagation(); removeMovieSceneCustomImage(${idx}, ${img.customIdx})" title="Xóa ảnh này" class="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-rose-600 hover:bg-rose-500 text-white text-[9px] leading-none flex items-center justify-center opacity-0 group-hover/img:opacity-100 transition">×</button>` : ''}
              </div>
            `).join('') : '<span class="text-slate-500 italic text-[10px]">Chưa có ảnh (chọn hoặc Ctrl+V dán ảnh)</span>'}
          </div>
        </div>
        <div class="flex items-center space-x-2 shrink-0">
          <input type="file" id="movie-scene-file-${idx}" accept="image/*" multiple class="hidden" onchange="handleMovieSceneImageFiles(${idx}, this.files); this.value='';">
          <button type="button" onclick="triggerMovieSceneImagePicker(${idx})" class="px-2 py-0.5 rounded-md bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 text-[10px] font-semibold flex items-center space-x-1 transition cursor-pointer" title="Chọn ảnh từ máy hoặc Ctrl+V để dán ảnh">
            <i data-lucide="image-plus" class="w-3 h-3"></i>
            <span>Chọn ảnh</span>
          </button>
          <span class="text-[10px] text-emerald-400 font-semibold hidden sm:inline">✓ Khóa đặc trưng</span>
        </div>
      </div>

      <!-- Video Prompt -->
      <div class="space-y-1">
        <label class="text-[11px] font-semibold text-slate-400 flex items-center justify-between">
          <span>Prompt quay phim AI (Cinematic Prompt):</span>
          <span class="text-[10px] text-slate-500">Chỉnh sửa mô tả góc máy & ánh sáng • Ctrl+V dán ảnh</span>
        </label>
        <textarea rows="5" oninput="updateSceneField(${idx}, 'prompt', this.value)" onpaste="handleMovieScenePaste(event, ${idx})" class="mention-target w-full bg-surface-950 border border-surface-600 focus:border-cyan-400 rounded-xl p-2.5 text-xs text-slate-200 focus:outline-none resize-y leading-relaxed">${escapeHtml(scene.prompt || '')}</textarea>
      </div>

      <!-- Single Scene Action Row -->
      <div class="flex items-center justify-between pt-1 text-xs">
        <span class="text-[10px] ${isDone ? 'text-emerald-400 font-bold' : isGenerating ? 'text-cyan-400 animate-pulse font-bold' : 'text-slate-500'}">
          ${isDone ? '✓ Đã quay xong' : isGenerating ? '● Đang quay video...' : '○ Chờ sản xuất'}
        </span>

        <button type="button" onclick="generateSingleMovieScene(${idx})" class="px-3 py-1 rounded-md bg-[#2d2d2d] hover:bg-[#37373d] text-[#38bdf8] hover:text-white border border-[#3c3c3c] text-xs font-medium flex items-center space-x-1 transition cursor-pointer">
          <i data-lucide="refresh-cw" class="w-3 h-3"></i>
          <span>${isDone ? 'Quay lại cảnh này' : 'Quay cảnh này'}</span>
        </button>
      </div>
    `;

    container.appendChild(card);
  });

  lucide.createIcons();
  attachMentionListeners();
}

// Inline Editable for Situation & Dialogue with @ Autocomplete
function focusSceneEditable(containerEl, field, sceneIdx) {
  const currentVal = movieState.scenes[sceneIdx] ? (movieState.scenes[sceneIdx][field] || '') : '';
  const textarea = document.createElement('textarea');
  textarea.className = 'mention-target w-full bg-surface-950 border border-cyan-400 rounded-xl p-2.5 text-xs text-slate-100 focus:outline-none resize-y leading-relaxed';
  textarea.rows = 4;
  textarea.value = currentVal;

  textarea.onblur = () => {
    updateSceneField(sceneIdx, field, textarea.value);
    renderMovieScenes();
  };

  containerEl.replaceWith(textarea);
  textarea.focus();
  setupMentionInput(textarea);
}

function updateSceneField(idx, field, val) {
  if (movieState.scenes[idx]) {
    movieState.scenes[idx][field] = val;
    saveMovieStateCache();
  }
}

function updateSceneDuration(idx, val) {
  const num = parseInt(val, 10);
  if (movieState.scenes[idx]) {
    movieState.scenes[idx].duration = isNaN(num) ? 8 : Math.min(10, Math.max(5, num));
    saveMovieStateCache();
    renderMovieScenes();
  }
}

function addNewScene() {
  const nextIdx = movieState.scenes.length + 1;
  const involved = movieState.characters.length > 0 ? [movieState.characters[0].name] : [];
  movieState.scenes.push({
    scene_index: nextIdx,
    situation: `Diễn biến Cảnh #${nextIdx}...`,
    dialogue: `Lời thoại Cảnh #${nextIdx}...`,
    duration: 8,
    characters_involved: involved,
    prompt: `Cinematic 4K, ${movieState.stylePreset}, Scene ${nextIdx}. Featuring ${involved.join(', ')}, photorealistic lighting, 8k masterpiece`,
    status: 'idle',
    video_url: null,
  });
  saveMovieStateCache();
  renderMovieScenes();
}

async function deleteMovieScene(idx) {
  const sc = movieState.scenes[idx];
  if (!sc) return;
  const ok = await customConfirm(`Bạn có chắc chắn muốn xóa Cảnh #${sc.scene_index} không?`, 'Xoá phân cảnh', 'Xoá', 'Huỷ', true);
  if (!ok) return;

  movieState.scenes.splice(idx, 1);
  movieState.scenes.forEach((s, i) => {
    s.scene_index = i + 1;
  });
  saveMovieStateCache();
  renderMovieScenes();
}

function moveMovieScene(idx, delta) {
  const newIdx = idx + delta;
  if (newIdx < 0 || newIdx >= movieState.scenes.length) return;

  const item = movieState.scenes.splice(idx, 1)[0];
  movieState.scenes.splice(newIdx, 0, item);
  movieState.scenes.forEach((s, i) => {
    s.scene_index = i + 1;
  });
  saveMovieStateCache();
  renderMovieScenes();
}

async function clearMovieScenes() {
  if (movieState.scenes.length > 0) {
    const ok = await customConfirm('Bạn có chắc chắn muốn làm sạch toàn bộ kịch bản và phân cảnh để làm phim mới từ đầu không?', 'Làm sạch phân cảnh', 'Làm sạch', 'Huỷ', true);
    if (!ok) return;
  }
  movieState.scenes = [];
  movieState.characters = [];
  movieState.sessionId = null;
  saveMovieStateCache();
  renderMovieCharacters();
  renderMovieScenes();
  renderCharacterLegend();
}

// ==================== @ CHARACTER MENTION AUTOCOMPLETE ====================
// User requirement: "gõ @ sẽ gợi ý những nhân vật có trong chuyện"
let activeMentionTarget = null;

function attachMentionListeners() {
  document.querySelectorAll('.mention-target').forEach(el => {
    setupMentionInput(el);
  });
}

function setupMentionInput(inputEl) {
  inputEl.addEventListener('input', (e) => handleMentionInput(e, inputEl));
  inputEl.addEventListener('keydown', (e) => handleMentionKeydown(e, inputEl));
}

function handleMentionInput(e, inputEl) {
  activeMentionTarget = inputEl;
  const cursor = inputEl.selectionStart;
  const textBefore = inputEl.value.substring(0, cursor);
  const atMatch = textBefore.match(/@([a-zA-Z0-9àáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỎõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ\s]*)$/);

  const popup = document.getElementById('char-mention-autocomplete');
  if (!popup) return;

  if (atMatch && movieState.characters.length > 0) {
    const query = atMatch[1].toLowerCase().trim();
    const matches = movieState.characters.filter(c => c.name.toLowerCase().includes(query));

    if (matches.length > 0) {
      // Position popup below input
      const rect = inputEl.getBoundingClientRect();
      popup.style.top = `${rect.bottom + window.scrollY + 4}px`;
      popup.style.left = `${Math.min(rect.left + window.scrollX, window.innerWidth - 270)}px`;
      popup.classList.remove('hidden');

      popup.innerHTML = `
        <div class="px-2 py-1 text-[10px] font-bold text-slate-400 uppercase border-b border-white/[0.06]">
          Gợi ý nhân vật (@):
        </div>
        ${matches.map((char, mIdx) => `
          <button type="button" onclick="selectMentionCharacter('${escapeHtml(char.name)}')" class="mention-item w-full flex items-center space-x-2 px-2.5 py-1.5 rounded-lg hover:bg-surface-800 text-left transition ${mIdx === 0 ? 'bg-surface-800/60' : ''}">
            <span class="w-3 h-3 rounded-full shrink-0" style="background-color: ${char.color}"></span>
            <div class="min-w-0 flex-1">
              <span class="font-bold text-xs text-white block truncate">${escapeHtml(char.name)}</span>
              <span class="text-[10px] text-slate-400 block truncate">${escapeHtml(char.description || '')}</span>
            </div>
          </button>
        `).join('')}
      `;
      return;
    }
  }

  popup.classList.add('hidden');
}

function handleMentionKeydown(e, inputEl) {
  const popup = document.getElementById('char-mention-autocomplete');
  if (!popup || popup.classList.contains('hidden')) return;

  if (e.key === 'Escape') {
    popup.classList.add('hidden');
  } else if (e.key === 'Enter') {
    const firstBtn = popup.querySelector('.mention-item');
    if (firstBtn) {
      e.preventDefault();
      firstBtn.click();
    }
  }
}

function selectMentionCharacter(charName) {
  const popup = document.getElementById('char-mention-autocomplete');
  if (popup) popup.classList.add('hidden');

  if (!activeMentionTarget) return;

  const cursor = activeMentionTarget.selectionStart;
  const text = activeMentionTarget.value;
  const before = text.substring(0, cursor);
  const after = text.substring(cursor);

  const atIdx = before.lastIndexOf('@');
  if (atIdx !== -1) {
    activeMentionTarget.value = before.substring(0, atIdx) + `${charName} ` + after;
    activeMentionTarget.focus();
    activeMentionTarget.dispatchEvent(new Event('input'));
  }
}

// Close popup on outside click
document.addEventListener('click', (e) => {
  const popup = document.getElementById('char-mention-autocomplete');
  if (popup && !popup.contains(e.target) && e.target !== activeMentionTarget) {
    popup.classList.add('hidden');
  }
});

// ==================== AUTO MOVIE GENERATION SEQUENTIAL ENGINE ====================
// User requirement: "có nút cho phép tạo phim tự động, sẽ tạo tự động theo từng phân cảnh trong kịch bản theo hình thức nối tiếp (để giữ lại các đặc trưng nhân vật)"
let movieTimerInterval = null;

function getPreviousMovieSceneVideoUrl(idx) {
  for (let p = idx - 1; p >= 0; p--) {
    if (movieState.scenes[p] && movieState.scenes[p].video_url) {
      return movieState.scenes[p].video_url;
    }
  }
  return null;
}

function buildAlternativeScenePrompt(scene, retryIndex, lastError = '') {
  const style = movieState.stylePreset || 'Cinematic 3D animation style, Pixar and modern anime fusion';
  const ratio = movieState.aspectRatio || '16:9';
  let rawSit = (scene.prompt || scene.situation || 'A calm cinematic character moment').trim();
  // Strip previous retry wrapper if already wrapped so re-retries stay clean
  rawSit = rawSit
    .replace(/^[^.]*?(?:4K resolution|medium (?:wide )?shot[^.]*?|fresh standalone[^.]*?)\.\s*/i, '')
    .replace(/\s*(?:Highly detailed character expressions|Expressive natural acting|Calm expressive interaction|Smooth natural character movement|Calm natural interaction)[\s\S]*$/i, '')
    .replace(/\s*--ar\s+\S+/gi, '')
    .trim() || rawSit;
  const sanitized = rawSit
    .replace(/\b(no voiceover|no narrator|no off-screen narration|without voiceover)\b/gi, '')
    .replace(/\b(blood|bleeding|kill|murder|weapon|gun|sword|knife|punch|hit|fight|battle|explosion|dead|death|wound|injured|violence|violent|steal|theft|thief|fire|flames|burning|scream|screaming|terrified|panic|danger|dangerous)\b/gi, 'dramatic moment')
    .replace(/\b(máu|giết|chém|đánh|đấm|bạo lực|súng|dao|kiếm|chết|tử vong|thương tích|nổ|ăn trộm|trộm cắp|trộm|lửa cháy|bốc cháy|cháy|hoảng hốt|sợ hãi|la hét|gào thét|nguy hiểm)\b/gi, 'bất ngờ')
    .replace(/\b(8K|Ultra HD)\b/gi, '4K resolution')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const charList = Array.isArray(scene.characters_involved) && scene.characters_involved.length > 0
    ? scene.characters_involved.join(', ')
    : 'the main characters';

  const isMuseRefusal = /không thử lại|y hệt|vẫn là cảnh|mình không thử/i.test(lastError || '');
  if (isMuseRefusal) {
    return `${style}, vibrant and rich colors, 4K resolution, medium wide shot of ${charList} meeting in a calm brightly lit environment, exchanging curious glances and natural friendly gestures, smooth subtle motion, warm golden hour lighting, soft shadows, clean cinematic composition --ar ${ratio}`;
  }

  if (retryIndex === 1) {
    return `${style}, vibrant and rich colors, 4K resolution, fresh standalone low-angle medium shot featuring ${charList}. ${sanitized}. Smooth natural character movement, gentle camera pan, warm golden hour ambient lighting, soft shadows, clean cinematic composition --ar ${ratio}`;
  }
  return `${style}, vibrant and rich colors, 4K resolution, fresh standalone wide establishing shot of ${charList} in a bright peaceful setting. ${sanitized}. Calm natural interaction, steady camera, warm ambient lighting, soft shadows, clean cinematic composition --ar ${ratio}`;
}

async function _requestMovieSceneVideo(scene, idx, forceFreshSession = false, overrideDialogue = null) {
  const involvedImages = getInvolvedCharacterImages(scene).map(x => x.path);
  const prevVideoUrl = getPreviousMovieSceneVideoUrl(idx);
  const isContinuation = (idx > 0 && (movieState.sessionId !== null || prevVideoUrl !== null));

  const payload = {
    prompt: scene.prompt || scene.situation,
    dialogue: overrideDialogue !== null ? overrideDialogue : (scene.dialogue || ''),
    image_paths: involvedImages,
    aspect_ratio: movieState.aspectRatio,
    duration: parseInt(scene.duration, 10) || 8,
    is_continuation: isContinuation,
    previous_video_url: prevVideoUrl,
    session_id: forceFreshSession ? null : movieState.sessionId,
    scene_index: scene.scene_index,
    style_preset: movieState.stylePreset,
    character_voices: getInvolvedCharacterVoices(scene),
    enable_narration: isMovieNarrationEnabled(),
    is_retry: Boolean(forceFreshSession),
    output_category: 'movies',
    project_id: movieState.id || null,
    project_name: movieState.title || null,
    timeout: 600.0,
  };

  const res = await fetch('/api/video/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: movieState.abortController ? movieState.abortController.signal : undefined,
  });

  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || 'Không thể tạo phân cảnh.');

  if (data.session_id && (!forceFreshSession || !movieState.sessionId)) {
    movieState.sessionId = data.session_id;
  }

  if (data.videos && data.videos.length > 0) {
    scene.video_url = data.videos[0];
    scene.status = 'done';
    saveMovieStateCache();
    renderMovieScenes();
    checkAuthStatus(true).catch(() => {});
    sendTelegramNotification('scene_done', `✅ [23zô AI Studio] Đã quay xong Cảnh #${scene.scene_index} (${scene.duration || 8}s) của phim "${movieState.title}".`);
    return true;
  }
  throw new Error('Không nhận được video phân cảnh.');
}

function onMovieStartSceneChange(val) {
  const idx = parseInt(val, 10);
  movieState.startSceneIndex = Number.isNaN(idx) ? 0 : Math.max(0, idx);
}

function syncMovieStartSceneSelect() {
  const sel = document.getElementById('movie-start-scene-select');
  if (!sel) return;
  const scenes = movieState.scenes || [];
  if (scenes.length === 0) {
    sel.innerHTML = '<option value="0">#1</option>';
    sel.value = '0';
    movieState.startSceneIndex = 0;
    sel.disabled = Boolean(movieState.isGenerating);
    return;
  }
  const cur = Math.max(0, Math.min(movieState.startSceneIndex || 0, scenes.length - 1));
  movieState.startSceneIndex = cur;
  sel.innerHTML = scenes.map((sc, idx) => {
    const num = sc.scene_index || (idx + 1);
    const doneMark = sc.video_url ? ' ✓' : '';
    return `<option value="${idx}">#${num}${doneMark}</option>`;
  }).join('');
  sel.value = String(cur);
  sel.disabled = Boolean(movieState.isGenerating);
}

function updateAutoProduceButtonUI(isGenerating) {
  const btn = document.getElementById('btn-auto-produce-movie');
  const icon = document.getElementById('btn-auto-produce-movie-icon');
  const text = document.getElementById('btn-auto-produce-movie-text');
  if (btn) {
    if (isGenerating) {
      btn.classList.remove('bg-[#0078d4]', 'hover:bg-[#1f8ad2]');
      btn.classList.add('bg-rose-600', 'hover:bg-rose-700');
    } else {
      btn.classList.remove('bg-rose-600', 'hover:bg-rose-700');
      btn.classList.add('bg-[#0078d4]', 'hover:bg-[#1f8ad2]');
    }
  }
  if (icon) icon.setAttribute('data-lucide', isGenerating ? 'pause' : 'clapperboard');
  if (text) text.innerText = isGenerating ? 'Tạm dừng' : 'Sản Xuất Phim Tự Động';
  if (window.lucide) lucide.createIcons();
}

function toggleAutoMovieGeneration() {
  if (movieState.isGenerating) {
    stopAutoMovieGeneration();
  } else {
    startAutoMovieGeneration();
  }
}

async function startAutoMovieGeneration() {
  if (movieState.scenes.length === 0) {
    await customAlert('Chưa có phân cảnh nào. Vui lòng bấm [Phân Tích Kịch Bản] trước.', 'Chưa có phân cảnh');
    return;
  }

  if (!canProceedWithAccount()) {
    openAuthModal();
    return;
  }

  if (movieState.isGenerating) {
    stopAutoMovieGeneration();
    return;
  }

  const total = movieState.scenes.length;
  const selEl = document.getElementById('movie-start-scene-select');
  const startIdx = Math.max(0, Math.min(parseInt(selEl ? selEl.value : (movieState.startSceneIndex || 0), 10) || 0, total - 1));
  movieState.startSceneIndex = startIdx;

  const unrenderedScenes = movieState.scenes.slice(startIdx).filter(s => !s.video_url);
  if (unrenderedScenes.length === 0) {
    const startNum = movieState.scenes[startIdx]?.scene_index || (startIdx + 1);
    const confirmRe = await customConfirm(
      `Các phân cảnh từ #${startNum} trở đi đã hoàn thành video. Bạn có muốn quay lại từ Cảnh #${startNum} không?`,
      'Sản xuất lại phim',
      `Quay lại từ #${startNum}`,
      'Huỷ'
    );
    if (!confirmRe) return;
    for (let k = startIdx; k < total; k++) {
      movieState.scenes[k].video_url = null;
      movieState.scenes[k].status = 'idle';
    }
    if (startIdx === 0) movieState.sessionId = null;
  }

  movieState.isGenerating = true;
  movieState.shouldStop = false;
  movieState.abortController = new AbortController();
  unlockCompletionAudio();
  updateMoviePageTitle();

  const banner = document.getElementById('movie-progress-banner');
  const bar = document.getElementById('movie-progress-bar');
  const titleEl = document.getElementById('movie-progress-title');
  const descEl = document.getElementById('movie-progress-desc');
  const timerEl = document.getElementById('movie-progress-timer');
  const btnStart = document.getElementById('btn-start-movie-gen');
  const btnStartText = document.getElementById('btn-start-movie-gen-text');

  if (banner) banner.classList.remove('hidden');
  if (btnStart) btnStart.disabled = true;
  if (btnStartText) btnStartText.innerText = 'Đang Sản Xuất Phim...';
  updateAutoProduceButtonUI(true);
  syncMovieStartSceneSelect();

  let totalSeconds = 0;
  const formatMovieTimer = (secs) => {
    const h = String(Math.floor(secs / 3600)).padStart(2, '0');
    const m = String(Math.floor((secs % 3600) / 60)).padStart(2, '0');
    const s = String(secs % 60).padStart(2, '0');
    return `⏱ ${h}:${m}:${s}`;
  };
  if (timerEl) timerEl.innerText = formatMovieTimer(0);
  if (movieTimerInterval) clearInterval(movieTimerInterval);
  movieTimerInterval = setInterval(() => {
    totalSeconds++;
    if (timerEl) timerEl.innerText = formatMovieTimer(totalSeconds);
  }, 1000);

  for (let i = startIdx; i < total; i++) {
    if (movieState.shouldStop) break;

    const scene = movieState.scenes[i];
    if (scene.video_url) continue; // already generated

    movieState.currentGeneratingIndex = i;
    movieState.startSceneIndex = i;
    scene.status = 'generating';
    renderMovieScenes();
    syncMovieStartSceneSelect();

    if (titleEl) titleEl.innerText = `Đang sản xuất Cảnh ${i + 1}/${total}: "${escapeHtml(scene.situation).substring(0, 35)}..."`;
    if (descEl) descEl.innerText = `Áp dụng công nghệ nối tiếp giữ nhân vật · Khung hình ${movieState.aspectRatio} · ${scene.duration || 8}s`;
    if (bar) bar.style.width = `${Math.round(((i) / total) * 100)}%`;

    const maxAttempts = 2;
    let sceneSucceeded = false;
    let lastErrMsg = '';

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (movieState.shouldStop) break;
      if (attempt > 0) {
        const altPrompt = buildAlternativeScenePrompt(scene, attempt, lastErrMsg);
        scene.prompt = altPrompt;
        saveMovieStateCache();
        renderMovieScenes();
        if (descEl) {
          descEl.innerText = `⚠️ Cảnh #${scene.scene_index} gặp lỗi, tự động đổi sang prompt mới (lần ${attempt + 1}/${maxAttempts})...`;
        }
        showToast(`🔄 Cảnh #${scene.scene_index} bị lỗi, đang đổi prompt khác (lần ${attempt + 1}/${maxAttempts})...`, 'info');
        await new Promise(r => setTimeout(r, 2000));
        if (movieState.shouldStop) break;
      }

      try {
        // On retry after failure/refusal, drop problematic dialogue so Muse runs a clean visual take
        const retryDialogue = attempt > 0 ? '' : null;
        await _requestMovieSceneVideo(scene, i, attempt > 0, retryDialogue);
        sceneSucceeded = true;
        break;
      } catch (err) {
        if (err && (err.name === 'AbortError' || movieState.shouldStop)) {
          scene.status = 'idle';
          saveMovieStateCache();
          renderMovieScenes();
          break;
        }
        lastErrMsg = err.message || 'Lỗi không xác định';
        console.error(`Lỗi tạo cảnh #${scene.scene_index} (lần ${attempt + 1}):`, err);
      }
    }

    if (movieState.shouldStop) {
      if (!sceneSucceeded && scene.status === 'generating') {
        scene.status = 'idle';
        saveMovieStateCache();
        renderMovieScenes();
      }
      break;
    }

    if (!sceneSucceeded) {
      scene.status = 'error';
      saveMovieStateCache();
      renderMovieScenes();
      showToast(`⚠️ Cảnh #${scene.scene_index} lỗi 2 lần (${lastErrMsg}). Tạm qua cảnh khác, sẽ thử lại sau khi xong cảnh cuối.`, 'error');
      sendTelegramNotification('scene_error', `⚠️ [23zô AI Studio] Cảnh #${scene.scene_index} phim "${movieState.title}" bị lỗi 2 lần (${lastErrMsg}). Đã chuyển cảnh kế và sẽ thử lại sau cảnh cuối.`);
    }
    syncMissingMovieScenesFromServer().catch(() => {});
  }

  // Pass 2: After reaching the final scene, retry any error scenes one more time with a fresh prompt; if still failing, skip
  if (!movieState.shouldStop) {
    const failedIndices = [];
    movieState.scenes.forEach((sc, idx) => {
      if (!sc.video_url && sc.status === 'error') {
        failedIndices.push(idx);
      }
    });

    if (failedIndices.length > 0) {
      showToast(`🔄 Đã đi hết kịch bản! Tự động tạo lại ${failedIndices.length} cảnh bị lỗi với prompt khác...`, 'info');
      for (const errIdx of failedIndices) {
        if (movieState.shouldStop) break;
        const errScene = movieState.scenes[errIdx];
        if (!errScene || errScene.video_url) continue;

        movieState.currentGeneratingIndex = errIdx;
        errScene.prompt = buildAlternativeScenePrompt(errScene, 2, '');
        errScene.status = 'generating';
        saveMovieStateCache();
        renderMovieScenes();

        if (titleEl) titleEl.innerText = `Thử lại lần cuối Cảnh #${errScene.scene_index} (đã đổi prompt mới)`;
        if (descEl) descEl.innerText = `Đang tạo lại phân cảnh bị lỗi sau khi hoàn tất mạch phim chính...`;

        try {
          await new Promise(r => setTimeout(r, 2000));
          await _requestMovieSceneVideo(errScene, errIdx, true, '');
          showToast(`✅ Đã cứu thành công Cảnh #${errScene.scene_index}!`, 'success');
        } catch (retryErr) {
          console.error(`Cảnh #${errScene.scene_index} vẫn lỗi ở lần thử cuối:`, retryErr);
          errScene.status = 'error';
          saveMovieStateCache();
          renderMovieScenes();
          showToast(`⏭️ Cảnh #${errScene.scene_index} vẫn lỗi, bỏ qua.`, 'error');
        }
      }
    }
  }

  // Finish
  clearInterval(movieTimerInterval);
  const wasPaused = Boolean(movieState.shouldStop);
  movieState.isGenerating = false;
  movieState.abortController = null;
  if (btnStart) btnStart.disabled = false;
  if (btnStartText) btnStartText.innerText = 'Bắt Đầu Tạo Phim Tự Động';
  updateAutoProduceButtonUI(false);
  syncMovieStartSceneSelect();
  if (bar) bar.style.width = wasPaused ? bar.style.width : '100%';

  setTimeout(() => {
    if (banner) banner.classList.add('hidden');
  }, 2500);

  if (wasPaused) {
    const pausedNum = movieState.scenes[movieState.startSceneIndex]?.scene_index || (movieState.startSceneIndex + 1);
    showToast(`⏸️ Đã tạm dừng sản xuất tại Cảnh #${pausedNum}.`, 'info');
    return;
  }

  const completedCount = movieState.scenes.filter(s => s.video_url).length;
  updateMoviePageTitle();
  if (completedCount > 0) {
    playCompletionChime();
    sendTelegramNotification('movie_done', `🎬 [23zô AI Studio] Đã hoàn thành sản xuất phim "${movieState.title}": ${completedCount}/${total} phân cảnh thành công!`);
    if (movieState.id) {
      autoGenerateMoviePoster({
        id: movieState.id,
        title: movieState.title,
        logline: movieState.logline || '',
        stylePreset: movieState.stylePreset || 'Điện ảnh HD Hollywood',
        characters: movieState.characters || [],
      });
    }
    const playNow = await customConfirm(
      `🎉 Chúc mừng! Đã hoàn thành ${completedCount}/${total} phân cảnh phim!\nBạn có muốn mở Rạp Chiếu Phim để xem liên tục toàn bộ bộ phim ngay không?`,
      'Hoàn thành bộ phim',
      'Mở Rạp Chiếu Phim',
      'Để sau'
    );
    if (playNow) {
      openCinemaTheater();
    }
  }
}

function stopAutoMovieGeneration() {
  movieState.shouldStop = true;
  const text = document.getElementById('btn-auto-produce-movie-text');
  if (text) text.innerText = 'Đang tạm dừng...';
  if (movieState.abortController) {
    try {
      movieState.abortController.abort();
    } catch (_) {}
  }
}

// Generate single scene manually
async function generateSingleMovieScene(idx) {
  const scene = movieState.scenes[idx];
  if (!scene) return;

  if (!canProceedWithAccount()) {
    openAuthModal();
    return;
  }

  scene.status = 'generating';
  renderMovieScenes();

  try {
    const involvedImages = getInvolvedCharacterImages(scene).map(x => x.path);
    const prevVideoUrl = getPreviousMovieSceneVideoUrl(idx);
    const isContinuation = (idx > 0 && (movieState.sessionId !== null || prevVideoUrl !== null));

    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        scene.prompt = buildAlternativeScenePrompt(scene, attempt, lastErr?.message || '');
        saveMovieStateCache();
        renderMovieScenes();
        showToast(`🔄 Cảnh #${scene.scene_index} lỗi, đang tự đổi sang prompt khác và thử lại...`);
      }

      try {
        const effectiveDialogue = attempt > 0 ? '' : (scene.dialogue || '');
        const payload = {
          prompt: scene.prompt || scene.situation,
          dialogue: effectiveDialogue,
          image_paths: involvedImages,
          aspect_ratio: movieState.aspectRatio,
          duration: parseInt(scene.duration, 10) || 8,
          is_continuation: isContinuation,
          previous_video_url: prevVideoUrl,
          session_id: null,
          scene_index: scene.scene_index,
          style_preset: movieState.stylePreset,
          character_voices: getInvolvedCharacterVoices(scene),
          enable_narration: isMovieNarrationEnabled(),
          is_retry: true,
          output_category: 'movies',
          project_id: movieState.id || null,
          project_name: movieState.title || null,
          timeout: 600.0,
        };

        const res = await fetch('/api/video/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });

        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Không thể tạo phân cảnh.');

        if (data.session_id && !movieState.sessionId) movieState.sessionId = data.session_id;

        if (data.videos && data.videos.length > 0) {
          scene.video_url = data.videos[0];
          scene.status = 'done';
          saveMovieStateCache();
          renderMovieScenes();
          checkAuthStatus(true).catch(() => {});
          return;
        }
        throw new Error('Không nhận được video phân cảnh.');
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('Không thể tạo phân cảnh.');
  } catch (err) {
    await customAlert(`Lỗi quay cảnh #${scene.scene_index}: ` + err.message, 'Lỗi quay cảnh', 'error');
    scene.status = 'idle';
    renderMovieScenes();
  }
}

// ==================== CINEMA THEATER CONTINUOUS PLAYBACK ====================
// Single <video> element (preserves user-gesture audio unlock across scenes) + Blob URL preloader for instant transitions
const _theaterBlobCache = new Map(); // video_url -> { blobUrl, promise }
const _theaterReadyUrls = new Set(); // video_url ready to watch immediately
let _theaterPlaySeq = 0;

function clearTheaterBlobCache() {
  for (const entry of _theaterBlobCache.values()) {
    if (entry && entry.blobUrl) {
      try { URL.revokeObjectURL(entry.blobUrl); } catch (_) {}
    }
  }
  _theaterBlobCache.clear();
  _theaterReadyUrls.clear();
}

function preloadTheaterSceneBlob(videoUrl) {
  if (!videoUrl) return Promise.resolve(null);
  const existing = _theaterBlobCache.get(videoUrl);
  if (existing) {
    if (existing.blobUrl) return Promise.resolve(existing.blobUrl);
    if (existing.promise) return existing.promise;
  }
  const promise = fetch(videoUrl)
    .then(res => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.blob();
    })
    .then(blob => {
      const blobUrl = URL.createObjectURL(blob);
      _theaterBlobCache.set(videoUrl, { blobUrl, promise: null });
      _theaterReadyUrls.add(videoUrl);
      renderTheaterPlaylistStrip();
      return blobUrl;
    })
    .catch(() => {
      _theaterBlobCache.delete(videoUrl);
      return null;
    });
  _theaterBlobCache.set(videoUrl, { blobUrl: null, promise });
  return promise;
}

function preloadUpcomingTheaterScenes(readyScenes, currentIndex) {
  const nextSc = readyScenes[currentIndex + 1];
  if (nextSc && nextSc.video_url) {
    preloadTheaterSceneBlob(nextSc.video_url);
  }
}

async function openCinemaTheater() {
  const readyScenes = movieState.scenes.filter(s => s.video_url);
  if (readyScenes.length === 0) {
    await customAlert('Chưa có phân cảnh nào được xuất bản thành video.\nHãy bấm [Bắt Đầu Tạo Phim Tự Động] hoặc [Quay cảnh này] để tạo video trước khi vào rạp chiếu.', 'Chưa có video');
    return;
  }

  const modal = document.getElementById('movie-theater-modal');
  if (!modal) return;

  // Pause any background scene videos so they don't compete for connections/audio
  document.querySelectorAll('#view-movie video').forEach(v => {
    if (!v.closest('#movie-theater-modal')) {
      try { v.pause(); } catch (_) {}
    }
  });

  const { playerA, playerB } = getTheaterPlayers();
  [playerA, playerB].forEach(p => {
    if (!p) return;
    p.onended = null;
    p.oncanplay = null;
    p.onloadeddata = null;
    p.onerror = null;
    p.onplay = null;
    p.onpause = null;
    p.pause();
    p.muted = false;
    p.volume = 1;
    p.removeAttribute('src');
    delete p.dataset.loadedUrl;
    p.load();
  });
  movieState.theaterActiveSlot = 'A';
  if (playerA) playerA.classList.remove('hidden');
  if (playerB) playerB.classList.add('hidden');

  modal.classList.remove('hidden');
  document.getElementById('theater-movie-title').innerText = movieState.title || '23zô AI Cinema Masterpiece';

  theaterPlayScene(0, true);
}

function getTheaterPlayers() {
  const playerA = document.getElementById('theater-video-player');
  const playerB = document.getElementById('theater-video-buffer');
  return {
    active: playerA,
    standby: playerB,
    playerA,
    playerB,
  };
}

function closeCinemaTheater() {
  _theaterPlaySeq++;
  const modal = document.getElementById('movie-theater-modal');
  const { playerA, playerB } = getTheaterPlayers();
  [playerA, playerB].forEach(p => {
    if (!p) return;
    p.onended = null;
    p.oncanplay = null;
    p.onloadeddata = null;
    p.onerror = null;
    p.onplay = null;
    p.onpause = null;
    p.pause();
    p.removeAttribute('src');
    delete p.dataset.loadedUrl;
    p.load();
  });
  clearTheaterBlobCache();
  movieState.theaterActiveSlot = 'A';
  if (playerA) playerA.classList.remove('hidden');
  if (playerB) playerB.classList.add('hidden');
  if (modal) modal.classList.add('hidden');
}

async function theaterPlayScene(readyIndex, fromUserInteraction = false) {
  const readyScenes = movieState.scenes.filter(s => s.video_url);
  if (!readyScenes[readyIndex]) return;

  const seq = ++_theaterPlaySeq;
  movieState.theaterCurrentIndex = readyIndex;
  const currentScene = readyScenes[readyIndex];

  const { active: player } = getTheaterPlayers();
  const indicator = document.getElementById('theater-scene-indicator');
  const dialogueEl = document.getElementById('theater-subtitle-dialogue');
  const situationEl = document.getElementById('theater-subtitle-situation');

  if (indicator) {
    indicator.innerText = `Đang chiếu Cảnh #${currentScene.scene_index} (Phân cảnh ${readyIndex + 1}/${readyScenes.length})`;
  }
  if (dialogueEl) {
    dialogueEl.innerText = currentScene.dialogue ? `"${currentScene.dialogue}"` : '';
  }
  if (situationEl) {
    situationEl.innerText = currentScene.situation || '';
  }

  const syncPlayButtonUi = (isPlaying) => {
    const playIcon = document.getElementById('theater-play-icon');
    const playText = document.getElementById('theater-play-text');
    if (playText) playText.innerText = isPlaying ? 'Tạm dừng' : 'Phát';
    if (playIcon) {
      const nextIcon = isPlaying ? 'pause' : 'play';
      if (playIcon.getAttribute('data-lucide') !== nextIcon) {
        playIcon.setAttribute('data-lucide', nextIcon);
        const btn = document.getElementById('theater-play-toggle-btn');
        if (typeof lucide !== 'undefined' && btn) {
          lucide.createIcons({ root: btn });
        }
      }
    }
  };

  renderTheaterPlaylistStrip();

  if (!player) return;

  // Use cached Blob URL if already preloaded; otherwise stream directly so current scene gets 100% bandwidth
  const cachedEntry = _theaterBlobCache.get(currentScene.video_url);
  const finalSrc = (cachedEntry && cachedEntry.blobUrl) ? cachedEntry.blobUrl : currentScene.video_url;

  player.onended = null;
  player.oncanplay = null;
  player.onloadeddata = null;
  player.onerror = null;
  player.onplay = () => syncPlayButtonUi(true);
  player.onpause = () => syncPlayButtonUi(false);

  player.muted = false;
  player.volume = 1;
  player.classList.remove('hidden');
  player.src = finalSrc;
  player.dataset.loadedUrl = currentScene.video_url;
  player.load();

  let preloadedNext = false;
  const triggerNextPreload = () => {
    if (preloadedNext || seq !== _theaterPlaySeq) return;
    preloadedNext = true;
    _theaterReadyUrls.add(currentScene.video_url);
    renderTheaterPlaylistStrip();
    preloadUpcomingTheaterScenes(readyScenes, readyIndex);
  };

  player.onended = () => {
    theaterNextScene();
  };
  player.onerror = () => {
    syncPlayButtonUi(false);
    if (situationEl) {
      situationEl.innerText = `⚠️ Không tải được video Cảnh #${currentScene.scene_index}. Vui lòng thử lại hoặc chọn cảnh khác.`;
    }
  };

  const tryAutoPlay = () => {
    if (seq !== _theaterPlaySeq) return;
    player.muted = false;
    player.volume = 1;
    const p = player.play();
    if (p && typeof p.catch === 'function') {
      p.catch((err) => {
        if (seq !== _theaterPlaySeq) return;
        if (err && err.name === 'NotAllowedError' && !player.muted) {
          player.muted = true;
          player.play().catch(() => syncPlayButtonUi(false));
          if (typeof showToast === 'function') {
            showToast('🔇 Trình duyệt chặn tự phát có tiếng — bấm vào video để bật tiếng.');
          }
          const modalEl = document.getElementById('movie-theater-modal');
          if (modalEl) {
            modalEl.addEventListener('click', () => {
              player.muted = false;
              player.volume = 1;
            }, { once: true });
          }
        } else if (!err || err.name !== 'AbortError') {
          syncPlayButtonUi(false);
        }
      });
    }
  };

  if (player.readyState >= 2) {
    tryAutoPlay();
    triggerNextPreload();
  } else {
    player.oncanplay = () => {
      player.oncanplay = null;
      tryAutoPlay();
      triggerNextPreload();
    };
  }

  syncPlayButtonUi(true);
}

async function theaterNextScene() {
  const readyScenes = movieState.scenes.filter(s => s.video_url);
  if (movieState.theaterCurrentIndex < readyScenes.length - 1) {
    theaterPlayScene(movieState.theaterCurrentIndex + 1);
  } else {
    // End of movie
    const playAgain = await customConfirm(
      '🎬 Đã chiếu hết toàn bộ các phân cảnh trong bộ phim!\nBạn có muốn phát lại từ đầu không?',
      'Rạp Chiếu Phim 23zô AI',
      'Phát lại từ đầu',
      'Đóng'
    );
    if (playAgain) {
      theaterPlayScene(0);
    }
  }
}

function theaterPrevScene() {
  if (movieState.theaterCurrentIndex > 0) {
    theaterPlayScene(movieState.theaterCurrentIndex - 1, true);
  }
}

function theaterTogglePlay() {
  const { active: player } = getTheaterPlayers();
  const icon = document.getElementById('theater-play-icon');
  const text = document.getElementById('theater-play-text');
  if (!player) return;

  if (player.paused) {
    player.muted = false;
    player.volume = 1;
    player.play().catch(() => {});
    if (text) text.innerText = 'Tạm dừng';
    if (icon) icon.setAttribute('data-lucide', 'pause');
  } else {
    player.pause();
    if (text) text.innerText = 'Phát';
    if (icon) icon.setAttribute('data-lucide', 'play');
  }
  const btn = document.getElementById('theater-play-toggle-btn');
  if (typeof lucide !== 'undefined' && btn) lucide.createIcons({ root: btn });
}

function renderTheaterPlaylistStrip() {
  const strip = document.getElementById('theater-playlist-strip');
  if (!strip) return;

  const readyScenes = movieState.scenes.filter(s => s.video_url);
  strip.innerHTML = '';

  readyScenes.forEach((sc, idx) => {
    const isPlaying = idx === movieState.theaterCurrentIndex;
    const isReadyToWatch = !isPlaying && (_theaterReadyUrls.has(sc.video_url) || Boolean(_theaterBlobCache.get(sc.video_url)?.blobUrl));
    const item = document.createElement('div');
    item.className = `shrink-0 w-36 p-2 rounded-xl border transition cursor-pointer flex items-center space-x-2 select-none ${
      isPlaying
        ? 'border-cyan-400 bg-cyan-950/60 ring-2 ring-cyan-400/40'
        : isReadyToWatch
          ? 'border-emerald-400/80 bg-emerald-950/30 hover:bg-emerald-950/50'
          : 'border-white/10 bg-surface-950/60 hover:bg-surface-800'
    }`;
    item.onclick = () => theaterPlayScene(idx, true);

    item.innerHTML = `
      <div class="w-7 h-7 rounded-lg ${isPlaying ? 'bg-cyan-500 text-white animate-pulse' : isReadyToWatch ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40' : 'bg-surface-800 text-slate-400'} flex items-center justify-center shrink-0">
        <i data-lucide="${isPlaying || isReadyToWatch ? 'play' : 'film'}" class="w-3.5 h-3.5 fill-current"></i>
      </div>
      <div class="min-w-0">
        <span class="text-[11px] font-bold ${isPlaying ? 'text-cyan-300' : isReadyToWatch ? 'text-emerald-300' : 'text-slate-200'} block truncate">Cảnh #${sc.scene_index}</span>
        <span class="text-[9px] text-slate-400 block truncate">${sc.duration || 8}s · ${escapeHtml(sc.situation || '')}</span>
      </div>
    `;
    strip.appendChild(item);
  });
  if (typeof lucide !== 'undefined') lucide.createIcons({ root: strip });
}

// ==================== MERGE & DOWNLOAD MOVIE ====================
// User requirement: "merger các phân cảnh thành video và tải xuống"
async function mergeAndDownloadMovie(triggerBtn = null) {
  const readyScenes = movieState.scenes.filter(s => s.video_url);
  if (readyScenes.length === 0) {
    await customAlert('Không có phân cảnh nào đã hoàn thành video để ghép.', 'Chưa có video');
    return;
  }

  const btn = triggerBtn || document.getElementById('btn-merge-movie');
  const originalText = btn ? btn.innerHTML : 'Ghép & Tải MP4';

  if (readyScenes.length === 1) {
    triggerDownload(readyScenes[0].video_url, `23zô AI_Movie_Scene1_${Date.now()}.mp4`);
    return;
  }

  try {
    if (btn) {
      btn.disabled = true;
      btn.innerText = `Đang ghép ${readyScenes.length} cảnh...`;
    }

    const res = await fetch('/api/video/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video_urls: readyScenes.map(s => s.video_url),
        output_filename: `23zô AI_FullMovie_${Date.now()}.mp4`,
        output_category: 'movies',
        project_id: movieState.id || null,
        project_name: movieState.title || null,
      }),
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không thể ghép video.');

    if (data.url) {
      movieState.merged_video_url = data.url;
      updateWatchMergedMovieBtn();
      saveMovieStateCache();
      const proj = (movieProjectsState.list || []).find(p => p.id === movieState.id);
      if (proj) proj.merged_video_url = data.url;
      renderDashboardMovies();
      saveCurrentMovieProject(false).catch(() => {});
    }

    triggerDownload(data.url, data.filename || `23zô AI_FullMovie_${Date.now()}.mp4`);
    sendTelegramNotification('merge_done', `🎞️ [23zô AI Studio] Đã ghép xong phim "${movieState.title || 'Movie'}" (${readyScenes.length} phân cảnh) thành file MP4!`);
    await customAlert(`🎬 Ghép thành công ${readyScenes.length} phân cảnh thành 1 bộ phim hoàn chỉnh!\nTrình duyệt đang tự động tải file MP4 về máy.`, 'Ghép phim hoàn tất', 'success');
  } catch (err) {
    await customAlert('Lỗi ghép phim: ' + err.message, 'Lỗi ghép phim', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalText;
      lucide.createIcons();
    }
  }
}

function updateWatchMergedMovieBtn() {
  const btn = document.getElementById('btn-watch-merged-movie');
  if (!btn) return;
  if (movieState.merged_video_url) {
    btn.classList.remove('hidden');
  } else {
    btn.classList.add('hidden');
  }
}

function openMergedMoviePlayer(url, title = 'Xem Phim Đã Ghép') {
  if (!url) return;
  const modal = document.getElementById('merged-movie-player-modal');
  const video = document.getElementById('merged-movie-player-video');
  const titleEl = document.getElementById('merged-movie-player-title');
  const dlEl = document.getElementById('merged-movie-player-download');
  if (titleEl) titleEl.innerText = title || 'Xem Phim Đã Ghép';
  if (dlEl) dlEl.href = url;
  if (video) {
    video.src = url;
    video.play().catch(() => {});
  }
  if (modal) modal.classList.remove('hidden');
  if (window.lucide) lucide.createIcons();
}

function closeMergedMoviePlayer() {
  const modal = document.getElementById('merged-movie-player-modal');
  const video = document.getElementById('merged-movie-player-video');
  if (video) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  if (modal) modal.classList.add('hidden');
}

let _editingCoverProjectId = null;
let _editingCoverProject = null;

async function openMovieCoverModal(projectId) {
  const targetId = projectId || movieState.id;
  if (!targetId) {
    await customAlert('Vui lòng lưu hoặc chọn một bộ phim trước khi đặt ảnh đại diện.', 'Chưa có dự án phim');
    return;
  }
  _editingCoverProjectId = targetId;

  let proj = null;
  if (targetId === movieState.id) {
    proj = movieState;
  } else {
    try {
      const res = await fetch(`/api/movie/projects/${encodeURIComponent(targetId)}`);
      const data = await res.json();
      if (res.ok && data.project) proj = data.project;
    } catch (_) {}
  }
  if (!proj) {
    proj = (movieProjectsState.list || []).find(p => p.id === targetId) || { id: targetId, title: 'Phim' };
  }
  _editingCoverProject = proj;

  const modal = document.getElementById('movie-cover-modal');
  const titleEl = document.getElementById('movie-cover-modal-title');
  const previewEl = document.getElementById('movie-cover-preview');
  const emptyEl = document.getElementById('movie-cover-empty');
  const promptEl = document.getElementById('movie-cover-ai-prompt');
  const picksWrap = document.getElementById('movie-cover-char-picks-wrap');
  const picksEl = document.getElementById('movie-cover-char-picks');

  if (titleEl) titleEl.innerText = `Ảnh Đại Diện: ${proj.title || 'Phim'}`;
  const currentCover = proj.cover_image_url || '';
  if (previewEl && emptyEl) {
    if (currentCover) {
      previewEl.src = currentCover;
      previewEl.classList.remove('hidden');
      emptyEl.classList.add('hidden');
    } else {
      previewEl.removeAttribute('src');
      previewEl.classList.add('hidden');
      emptyEl.classList.remove('hidden');
    }
  }

  if (promptEl) {
    const titlePart = proj.title ? `Poster phim điện ảnh "${proj.title}"` : 'Poster phim điện ảnh 3D';
    const loglinePart = proj.logline ? `. Nội dung: ${proj.logline}` : '';
    promptEl.value = `${titlePart}${loglinePart}. Khung hình ngang tỉ lệ 16:9 (landscape 16:9), bố cục ấn tượng, ánh sáng điện ảnh, không chữ.`;
  }

  if (picksWrap && picksEl) {
    const charImgs = [];
    (proj.characters || []).forEach(c => {
      (c.images || []).forEach(im => {
        if (im && im.url) charImgs.push({ name: c.name || 'Nhân vật', url: im.url });
      });
    });
    if (charImgs.length > 0) {
      picksWrap.classList.remove('hidden');
      picksEl.innerHTML = charImgs.slice(0, 12).map(ci => `
        <button type="button" onclick="applyMovieCoverUrl('${escapeHtml(targetId)}', '${escapeHtml(ci.url)}')" title="Chọn ảnh của ${escapeHtml(ci.name)}" class="w-16 h-16 rounded-lg overflow-hidden border border-[#3c3c3c] hover:border-amber-400 transition cursor-pointer bg-black shrink-0">
          <img src="${escapeHtml(ci.url)}" loading="lazy" class="w-full h-full object-cover">
        </button>
      `).join('');
    } else {
      picksWrap.classList.add('hidden');
      picksEl.innerHTML = '';
    }
  }

  if (modal) modal.classList.remove('hidden');
  if (window.lucide) lucide.createIcons();
}

function closeMovieCoverModal() {
  const modal = document.getElementById('movie-cover-modal');
  if (modal) modal.classList.add('hidden');
  _editingCoverProjectId = null;
  _editingCoverProject = null;
}

async function applyMovieCoverUrl(projectId, url) {
  const targetId = projectId || _editingCoverProjectId;
  if (!targetId) return;

  try {
    const res = await fetch(`/api/movie/projects/${encodeURIComponent(targetId)}/cover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cover_image_url: url || null }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không thể lưu ảnh đại diện.');

    const savedUrl = data.cover_image_url || null;
    if (targetId === movieState.id) {
      movieState.cover_image_url = savedUrl;
      saveMovieStateCache();
    }
    const listItem = (movieProjectsState.list || []).find(p => p.id === targetId);
    if (listItem) {
      listItem.cover_image_url = savedUrl;
      if (savedUrl) listItem.thumbnail_url = savedUrl;
    }

    const previewEl = document.getElementById('movie-cover-preview');
    const emptyEl = document.getElementById('movie-cover-empty');
    if (previewEl && emptyEl) {
      if (savedUrl) {
        previewEl.src = savedUrl;
        previewEl.classList.remove('hidden');
        emptyEl.classList.add('hidden');
      } else {
        previewEl.removeAttribute('src');
        previewEl.classList.add('hidden');
        emptyEl.classList.remove('hidden');
      }
    }

    renderDashboardMovies();
    renderMovieProjectsRibbon();
    updateMovieActiveDisplay();
    if (!savedUrl) {
      loadMovieProjectsList();
    }
    showToast(savedUrl ? 'Đã cập nhật ảnh đại diện phim!' : 'Đã đặt lại ảnh đại diện mặc định.', 'success');
  } catch (err) {
    await customAlert('Lỗi cập nhật ảnh đại diện: ' + err.message, 'Lỗi', 'error');
  }
}

async function uploadMovieCoverFile(input) {
  const file = input && input.files && input.files[0];
  if (!file || !_editingCoverProjectId) return;
  try {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/upload', { method: 'POST', body: fd });
    const data = await res.json();
    if (!res.ok || !data.url) throw new Error(data.detail || 'Tải ảnh thất bại.');
    await applyMovieCoverUrl(_editingCoverProjectId, data.url);
  } catch (err) {
    await customAlert('Lỗi tải ảnh lên: ' + err.message, 'Lỗi tải ảnh', 'error');
  } finally {
    input.value = '';
  }
}

async function autoGenerateMoviePoster(project) {
  if (!project || !project.id || !canProceedWithAccount()) return;
  try {
    showToast(`🎨 Đang tự động tạo poster AI cho phim "${project.title || 'Phim'}"...`, 'info');
    const titlePart = project.title ? `Poster phim điện ảnh "${project.title}"` : 'Poster phim điện ảnh 3D';
    const loglinePart = project.logline ? `. Nội dung: ${project.logline}` : '';
    const prompt = `${titlePart}${loglinePart}. Khung hình ngang tỉ lệ 16:9 (landscape 16:9), bố cục ấn tượng, ánh sáng điện ảnh, không chữ.`;

    const charImagePaths = [];
    for (const ch of (project.characters || [])) {
      const firstImg = (ch.images || []).find(im => im && (im.local_path || im.url));
      if (firstImg) {
        charImagePaths.push(firstImg.local_path || firstImg.url);
      }
      if (charImagePaths.length >= 6) break;
    }

    const res = await fetch('/api/image/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        aspect_ratio: '16:9',
        style_preset: project.stylePreset || 'Điện ảnh HD Hollywood',
        image_paths: charImagePaths,
        output_category: 'movies',
        project_id: project.id,
        project_name: project.title || null,
        subfolder: 'posters',
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không thể tạo poster AI.');
    const imgUrl = (data.images && data.images[0]) || null;
    if (!imgUrl) throw new Error('AI không trả về ảnh poster.');
    await applyMovieCoverUrl(project.id, imgUrl);
  } catch (err) {
    console.warn('autoGenerateMoviePoster failed:', err);
    showToast(`Không tự tạo được poster AI: ${err.message}`, 'error');
  }
}

let _isGeneratingMovieCover = false;

async function generateMovieCoverWithAI() {
  if (!_editingCoverProjectId || _isGeneratingMovieCover) return;
  const promptEl = document.getElementById('movie-cover-ai-prompt');
  const btn = document.getElementById('btn-movie-cover-ai-gen');
  const prompt = (promptEl ? promptEl.value : '').trim();
  if (!prompt) {
    await customAlert('Vui lòng nhập mô tả để AI vẽ ảnh đại diện phim.', 'Thiếu mô tả');
    return;
  }

  if (!canProceedWithAccount()) {
    openAuthModal();
    return;
  }

  _isGeneratingMovieCover = true;
  const origHtml = btn ? btn.innerHTML : '';
  const origClass = btn ? btn.className : '';
  try {
    if (promptEl) promptEl.disabled = true;
    if (btn) {
      btn.disabled = true;
      btn.className = 'px-4 py-1.5 rounded-lg bg-rose-600/80 text-white/90 text-xs font-semibold flex items-center space-x-1.5 cursor-not-allowed pointer-events-none opacity-85';
      btn.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>Đang tạo poster...</span>`;
      if (window.lucide) lucide.createIcons();
    }

    const charImagePaths = [];
    const projChars = (_editingCoverProject && Array.isArray(_editingCoverProject.characters))
      ? _editingCoverProject.characters
      : (movieState.id === _editingCoverProjectId ? (movieState.characters || []) : []);
    for (const ch of projChars) {
      const firstImg = (ch.images || []).find(im => im && (im.local_path || im.url));
      if (firstImg) {
        charImagePaths.push(firstImg.local_path || firstImg.url);
      }
      if (charImagePaths.length >= 6) break;
    }

    const res = await fetch('/api/image/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        aspect_ratio: '16:9',
        style_preset: (_editingCoverProject && _editingCoverProject.stylePreset) || movieState.stylePreset || 'Điện ảnh HD Hollywood',
        image_paths: charImagePaths,
        output_category: 'movies',
        project_id: (_editingCoverProject && _editingCoverProject.id) || _editingCoverProjectId || movieState.id || null,
        project_name: (_editingCoverProject && _editingCoverProject.title) || movieState.title || null,
        subfolder: 'posters',
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không thể tạo ảnh đại diện.');

    const imgUrl = (data.images && data.images[0]) || null;
    if (!imgUrl) throw new Error('AI không trả về ảnh nào.');

    await applyMovieCoverUrl(_editingCoverProjectId, imgUrl);
  } catch (err) {
    await customAlert('Lỗi tạo ảnh AI: ' + err.message, 'Lỗi tạo ảnh', 'error');
  } finally {
    _isGeneratingMovieCover = false;
    if (promptEl) promptEl.disabled = false;
    if (btn) {
      btn.disabled = false;
      btn.className = origClass;
      btn.innerHTML = origHtml;
      if (window.lucide) lucide.createIcons();
    }
  }
}

async function clearMovieCoverImage() {
  if (!_editingCoverProjectId) return;
  await applyMovieCoverUrl(_editingCoverProjectId, null);
}

// ==========================================
// 11. TELEGRAM BOT NOTIFICATIONS
// ==========================================
const telegramState = {
  bot_token: '',
  recipients: [],
  events: {
    scene_done: true,
    movie_done: true,
    breakdown_done: true,
    characters_done: true,
    scene_error: true,
    single_video_done: true,
    image_done: true,
    merge_done: true,
  },
};

const TELEGRAM_EVENT_KEYS = [
  'scene_done',
  'movie_done',
  'breakdown_done',
  'characters_done',
  'scene_error',
  'single_video_done',
  'image_done',
  'merge_done',
];

function toggleAllTelegramEvents(checked) {
  for (const key of TELEGRAM_EVENT_KEYS) {
    telegramState.events[key] = Boolean(checked);
    const cb = document.getElementById(`tele-ev-${key}`);
    if (cb) cb.checked = Boolean(checked);
  }
}

async function loadTelegramSettings() {
  try {
    const res = await fetch('/api/telegram/settings');
    if (!res.ok) return;
    const data = await res.json();
    const s = data.settings || {};
    telegramState.bot_token = s.bot_token || '';
    telegramState.recipients = Array.isArray(s.recipients) ? s.recipients.map(r => ({
      id: r.id || '',
      note: r.note || '',
    })) : [];
    telegramState.events = {
      ...telegramState.events,
      ...(s.events || {}),
    };
    renderTelegramSettingsUI();
    if (telegramState.bot_token) {
      fetchTelegramBotInfo(false);
    } else {
      renderTelegramBotInfo(null);
    }
  } catch (err) {
    console.warn('Không thể tải cài đặt Telegram:', err);
  }
}

function renderTelegramBotInfo(bot, errorMsg = '') {
  const box = document.getElementById('tele-bot-info-box');
  const guideLink = document.getElementById('tele-guide-bot-link');

  if (guideLink) {
    if (bot && bot.username) {
      guideLink.innerHTML = `(<a href="${escapeHtml(bot.link)}" target="_blank" rel="noopener noreferrer" class="underline text-[#38bdf8] hover:text-white font-semibold">@${escapeHtml(bot.username)}</a>)`;
    } else {
      guideLink.textContent = '(tạo ở mục 1)';
    }
  }

  if (!box) return;
  if (errorMsg) {
    box.className = 'rounded-lg px-3.5 py-2.5 text-xs border bg-red-500/10 border-red-500/30 text-red-300';
    box.innerHTML = `<strong>Token không hợp lệ:</strong> ${escapeHtml(errorMsg)}`;
    return;
  }
  if (!bot || !bot.username) {
    box.className = 'hidden';
    box.innerHTML = '';
    return;
  }

  box.className = 'rounded-lg px-3.5 py-2.5 text-xs border bg-emerald-500/10 border-emerald-500/30 text-slate-200 flex flex-wrap items-center justify-between gap-2';
  box.innerHTML = `
    <div class="space-y-0.5">
      <div>
        <span class="text-emerald-400 font-semibold">✓ Bot hợp lệ:</span>
        <strong class="text-white">${escapeHtml(bot.first_name || bot.username)}</strong>
        <span class="font-mono text-[#38bdf8]">(@${escapeHtml(bot.username)})</span>
      </div>
      <div class="text-[11px] text-amber-300/90">
        Bấm vào link bot bên cạnh rồi nhấn nút <strong>Start</strong> (<code>/start</code>) trên Telegram để bot có thể gửi tin nhắn cho bạn.
      </div>
    </div>
    <a href="${escapeHtml(bot.link)}" target="_blank" rel="noopener noreferrer"
       class="px-3 py-1.5 rounded-md bg-[#0078d4] hover:bg-[#1f8ad2] text-white text-xs font-semibold flex items-center space-x-1.5 transition shrink-0">
      <i data-lucide="external-link" class="w-3.5 h-3.5"></i>
      <span>Mở @${escapeHtml(bot.username)} &amp; Bấm Start</span>
    </a>
  `;
  if (window.lucide) lucide.createIcons();
}

async function fetchTelegramBotInfo(showErrorAlert = false) {
  const tokenInput = document.getElementById('tele-bot-token');
  const token = tokenInput ? tokenInput.value.trim() : telegramState.bot_token;
  if (!token) {
    renderTelegramBotInfo(null);
    if (showErrorAlert) {
      await customAlert('Vui lòng nhập Bot Token trước khi kiểm tra.', 'Thiếu Bot Token', 'warning');
    }
    return;
  }

  const btn = document.getElementById('btn-check-tele-bot');
  const origHtml = btn ? btn.innerHTML : '';
  try {
    if (btn && showErrorAlert) {
      btn.disabled = true;
      btn.innerHTML = '<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>Đang kiểm tra...</span>';
      if (window.lucide) lucide.createIcons();
    }
    const res = await fetch('/api/telegram/bot-info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bot_token: token }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không lấy được thông tin Bot.');
    renderTelegramBotInfo(data.bot);
  } catch (err) {
    renderTelegramBotInfo(null, err.message);
    if (showErrorAlert) {
      await customAlert('Không kiểm tra được Bot: ' + err.message, 'Lỗi Token', 'error');
    }
  } finally {
    if (btn && showErrorAlert) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
      if (window.lucide) lucide.createIcons();
    }
  }
}

function renderTelegramSettingsUI() {
  const tokenInput = document.getElementById('tele-bot-token');
  if (tokenInput) {
    tokenInput.value = telegramState.bot_token || '';
  }

  for (const key of TELEGRAM_EVENT_KEYS) {
    const cb = document.getElementById(`tele-ev-${key}`);
    if (cb) cb.checked = Boolean(telegramState.events[key]);
  }

  renderTelegramRecipients();
}

function renderTelegramRecipients() {
  const tbody = document.getElementById('tele-recipients-tbody');
  const countBadge = document.getElementById('tele-recipients-count');
  if (!tbody) return;

  if (countBadge) {
    countBadge.textContent = `${telegramState.recipients.length} người nhận`;
  }

  if (telegramState.recipients.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="4" class="px-3 py-6 text-center text-xs text-ide-textMuted">
          Chưa có Chat ID nào. Bấm <strong>+ Thêm dòng</strong> để thêm người nhận thông báo.
        </td>
      </tr>
    `;
    if (window.lucide) lucide.createIcons();
    return;
  }

  tbody.innerHTML = telegramState.recipients.map((rec, idx) => `
    <tr class="hover:bg-[#2a2d2e]/40 transition-colors">
      <td class="px-3 py-2 text-center text-xs text-ide-textMuted font-mono">${idx + 1}</td>
      <td class="px-3 py-2">
        <input type="text" value="${escapeHtml(rec.id || '')}"
          oninput="updateTelegramRecipient(${idx}, 'id', this.value)"
          placeholder="VD: 123456789 hoặc -1001234567890"
          class="w-full bg-[#181818] border border-ide-border rounded px-2.5 py-1.5 text-xs text-white font-mono focus:outline-none focus:border-ide-accent">
      </td>
      <td class="px-3 py-2">
        <input type="text" value="${escapeHtml(rec.note || '')}"
          oninput="updateTelegramRecipient(${idx}, 'note', this.value)"
          placeholder="VD: Sếp Hải, Nhóm Render..."
          class="w-full bg-[#181818] border border-ide-border rounded px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-ide-accent">
      </td>
      <td class="px-3 py-2 text-center">
        <button type="button" onclick="removeTelegramRecipientRow(${idx})" title="Xóa dòng"
          class="p-1 rounded text-ide-textMuted hover:text-red-400 hover:bg-red-500/10 transition-colors">
          <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
        </button>
      </td>
    </tr>
  `).join('');

  if (window.lucide) lucide.createIcons();
}

function addTelegramRecipientRow() {
  telegramState.recipients.push({ id: '', note: '' });
  renderTelegramRecipients();
}

function removeTelegramRecipientRow(idx) {
  telegramState.recipients.splice(idx, 1);
  renderTelegramRecipients();
}

function updateTelegramRecipient(idx, field, value) {
  if (!telegramState.recipients[idx]) return;
  telegramState.recipients[idx][field] = value;
}

function toggleTelegramTokenVisibility() {
  const input = document.getElementById('tele-bot-token');
  const icon = document.getElementById('tele-token-eye-icon');
  if (!input) return;
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  if (icon) {
    icon.setAttribute('data-lucide', show ? 'eye-off' : 'eye');
    if (window.lucide) lucide.createIcons();
  }
}

function collectTelegramSettingsFromUI() {
  const tokenInput = document.getElementById('tele-bot-token');
  const bot_token = tokenInput ? tokenInput.value.trim() : telegramState.bot_token;

  const events = {};
  for (const key of TELEGRAM_EVENT_KEYS) {
    const cb = document.getElementById(`tele-ev-${key}`);
    events[key] = cb ? cb.checked : Boolean(telegramState.events[key]);
  }

  const recipients = telegramState.recipients
    .map(r => ({
      id: String(r.id || '').trim(),
      note: String(r.note || '').trim(),
    }))
    .filter(r => r.id.length > 0);

  telegramState.bot_token = bot_token;
  telegramState.events = events;
  telegramState.recipients = recipients;

  return { bot_token, recipients, events };
}

async function saveTelegramSettings() {
  const btn = document.getElementById('btn-save-telegram');
  const originalHtml = btn ? btn.innerHTML : '';
  try {
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i> Đang lưu...';
      if (window.lucide) lucide.createIcons();
    }

    const payload = collectTelegramSettingsFromUI();
    const res = await fetch('/api/telegram/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không thể lưu cấu hình Telegram.');

    renderTelegramRecipients();
    if (payload.bot_token) {
      fetchTelegramBotInfo(false);
    }
    await customAlert('Đã lưu cấu hình thông báo Telegram thành công!', 'Đã lưu', 'success');
  } catch (err) {
    await customAlert('Lỗi lưu cấu hình Telegram: ' + err.message, 'Lỗi', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
      if (window.lucide) lucide.createIcons();
    }
  }
}

async function testTelegramSettings() {
  const btn = document.getElementById('btn-test-telegram');
  const originalHtml = btn ? btn.innerHTML : '';
  try {
    const payload = collectTelegramSettingsFromUI();
    if (!payload.bot_token) {
      await customAlert('Vui lòng nhập Bot Token trước khi gửi thử.', 'Thiếu Bot Token', 'warning');
      return;
    }
    if (!payload.recipients || payload.recipients.length === 0) {
      await customAlert('Vui lòng thêm ít nhất 1 Chat ID nhận thông báo.', 'Thiếu Chat ID', 'warning');
      return;
    }

    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i> Đang gửi...';
      if (window.lucide) lucide.createIcons();
    }

    const res = await fetch('/api/telegram/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Gửi thử thất bại.');

    const failed = (data.results || []).filter(r => !r.ok);
    if (failed.length === 0) {
      await customAlert(`Đã gửi tin nhắn thử thành công tới ${data.sent}/${data.total} người nhận!`, 'Gửi thử thành công', 'success');
    } else {
      const errLines = failed.map(f => `- ${f.id}: ${f.error || 'Lỗi không xác định'}`).join('\n');
      await customAlert(`Đã gửi ${data.sent}/${data.total} người nhận.\nCác ID lỗi:\n${errLines}`, 'Gửi thử hoàn tất (có lỗi)', 'warning');
    }
  } catch (err) {
    await customAlert('Lỗi gửi thử Telegram: ' + err.message, 'Lỗi', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
      if (window.lucide) lucide.createIcons();
    }
  }
}

async function sendTelegramNotification(eventKey, message) {
  try {
    if (!telegramState.events || telegramState.events[eventKey] === false) return;
    await fetch('/api/telegram/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_key: eventKey, message }),
    });
  } catch (err) {
    console.warn('Telegram notify error:', err);
  }
}

// ==========================================
// 12. CHARACTER LIBRARY & SELECT2 PICKER
// ==========================================
const characterLibraryState = {
  items: [],
  filterId: '',
  pickerTargetCharId: null,
};

async function loadCharacterLibrary() {
  try {
    const res = await fetch('/api/characters');
    if (!res.ok) return;
    const data = await res.json();
    characterLibraryState.items = Array.isArray(data.characters) ? data.characters : [];
    const badge = document.getElementById('sidebar-characters-count');
    if (badge) badge.textContent = String(characterLibraryState.items.length);
    initCharacterLibraryFilterSelect2();
    renderCharacterLibrary();
  } catch (err) {
    console.warn('Không thể tải kho nhân vật:', err);
  }
}

async function syncMovieCharactersToLibrary(charsToSync = null) {
  if (isEmptyMovieDraft()) return;
  const list = Array.isArray(charsToSync) ? charsToSync : (movieState.characters || []);
  const movieTitle = (movieState.title || '').trim();
  const movieId = movieState.id || 'draft';

  let changed = false;
  for (const ch of list) {
    const charName = (ch.name || '').trim();
    if (!charName) continue;
    const sourceKey = `${movieId}::${ch.id}`;
    const displayName = movieTitle ? `${charName} - ${movieTitle}` : charName;
    try {
      const res = await fetch('/api/characters', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_key: sourceKey,
          display_name: displayName,
          name: charName,
          movie_title: movieTitle,
          description: ch.description || '',
          voice_prompt: ch.voice_prompt || '',
          color: ch.color || '#06b6d4',
          images: Array.isArray(ch.images) ? ch.images : [],
        }),
      });
      if (res.ok) changed = true;
    } catch (err) {
      console.warn('Sync character to library failed:', err);
    }
  }
  if (changed) {
    await loadCharacterLibrary();
  }
}

function formatSelect2CharacterOption(option) {
  if (!option.id) return option.text;
  const libItem = characterLibraryState.items.find(x => x.id === option.id);
  if (!libItem) return option.text;
  const thumbUrl = (libItem.images && libItem.images[0] && libItem.images[0].url) ? libItem.images[0].url : '';
  const imgCount = (libItem.images || []).length;
  const thumbHtml = thumbUrl
    ? `<img src="${escapeHtml(thumbUrl)}" class="w-7 h-7 rounded object-cover shrink-0 border border-[#3c3c3c]">`
    : `<span class="w-7 h-7 rounded flex items-center justify-center text-[10px] font-bold text-white shrink-0" style="background:${escapeHtml(libItem.color || '#0078d4')}">${escapeHtml((libItem.name || '?')[0].toUpperCase())}</span>`;
  return $(`
    <div class="flex items-center space-x-2.5 py-0.5">
      ${thumbHtml}
      <div class="min-w-0 flex-1">
        <div class="text-xs font-semibold text-white truncate">${escapeHtml(libItem.display_name || libItem.name)}</div>
        <div class="text-[10px] text-slate-400 truncate">${imgCount} ảnh tham chiếu${libItem.voice_prompt ? ' • Có giọng nói' : ''}</div>
      </div>
    </div>
  `);
}

function initCharacterLibraryFilterSelect2() {
  const el = document.getElementById('char-library-filter-select2');
  if (!el || !window.jQuery || !jQuery.fn.select2) return;
  const $el = jQuery(el);
  if ($el.hasClass('select2-hidden-accessible')) {
    $el.select2('destroy');
  }
  $el.empty();
  $el.append(new Option('Tất cả nhân vật trong kho', '', true, characterLibraryState.filterId === ''));
  for (const item of characterLibraryState.items) {
    const label = item.display_name || item.name || 'Nhân vật';
    $el.append(new Option(label, item.id, false, characterLibraryState.filterId === item.id));
  }
  $el.select2({
    width: '100%',
    placeholder: 'Tìm nhanh nhân vật...',
    allowClear: true,
    templateResult: formatSelect2CharacterOption,
  });
  $el.off('change.charlib').on('change.charlib', function () {
    characterLibraryState.filterId = jQuery(this).val() || '';
    renderCharacterLibrary();
  });
}

function renderCharacterLibrary() {
  const grid = document.getElementById('char-library-grid');
  if (!grid) return;

  const list = characterLibraryState.filterId
    ? characterLibraryState.items.filter(x => x.id === characterLibraryState.filterId)
    : characterLibraryState.items;

  if (list.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full py-12 text-center glass-card rounded-xl text-slate-400 text-xs space-y-2">
        <i data-lucide="users" class="w-10 h-10 mx-auto text-slate-600"></i>
        <p>Kho nhân vật đang trống. Khi bạn tạo phim mới, các nhân vật sẽ tự động được lưu tại đây dưới dạng <strong>"Tên nhân vật - Tên phim"</strong>.</p>
      </div>
    `;
    if (window.lucide) lucide.createIcons();
    return;
  }

  grid.innerHTML = list.map(item => {
    const imgs = Array.isArray(item.images) ? item.images : [];
    const isEditing = Boolean(characterLibraryState.editingMap && characterLibraryState.editingMap[item.id]);

    const thumbsHtml = imgs.length > 0
      ? `<div class="grid grid-cols-3 gap-2.5">
          ${imgs.map((img, idx) => `
            <div class="relative group aspect-square rounded-xl overflow-hidden border border-[#3c3c3c] bg-[#181818]">
              <img src="${escapeHtml(img.url)}" class="w-full h-full object-cover object-top cursor-pointer group-hover:scale-105 transition duration-200" onclick="openImagePreviewModal('${escapeHtml(img.url)}', '${escapeHtml(item.display_name || item.name)}')">
              <button type="button" onclick="deleteLibraryCharImage('${item.id}', ${idx})" title="Xóa ảnh" class="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/80 hover:bg-rose-600 text-white opacity-0 group-hover:opacity-100 flex items-center justify-center text-xs font-bold transition cursor-pointer">×</button>
            </div>
          `).join('')}
        </div>`
      : `<div class="py-8 rounded-xl border border-dashed border-[#3c3c3c] bg-[#181818] text-center text-xs text-slate-400 space-y-2">
           <div>Chưa có ảnh tham chiếu nào.</div>
           <button type="button" onclick="generateAll3LibraryCharPortraits('${item.id}')" class="px-3 py-1.5 rounded-md bg-[#0078d4] hover:bg-[#1f8ad2] text-white text-[11px] font-semibold cursor-pointer">AI Tạo 3 Ảnh Ngay</button>
         </div>`;

    return `
      <div class="glass-card rounded-xl p-4 space-y-3" id="lib-char-card-${item.id}">
        <div class="flex items-start justify-between gap-3 pb-2.5 border-b border-[#333333]">
          <div class="flex items-center space-x-2.5 flex-1 min-w-0">
            <span class="w-3.5 h-3.5 rounded-full shrink-0 border border-white/25" style="background:${escapeHtml(item.color || '#06b6d4')}"></span>
            <div class="min-w-0 flex-1">
              <div class="text-base font-bold text-white leading-snug break-words">${escapeHtml(item.display_name || item.name || 'Nhân vật')}</div>
              ${item.movie_title ? `<div class="text-[11px] text-slate-400 truncate mt-0.5">${escapeHtml(item.movie_title)} • ${imgs.length} ảnh</div>` : `<div class="text-[11px] text-slate-400 mt-0.5">${imgs.length} ảnh tham chiếu</div>`}
            </div>
          </div>
          <div class="flex items-center space-x-1 shrink-0">
            <button type="button" onclick="toggleLibraryCharacterEdit('${item.id}')" title="Chỉnh sửa nhân vật" class="p-1.5 rounded-md ${isEditing ? 'bg-[#0078d4] text-white' : 'bg-[#2d2d2d] hover:bg-[#37373d] text-[#38bdf8] hover:text-white border border-[#3c3c3c]'} transition cursor-pointer">
              <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
            </button>
            <button type="button" onclick="deleteLibraryCharacterCard('${item.id}')" title="Xóa khỏi kho" class="p-1.5 rounded-md hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 transition cursor-pointer">
              <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
            </button>
          </div>
        </div>

        ${thumbsHtml}

        <div id="lib-edit-panel-${item.id}" class="${isEditing ? '' : 'hidden'} pt-3 border-t border-[#333333] space-y-3">
          <div class="flex items-center space-x-2">
            <input type="color" id="lib-color-${item.id}" value="${escapeHtml(item.color || '#06b6d4')}" class="w-7 h-7 rounded cursor-pointer bg-transparent border-0 p-0 shrink-0">
            <input type="text" id="lib-display-${item.id}" value="${escapeHtml(item.display_name || item.name || '')}" placeholder="Tên hiển thị (VD: Son Goku - Tên phim)" class="flex-1 bg-[#1e1e1e] border border-[#3c3c3c] focus:border-[#0078d4] rounded px-2.5 py-1.5 text-xs font-bold text-white focus:outline-none">
          </div>

          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="block text-[10px] text-slate-400 mb-1">Tên nhân vật gốc:</label>
              <input type="text" id="lib-name-${item.id}" value="${escapeHtml(item.name || '')}" class="w-full bg-[#1e1e1e] border border-[#3c3c3c] focus:border-[#0078d4] rounded px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none">
            </div>
            <div>
              <label class="block text-[10px] text-slate-400 mb-1">Phim nguồn:</label>
              <input type="text" id="lib-movie-${item.id}" value="${escapeHtml(item.movie_title || '')}" class="w-full bg-[#1e1e1e] border border-[#3c3c3c] focus:border-[#0078d4] rounded px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none">
            </div>
          </div>

          <div>
            <label class="block text-[10px] text-slate-400 mb-1">Mô tả ngoại hình & phục trang:</label>
            <textarea id="lib-desc-${item.id}" rows="3" class="w-full bg-[#1e1e1e] border border-[#3c3c3c] focus:border-[#0078d4] rounded p-2 text-xs text-slate-200 focus:outline-none resize-y">${escapeHtml(item.description || '')}</textarea>
          </div>

          <div class="space-y-1.5">
            <label class="block text-[10px] text-[#9cdcfe]">Giọng nói đặc trưng:</label>
            <div class="flex items-center space-x-1.5">
              <select id="lib-voice-select-${item.id}" onchange="selectLibraryVoicePreset('${item.id}', this.value)" class="flex-1 min-w-0 bg-[#1e1e1e] border border-[#3c3c3c] focus:border-[#0078d4] rounded px-2 py-1.5 text-xs text-slate-200 focus:outline-none cursor-pointer">
                ${buildVoiceOptionsHtml(item.voice_name)}
              </select>
              <button type="button" onclick="previewMuseVoice('lib-voice-select-${item.id}', this, true)" class="px-2.5 py-1.5 rounded bg-[#2d2d2d] hover:bg-[#37373d] text-[#38bdf8] hover:text-white border border-[#3c3c3c] text-[11px] font-semibold flex items-center space-x-1 shrink-0 transition cursor-pointer" title="Nghe thử giọng đọc mẫu">
                <i data-lucide="volume-2" class="w-3.5 h-3.5"></i>
                <span>Nghe thử</span>
              </button>
            </div>
            <input type="text" id="lib-voice-${item.id}" value="${escapeHtml(item.voice_prompt || '')}" placeholder="Hoặc nhập mô tả giọng tùy chỉnh..." class="w-full bg-[#1e1e1e] border border-[#3c3c3c] focus:border-[#0078d4] rounded px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none">
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div class="flex items-center space-x-2">
              <input type="file" id="lib-file-${item.id}" accept="image/*" multiple class="hidden" onchange="handleLibraryCharUpload(event, '${item.id}')">
              <button type="button" onclick="document.getElementById('lib-file-${item.id}').click()" class="px-2.5 py-1.5 rounded bg-[#2d2d2d] hover:bg-[#37373d] text-slate-200 border border-[#3c3c3c] text-[11px] cursor-pointer">+ Tải ảnh</button>
              <button type="button" onclick="generateAll3LibraryCharPortraits('${item.id}')" class="px-2.5 py-1.5 rounded bg-[#2d2d2d] hover:bg-[#37373d] text-[#38bdf8] border border-[#3c3c3c] text-[11px] font-semibold cursor-pointer">AI Tạo 3 Ảnh</button>
            </div>
            <button type="button" onclick="saveLibraryCharacterCard('${item.id}')" class="px-3 py-1.5 rounded bg-[#0078d4] hover:bg-[#1f8ad2] text-white text-xs font-semibold flex items-center space-x-1 cursor-pointer">
              <i data-lucide="save" class="w-3.5 h-3.5"></i>
              <span>Lưu thay đổi</span>
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');

  if (window.lucide) lucide.createIcons();
}

function toggleLibraryCharacterEdit(libId) {
  if (!characterLibraryState.editingMap) characterLibraryState.editingMap = {};
  characterLibraryState.editingMap[libId] = !characterLibraryState.editingMap[libId];
  renderCharacterLibrary();
}

const DEFAULT_DOC_TITLE = '23zô AI Studio — Nền tảng Sáng tạo Video, Ảnh & Trợ lý AI';

function updateMoviePageTitle() {
  const total = (movieState.scenes || []).length;
  const done = (movieState.scenes || []).filter(s => s.video_url).length;
  if (movieState.isGenerating && total > 0) {
    const movieName = (movieState.title || 'Tạo Phim AI').trim();
    document.title = `(${done}/${total}) Đang tạo - ${movieName} | 23zô AI Studio`;
  } else if (state.currentTab === 'movie' && total > 0) {
    const movieName = (movieState.title || 'Tạo Phim AI').trim();
    document.title = `(${done}/${total}) ${movieName} | 23zô AI Studio`;
  } else {
    document.title = DEFAULT_DOC_TITLE;
  }
}

function unlockCompletionAudio() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!window._haiAudioCtx) window._haiAudioCtx = new AudioCtx();
    if (window._haiAudioCtx.state === 'suspended') {
      window._haiAudioCtx.resume().catch(() => {});
    }
  } catch (_) {}
}

function playCompletionChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!window._haiAudioCtx) window._haiAudioCtx = new AudioCtx();
    const ctx = window._haiAudioCtx;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});

    const now = ctx.currentTime;
    const notes = [1046.5, 1318.51, 1567.98]; // C6 - E6 - G6 "ting ting" chime
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);
      gain.gain.setValueAtTime(0.001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.22, now + idx * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.55);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.6);
    });
  } catch (err) {
    console.warn('Không phát được âm thanh hoàn thành:', err);
  }
}

let _quickSceneIndex = null;

function renderSceneVideoThumbHtml(videoUrl, thumbClass, num, extraClass = '') {
  const thumbApiUrl = `/api/video/thumbnail?url=${encodeURIComponent(videoUrl)}`;
  return `<div class="${thumbClass} relative overflow-hidden bg-[#181818] flex items-center justify-center ${extraClass}">
    <span class="text-[11px] font-bold text-slate-500">#${num}</span>
    <img src="${thumbApiUrl}" loading="lazy" decoding="async" alt="Cảnh #${num}" onerror="this.style.display='none'" class="absolute inset-0 w-full h-full object-cover">
  </div>`;
}

function hydrateSceneVideoThumbs() {}

function getMovieThumbnailAspectMeta(aspectRatio) {
  const ar = String(aspectRatio || '16:9').trim();
  if (ar === '9:16') {
    return {
      stripCardClass: 'w-20',
      stripThumbClass: 'w-full aspect-[9/16]',
      mgrThumbClass: 'w-16 aspect-[9/16]',
    };
  }
  if (ar === '1:1') {
    return {
      stripCardClass: 'w-24',
      stripThumbClass: 'w-full aspect-square',
      mgrThumbClass: 'w-20 aspect-square',
    };
  }
  return {
    stripCardClass: 'w-28',
    stripThumbClass: 'w-full aspect-video',
    mgrThumbClass: 'w-28 aspect-video',
  };
}

function renderMovieProgressScenesStrip() {
  const strip = document.getElementById('movie-progress-scenes-strip');
  if (!strip) return;
  const scenes = movieState.scenes || [];
  if (scenes.length === 0) {
    strip.innerHTML = '';
    return;
  }

  const arMeta = getMovieThumbnailAspectMeta(movieState.aspectRatio);

  strip.innerHTML = scenes.map((sc, idx) => {
    const num = sc.scene_index || (idx + 1);
    const hasVideo = Boolean(sc.video_url);
    const isGen = sc.status === 'generating';
    const isErr = sc.status === 'error';

    let borderClass = 'border-[#3c3c3c] bg-[#1e1e1e] hover:border-[#0078d4]';
    let badgeHtml = `<span class="text-[10px] text-slate-400">Chờ</span>`;
    if (hasVideo) {
      borderClass = 'border-emerald-500/50 bg-emerald-950/20 hover:border-emerald-400';
      badgeHtml = `<span class="text-[10px] text-emerald-400 font-semibold">▶ Phát</span>`;
    } else if (isGen) {
      borderClass = 'border-cyan-400 bg-cyan-950/30 animate-pulse';
      badgeHtml = `<span class="text-[10px] text-cyan-300 font-semibold">Đang quay...</span>`;
    } else if (isErr) {
      borderClass = 'border-rose-500/60 bg-rose-950/25 hover:border-rose-400';
      badgeHtml = `<span class="text-[10px] text-rose-400 font-semibold">Lỗi</span>`;
    }

    const previewThumb = hasVideo
      ? renderSceneVideoThumbHtml(sc.video_url, arMeta.stripThumbClass, num, 'rounded')
      : `<div class="${arMeta.stripThumbClass} rounded bg-[#181818] flex items-center justify-center text-[11px] font-bold text-slate-500">#${num}</div>`;

    return `
      <button type="button" ${isGen ? 'data-active-gen="1"' : ''} onclick="openQuickSceneInspector(${idx})" title="Bấm để xem, sửa prompt hoặc tạo lại Cảnh #${num}"
        class="${arMeta.stripCardClass} shrink-0 rounded-lg border p-1.5 text-left transition cursor-pointer space-y-1 ${borderClass}">
        ${previewThumb}
        <div class="flex items-center justify-between px-0.5">
          <span class="text-[10px] font-bold text-white">#${num}</span>
          ${badgeHtml}
        </div>
      </button>
    `;
  }).join('');
  hydrateSceneVideoThumbs(strip);

  const activeCard = strip.querySelector('[data-active-gen="1"]');
  if (activeCard) {
    const targetLeft = Math.max(0, activeCard.offsetLeft - Math.max(0, (strip.clientWidth - activeCard.offsetWidth) / 2));
    strip.scrollTo({ left: targetLeft, behavior: 'smooth' });
  }
}

function playInlineSceneVideo(containerEl, videoUrl) {
  if (!containerEl || !videoUrl || containerEl.dataset.mounted === '1') return;
  containerEl.dataset.mounted = '1';
  containerEl.onclick = null;
  containerEl.classList.remove('cursor-pointer');
  containerEl.innerHTML = `<video src="${escapeHtml(videoUrl)}" controls autoplay playsinline class="w-full h-full object-contain"></video>`;
}

function openQuickSceneInspector(idx) {
  const sc = (movieState.scenes || [])[idx];
  if (!sc) return;
  _quickSceneIndex = idx;

  const modal = document.getElementById('movie-scene-quick-modal');
  const titleEl = document.getElementById('quick-scene-title');
  const statusEl = document.getElementById('quick-scene-status');
  const videoEl = document.getElementById('quick-scene-video');
  const noVideoEl = document.getElementById('quick-scene-no-video');
  const promptEl = document.getElementById('quick-scene-prompt');
  const dialogueEl = document.getElementById('quick-scene-dialogue');

  if (titleEl) titleEl.innerText = `Phân cảnh #${sc.scene_index || (idx + 1)} (${sc.duration || 8}s)`;
  if (statusEl) {
    statusEl.innerText = sc.video_url ? 'Đã quay xong' : (sc.status === 'generating' ? 'Đang quay' : (sc.status === 'error' ? 'Bị lỗi' : 'Chưa quay'));
  }
  if (promptEl) promptEl.value = sc.prompt || sc.situation || '';
  if (dialogueEl) dialogueEl.value = sc.dialogue || '';

  if (videoEl && noVideoEl) {
    videoEl.oncanplay = null;
    if (sc.video_url) {
      videoEl.src = sc.video_url;
      videoEl.classList.remove('hidden');
      noVideoEl.classList.add('hidden');
      videoEl.load();
      videoEl.oncanplay = () => {
        videoEl.oncanplay = null;
        videoEl.play().catch(() => {});
      };
    } else {
      videoEl.pause();
      videoEl.removeAttribute('src');
      videoEl.load();
      videoEl.classList.add('hidden');
      noVideoEl.classList.remove('hidden');
    }
  }

  if (modal) modal.classList.remove('hidden');
  if (window.lucide) lucide.createIcons();
}

function closeQuickSceneInspector() {
  const modal = document.getElementById('movie-scene-quick-modal');
  const videoEl = document.getElementById('quick-scene-video');
  if (videoEl) {
    videoEl.oncanplay = null;
    videoEl.pause();
    videoEl.removeAttribute('src');
    videoEl.load();
  }
  if (modal) modal.classList.add('hidden');
  _quickSceneIndex = null;
}

async function deleteQuickSceneWithConfirm() {
  if (_quickSceneIndex === null) return;
  const idx = _quickSceneIndex;
  const sc = (movieState.scenes || [])[idx];
  if (!sc) return;

  const num = sc.scene_index || (idx + 1);
  const ok = await customConfirm(
    `Bạn có chắc chắn muốn XÓA Cảnh #${num} khỏi bộ phim này không?\nHành động này không thể hoàn tác!`,
    'Xác nhận xóa phân cảnh',
    'Xóa phân cảnh',
    'Huỷ',
    true
  );
  if (!ok) return;

  movieState.scenes.splice(idx, 1);
  movieState.scenes.forEach((s, i) => { s.scene_index = i + 1; });
  if (movieState.startSceneIndex >= movieState.scenes.length) {
    movieState.startSceneIndex = Math.max(0, movieState.scenes.length - 1);
  }
  saveMovieStateCache();
  if (movieState.id) saveCurrentMovieProject(false);
  closeQuickSceneInspector();
  renderMovieScenes();
  renderMovieProgressScenesStrip();
  syncMovieStartSceneSelect();
  showToast(`🗑️ Đã xóa Cảnh #${num}.`, 'info');
}

function saveQuickScenePromptOnly() {
  if (_quickSceneIndex === null) return;
  const sc = (movieState.scenes || [])[_quickSceneIndex];
  const promptEl = document.getElementById('quick-scene-prompt');
  const dialogueEl = document.getElementById('quick-scene-dialogue');
  if (!sc || !promptEl) return;
  sc.prompt = promptEl.value.trim();
  if (dialogueEl) sc.dialogue = dialogueEl.value.trim();
  saveMovieStateCache();
  renderMovieScenes();
  showToast(`Đã lưu prompt cho Cảnh #${sc.scene_index || (_quickSceneIndex + 1)}.`, 'success');
}

async function regenerateQuickSceneWithConfirm() {
  if (_quickSceneIndex === null) return;
  const idx = _quickSceneIndex;
  const sc = (movieState.scenes || [])[idx];
  const promptEl = document.getElementById('quick-scene-prompt');
  const dialogueEl = document.getElementById('quick-scene-dialogue');
  if (!sc || !promptEl) return;

  const num = sc.scene_index || (idx + 1);
  const ok = await customConfirm(
    `Bạn có chắc chắn muốn cập nhật prompt và tạo lại video cho Cảnh #${num} không?`,
    'Xác nhận tạo lại phân cảnh',
    'Tạo lại ngay',
    'Huỷ'
  );
  if (!ok) return;

  sc.prompt = promptEl.value.trim();
  if (dialogueEl) sc.dialogue = dialogueEl.value.trim();
  saveMovieStateCache();
  closeQuickSceneInspector();
  await generateSingleMovieScene(idx);
}

let _movieScenesManagerFilter = 'all';

function openMovieScenesManager() {
  const modal = document.getElementById('movie-scenes-manager-modal');
  if (!modal) return;
  _movieScenesManagerFilter = 'all';
  setMovieScenesManagerFilter('all');
  modal.classList.remove('hidden');
  if (window.lucide) lucide.createIcons();
}

function closeMovieScenesManager() {
  const modal = document.getElementById('movie-scenes-manager-modal');
  if (modal) modal.classList.add('hidden');
}

function setMovieScenesManagerFilter(filter) {
  _movieScenesManagerFilter = filter || 'all';
  document.querySelectorAll('.mgr-filter-btn').forEach(btn => {
    const active = btn.dataset.mgrFilter === _movieScenesManagerFilter;
    btn.className = active
      ? 'mgr-filter-btn px-2.5 py-1 rounded-md text-[11px] font-medium bg-[#0078d4] text-white transition cursor-pointer'
      : 'mgr-filter-btn px-2.5 py-1 rounded-md text-[11px] font-medium bg-[#2d2d2d] text-slate-300 hover:text-white transition cursor-pointer';
  });
  renderMovieScenesManagerList();
}

function renderMovieScenesManagerList() {
  const listEl = document.getElementById('movie-scenes-manager-list');
  const summaryEl = document.getElementById('movie-scenes-manager-summary');
  if (!listEl) return;

  const scenes = movieState.scenes || [];
  const doneCount = scenes.filter(s => Boolean(s.video_url)).length;
  const errCount = scenes.filter(s => s.status === 'error').length;
  if (summaryEl) {
    summaryEl.innerText = `${scenes.length} phân cảnh • ${doneCount} đã quay xong${errCount ? ` • ${errCount} lỗi` : ''}`;
  }

  const filtered = scenes
    .map((sc, idx) => ({ sc, idx }))
    .filter(({ sc }) => {
      if (_movieScenesManagerFilter === 'done') return Boolean(sc.video_url);
      if (_movieScenesManagerFilter === 'pending') return !sc.video_url && sc.status !== 'error';
      if (_movieScenesManagerFilter === 'error') return sc.status === 'error';
      return true;
    });

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="py-12 text-center text-xs text-slate-400">Không có phân cảnh nào phù hợp bộ lọc hiện tại.</div>`;
    return;
  }

  const arMeta = getMovieThumbnailAspectMeta(movieState.aspectRatio);

  listEl.innerHTML = filtered.map(({ sc, idx }) => {
    const num = sc.scene_index || (idx + 1);
    const hasVideo = Boolean(sc.video_url);
    const isGen = sc.status === 'generating';
    const isErr = sc.status === 'error';

    let statusBadge = `<span class="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] font-medium">Chưa quay</span>`;
    if (hasVideo) {
      statusBadge = `<span class="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-[10px] font-semibold">Đã quay</span>`;
    } else if (isGen) {
      statusBadge = `<span class="px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 text-[10px] font-semibold animate-pulse">Đang quay...</span>`;
    } else if (isErr) {
      statusBadge = `<span class="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/30 text-[10px] font-semibold">Lỗi</span>`;
    }

    const thumb = hasVideo
      ? renderSceneVideoThumbHtml(sc.video_url, arMeta.mgrThumbClass, num, 'rounded-lg border border-[#3c3c3c] shrink-0')
      : `<div class="${arMeta.mgrThumbClass} rounded-lg bg-[#181818] border border-[#3c3c3c] flex items-center justify-center text-xs font-bold text-slate-500 shrink-0">#${num}</div>`;

    const summaryText = sc.situation || sc.dialogue || 'Chưa có mô tả tình huống';
    const promptVal = sc.prompt || sc.situation || '';

    return `
      <div class="rounded-xl bg-[#1e1e1e] border border-[#333333] hover:border-[#454545] p-3 flex flex-col sm:flex-row gap-3 items-start">
        <button type="button" onclick="openQuickSceneInspector(${idx})" title="Mở trình xem chi tiết Cảnh #${num}" class="cursor-pointer shrink-0">
          ${thumb}
        </button>
        <div class="flex-1 min-w-0 w-full space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center space-x-2 min-w-0">
              <span class="text-xs font-bold text-white">Cảnh #${num}</span>
              <span class="text-[10px] px-1.5 py-0.5 rounded bg-[#2d2d2d] text-slate-300 font-mono">${sc.duration || 8}s</span>
              ${statusBadge}
            </div>
            <div class="flex items-center space-x-1.5">
              <button type="button" onclick="openQuickSceneInspector(${idx})" class="px-2 py-1 rounded-md bg-[#2d2d2d] hover:bg-[#37373d] text-slate-200 text-[11px] font-medium flex items-center space-x-1 transition cursor-pointer">
                <i data-lucide="${hasVideo ? 'play' : 'eye'}" class="w-3 h-3 text-[#38bdf8]"></i>
                <span>${hasVideo ? 'Phát' : 'Xem'}</span>
              </button>
              <button type="button" onclick="saveManagerScenePrompt(${idx})" class="px-2 py-1 rounded-md bg-[#2d2d2d] hover:bg-[#37373d] text-slate-200 text-[11px] font-medium flex items-center space-x-1 transition cursor-pointer">
                <i data-lucide="save" class="w-3 h-3 text-[#4ec9b0]"></i>
                <span>Lưu</span>
              </button>
              <button type="button" onclick="regenerateManagerSceneWithConfirm(${idx})" ${isGen ? 'disabled' : ''} class="px-2.5 py-1 rounded-md bg-[#0078d4] hover:bg-[#1f8ad2] disabled:opacity-50 text-white text-[11px] font-semibold flex items-center space-x-1 transition cursor-pointer">
                <i data-lucide="refresh-cw" class="w-3 h-3 ${isGen ? 'animate-spin' : ''}"></i>
                <span>${isGen ? 'Đang tạo...' : 'Tạo lại'}</span>
              </button>
            </div>
          </div>
          <p class="text-[11px] text-slate-400 truncate" title="${escapeHtml(summaryText)}">${escapeHtml(summaryText)}</p>
          <textarea data-manager-scene-idx="${idx}" id="mgr-scene-prompt-${idx}" rows="2" placeholder="Nhập prompt quay video cho phân cảnh này..." class="w-full rounded-lg bg-[#141414] border border-[#333333] focus:border-[#0078d4] px-2.5 py-1.5 text-[11px] text-slate-200 focus:outline-none resize-y">${escapeHtml(promptVal)}</textarea>
          <input id="mgr-scene-dialogue-${idx}" type="text" value="${escapeHtml(sc.dialogue || '')}" placeholder="Lời thoại nhân vật (để trống nếu không có thoại hoặc đã ghi trong prompt)..." class="w-full rounded-lg bg-[#141414] border border-[#333333] focus:border-[#0078d4] px-2.5 py-1.5 text-[11px] text-amber-200/90 focus:outline-none" />
        </div>
      </div>
    `;
  }).join('');

  hydrateSceneVideoThumbs(listEl);
  if (window.lucide) lucide.createIcons();
}

function saveManagerScenePrompt(idx) {
  const sc = (movieState.scenes || [])[idx];
  const promptEl = document.getElementById(`mgr-scene-prompt-${idx}`);
  const dialogueEl = document.getElementById(`mgr-scene-dialogue-${idx}`);
  if (!sc || !promptEl) return;
  sc.prompt = promptEl.value.trim();
  if (dialogueEl) sc.dialogue = dialogueEl.value.trim();
  saveMovieStateCache();
  renderMovieScenes();
  showToast(`Đã lưu prompt cho Cảnh #${sc.scene_index || (idx + 1)}.`, 'success');
}

async function regenerateManagerSceneWithConfirm(idx) {
  const sc = (movieState.scenes || [])[idx];
  const promptEl = document.getElementById(`mgr-scene-prompt-${idx}`);
  const dialogueEl = document.getElementById(`mgr-scene-dialogue-${idx}`);
  if (!sc || !promptEl) return;

  const num = sc.scene_index || (idx + 1);
  const ok = await customConfirm(
    `Bạn có chắc chắn muốn cập nhật prompt và tạo lại video cho Cảnh #${num} không?`,
    'Xác nhận tạo lại phân cảnh',
    'Tạo lại ngay',
    'Huỷ'
  );
  if (!ok) return;

  sc.prompt = promptEl.value.trim();
  if (dialogueEl) sc.dialogue = dialogueEl.value.trim();
  saveMovieStateCache();
  renderMovieScenesManagerList();
  await generateSingleMovieScene(idx);
}

async function createNewLibraryCharacter() {
  const res = await fetch('/api/characters', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      display_name: 'Nhân vật mới',
      name: 'Nhân vật mới',
      movie_title: '',
      description: '',
      voice_prompt: '',
      color: '#4ec9b0',
      images: [],
      custom_renamed: true,
    }),
  });
  if (res.ok) {
    characterLibraryState.filterId = '';
    await loadCharacterLibrary();
    showToast('Đã tạo nhân vật mới trong kho!');
  }
}

async function saveLibraryCharacterCard(libId) {
  const item = characterLibraryState.items.find(x => x.id === libId);
  if (!item) return;
  const payload = {
    display_name: (document.getElementById(`lib-display-${libId}`)?.value || '').trim(),
    name: (document.getElementById(`lib-name-${libId}`)?.value || '').trim(),
    movie_title: (document.getElementById(`lib-movie-${libId}`)?.value || '').trim(),
    description: document.getElementById(`lib-desc-${libId}`)?.value || '',
    voice_name: document.getElementById(`lib-voice-select-${libId}`)?.value || '',
    voice_prompt: document.getElementById(`lib-voice-${libId}`)?.value || '',
    color: document.getElementById(`lib-color-${libId}`)?.value || '#06b6d4',
    images: item.images || [],
  };
  const res = await fetch(`/api/characters/${libId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (res.ok) {
    await loadCharacterLibrary();
    showToast('Đã lưu thông tin nhân vật!');
  } else {
    await customAlert('Không thể lưu nhân vật.', 'Lỗi', 'error');
  }
}

async function deleteLibraryCharacterCard(libId) {
  const item = characterLibraryState.items.find(x => x.id === libId);
  const ok = await customConfirm(
    `Bạn có chắc muốn xóa "${item?.display_name || 'nhân vật này'}" khỏi Kho nhân vật?`,
    'Xóa nhân vật khỏi kho',
    'Xóa',
    'Huỷ',
    true
  );
  if (!ok) return;
  const res = await fetch(`/api/characters/${libId}`, { method: 'DELETE' });
  if (res.ok) {
    if (characterLibraryState.filterId === libId) characterLibraryState.filterId = '';
    await loadCharacterLibrary();
    showToast('Đã xóa nhân vật khỏi kho.');
  }
}

async function handleLibraryCharUpload(e, libId) {
  const item = characterLibraryState.items.find(x => x.id === libId);
  const files = Array.from(e.target.files || []);
  if (!item || !files.length) return;
  if (!Array.isArray(item.images)) item.images = [];

  for (const file of files) {
    const form = new FormData();
    form.append('file', file);
    try {
      const res = await fetch('/api/upload', { method: 'POST', body: form });
      const data = await res.json();
      if (res.ok && data.url) {
        item.images.push({ id: data.id, local_path: data.local_path, url: data.url, name: file.name });
      }
    } catch (err) {
      console.warn('Upload error:', err);
    }
  }
  await saveLibraryCharacterCard(libId);
}

async function deleteLibraryCharImage(libId, imgIdx) {
  const item = characterLibraryState.items.find(x => x.id === libId);
  if (!item || !Array.isArray(item.images)) return;
  item.images.splice(imgIdx, 1);
  await saveLibraryCharacterCard(libId);
}

async function generateAll3LibraryCharPortraits(libId) {
  const item = characterLibraryState.items.find(x => x.id === libId);
  if (!item) return;
  const desc = document.getElementById(`lib-desc-${libId}`)?.value || item.description || '';
  const name = document.getElementById(`lib-name-${libId}`)?.value || item.name || 'Nhân vật';
  if (!Array.isArray(item.images)) item.images = [];

  const angles = [
    { index: 1, name: 'Ảnh 1: Cận Cảnh Mặt' },
    { index: 2, name: 'Ảnh 2: Bán Thân 3/4' },
    { index: 3, name: 'Ảnh 3: Toàn Thân Đứng' },
  ];
  showToast(`Đang AI vẽ 3 ảnh chuẩn cho "${name}"...`);
  try {
    for (const ang of angles) {
      const res = await fetch('/api/movie/generate_character_portrait', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          character_id: item.id,
          character_name: name,
          character_description: desc,
          style_preset: movieState.stylePreset || 'cinematic',
          angle_index: ang.index,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `Không thể tạo ${ang.name}`);
      if (data.image) {
        item.images = item.images.filter(x => !(x.name && x.name.includes(`Ảnh ${ang.index}:`)));
        item.images.push(data.image);
      }
    }
    await saveLibraryCharacterCard(libId);
  } catch (err) {
    await customAlert(`Lỗi tạo ảnh cho "${name}": ` + err.message, 'Lỗi', 'error');
  }
}

async function openCharLibraryPickerModal(movieCharId) {
  characterLibraryState.pickerTargetCharId = movieCharId;
  characterLibraryState.selectedPickerLibId = null;
  await loadCharacterLibrary();

  const modal = document.getElementById('char-library-picker-modal');
  const searchEl = document.getElementById('char-picker-search');
  if (!modal) return;

  if (searchEl) searchEl.value = '';
  modal.classList.remove('hidden');

  renderCharPickerList('');
  renderCharPickerPreview('');
  if (window.lucide) lucide.createIcons();
}

function renderCharPickerList(query = '') {
  const listEl = document.getElementById('char-picker-list');
  if (!listEl) return;

  const q = String(query || '').trim().toLowerCase();
  const targetChar = (movieState.characters || []).find(c => c.id === characterLibraryState.pickerTargetCharId);
  const targetName = String(targetChar?.name || '').trim().toLowerCase();

  const withImages = (characterLibraryState.items || []).filter(item => Array.isArray(item.images) && item.images.length > 0);
  const filtered = withImages.filter(item => {
    if (!q) return true;
    const hay = `${item.display_name || ''} ${item.name || ''} ${item.movie_title || ''}`.toLowerCase();
    return hay.includes(q);
  });

  // Prioritize characters whose name matches the target character
  filtered.sort((a, b) => {
    const aMatch = targetName && String(a.name || '').toLowerCase().includes(targetName) ? 1 : 0;
    const bMatch = targetName && String(b.name || '').toLowerCase().includes(targetName) ? 1 : 0;
    return bMatch - aMatch;
  });

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="py-6 text-center text-xs text-slate-400">Không tìm thấy nhân vật cũ nào có ảnh phù hợp.</div>`;
    return;
  }

  listEl.innerHTML = filtered.map(item => {
    const imgs = item.images || [];
    const thumb = imgs[0]?.url || '';
    const selected = characterLibraryState.selectedPickerLibId === item.id;
    const rowClass = selected
      ? 'border-[#0078d4] bg-[#0078d4]/15'
      : 'border-[#333333] bg-[#1e1e1e] hover:border-[#4c4c4c] hover:bg-[#2a2d2e]';
    return `
      <button type="button" onclick="selectCharPickerItem('${escapeHtml(item.id)}')" class="w-full flex items-center space-x-3 p-2 rounded-lg border text-left transition cursor-pointer ${rowClass}">
        <img src="${escapeHtml(thumb)}" loading="lazy" class="w-10 h-10 rounded-lg object-cover bg-black shrink-0 border border-white/10">
        <div class="min-w-0 flex-1">
          <div class="text-xs font-semibold text-white truncate">${escapeHtml(item.display_name || item.name || 'Nhân vật')}</div>
          <div class="text-[11px] text-slate-400">${imgs.length} ảnh tham chiếu${item.voice_prompt ? ' • Có giọng nói' : ''}</div>
        </div>
        ${selected ? '<span class="text-[10px] px-2 py-0.5 rounded bg-[#0078d4] text-white font-semibold shrink-0">Đã chọn</span>' : ''}
      </button>
    `;
  }).join('');
}

function selectCharPickerItem(libId) {
  characterLibraryState.selectedPickerLibId = libId;
  const searchEl = document.getElementById('char-picker-search');
  renderCharPickerList(searchEl ? searchEl.value : '');
  renderCharPickerPreview(libId);
}

function closeCharLibraryPickerModal() {
  const modal = document.getElementById('char-library-picker-modal');
  if (modal) modal.classList.add('hidden');
  characterLibraryState.pickerTargetCharId = null;
  characterLibraryState.selectedPickerLibId = null;
}

function renderCharPickerPreview(libId) {
  const preview = document.getElementById('char-picker-preview');
  if (!preview) return;
  const item = characterLibraryState.items.find(x => x.id === libId);
  if (!item) {
    preview.innerHTML = '<span class="text-slate-400">Chọn một nhân vật ở trên để xem các ảnh tham chiếu.</span>';
    return;
  }
  const imgs = Array.isArray(item.images) ? item.images : [];
  if (imgs.length === 0) {
    preview.innerHTML = `<div class="text-amber-300">Nhân vật <strong>${escapeHtml(item.display_name || item.name)}</strong> hiện chưa có ảnh nào.</div>`;
    return;
  }
  preview.innerHTML = `
    <div class="space-y-2">
      <div class="font-semibold text-white">${escapeHtml(item.display_name || item.name)} (${imgs.length} ảnh)</div>
      <div class="flex flex-wrap gap-2">
        ${imgs.map(img => `
          <div class="w-16 h-16 rounded-lg overflow-hidden border border-[#3c3c3c] bg-black/40">
            <img src="${escapeHtml(img.url)}" class="w-full h-full object-cover" title="${escapeHtml(img.name || '')}">
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

async function applySelectedLibraryCharacterImages() {
  const targetId = characterLibraryState.pickerTargetCharId;
  const libId = characterLibraryState.selectedPickerLibId || '';
  const syncMeta = document.getElementById('char-picker-sync-meta')?.checked;

  const movieChar = movieState.characters.find(c => c.id === targetId);
  const libItem = characterLibraryState.items.find(x => x.id === libId);
  if (!movieChar || !libItem) {
    await customAlert('Vui lòng chọn một nhân vật từ danh sách.', 'Chưa chọn nhân vật', 'warning');
    return;
  }

  const libImages = Array.isArray(libItem.images) ? libItem.images : [];
  if (libImages.length === 0) {
    await customAlert('Nhân vật này chưa có ảnh nào trong kho.', 'Không có ảnh', 'warning');
    return;
  }

  if (!Array.isArray(movieChar.images)) movieChar.images = [];
  let added = 0;
  for (const img of libImages) {
    if (img.url && !movieChar.images.some(existing => existing.url === img.url)) {
      movieChar.images.push({ ...img });
      added++;
    }
  }

  if (syncMeta) {
    if (!movieChar.description && libItem.description) movieChar.description = libItem.description;
    if (!movieChar.voice_prompt && libItem.voice_prompt) movieChar.voice_prompt = libItem.voice_prompt;
  }

  saveMovieStateCache();
  renderMovieCharacters();
  renderMovieScenes();
  closeCharLibraryPickerModal();
  showToast(`Đã thêm ${added} ảnh từ "${libItem.display_name || libItem.name}" vào "${movieChar.name}"!`, 'success');
}

async function generate3AiImagesFromSelectedLibraryChar() {
  const targetId = characterLibraryState.pickerTargetCharId;
  const libId = characterLibraryState.selectedPickerLibId || '';
  const syncMeta = document.getElementById('char-picker-sync-meta')?.checked;

  const movieChar = movieState.characters.find(c => c.id === targetId);
  const libItem = characterLibraryState.items.find(x => x.id === libId);
  if (!movieChar || !libItem) {
    await customAlert('Vui lòng chọn một nhân vật từ danh sách.', 'Chưa chọn nhân vật', 'warning');
    return;
  }

  const libImages = Array.isArray(libItem.images) ? libItem.images : [];
  if (libImages.length === 0) {
    await customAlert('Nhân vật mẫu này chưa có ảnh nào trong kho.', 'Không có ảnh', 'warning');
    return;
  }

  if (!canProceedWithAccount()) {
    openAuthModal();
    return;
  }

  const refPaths = libImages
    .slice(0, 3)
    .map(im => im.local_path || im.url)
    .filter(Boolean);

  if (syncMeta) {
    if (!movieChar.description && libItem.description) movieChar.description = libItem.description;
    if (!movieChar.voice_prompt && libItem.voice_prompt) movieChar.voice_prompt = libItem.voice_prompt;
    if (!movieChar.voice_name && libItem.voice_name) movieChar.voice_name = libItem.voice_name;
  }

  closeCharLibraryPickerModal();

  movieChar._isGenerating = true;
  if (!Array.isArray(movieChar.images)) movieChar.images = [];
  const generatedImages = [];
  const angles = [
    { index: 1, name: 'Ảnh 1: Cận Cảnh Mặt' },
    { index: 2, name: 'Ảnh 2: Bán Thân 3/4' },
    { index: 3, name: 'Ảnh 3: Toàn Thân Đứng' },
  ];

  try {
    showToast(`✨ Đang tạo 3 ảnh AI cho "${movieChar.name}" dựa trên mẫu "${libItem.display_name || libItem.name}"...`, 'info');
    for (const ang of angles) {
      movieChar._genStatusText = `Từ mẫu • ${ang.name}...`;
      renderMovieCharacters();

      const res = await fetch('/api/movie/generate_character_portrait', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          character_id: movieChar.id,
          character_name: movieChar.name,
          character_description: movieChar.description || libItem.description || '',
          style_preset: movieState.stylePreset,
          angle_index: ang.index,
          reference_image_paths: refPaths,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `Không thể tạo ${ang.name}`);
      if (data.image) {
        generatedImages.push(data.image);
        movieChar.images = [...generatedImages];
        saveMovieStateCache();
        renderMovieCharacters();
        renderMovieScenes();
      }
    }
    showToast(`✅ Đã tạo và dùng ${generatedImages.length} ảnh AI mới từ nhân vật mẫu cho "${movieChar.name}"!`, 'success');
  } catch (err) {
    await customAlert(`Lỗi tạo 3 ảnh AI từ nhân vật mẫu: ${err.message}`, 'Lỗi tạo ảnh', 'error');
  } finally {
    delete movieChar._isGenerating;
    delete movieChar._genStatusText;
    renderMovieCharacters();
    renderMovieScenes();
    syncMovieCharactersToLibrary([movieChar]);
  }
}

// ==================== 10 STUDIO THEMES + BROWSER USA VPN CHECK ====================
const STUDIO_THEMES = [
  {
    id: 'sakura-pastel',
    name: 'Hồng Phấn Sakura (Cute)',
    mode: 'light',
    bg: '#fff1f7', sidebar: '#ffe4ef', header: '#fff8fb', card: '#ffffff',
    elevated: '#ffd6e7', input: '#ffffff', border: '#fbcfe8', borderStrong: '#f472b6',
    accent: '#ec4899', accentHover: '#db2777', text: '#500724', muted: '#9d174d',
  },
  {
    id: 'lavender-dream',
    name: 'Tím Mộng Mơ (Pastel)',
    mode: 'dark',
    bg: '#1c1629', sidebar: '#151021', header: '#1c1629', card: '#261e38',
    elevated: '#312747', input: '#120d1c', border: '#3f325c', borderStrong: '#5b4885',
    accent: '#c084fc', accentHover: '#d8b4fe', text: '#faf5ff', muted: '#d8b4fe',
  },
  {
    id: 'mint-macaron',
    name: 'Bạc Hà Macaron (Cute)',
    mode: 'light',
    bg: '#ecfdf5', sidebar: '#d1fae5', header: '#f0fdf9', card: '#ffffff',
    elevated: '#ccfbf1', input: '#ffffff', border: '#a7f3d0', borderStrong: '#34d399',
    accent: '#10b981', accentHover: '#059669', text: '#064e3b', muted: '#047857',
  },
  {
    id: 'vscode-dark',
    name: 'VS Code Dark (Mặc định)',
    mode: 'dark',
    bg: '#1e1e1e', sidebar: '#181818', header: '#1e1e1e', card: '#252526',
    elevated: '#2d2d2d', input: '#141414', border: '#333333', borderStrong: '#3c3c3c',
    accent: '#0078d4', accentHover: '#1f8ad2', text: '#e2e8f0', muted: '#94a3b8',
  },
  {
    id: 'light-sky-blue',
    name: 'Xanh Dương Nhạt (Sky)',
    mode: 'light',
    bg: '#e0f2fe', sidebar: '#bae6fd', header: '#f0f9ff', card: '#f0f9ff',
    elevated: '#dbeafe', input: '#ffffff', border: '#7dd3fc', borderStrong: '#38bdf8',
    accent: '#0284c7', accentHover: '#0369a1', text: '#0c4a6e', muted: '#0369a1',
  },
  {
    id: 'midnight-ocean',
    name: 'Midnight Ocean',
    mode: 'dark',
    bg: '#0b192c', sidebar: '#071120', header: '#0b192c', card: '#102542',
    elevated: '#163257', input: '#060e1a', border: '#1e3a5f', borderStrong: '#2b5284',
    accent: '#0ea5e9', accentHover: '#38bdf8', text: '#e0f2fe', muted: '#7dd3fc',
  },
  {
    id: 'emerald-forest',
    name: 'Emerald Forest',
    mode: 'dark',
    bg: '#0c1a16', sidebar: '#08120f', header: '#0c1a16', card: '#132620',
    elevated: '#19332b', input: '#060d0b', border: '#1f3f35', borderStrong: '#2c584a',
    accent: '#10b981', accentHover: '#34d399', text: '#ecfdf5', muted: '#6ee7b7',
  },
  {
    id: 'royal-amethyst',
    name: 'Royal Amethyst',
    mode: 'dark',
    bg: '#171126', sidebar: '#100c1c', header: '#171126', card: '#211936',
    elevated: '#2b2147', input: '#0c0915', border: '#362a57', borderStrong: '#4b3b78',
    accent: '#9333ea', accentHover: '#a855f7', text: '#f3e8ff', muted: '#c4b5fd',
  },
  {
    id: 'sunset-amber',
    name: 'Sunset Amber',
    mode: 'dark',
    bg: '#1f1610', sidebar: '#160f0b', header: '#1f1610', card: '#2b1e15',
    elevated: '#38271c', input: '#120c08', border: '#473224', borderStrong: '#614431',
    accent: '#d97706', accentHover: '#f59e0b', text: '#fef3c7', muted: '#fcd34d',
  },
  {
    id: 'crimson-ruby',
    name: 'Crimson Ruby',
    mode: 'dark',
    bg: '#1f1115', sidebar: '#160b0e', header: '#1f1115', card: '#2b171d',
    elevated: '#381e26', input: '#12090b', border: '#4a2631', borderStrong: '#663443',
    accent: '#e11d48', accentHover: '#f43f5e', text: '#ffe4e6', muted: '#fda4af',
  },
  {
    id: 'cyber-neon',
    name: 'Cyber Neon',
    mode: 'dark',
    bg: '#0f0e1a', sidebar: '#0a0912', header: '#0f0e1a', card: '#171529',
    elevated: '#201d38', input: '#07060d', border: '#2d2852', borderStrong: '#413975',
    accent: '#db2777', accentHover: '#ec4899', text: '#fdf2f8', muted: '#f472b6',
  },
  {
    id: 'nordic-slate',
    name: 'Nordic Slate',
    mode: 'dark',
    bg: '#181d24', sidebar: '#11151b', header: '#181d24', card: '#212832',
    elevated: '#2a3340', input: '#0d1014', border: '#34404f', borderStrong: '#46566b',
    accent: '#3b82f6', accentHover: '#60a5fa', text: '#f1f5f9', muted: '#94a3b8',
  },
  {
    id: 'clean-paper-light',
    name: 'Sáng Tinh Khôi (Light)',
    mode: 'light',
    bg: '#f1f5f9', sidebar: '#e2e8f0', header: '#ffffff', card: '#ffffff',
    elevated: '#f8fafc', input: '#ffffff', border: '#cbd5e1', borderStrong: '#94a3b8',
    accent: '#2563eb', accentHover: '#1d4ed8', text: '#0f172a', muted: '#475569',
  },
];

function applyStudioTheme(themeId, save = true) {
  const theme = STUDIO_THEMES.find(t => t.id === themeId) || STUDIO_THEMES[0];
  const root = document.documentElement;
  root.dataset.theme = theme.id;
  root.dataset.themeMode = theme.mode;
  root.style.setProperty('--t-bg', theme.bg);
  root.style.setProperty('--t-sidebar', theme.sidebar);
  root.style.setProperty('--t-header', theme.header);
  root.style.setProperty('--t-card', theme.card);
  root.style.setProperty('--t-elevated', theme.elevated);
  root.style.setProperty('--t-input', theme.input);
  root.style.setProperty('--t-border', theme.border);
  root.style.setProperty('--t-border-strong', theme.borderStrong);
  root.style.setProperty('--t-accent', theme.accent);
  root.style.setProperty('--t-accent-hover', theme.accentHover);
  root.style.setProperty('--t-text', theme.text);
  root.style.setProperty('--t-muted', theme.muted);

  const dot = document.getElementById('theme-active-dot');
  if (dot) dot.style.backgroundColor = theme.accent;

  if (save) {
    localStorage.setItem('23zo_ai_theme', theme.id);
  }
  renderThemeMenuList(theme.id);
}

function renderThemeMenuList(activeId) {
  const list = document.getElementById('theme-menu-list');
  if (!list) return;
  list.innerHTML = STUDIO_THEMES.map(t => {
    const isActive = t.id === activeId;
    return `
      <button type="button" onclick="applyStudioTheme('${t.id}')" class="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-left text-xs transition cursor-pointer ${isActive ? 'bg-[#0078d4]/20 border border-[#0078d4]' : 'hover:bg-[#2d2d2d] border border-transparent'}">
        <span class="flex items-center space-x-2.5 min-w-0">
          <span class="flex items-center -space-x-1 shrink-0">
            <span class="w-4 h-4 rounded-full border border-white/30" style="background:${t.bg}"></span>
            <span class="w-4 h-4 rounded-full border border-white/30" style="background:${t.accent}"></span>
          </span>
          <span class="truncate font-medium ${isActive ? 'font-bold text-white' : 'text-slate-200'}">${escapeHtml(t.name)}</span>
        </span>
        ${isActive ? '<span class="text-[10px] font-bold text-[#38bdf8] shrink-0">✓</span>' : ''}
      </button>
    `;
  }).join('');
}

function applyStudioFontSize(size, save = true) {
  const px = Math.max(12, Math.min(20, parseInt(size, 10) || 16));
  document.documentElement.style.fontSize = `${px}px`;
  const rangeEl = document.getElementById('studio-font-size-range');
  if (rangeEl) rangeEl.value = String(px);
  const labelEl = document.getElementById('studio-font-size-label');
  if (labelEl) labelEl.innerText = px === 16 ? '16px (Mặc định)' : `${px}px`;
  const badgeEl = document.getElementById('settings-font-badge');
  if (badgeEl) badgeEl.innerText = `${px}px`;

  document.querySelectorAll('.font-preset-btn').forEach(btn => {
    const val = parseInt(btn.dataset.fontPreset, 10);
    const active = val === px;
    btn.className = active
      ? 'font-preset-btn py-1.5 rounded-lg bg-[#0078d4] text-white border border-[#0078d4] text-[11px] font-bold cursor-pointer'
      : 'font-preset-btn py-1.5 rounded-lg bg-[#2d2d2d] border border-[#3c3c3c] text-[11px] font-medium text-slate-200 hover:border-[#0078d4] cursor-pointer';
  });

  if (save) {
    localStorage.setItem('23zo_ai_font_size', String(px));
  }
}

function openStudioSettingsModal() {
  const modal = document.getElementById('studio-settings-modal');
  if (!modal) return;
  const currentTheme = localStorage.getItem('23zo_ai_theme') || 'vscode-dark';
  const currentFont = localStorage.getItem('23zo_ai_font_size') || '16';
  renderThemeMenuList(currentTheme);
  applyStudioFontSize(currentFont, false);
  modal.classList.remove('hidden');
  if (window.lucide) lucide.createIcons();
}

function closeStudioSettingsModal() {
  document.getElementById('studio-settings-modal')?.classList.add('hidden');
}

function resetStudioAppearance() {
  applyStudioTheme('vscode-dark', true);
  applyStudioFontSize(16, true);
  showToast('Đã đặt lại giao diện và cỡ chữ mặc định.', 'success');
}

function initThemeSystem() {
  const savedTheme = localStorage.getItem('23zo_ai_theme') || 'vscode-dark';
  const savedFont = localStorage.getItem('23zo_ai_font_size') || '16';
  applyStudioTheme(savedTheme, false);
  applyStudioFontSize(savedFont, false);
}

const ALLOWED_VPN_COUNTRIES = {
  US: 'USA',
  USA: 'USA',
  SG: 'Singapore',
  SGP: 'Singapore',
  CA: 'Canada',
  CAN: 'Canada',
  JP: 'Nhật Bản',
  JPN: 'Nhật Bản',
};

async function _fetchBrowserGeoIp() {
  const providers = [
    async () => {
      const r = await fetch('https://ipinfo.io/json', { cache: 'no-store' });
      if (!r.ok) throw new Error('ipinfo');
      const d = await r.json();
      return { country: (d.country || '').toUpperCase(), countryName: d.country === 'US' ? 'United States' : (d.country || ''), ip: d.ip || '' };
    },
    async () => {
      const r = await fetch('https://ipwho.is/', { cache: 'no-store' });
      if (!r.ok) throw new Error('ipwhois');
      const d = await r.json();
      return { country: (d.country_code || '').toUpperCase(), countryName: d.country || '', ip: d.ip || '' };
    },
    async () => {
      const r = await fetch('https://api.country.is/', { cache: 'no-store' });
      if (!r.ok) throw new Error('countryis');
      const d = await r.json();
      return { country: (d.country || '').toUpperCase(), countryName: d.country || '', ip: d.ip || '' };
    },
    async () => {
      const r = await fetch('https://ipapi.co/json/', { cache: 'no-store' });
      if (!r.ok) throw new Error('ipapi');
      const d = await r.json();
      return { country: (d.country_code || d.country || '').toUpperCase(), countryName: d.country_name || '', ip: d.ip || '' };
    },
  ];
  let firstResult = null;
  for (const fn of providers) {
    try {
      const info = await fn();
      if (info && info.country) {
        if (ALLOWED_VPN_COUNTRIES[info.country]) return info;
        if (!firstResult) firstResult = info;
      }
    } catch (_) {}
  }
  return firstResult;
}

function dismissVpnModalTemporarily() {
  document.getElementById('vpn-usa-modal')?.classList.add('hidden');
}

async function checkBrowserVpnUsa(manual = false) {
  const statusEl = document.getElementById('header-vpn-status');
  const modal = document.getElementById('vpn-usa-modal');
  const detailEl = document.getElementById('vpn-usa-detail');
  const recheckBtn = document.getElementById('btn-recheck-vpn');

  if (statusEl && manual) statusEl.innerText = 'Đang kiểm tra...';
  if (recheckBtn) recheckBtn.disabled = true;

  const geo = await _fetchBrowserGeoIp();
  if (recheckBtn) recheckBtn.disabled = false;

  if (!geo) {
    if (statusEl) {
      statusEl.innerText = 'Không xác định';
      statusEl.className = 'text-amber-300 font-bold';
    }
    if (manual) {
      showToast('Không thể kiểm tra IP trình duyệt lúc này. Hãy thử lại sau.', 'error');
    }
    return;
  }

  const allowedLabel = ALLOWED_VPN_COUNTRIES[geo.country];
  if (allowedLabel) {
    if (statusEl) {
      statusEl.innerText = `${allowedLabel} (${geo.ip || 'OK'})`;
      statusEl.className = 'text-emerald-300 font-bold';
    }
    if (modal) modal.classList.add('hidden');
    if (manual) {
      showToast(`Đã xác nhận VPN trình duyệt đang ở ${allowedLabel} (${geo.ip}).`, 'success');
    }
  } else {
    if (statusEl) {
      statusEl.innerText = `${geo.country} (Chưa hợp lệ)`;
      statusEl.className = 'text-amber-300 font-bold';
    }
    if (detailEl) {
      detailEl.innerHTML = `IP trình duyệt hiện tại: <b class="text-white">${escapeHtml(geo.ip || 'N/A')}</b> — Quốc gia: <b class="text-amber-300">${escapeHtml(geo.countryName || geo.country)} (${escapeHtml(geo.country)})</b>.<br/>Vui lòng bật VPN trên trình duyệt sang <b>Hoa Kỳ (USA), Singapore, Canada hoặc Nhật Bản</b> rồi bấm <b>Kiểm tra lại VPN</b>.`;
    }
    if (modal) {
      modal.classList.remove('hidden');
      if (window.lucide) lucide.createIcons();
    }
  }
}

// ==================== USER WORKSPACES (outputs/<workspace>/) ====================
let _workspaceState = {
  active: 'default',
  list: [],
};

async function initWorkspaces() {
  document.addEventListener('click', (e) => {
    const wrap = document.getElementById('workspace-switcher-wrap');
    const pop = document.getElementById('workspace-menu-popover');
    if (wrap && pop && !pop.classList.contains('hidden') && !wrap.contains(e.target)) {
      pop.classList.add('hidden');
    }
  });
  await loadWorkspacesList();
}

function formatWorkspaceSize(bytes) {
  const b = Math.max(0, Number(bytes) || 0);
  if (b === 0) return '0 MB';
  const kb = b / 1024;
  if (kb < 1024) return `${Math.max(1, Math.round(kb))} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

async function loadWorkspacesList() {
  try {
    const res = await fetch('/api/workspaces');
    if (!res.ok) return;
    const data = await res.json();
    _workspaceState.active = data.active || 'default';
    _workspaceState.list = Array.isArray(data.workspaces) ? data.workspaces : [];
    const nameEl = document.getElementById('header-workspace-name');
    if (nameEl) nameEl.innerText = _workspaceState.active;
    const activeWsObj = _workspaceState.list.find(w => w.id === _workspaceState.active);
    const sizeEl = document.getElementById('header-workspace-size');
    if (sizeEl) {
      sizeEl.innerText = activeWsObj ? `(${formatWorkspaceSize(activeWsObj.size_bytes)})` : '';
    }
    renderWorkspaceMenuList();
  } catch (err) {
    console.warn('loadWorkspacesList failed:', err);
  }
}

function renderWorkspaceMenuList() {
  const listEl = document.getElementById('workspace-menu-list');
  if (!listEl) return;
  listEl.innerHTML = (_workspaceState.list || []).map(ws => {
    const isActive = ws.id === _workspaceState.active;
    const sizeLabel = formatWorkspaceSize(ws.size_bytes);
    const bd = ws.breakdown || {};
    const mv = bd.movies || { count: ws.movie_count || 0, bytes: 0 };
    const vd = bd.videos || { count: 0, bytes: 0 };
    const im = bd.images || { count: 0, bytes: 0 };
    const ch = bd.characters || { count: 0, bytes: 0 };
    const ct = bd.chat || { count: 0, bytes: 0 };
    const up = bd.uploads || { count: 0, bytes: 0 };
    const th = bd._thumbs || { count: 0, bytes: 0 };

    const actionsHtml = `<span class="flex items-center space-x-1 ml-1" onclick="event.stopPropagation()">
           <button type="button" onclick="openWorkspaceRenameModal('${escapeHtml(ws.id)}', event)" title="Đổi tên không gian" class="p-1.5 rounded-lg hover:bg-[#37373d] text-slate-400 hover:text-[#38bdf8] cursor-pointer"><i data-lucide="pencil" class="w-4 h-4"></i></button>
           <button type="button" onclick="openWorkspaceDeleteModal('${escapeHtml(ws.id)}', event)" title="Xóa không gian" class="p-1.5 rounded-lg hover:bg-rose-600/25 text-slate-400 hover:text-rose-400 cursor-pointer"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
         </span>`;
    return `
      <div onclick="switchWorkspace('${escapeHtml(ws.id)}')" class="w-full p-3.5 rounded-xl text-left transition cursor-pointer space-y-3 ${isActive ? 'bg-[#0078d4]/20 border border-[#0078d4]' : 'hover:bg-[#2d2d2d] border border-[#333333]/80'}">
        <div class="flex items-center justify-between gap-2">
          <span class="flex items-center space-x-2.5 min-w-0">
            <i data-lucide="folder" class="w-5 h-5 ${isActive ? 'text-[#38bdf8]' : 'text-slate-400'} shrink-0"></i>
            <span class="truncate text-base ${isActive ? 'font-bold text-white' : 'font-semibold text-slate-200'}">${escapeHtml(ws.name)}</span>
            ${ws.is_default ? '<span class="text-[11px] px-2 py-0.5 rounded-md bg-[#1e1e1e] text-slate-300 border border-[#3c3c3c]">Mặc định</span>' : ''}
          </span>
          <span class="flex items-center space-x-2 shrink-0">
            <span class="text-base font-bold text-[#38bdf8] tabular-nums">${sizeLabel}</span>
            ${isActive ? '<span class="text-sm font-bold text-emerald-400">✓</span>' : ''}
            ${actionsHtml}
          </span>
        </div>
        <div class="grid grid-cols-2 gap-2 text-[13px] text-slate-200 tabular-nums">
          <div class="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[#1e1e1e]/85"><span>Phim <b class="text-white">(${mv.count})</b></span><span class="text-slate-400 font-medium">${formatWorkspaceSize(mv.bytes)}</span></div>
          <div class="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[#1e1e1e]/85"><span>Video <b class="text-white">(${vd.count})</b></span><span class="text-slate-400 font-medium">${formatWorkspaceSize(vd.bytes)}</span></div>
          <div class="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[#1e1e1e]/85"><span>Ảnh <b class="text-white">(${im.count})</b></span><span class="text-slate-400 font-medium">${formatWorkspaceSize(im.bytes)}</span></div>
          <div class="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[#1e1e1e]/85"><span>Nhân vật <b class="text-white">(${ch.count})</b></span><span class="text-slate-400 font-medium">${formatWorkspaceSize(ch.bytes)}</span></div>
          <div class="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[#1e1e1e]/85"><span>Chat <b class="text-white">(${ct.count})</b></span><span class="text-slate-400 font-medium">${formatWorkspaceSize(ct.bytes)}</span></div>
          <div class="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[#1e1e1e]/85"><span>Upload <b class="text-white">(${up.count})</b></span><span class="text-slate-400 font-medium">${formatWorkspaceSize(up.bytes)}</span></div>
          <div class="col-span-2 flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[#1e1e1e]/65"><span>Thumbnail cache <b class="text-white">(${th.count})</b></span><span class="text-slate-400 font-medium">${formatWorkspaceSize(th.bytes)}</span></div>
        </div>
      </div>
    `;
  }).join('');
  if (window.lucide) lucide.createIcons();
}

function openWorkspaceRenameModal(wsId, ev) {
  if (ev) ev.stopPropagation();
  toggleWorkspaceMenu(null, false);
  const oldEl = document.getElementById('ws-rename-old');
  const newEl = document.getElementById('ws-rename-new');
  const modal = document.getElementById('workspace-rename-modal');
  if (oldEl) oldEl.value = wsId;
  if (newEl) {
    newEl.value = wsId;
    setTimeout(() => { newEl.focus(); newEl.select(); }, 30);
  }
  if (modal) {
    modal.classList.remove('hidden');
    if (window.lucide) lucide.createIcons();
  }
}

function closeWorkspaceRenameModal() {
  document.getElementById('workspace-rename-modal')?.classList.add('hidden');
}

async function submitWorkspaceRename(e) {
  if (e) e.preventDefault();
  const oldName = document.getElementById('ws-rename-old')?.value || '';
  const newName = (document.getElementById('ws-rename-new')?.value || '').trim();
  if (!oldName || !newName) return;
  try {
    const res = await fetch('/api/workspaces/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ old_name: oldName, new_name: newName }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không thể đổi tên không gian.');
    closeWorkspaceRenameModal();
    await _applyWorkspaceSwitchSideEffects(data.active || data.workspace);
    showToast(`Đã đổi tên "${oldName}" thành "${data.workspace}".`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

let _wsDeleteCaptcha = '';

function refreshWorkspaceDeleteCaptcha() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 5; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  _wsDeleteCaptcha = code;
  const codeEl = document.getElementById('ws-delete-captcha-code');
  if (codeEl) codeEl.innerText = code;
  const inpEl = document.getElementById('ws-delete-captcha-input');
  if (inpEl) inpEl.value = '';
}

function openWorkspaceDeleteModal(wsId, ev) {
  if (ev) ev.stopPropagation();
  toggleWorkspaceMenu(null, false);
  const nameEl = document.getElementById('ws-delete-target-name');
  const sizeEl = document.getElementById('ws-delete-target-size');
  const idEl = document.getElementById('ws-delete-target-id');
  const modal = document.getElementById('workspace-delete-modal');
  const wsObj = (_workspaceState.list || []).find(w => w.id === wsId);
  if (nameEl) nameEl.innerText = wsId;
  if (sizeEl) sizeEl.innerText = wsObj ? formatWorkspaceSize(wsObj.size_bytes) : '0 MB';
  if (idEl) idEl.value = wsId;
  refreshWorkspaceDeleteCaptcha();
  if (modal) {
    modal.classList.remove('hidden');
    if (window.lucide) lucide.createIcons();
  }
  setTimeout(() => document.getElementById('ws-delete-captcha-input')?.focus(), 40);
}

function closeWorkspaceDeleteModal() {
  document.getElementById('workspace-delete-modal')?.classList.add('hidden');
}

async function submitWorkspaceDelete(e) {
  if (e) e.preventDefault();
  const wsId = document.getElementById('ws-delete-target-id')?.value || '';
  const entered = (document.getElementById('ws-delete-captcha-input')?.value || '').trim().toUpperCase();
  if (!wsId) return;
  if (!entered || entered !== _wsDeleteCaptcha) {
    showToast('Mã Captcha không đúng! Vui lòng nhập chính xác để xác nhận xóa.', 'error');
    refreshWorkspaceDeleteCaptcha();
    document.getElementById('ws-delete-captcha-input')?.focus();
    return;
  }
  try {
    const res = await fetch(`/api/workspaces/${encodeURIComponent(wsId)}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không thể xóa không gian.');
    closeWorkspaceDeleteModal();
    await _applyWorkspaceSwitchSideEffects(data.active || 'default');
    showToast(`Đã xóa vĩnh viễn không gian "${wsId}".`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function toggleWorkspaceMenu(ev, forceOpen = null) {
  if (ev) ev.stopPropagation();
  const pop = document.getElementById('workspace-menu-popover');
  if (!pop) return;
  if (forceOpen === false) {
    pop.classList.add('hidden');
  } else if (forceOpen === true) {
    pop.classList.remove('hidden');
  } else {
    pop.classList.toggle('hidden');
  }
  if (!pop.classList.contains('hidden')) {
    loadWorkspacesList();
  }
}

async function _applyWorkspaceSwitchSideEffects(activeWs) {
  _workspaceState.active = activeWs;
  const nameEl = document.getElementById('header-workspace-name');
  if (nameEl) nameEl.innerText = activeWs;

  movieProjectsState.list = [];
  movieProjectsState.currentId = null;
  movieState.id = null;
  movieState.title = 'Kịch bản Phim Mới';
  movieState.logline = '';
  movieState.script = '';
  movieState.characters = [];
  movieState.scenes = [];
  movieState.merged_video_url = null;
  movieState.cover_image_url = null;
  state.galleryItems = [];

  _chatHistoryLoaded = false;
  state.chatSessionId = null;
  const chatBox = document.getElementById('chat-messages');
  if (chatBox) {
    chatBox.innerHTML = `
      <div class="flex items-start space-x-3">
        <div class="w-8 h-8 rounded-xl bg-sky-500/20 text-sky-400 flex items-center justify-center shrink-0 border border-sky-400/30">
          <i data-lucide="sparkles" class="w-4 h-4"></i>
        </div>
        <div class="bg-surface-800 border border-white/[0.06] rounded-2xl rounded-tl-none p-4 max-w-2xl text-sm text-slate-200 leading-relaxed">
          Xin chào! Tôi là <b>23zô AI Assistant</b>. Bạn muốn tôi viết kịch bản gồm nhiều cảnh nối tiếp hay gợi ý ý tưởng quay video hôm nay?
        </div>
      </div>
    `;
  }

  await Promise.all([
    loadWorkspacesList(),
    loadMovieProjectsList(),
    loadDashboardAndGallery(),
    loadCharacterLibrary(),
  ]);

  if (state.currentTab === 'movie') {
    showMovieHub(true);
  } else if (state.currentTab === 'chat') {
    loadChatHistory(true);
  }
}

async function switchWorkspace(name) {
  if (!name) return;
  try {
    const res = await fetch('/api/workspaces/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không thể đổi không gian.');
    toggleWorkspaceMenu(null, false);
    await _applyWorkspaceSwitchSideEffects(data.active || name);
    showToast(`Đã chuyển sang không gian "${data.active || name}".`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function createAndSwitchWorkspace(e) {
  if (e) e.preventDefault();
  const input = document.getElementById('new-workspace-input');
  const raw = input ? input.value.trim() : '';
  if (!raw) return;

  try {
    const res = await fetch('/api/workspaces', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: raw, switch: true }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không thể tạo không gian mới.');
    if (input) input.value = '';
    toggleWorkspaceMenu(null, false);
    await _applyWorkspaceSwitchSideEffects(data.active || data.workspace);
    showToast(`Đã tạo và chuyển sang không gian "${data.active || data.workspace}"!`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}


// ==================== MULTI-ACCOUNT MANAGER & DRAG-AND-DROP PRIORITY ====================
const _accountsState = {
  active: '',
  accounts: [],
  priorities: {},
  features: [],
  dragFeature: '',
  dragAccId: '',
  loaded: false,
};

function renderAccountsLoadingSkeleton() {
  const grid = document.getElementById('accounts-list-grid');
  if (!grid) return;
  const skeletonCard = `
    <div class="rounded-xl p-4 border border-[#333333] bg-[#1e1e1e]/80 space-y-3 animate-pulse">
      <div class="flex items-center space-x-3">
        <div class="w-10 h-10 rounded-full bg-slate-700/60 shrink-0"></div>
        <div class="flex-1 space-y-1.5">
          <div class="h-3.5 w-3/4 rounded bg-slate-700/60"></div>
          <div class="h-2.5 w-1/2 rounded bg-slate-700/40"></div>
        </div>
      </div>
      <div class="h-2 w-full rounded bg-slate-700/50"></div>
      <div class="h-2 w-2/3 rounded bg-slate-700/40"></div>
      <div class="flex items-center justify-between pt-1">
        <div class="h-6 w-24 rounded bg-slate-700/50"></div>
        <div class="h-6 w-16 rounded bg-slate-700/50"></div>
      </div>
    </div>`;
  grid.innerHTML = `
    <div class="col-span-full flex items-center justify-center space-x-2 py-2 text-xs text-[#38bdf8]">
      <span class="w-4 h-4 border-2 border-[#38bdf8] border-t-transparent rounded-full animate-spin"></span>
      <span>Đang tải danh sách tài khoản &amp; kiểm tra token...</span>
    </div>
    ${skeletonCard}${skeletonCard}${skeletonCard}`;
}

let _accountsLoadSeq = 0;

function _formatVnTokensTotalClient(total) {
  const n = Number(total) || 0;
  if (n <= 0) return '—';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2).replace('.', ',')} tỷ`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} triệu`;
  return n.toLocaleString('vi-VN');
}

async function loadAccountsManager(live = false) {
  const seq = ++_accountsLoadSeq;
  const totalBadge = document.getElementById('accounts-total-badge');
  if (!_accountsState.loaded) {
    renderAccountsLoadingSkeleton();
    if (totalBadge) totalBadge.innerText = 'Đang tải...';
  } else if (totalBadge && live) {
    totalBadge.innerText = 'Đang làm mới token...';
  }
  try {
    // Step 1: Load saved accounts immediately from cache/disk so cards appear right away
    const res = await fetch('/api/accounts?live=false');
    const data = await res.json();
    if (seq !== _accountsLoadSeq) return;
    if (!res.ok) throw new Error(data.detail || 'Không tải được danh sách tài khoản.');
    _accountsState.loaded = true;
    const prevActiveAcc = _accountsState.active || '';
    _accountsState.active = data.active_account || '';
    _accountsState.accounts = data.accounts || [];
    _accountsState.priorities = data.priorities || {};
    _accountsState.features = data.features || [];
    if (data.active_account && data.active_account !== prevActiveAcc && typeof checkAuthStatus === 'function') {
      checkAuthStatus(false).catch(() => {});
    }
    const preferWeeklyToggle = document.getElementById('toggle-prefer-weekly-tokens');
    if (preferWeeklyToggle) {
      preferWeeklyToggle.checked = data.prefer_weekly_tokens !== false;
    }

    const countEl = document.getElementById('sidebar-accounts-count');
    if (countEl) countEl.innerText = `${_accountsState.accounts.length} TK`;
    const allTokensEl = document.getElementById('sidebar-all-accounts-tokens');
    if (allTokensEl && data.total_tokens_label) {
      allTokensEl.innerText = data.total_tokens_label;
    }
    if (_accountsState.accounts.length > 0 && !state.authenticated) {
      if (countEl) countEl.classList.remove('hidden');
      const footerRow = document.getElementById('sidebar-accounts-footer-row');
      if (footerRow) footerRow.classList.remove('hidden');
      const statusTextEl = document.getElementById('status-text');
      const statusDotEl = document.getElementById('status-dot');
      if (statusTextEl && statusTextEl.innerText.trim() === 'Đăng nhập') {
        statusTextEl.innerText = 'TK chính hết hạn';
        statusTextEl.className = 'text-xs font-semibold text-rose-300 truncate';
        if (statusDotEl) statusDotEl.className = 'w-2.5 h-2.5 rounded-full bg-rose-400 animate-pulse shrink-0';
      }
    }
    if (totalBadge) {
      totalBadge.innerText = `${_accountsState.accounts.length} tài khoản • Tổng: ${data.total_tokens_label || '—'}`;
    }

    renderAccountsList();
    renderAccountPriorities();

    // Step 2: If live=true, refresh each account with bounded concurrency (3) so we don't starve video/API connections
    if (live && _accountsState.accounts.length > 0) {
      const totalAccs = _accountsState.accounts.length;
      let finishedCount = 0;
      let cursor = 0;
      if (totalBadge) {
        totalBadge.innerText = `Đang làm mới (0/${totalAccs} TK)...`;
      }

      const worker = async () => {
        while (cursor < totalAccs) {
          if (seq !== _accountsLoadSeq) return;
          const acc = _accountsState.accounts[cursor++];
          if (!acc) continue;
          try {
            const rLive = await fetch(`/api/accounts/${encodeURIComponent(acc.id)}/live`);
            if (seq !== _accountsLoadSeq) return;
            if (rLive.ok) {
              const dLive = await rLive.json();
              if (dLive && dLive.account) {
                const idx = _accountsState.accounts.findIndex(x => x.id === acc.id);
                if (idx >= 0) {
                  _accountsState.accounts[idx] = dLive.account;
                }
              }
            }
          } catch (_) {}

          if (seq !== _accountsLoadSeq) return;
          finishedCount++;
          const totalTokens = _accountsState.accounts.reduce((sum, a) => sum + (Number(a.remaining_tokens) || 0), 0);
          const totalLabel = _formatVnTokensTotalClient(totalTokens);
          if (allTokensEl) allTokensEl.innerText = totalLabel;
          if (totalBadge) {
            totalBadge.innerText = finishedCount < totalAccs
              ? `Đang làm mới (${finishedCount}/${totalAccs} TK) • Tổng: ${totalLabel}`
              : `${totalAccs} tài khoản • Tổng: ${totalLabel}`;
          }
          renderAccountsList();
        }
      };

      const concurrency = Math.min(3, totalAccs);
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
    }
  } catch (err) {
    console.warn('loadAccountsManager failed:', err);
    _accountsState.loaded = true;
    renderAccountsList();
    if (totalBadge) totalBadge.innerText = `${(_accountsState.accounts || []).length} tài khoản`;
  }
}

async function togglePreferWeeklyTokens(enabled) {
  try {
    const res = await fetch('/api/accounts/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefer_weekly_tokens: Boolean(enabled) }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không lưu được cài đặt.');
    if (typeof showToast === 'function') {
      showToast(
        enabled
          ? 'Đã bật: Ưu tiên các tài khoản còn token tuần trước.'
          : 'Đã tắt: Luôn dùng đúng thứ tự ưu tiên #1 → #2 → #3.',
        'success'
      );
    }
  } catch (err) {
    if (typeof showToast === 'function') showToast(err.message || 'Lỗi lưu cài đặt', 'error');
  }
}

async function toggleMuseAccountEnabled(accId, enabled) {
  try {
    const res = await fetch(`/api/accounts/${encodeURIComponent(accId)}/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: Boolean(enabled) }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không thể cập nhật trạng thái tài khoản.');
    const acc = (_accountsState.accounts || []).find(a => a.id === accId);
    if (acc) acc.enabled = Boolean(enabled);
    if (data.active_account) _accountsState.active = data.active_account;
    renderAccountsList();
    checkAuthStatus(true).catch(() => {});
    refreshActiveAccountMascot(true).catch(() => {});
    if (typeof showToast === 'function') {
      showToast(enabled ? 'Đã bật hoạt động tài khoản.' : 'Đã tạm tắt tài khoản (sẽ không được dùng để tạo tác vụ).', 'success');
    }
  } catch (err) {
    if (typeof showToast === 'function') showToast(err.message || 'Lỗi bật/tắt tài khoản', 'error');
    loadAccountsManager(false);
  }
}

const _checkingCapIds = new Set();
const _checkingCapStage = new Map();

async function checkAllAccountsCapabilities() {
  const btn = document.getElementById('btn-check-all-capabilities');
  const orig = btn ? btn.innerHTML : '';
  const list = (_accountsState.accounts || []).filter(a => a && a.id);
  if (list.length === 0) return;

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span class="w-3.5 h-3.5 border-2 border-sky-300 border-t-transparent rounded-full animate-spin"></span><span>Đang kiểm tra (${list.length} TK)...</span>`;
  }
  try {
    const results = await Promise.all(list.map(a => checkSingleAccountCapabilities(a.id, true)));
    const okCount = results.filter(Boolean).length;
    if (okCount === 0) {
      if (typeof showToast === 'function') showToast('Không kiểm tra được tài khoản nào (vui lòng kiểm tra lại server).', 'error');
    } else if (okCount < list.length) {
      if (typeof showToast === 'function') showToast(`Đã kiểm tra ${okCount}/${list.length} tài khoản.`, 'warning');
    } else {
      if (typeof showToast === 'function') showToast('Đã kiểm tra xong khả năng Video / Ảnh / Chat!', 'success');
    }
  } catch (err) {
    if (typeof showToast === 'function') showToast(err.message || 'Lỗi kiểm tra tài khoản', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = orig;
    }
    renderAccountsList();
  }
}

async function checkSingleAccountCapabilities(accId, silent = false) {
  if (!accId || _checkingCapIds.has(accId)) return;
  _checkingCapIds.add(accId);
  const steps = ['video', 'image', 'chat'];
  try {
    for (const capKey of steps) {
      _checkingCapStage.set(accId, capKey);
      renderAccountsList();
      const res = await fetch(`/api/accounts/${encodeURIComponent(accId)}/check-capability`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ capability: capKey }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `Kiểm tra ${capKey} thất bại.`);
      const acc = (_accountsState.accounts || []).find(a => a.id === accId);
      if (acc) {
        if (data.capabilities) {
          acc.capabilities = data.capabilities;
        } else if (data.result) {
          acc.capabilities = Object.assign({}, acc.capabilities || {}, { [capKey]: data.result });
        }
      }
    }
    if (!silent && typeof showToast === 'function') showToast('Đã kiểm tra xong tài khoản.', 'success');
    return true;
  } catch (err) {
    if (!silent && typeof showToast === 'function') showToast(err.message || 'Lỗi kiểm tra', 'error');
    return false;
  } finally {
    _checkingCapStage.delete(accId);
    _checkingCapIds.delete(accId);
    renderAccountsList();
  }
}

function _renderAccountCapPill(label, capObj, isChecking = false) {
  if (isChecking) {
    return `<span class="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-200 border border-sky-400 ring-1 ring-sky-400/70 shadow-[0_0_12px_rgba(56,189,248,0.65)] font-semibold animate-pulse" title="Đang kiểm tra ${label}...">
      <span class="w-2 h-2 border border-sky-300 border-t-transparent rounded-full animate-spin"></span>
      <span>${label}</span>
    </span>`;
  }
  if (!capObj) {
    return `<span class="text-[10px] px-1.5 py-0.5 rounded bg-[#1a1c20] text-slate-400 border border-[#333333]" title="Chưa kiểm tra ${label}">${label}</span>`;
  }
  if (capObj.ok) {
    return `<span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-semibold" title="${label}: Tạo được">✓ ${label}</span>`;
  }
  return `<span class="text-[10px] px-1.5 py-0.5 rounded bg-slate-800/80 text-slate-500 border border-slate-700/60 opacity-65 line-through" title="${escapeHtml(capObj.reason || 'Không tạo được ' + label)}">✕ ${label}</span>`;
}

function copyInviteCode(code) {
  if (!code) return;
  try {
    navigator.clipboard.writeText(code);
    if (typeof showToast === 'function') showToast(`Đã copy mã mời: ${code}`, 'success');
  } catch (_) {
    if (typeof showToast === 'function') showToast(`Mã mời: ${code}`, 'info');
  }
}

function renderAccountsList() {
  const grid = document.getElementById('accounts-list-grid');
  if (!grid) return;
  const list = _accountsState.accounts || [];
  if (!list.length) {
    grid.innerHTML = `
      <div class="col-span-full py-8 text-center text-xs text-slate-400 border border-dashed border-[#3c3c3c] rounded-xl">
        Chưa có tài khoản MuseAI nào. Hãy bấm <b>+ Thêm tài khoản</b> để đăng nhập bằng OTP.
      </div>`;
    return;
  }

  const avatarGradients = [
    'from-pink-500 to-purple-500',
    'from-sky-500 to-indigo-500',
    'from-emerald-500 to-teal-500',
    'from-amber-500 to-rose-500',
  ];
  grid.innerHTML = list.map((acc, idx) => {
    const isActive = acc.id === _accountsState.active || acc.is_active;
    const pct = typeof acc.remaining_percent === 'number' ? Math.max(0, Math.min(100, acc.remaining_percent)) : null;
    const weeklyUsed = typeof acc.weekly_used_percent === 'number' ? Math.max(0, Math.min(100, acc.weekly_used_percent)) : null;
    const weeklyRem = weeklyUsed !== null ? Math.round((100 - weeklyUsed) * 10) / 10 : null;
    let weeklyResetText = (acc.weekly_reset_label || '').trim();
    if (!weeklyResetText && acc.weekly_resets_at) {
      try {
        const dt = new Date(acc.weekly_resets_at);
        if (!isNaN(dt.getTime())) {
          weeklyResetText = `Đặt lại: ${dt.toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`;
        }
      } catch (_) {}
    }
    const initial = (acc.email || 'A').trim().charAt(0).toUpperCase();
    const grad = avatarGradients[idx % avatarGradients.length];
    const showSecretAvatar = isSecretAvatarEnabled();
    const avatarUrl = acc.avatar_url || '/static/mascot/hatch.jpg';
    const avatarVideoUrl = acc.avatar_video_url || '/static/mascot/hatch.mp4';
    const avatarNameBelowHtml = (showSecretAvatar && acc.avatar_name)
      ? `<span class="text-[10px] font-semibold text-slate-300 leading-tight text-center max-w-[84px] break-words" title="${escapeHtml(acc.avatar_name)}">${escapeHtml(acc.avatar_name)}</span>`
      : '';
    const isEnabled = acc.enabled !== false;
    const statusBadge = !isEnabled
      ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-slate-500/15 text-slate-400 border border-slate-500/30 whitespace-nowrap shrink-0">Đã tắt</span>'
      : (acc.is_alive === false
        ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/30 whitespace-nowrap shrink-0">Hết hạn / Lỗi</span>'
        : '<span class="inline-flex items-center justify-center w-5 h-5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 shrink-0" title="Sẵn sàng"><i data-lucide="check" class="w-3 h-3"></i></span>');
    const accountToggleHtml = `
      <label class="inline-flex items-center cursor-pointer select-none shrink-0" title="${isEnabled ? 'Đang bật hoạt động (bấm để tắt)' : 'Đang tắt (bấm để bật)'}">
        <input type="checkbox" ${isEnabled ? 'checked' : ''} onchange="toggleMuseAccountEnabled('${escapeHtml(acc.id)}', this.checked)" class="sr-only peer">
        <div class="w-8 h-4 bg-slate-700 rounded-full peer peer-checked:bg-emerald-500 relative transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:after:translate-x-4"></div>
      </label>
    `;

    const inviteCodeHtml = acc.invite_code
      ? `<div class="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[#16181d] border border-[#2f333d] text-[10px]">
           <span class="text-slate-400">Mã mời: <b class="text-amber-300 font-mono tracking-wider">${escapeHtml(acc.invite_code)}</b>${typeof acc.invite_uses_remaining === 'number' && typeof acc.invite_max_uses === 'number' ? ` <span class="text-slate-400">(còn ${acc.invite_uses_remaining}/${acc.invite_max_uses})</span>` : ''}</span>
           <button type="button" onclick="copyInviteCode('${escapeHtml(acc.invite_code)}')" class="px-1.5 py-0.5 rounded bg-[#2d2d2d] hover:bg-[#37373d] text-slate-200 font-semibold cursor-pointer transition" title="Sao chép mã mời">Copy</button>
         </div>`
      : '';

    const caps = acc.capabilities || null;
    const isCheckingCap = _checkingCapIds.has(acc.id);
    const activeStage = _checkingCapStage.get(acc.id) || '';
    const capsRowHtml = `
      <div class="flex items-center justify-between gap-1.5 pt-0.5">
        <div class="flex items-center gap-1 flex-wrap">
          ${_renderAccountCapPill('Video', caps && caps.video, activeStage === 'video')}
          ${_renderAccountCapPill('Ảnh', caps && caps.image, activeStage === 'image')}
          ${_renderAccountCapPill('Chat', caps && caps.chat, activeStage === 'chat')}
        </div>
        <button type="button" onclick="checkSingleAccountCapabilities('${escapeHtml(acc.id)}')" ${isCheckingCap ? 'disabled' : ''} class="px-2 py-0.5 rounded bg-[#252526] hover:bg-[#333333] border border-[#3c3c3c] text-[10px] text-sky-300 font-semibold cursor-pointer disabled:opacity-50 shrink-0 transition" title="Kiểm tra riêng tài khoản này">
          ${isCheckingCap ? 'Đang KT...' : 'Kiểm tra'}
        </button>
      </div>
    `;

    return `
      <div class="p-3.5 rounded-xl bg-[#1e1e1e] border ${isActive && isEnabled ? 'border-emerald-500/60 shadow-sm shadow-emerald-500/10' : 'border-[#333333]'} ${isEnabled ? '' : 'opacity-60'} space-y-2.5 transition-opacity">
        <div class="flex items-start justify-between gap-2">
          <div class="flex items-center space-x-2.5 min-w-0">
            ${showSecretAvatar ? `
              <div class="flex flex-col items-center space-y-1 shrink-0">
                <video src="${escapeHtml(avatarVideoUrl)}" poster="${escapeHtml(avatarUrl)}" autoplay loop muted playsinline class="w-10 h-10 rounded-full object-cover bg-white ring-2 ring-white/15"></video>
                ${avatarNameBelowHtml}
              </div>
            ` : ''}
            <div class="min-w-0">
              <div class="text-xs font-bold text-white truncate" title="${escapeHtml(acc.email)}">${escapeHtml(acc.email)}</div>
              <div class="text-[10px] text-slate-400 mt-0.5">Token VIP: <b class="text-[#38bdf8]">${escapeHtml(acc.vip_tokens || '—')}</b>${pct !== null ? ` (${pct}%)` : ''}</div>
            </div>
          </div>
          <div class="flex items-center space-x-1.5 shrink-0">
            ${statusBadge}
            ${accountToggleHtml}
          </div>
        </div>
        ${pct !== null ? `
          <div class="space-y-1">
            <div class="flex items-center justify-between text-[10px] text-slate-400">
              <span>Token VIP</span>
              <span class="font-semibold ${pct < 20 ? 'text-rose-400' : pct < 50 ? 'text-amber-300' : 'text-emerald-400'}">Còn ${pct}%</span>
            </div>
            <div class="w-full h-1.5 rounded-full bg-[#141414] overflow-hidden border border-white/[0.05]">
              <div class="h-full rounded-full ${pct < 20 ? 'bg-rose-500' : pct < 50 ? 'bg-amber-400' : 'bg-emerald-400'}" style="width: ${pct}%"></div>
            </div>
          </div>
        ` : ''}
        ${weeklyRem !== null ? `
          <div class="space-y-1">
            <div class="flex items-center justify-between text-[10px] text-slate-400">
              <span>Token theo tuần: <b class="text-slate-200">${Math.round(weeklyRem * 10) / 10}/100 triệu</b></span>
              <span class="font-semibold ${weeklyRem <= 15 ? 'text-rose-400' : weeklyRem < 50 ? 'text-amber-300' : 'text-sky-300'}">Còn ${weeklyRem}%</span>
            </div>
            <div class="w-full h-1.5 rounded-full bg-[#141414] overflow-hidden border border-white/[0.05]">
              <div class="h-full rounded-full ${weeklyRem <= 15 ? 'bg-rose-500' : weeklyRem < 50 ? 'bg-amber-400' : 'bg-sky-400'}" style="width: ${weeklyRem}%"></div>
            </div>
            ${weeklyResetText ? `<div class="text-[10px] text-slate-400/90 flex items-center space-x-1 pt-0.5"><i data-lucide="clock" class="w-3 h-3 text-slate-500 shrink-0"></i><span class="truncate" title="${escapeHtml(weeklyResetText)}">${escapeHtml(weeklyResetText)}</span></div>` : ''}
          </div>
        ` : ''}
        ${inviteCodeHtml}
        ${capsRowHtml}
        <div class="flex items-center justify-between pt-1 gap-2">
          ${acc.is_alive === false
            ? `<button type="button" onclick="restoreExpiredAccount('${escapeHtml(acc.email)}')" class="py-1.5 px-2.5 rounded-lg bg-amber-500/20 hover:bg-amber-500 text-amber-300 hover:text-white border border-amber-500/40 text-[11px] font-semibold transition cursor-pointer flex items-center justify-center gap-1 shrink-0" title="Gửi mã OTP để khôi phục phiên đăng nhập">
                 <i data-lucide="rotate-ccw" class="w-3 h-3"></i>
                 <span>Khôi phục</span>
               </button>`
            : ''}
          ${!isActive
            ? `<button type="button" onclick="switchMuseAccount('${escapeHtml(acc.id)}')" class="flex-1 py-1.5 px-2.5 rounded-lg bg-[#2d2d2d] hover:bg-[#0078d4] text-[11px] font-semibold text-slate-200 hover:text-white transition cursor-pointer">Đặt làm chính</button>`
            : `<span class="flex-1 py-1.5 px-2.5 rounded-lg bg-emerald-500/10 text-[11px] font-semibold text-emerald-400 text-center">✓ Tài khoản chính</span>`}
          <button type="button" onclick="resetSingleAccountMuseData('${escapeHtml(acc.id)}', '${escapeHtml(acc.email)}', this)" class="p-1.5 rounded-lg bg-[#2d2d2d] hover:bg-amber-600/30 text-slate-400 hover:text-amber-300 transition cursor-pointer" title="Reset dữ liệu Muse (lịch sử chat, file, task) của tài khoản này">
            <i data-lucide="eraser" class="w-3.5 h-3.5"></i>
          </button>
          <button type="button" onclick="deleteMuseAccount('${escapeHtml(acc.id)}', '${escapeHtml(acc.email)}')" class="p-1.5 rounded-lg bg-[#2d2d2d] hover:bg-rose-600/30 text-slate-400 hover:text-rose-400 transition cursor-pointer" title="Xóa tài khoản này">
            <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
          </button>
        </div>
      </div>
    `;
  }).join('');
  if (window.lucide) lucide.createIcons();
}

function renderAccountPriorities() {
  const grid = document.getElementById('accounts-priority-grid');
  if (!grid) return;
  const accMap = {};
  (_accountsState.accounts || []).forEach(a => { accMap[a.id] = a; });
  const features = _accountsState.features || [];

  grid.innerHTML = features.map(feat => {
    const order = (_accountsState.priorities && _accountsState.priorities[feat.id]) || [];
    const itemsHtml = order.length
      ? order.map((aid, idx) => {
          const acc = accMap[aid] || { id: aid, email: aid, vip_tokens: '—' };
          return `
            <div draggable="true"
                 data-feature="${escapeHtml(feat.id)}"
                 data-acc-id="${escapeHtml(aid)}"
                 ondragstart="onPriorityDragStart(event, '${escapeHtml(feat.id)}', '${escapeHtml(aid)}')"
                 ondragover="onPriorityDragOver(event)"
                 ondragleave="onPriorityDragLeave(event)"
                 ondrop="onPriorityDrop(event, '${escapeHtml(feat.id)}', '${escapeHtml(aid)}')"
                 ondragend="onPriorityDragEnd(event)"
                 class="priority-drag-item flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#1e1e1e] border border-[#333333] hover:border-[#0078d4]/60 cursor-grab active:cursor-grabbing transition select-none">
              <div class="flex items-center space-x-2.5 min-w-0">
                <i data-lucide="grip-vertical" class="w-4 h-4 text-slate-500 shrink-0"></i>
                <span class="w-6 h-6 rounded-md text-[11px] font-bold flex items-center justify-center shrink-0 ${idx === 0 ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40' : 'bg-[#2d2d2d] text-slate-300 border border-[#3c3c3c]'}">#${idx + 1}</span>
                <div class="min-w-0">
                  <div class="text-xs font-semibold text-slate-100 truncate">${escapeHtml(acc.email)}</div>
                  <div class="text-[10px] text-slate-400">Token: ${escapeHtml(acc.vip_tokens || '—')}</div>
                </div>
              </div>
              <div class="flex items-center space-x-1 shrink-0">
                <button type="button" onclick="moveAccountPriority('${escapeHtml(feat.id)}', ${idx}, -1)" ${idx === 0 ? 'disabled' : ''} class="p-1 rounded bg-[#2d2d2d] hover:bg-[#37373d] disabled:opacity-30 text-slate-300 cursor-pointer" title="Đưa lên">
                  <i data-lucide="chevron-up" class="w-3.5 h-3.5"></i>
                </button>
                <button type="button" onclick="moveAccountPriority('${escapeHtml(feat.id)}', ${idx}, 1)" ${idx === order.length - 1 ? 'disabled' : ''} class="p-1 rounded bg-[#2d2d2d] hover:bg-[#37373d] disabled:opacity-30 text-slate-300 cursor-pointer" title="Đưa xuống">
                  <i data-lucide="chevron-down" class="w-3.5 h-3.5"></i>
                </button>
              </div>
            </div>
          `;
        }).join('')
      : `<div class="text-xs text-slate-500 py-4 text-center">Chưa có tài khoản nào</div>`;

    return `
      <div class="p-4 rounded-xl bg-[#1a1c20] border border-[#333333] space-y-3">
        <div class="flex items-center justify-between">
          <div class="flex items-center space-x-2">
            <i data-lucide="${escapeHtml(feat.icon || 'layers')}" class="w-4 h-4 text-[#38bdf8]"></i>
            <span class="text-xs font-bold text-white">${escapeHtml(feat.label)}</span>
          </div>
          <span class="text-[10px] text-slate-400">${order.length} tài khoản</span>
        </div>
        <div class="space-y-1.5">
          ${itemsHtml}
        </div>
      </div>
    `;
  }).join('');
  if (window.lucide) lucide.createIcons();
}

function onPriorityDragStart(ev, feature, accId) {
  _accountsState.dragFeature = feature;
  _accountsState.dragAccId = accId;
  ev.dataTransfer.effectAllowed = 'move';
  ev.dataTransfer.setData('text/plain', accId);
  ev.currentTarget.classList.add('opacity-50');
}

function onPriorityDragOver(ev) {
  ev.preventDefault();
  ev.dataTransfer.dropEffect = 'move';
  ev.currentTarget.classList.add('border-[#38bdf8]', 'bg-[#0078d4]/15');
}

function onPriorityDragLeave(ev) {
  ev.currentTarget.classList.remove('border-[#38bdf8]', 'bg-[#0078d4]/15');
}

function onPriorityDragEnd(ev) {
  ev.currentTarget.classList.remove('opacity-50');
  document.querySelectorAll('.priority-drag-item').forEach(el => {
    el.classList.remove('border-[#38bdf8]', 'bg-[#0078d4]/15');
  });
}

async function onPriorityDrop(ev, feature, targetAccId) {
  ev.preventDefault();
  ev.currentTarget.classList.remove('border-[#38bdf8]', 'bg-[#0078d4]/15');
  const srcAccId = _accountsState.dragAccId;
  const srcFeature = _accountsState.dragFeature;
  if (!srcAccId || srcFeature !== feature || srcAccId === targetAccId) return;

  const list = [...(_accountsState.priorities[feature] || [])];
  const fromIdx = list.indexOf(srcAccId);
  const toIdx = list.indexOf(targetAccId);
  if (fromIdx < 0 || toIdx < 0) return;

  list.splice(fromIdx, 1);
  list.splice(toIdx, 0, srcAccId);
  await _saveAccountPriorityOrder(feature, list);
}

async function moveAccountPriority(feature, index, delta) {
  const list = [...(_accountsState.priorities[feature] || [])];
  const target = index + delta;
  if (target < 0 || target >= list.length) return;
  const [item] = list.splice(index, 1);
  list.splice(target, 0, item);
  await _saveAccountPriorityOrder(feature, list);
}

async function _saveAccountPriorityOrder(feature, order) {
  _accountsState.priorities[feature] = order;
  renderAccountPriorities();
  try {
    const res = await fetch('/api/accounts/priorities', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ feature, order }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không lưu được thứ tự ưu tiên.');
    _accountsState.priorities = data.priorities || _accountsState.priorities;
    showToast('Đã cập nhật thứ tự ưu tiên tài khoản!', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function switchMuseAccount(accId) {
  try {
    const res = await fetch('/api/accounts/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account_id: accId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không đổi được tài khoản.');
    showToast('Đã chuyển tài khoản chính!', 'success');
    await checkAuthStatus(true);
    await refreshActiveAccountMascot(true);
    await loadAccountsManager(true);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function resetSingleAccountMuseData(accId, email, btnEl) {
  const label = email || accId;
  const ok = await customConfirm(
    `Bạn có chắc muốn RESET toàn bộ dữ liệu Muse (lịch sử chat, file, task đang chạy trên cloud) của tài khoản "${label}" không?\nHành động này không thể hoàn tác!`,
    'Reset dữ liệu Muse',
    'Reset ngay',
    'Huỷ',
    true
  );
  if (!ok) return;

  const origHtml = btnEl ? btnEl.innerHTML : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i>`;
    if (window.lucide) lucide.createIcons();
  }
  try {
    const res = await fetch(`/api/accounts/${encodeURIComponent(accId)}/reset-data`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Reset dữ liệu thất bại.');
    showToast(`✅ Đã reset dữ liệu Muse cho ${label}!`, 'success');
  } catch (err) {
    await customAlert(`Lỗi reset dữ liệu "${label}": ${err.message}`, 'Lỗi Reset', 'error');
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.innerHTML = origHtml;
      if (window.lucide) lucide.createIcons();
    }
  }
}

async function resetAllAccountsMuseData() {
  const count = (_accountsState.accounts || []).length;
  if (!count) {
    showToast('Chưa có tài khoản nào để reset.', 'info');
    return;
  }
  const ok = await customConfirm(
    `Bạn có chắc muốn RESET toàn bộ dữ liệu Muse (lịch sử chat, file, task trên cloud) cho TẤT CẢ ${count} tài khoản đã lưu không?\nHành động này không thể hoàn tác!`,
    'Reset dữ liệu tất cả tài khoản',
    'Reset tất cả',
    'Huỷ',
    true
  );
  if (!ok) return;

  const btn = document.getElementById('btn-reset-all-accounts-data');
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>Đang reset (${count} TK)...</span>`;
    if (window.lucide) lucide.createIcons();
  }
  try {
    const res = await fetch('/api/accounts/reset-all-data', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Reset tất cả thất bại.');
    const failedList = (data.results || []).filter(r => !r.ok);
    if (failedList.length === 0) {
      showToast(`✅ Đã reset dữ liệu Muse thành công cho ${data.succeeded}/${data.total} tài khoản!`, 'success');
    } else {
      const errSummary = failedList.map(f => `• ${f.account_id}: ${f.detail}`).slice(0, 5).join('\n');
      await customAlert(
        `Đã reset ${data.succeeded}/${data.total} tài khoản.\nLỗi (${failedList.length}):\n${errSummary}`,
        'Kết quả Reset tất cả',
        'warning'
      );
    }
  } catch (err) {
    await customAlert('Lỗi reset tất cả tài khoản: ' + err.message, 'Lỗi Reset', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
      if (window.lucide) lucide.createIcons();
    }
  }
}

async function deleteMuseAccount(accId, email) {
  if (!confirm(`Xóa tài khoản "${email}" khỏi danh sách đã lưu?`)) return;
  try {
    const res = await fetch(`/api/accounts/${encodeURIComponent(accId)}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không xóa được tài khoản.');
    showToast(`Đã xóa tài khoản ${email}.`, 'success');
    await checkAuthStatus(true);
    await refreshActiveAccountMascot(true);
    await loadAccountsManager(false);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  loadAccountsManager(true);
});


// ==================== GALLERY SYNC TO WORKSPACE ====================
let _gallerySyncPayload = null;

async function openGallerySyncModal(payload) {
  _gallerySyncPayload = payload;
  const modal = document.getElementById('gallery-sync-modal');
  const titleEl = document.getElementById('gsync-item-title');
  const hintEl = document.getElementById('gsync-item-hint');
  const listEl = document.getElementById('gsync-workspace-list');
  const newInp = document.getElementById('gsync-new-workspace');
  if (titleEl) titleEl.innerText = payload.title || payload.project_id || payload.url || 'Sản phẩm';
  if (hintEl) {
    if (payload.item_type === 'movie') {
      hintEl.innerText = 'Lưu ý: Đồng bộ Phim sẽ tự động sao chép cả JSON dự án, ảnh bìa, các video phân cảnh, video ghép và ảnh nhân vật liên quan.';
      hintEl.classList.remove('hidden');
    } else {
      hintEl.classList.add('hidden');
    }
  }
  if (newInp) newInp.value = '';

  await loadWorkspacesList();
  const others = (_workspaceState.list || []).filter(w => w.id !== _workspaceState.active);
  if (listEl) {
    if (!others.length) {
      listEl.innerHTML = `<div class="text-xs text-slate-400 py-2">Chưa có không gian khác. Bạn có thể nhập tên không gian mới ở ô bên dưới để tạo và đồng bộ ngay.</div>`;
    } else {
      listEl.innerHTML = others.map((w, idx) => `
        <label class="flex items-center justify-between p-2.5 rounded-lg bg-[#1e1e1e] border border-[#333333] hover:border-[#0078d4] cursor-pointer">
          <span class="flex items-center space-x-2 text-xs text-white font-semibold">
            <input type="radio" name="gsync-target-ws" value="${escapeHtml(w.id)}" ${idx === 0 ? 'checked' : ''} class="accent-[#0078d4]">
            <span>${escapeHtml(w.name)}</span>
          </span>
          <span class="text-[11px] text-slate-400">${formatWorkspaceSize(w.size_bytes)}</span>
        </label>
      `).join('');
    }
  }

  if (modal) {
    modal.classList.remove('hidden');
    if (window.lucide) lucide.createIcons();
  }
}

function closeGallerySyncModal() {
  document.getElementById('gallery-sync-modal')?.classList.add('hidden');
  _gallerySyncPayload = null;
}

async function submitGallerySync(e) {
  if (e) e.preventDefault();
  if (!_gallerySyncPayload) return;
  const newName = (document.getElementById('gsync-new-workspace')?.value || '').trim();
  const checked = document.querySelector('input[name="gsync-target-ws"]:checked')?.value || '';
  const targetWs = newName || checked;
  if (!targetWs) {
    showToast('Vui lòng chọn hoặc nhập tên không gian đích!', 'error');
    return;
  }

  const btn = document.getElementById('btn-submit-gsync');
  const orig = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span>Đang đồng bộ...</span>`;
  }
  try {
    const res = await fetch('/api/gallery/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        item_type: _gallerySyncPayload.item_type || 'media',
        target_workspace: targetWs,
        project_id: _gallerySyncPayload.project_id || null,
        url: _gallerySyncPayload.url || null,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Đồng bộ thất bại.');
    closeGallerySyncModal();
    await loadWorkspacesList();
    showToast(data.message || `Đã đồng bộ sang '${targetWs}'!`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = orig;
    }
  }
}


// ==================== ANIMATED MUSE MASCOT CONTROLLER & SECRET SETTING ====================
const SECRET_AVATAR_STORAGE_KEY = 'studio_secret_avatar_enabled';

function isSecretAvatarEnabled() {
  try {
    return localStorage.getItem(SECRET_AVATAR_STORAGE_KEY) === '1';
  } catch (_) {
    return false;
  }
}

function applySecretAvatarVisibility() {
  const enabled = isSecretAvatarEnabled();
  const logoImg = document.getElementById('sidebar-brand-logo-img');
  const mascotWrap = document.getElementById('sidebar-mascot-wrap');
  const vid = document.getElementById('sidebar-mascot-video');
  const toggleEl = document.getElementById('toggle-secret-avatar-enabled');

  if (toggleEl) toggleEl.checked = enabled;
  if (logoImg) logoImg.classList.toggle('hidden', enabled);
  if (mascotWrap) mascotWrap.classList.toggle('hidden', !enabled);

  if (!enabled) {
    if (vid) {
      try { vid.pause(); } catch (_) {}
    }
    if (typeof updateSidebarBrandSubtitle === 'function') updateSidebarBrandSubtitle();
    return;
  }
  setMuseMascotState(_mascotCurrentState, true);
  refreshActiveAccountMascot(true);
  if (typeof updateSidebarBrandSubtitle === 'function') updateSidebarBrandSubtitle();
}

function setSecretAvatarEnabled(enabled) {
  try {
    localStorage.setItem(SECRET_AVATAR_STORAGE_KEY, enabled ? '1' : '0');
  } catch (_) {}
  applySecretAvatarVisibility();
  renderAccountsList();
  renderAccountPriorities();
  showToast(
    enabled
      ? 'Đã bật hiển thị Avatar Muse!'
      : 'Đã tắt hiển thị Avatar Muse (khôi phục logo 23zô AI).',
    'success'
  );
}

function hideSecretAccountsSettings() {
  document.getElementById('accounts-secret-settings')?.classList.add('hidden');
}

let MUSE_MASCOT_VIDEOS = {
  idle: '/static/mascot/hatch.mp4',
  working: '/static/mascot/hatch_working.mp4',
  making: '/static/mascot/hatch_making_something.mp4',
  celebrate: '/static/mascot/hatch_milestone_achievement.mp4',
  levelup: '/static/mascot/hatch_milestone_level_up.mp4',
};

let MUSE_MASCOT_NAMES = {
  display: '23zô AI Mascot',
};

const MUSE_MASCOT_TITLES = {
  idle: 'Đang sẵn sàng',
  working: 'Đang xử lý kịch bản / trò chuyện...',
  making: 'Đang sáng tạo ảnh / video...',
  celebrate: 'Hoàn thành!',
  levelup: 'Tuyệt vời!',
};

let _mascotCurrentState = 'idle';
let _mascotCurrentSrc = '';
let _mascotActiveJobs = 0;
let _mascotCelebrateTimer = null;

function setMuseMascotState(mode, forceReload = false) {
  const nextMode = MUSE_MASCOT_VIDEOS[mode] ? mode : 'idle';
  _mascotCurrentState = nextMode;
  if (!isSecretAvatarEnabled()) return;
  const nextSrc = MUSE_MASCOT_VIDEOS[nextMode] || '/static/mascot/hatch.mp4';
  const wrap = document.getElementById('sidebar-mascot-wrap');
  const vid = document.getElementById('sidebar-mascot-video');
  if (wrap) {
    const label = MUSE_MASCOT_NAMES.display || '23zô AI Mascot';
    wrap.title = `${label} — ${MUSE_MASCOT_TITLES[nextMode] || 'Sẵn sàng'}`;
  }
  if (!vid) return;
  const curAttr = vid.getAttribute('src') || '';
  if (_mascotCurrentSrc !== nextSrc || (forceReload && curAttr !== nextSrc) || !curAttr) {
    _mascotCurrentSrc = nextSrc;
    vid.setAttribute('src', nextSrc);
    try {
      vid.load();
      const p = vid.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_) {}
  }
}

function updateSidebarBrandSubtitle() {
  const el = document.getElementById('sidebar-brand-subtitle');
  if (!el) return;
  const mascotName = (MUSE_MASCOT_NAMES && MUSE_MASCOT_NAMES.display) || '';
  if (isSecretAvatarEnabled() && mascotName && mascotName !== '23zô AI Mascot') {
    el.innerText = mascotName;
    el.title = state.email ? `${mascotName} (${state.email})` : mascotName;
    return;
  }
  if (state.authenticated && state.email) {
    const shortName = state.email.includes('@') ? state.email.split('@')[0] : state.email;
    el.innerText = shortName;
    el.title = state.email;
    return;
  }
  el.innerText = 'Creative AI Studio';
  el.title = 'Creative AI Studio';
}

async function refreshActiveAccountMascot(force = false) {
  if (!isSecretAvatarEnabled()) return;
  try {
    const res = await fetch(`/api/avatar/current?force=${force ? 'true' : 'false'}`);
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.videos) {
      MUSE_MASCOT_VIDEOS = { ...MUSE_MASCOT_VIDEOS, ...data.videos };
    }
    if (data && data.name) {
      MUSE_MASCOT_NAMES.display = data.name;
    } else {
      MUSE_MASCOT_NAMES.display = '23zô AI Mascot';
    }
    const vid = document.getElementById('sidebar-mascot-video');
    if (vid && data && data.poster) {
      vid.setAttribute('poster', data.poster);
    }
    setMuseMascotState(_mascotCurrentState, true);
    updateSidebarBrandSubtitle();
  } catch (err) {
    console.warn('refreshActiveAccountMascot failed:', err);
  }
}

(function initMuseMascotActivityTracker() {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  const origFetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const urlStr = typeof input === 'string' ? input : (input && input.url) || '';
    let jobMode = null;
    if (urlStr.includes('/api/chat') && !urlStr.includes('/api/chat/history')) {
      jobMode = 'working';
    } else if (urlStr.includes('/api/movie/breakdown')) {
      jobMode = 'working';
    } else if (
      urlStr.includes('/api/video/generate') ||
      urlStr.includes('/api/image/generate') ||
      urlStr.includes('/api/movie/generate_character_portrait') ||
      urlStr.includes('/api/video/merge')
    ) {
      jobMode = 'making';
    }

    if (!jobMode) {
      return origFetch(input, init);
    }

    _mascotActiveJobs += 1;
    if (_mascotCelebrateTimer) {
      clearTimeout(_mascotCelebrateTimer);
      _mascotCelebrateTimer = null;
    }
    setMuseMascotState(jobMode);
    setTimeout(() => {
      try {
        checkAuthStatus(true);
        if (typeof loadAccountsManager === 'function') loadAccountsManager(true);
        if (typeof isSecretAvatarEnabled === 'function' && isSecretAvatarEnabled()) {
          refreshActiveAccountMascot(true);
        }
      } catch (_) {}
    }, 500);

    let ok = false;
    try {
      const resp = await origFetch(input, init);
      ok = resp && resp.ok;
      try {
        checkAuthStatus(true);
        if (typeof loadAccountsManager === 'function') loadAccountsManager(true);
        if (typeof isSecretAvatarEnabled === 'function' && isSecretAvatarEnabled()) {
          refreshActiveAccountMascot(true);
        }
      } catch (_) {}
      return resp;
    } finally {
      _mascotActiveJobs = Math.max(0, _mascotActiveJobs - 1);
      if (_mascotActiveJobs === 0) {
        if (ok) {
          setMuseMascotState('celebrate');
          _mascotCelebrateTimer = setTimeout(() => {
            _mascotCelebrateTimer = null;
            if (_mascotActiveJobs === 0) {
              setMuseMascotState('idle');
            }
          }, 4500);
        } else {
          setMuseMascotState('idle');
        }
      }
    }
  };

  let _secretKeyBuf = '';
  let _secretKeyTs = 0;
  document.addEventListener('keydown', (ev) => {
    if (state.currentTab !== 'accounts') {
      _secretKeyBuf = '';
      return;
    }
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const activeEl = document.activeElement;
    if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT' || activeEl.isContentEditable)) {
      return;
    }
    if (!ev.key || ev.key.length !== 1) return;
    const now = Date.now();
    if (now - _secretKeyTs > 2500) {
      _secretKeyBuf = '';
    }
    _secretKeyTs = now;
    _secretKeyBuf = (_secretKeyBuf + ev.key.toLowerCase()).slice(-7);
    if (_secretKeyBuf === 'haizuka') {
      _secretKeyBuf = '';
      const panel = document.getElementById('accounts-secret-settings');
      const toggleEl = document.getElementById('toggle-secret-avatar-enabled');
      if (toggleEl) toggleEl.checked = isSecretAvatarEnabled();
      if (panel) {
        panel.classList.remove('hidden');
        if (window.lucide) lucide.createIcons();
        panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      showToast('Đã mở cài đặt ẩn!', 'success');
    }
  });

  document.addEventListener('DOMContentLoaded', () => {
    applySecretAvatarVisibility();
    setInterval(() => {
      if (isSecretAvatarEnabled()) refreshActiveAccountMascot(true);
    }, 60000);
    const wrap = document.getElementById('sidebar-mascot-wrap');
    if (wrap) {
      wrap.addEventListener('dblclick', (ev) => {
        ev.stopPropagation();
        if (_mascotCelebrateTimer) clearTimeout(_mascotCelebrateTimer);
        setMuseMascotState('levelup');
        _mascotCelebrateTimer = setTimeout(() => {
          _mascotCelebrateTimer = null;
          if (_mascotActiveJobs === 0) setMuseMascotState('idle');
        }, 4000);
      });
    }
  });
})();

// ==================== ACTIVITY LOG TAB (LAZY SCROLL + FILTERS) ====================
const _logState = {
  items: [],
  offset: 0,
  limit: 25,
  total: 0,
  hasMore: false,
  loading: false,
  observer: null,
  searchTimer: null,
};

function _formatLogTimestamp(ts, isoStr) {
  try {
    const dt = typeof ts === 'number' && ts > 0 ? new Date(ts * 1000) : new Date(isoStr);
    if (!isNaN(dt.getTime())) {
      return dt.toLocaleString('vi-VN', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    }
  } catch (_) {}
  return isoStr || '—';
}

function _formatLogDuration(ms) {
  const n = Number(ms) || 0;
  if (n <= 0) return '';
  if (n < 1000) return `${n}ms`;
  return `${(n / 1000).toFixed(1)}s`;
}

function initLogLazyScroll() {
  const container = document.getElementById('log-list-scroll');
  const sentinel = document.getElementById('log-scroll-sentinel');
  if (!container || !sentinel || _logState.observer) return;

  if ('IntersectionObserver' in window) {
    _logState.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && _logState.hasMore && !_logState.loading) {
            loadActivityLogs(false);
          }
        }
      },
      { root: container, rootMargin: '120px', threshold: 0.05 }
    );
    _logState.observer.observe(sentinel);
  }

  container.addEventListener('scroll', () => {
    if (!_logState.hasMore || _logState.loading) return;
    if (container.scrollTop + container.clientHeight >= container.scrollHeight - 100) {
      loadActivityLogs(false);
    }
  });
}

function onLogFilterChange() {
  loadActivityLogs(true);
}

function onLogFilterSearchInput() {
  if (_logState.searchTimer) clearTimeout(_logState.searchTimer);
  _logState.searchTimer = setTimeout(() => {
    loadActivityLogs(true);
  }, 260);
}

function _updateLogAccountOptions(accounts) {
  const sel = document.getElementById('log-filter-account');
  if (!sel || !Array.isArray(accounts)) return;
  const current = sel.value;
  const options = ['<option value="">Tất cả tài khoản</option>'];
  for (const acc of accounts) {
    const id = escapeHtml(acc.id || '');
    const email = escapeHtml(acc.email || acc.id || '');
    if (!id) continue;
    options.push(`<option value="${id}">${email}</option>`);
  }
  sel.innerHTML = options.join('');
  if (current) sel.value = current;
}

function _renderLogItemHtml(item) {
  const isOk = item.status === 'success';
  const statusBadge = isOk
    ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-semibold whitespace-nowrap">✓ Hoàn thành</span>'
    : '<span class="text-[10px] px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/30 font-semibold whitespace-nowrap">✕ Thất bại</span>';
  const failoverBadge = item.failover_used
    ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 font-semibold whitespace-nowrap">Đổi acc dự phòng</span>'
    : '';
  const durStr = _formatLogDuration(item.duration_ms);
  const timeStr = _formatLogTimestamp(item.ts, item.created_at);
  const accLabel = escapeHtml(item.account_email || item.account_id || '—');
  const actLabel = escapeHtml(item.action_label || item.action_type || 'Tác vụ');
  const projHtml = item.project_name
    ? `<span class="text-[10px] px-2 py-0.5 rounded bg-sky-500/10 text-sky-300 border border-sky-500/20 truncate max-w-[180px]" title="${escapeHtml(item.project_name)}">${escapeHtml(item.project_name)}</span>`
    : '';
  const summaryHtml = item.summary
    ? `<div class="text-xs text-slate-300 mt-1.5 line-clamp-2 break-words">${escapeHtml(item.summary)}</div>`
    : '';
  const errorHtml = (!isOk && item.error)
    ? `<div class="mt-1.5 px-2.5 py-1.5 rounded-lg bg-rose-500/10 border border-rose-500/25 text-[11px] text-rose-300 break-words">${escapeHtml(item.error)}</div>`
    : '';

  let mediaHtml = '';
  if (Array.isArray(item.output_urls) && item.output_urls.length > 0) {
    const links = item.output_urls.slice(0, 3).map((u, i) => {
      const safeUrl = escapeHtml(u);
      const isVid = /\.mp4(\?|$)/i.test(u);
      return `<a href="${safeUrl}" target="_blank" class="text-[11px] px-2 py-1 rounded bg-[#2d2d2d] hover:bg-[#37373d] border border-[#3c3c3c] text-sky-300 inline-flex items-center space-x-1 transition"><span>${isVid ? '▶ Video' : '🖼 Ảnh'} #${i + 1}</span></a>`;
    }).join('');
    mediaHtml = `<div class="mt-2 flex flex-wrap gap-1.5">${links}</div>`;
  }

  return `
    <div class="p-3 rounded-xl bg-[#1e1e1e] border ${isOk ? 'border-[#333333]' : 'border-rose-500/30'} hover:border-[#444444] transition">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-1.5 min-w-0">
          ${statusBadge}
          ${failoverBadge}
          <span class="text-[11px] font-bold text-white px-2 py-0.5 rounded bg-[#252526] border border-[#3c3c3c]">${actLabel}</span>
          <span class="text-[11px] text-cyan-300 font-semibold truncate max-w-[220px]" title="${accLabel}">${accLabel}</span>
          ${projHtml}
        </div>
        <div class="flex items-center gap-2 text-[10px] text-slate-400 shrink-0">
          ${durStr ? `<span class="px-1.5 py-0.5 rounded bg-[#252526] text-slate-300">${durStr}</span>` : ''}
          <span>${escapeHtml(timeStr)}</span>
        </div>
      </div>
      ${summaryHtml}
      ${errorHtml}
      ${mediaHtml}
    </div>
  `;
}

function renderActivityLogList(append = false, newItems = []) {
  const box = document.getElementById('log-list-items');
  const sentinel = document.getElementById('log-scroll-sentinel');
  if (!box) return;

  if (!append) {
    if (_logState.items.length === 0) {
      box.innerHTML = `
        <div class="py-12 text-center text-xs text-slate-400 border border-dashed border-[#3c3c3c] rounded-xl">
          Chưa có bản ghi log nào phù hợp bộ lọc.
        </div>`;
    } else {
      box.innerHTML = _logState.items.map(_renderLogItemHtml).join('');
    }
  } else if (newItems.length > 0) {
    box.insertAdjacentHTML('beforeend', newItems.map(_renderLogItemHtml).join(''));
  }

  if (sentinel) {
    if (_logState.loading) {
      sentinel.innerText = 'Đang tải thêm log...';
    } else if (_logState.hasMore) {
      sentinel.innerText = `Cuộn xuống để tải thêm (${_logState.items.length}/${_logState.total})...`;
    } else if (_logState.total > 0) {
      sentinel.innerText = `Đã hiển thị toàn bộ ${_logState.total} bản ghi`;
    } else {
      sentinel.innerText = '';
    }
  }
}

async function loadActivityLogs(reset = false) {
  initLogLazyScroll();
  if (_logState.loading) return;
  if (reset) {
    _logState.offset = 0;
    _logState.items = [];
    _logState.hasMore = false;
  }

  _logState.loading = true;
  const sentinel = document.getElementById('log-scroll-sentinel');
  if (sentinel) sentinel.innerText = 'Đang tải log...';

  const q = document.getElementById('log-filter-q')?.value || '';
  const accountId = document.getElementById('log-filter-account')?.value || '';
  const actionType = document.getElementById('log-filter-type')?.value || '';
  const status = document.getElementById('log-filter-status')?.value || '';

  const params = new URLSearchParams({
    offset: String(_logState.offset),
    limit: String(_logState.limit),
  });
  if (q.trim()) params.set('q', q.trim());
  if (accountId) params.set('account_id', accountId);
  if (actionType) params.set('action_type', actionType);
  if (status) params.set('status', status);

  try {
    const res = await fetch(`/api/logs?${params.toString()}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Không thể tải log.');

    const incoming = Array.isArray(data.items) ? data.items : [];
    if (reset) {
      _logState.items = incoming;
    } else {
      _logState.items = _logState.items.concat(incoming);
    }
    _logState.offset = _logState.items.length;
    _logState.total = Number(data.total) || 0;
    _logState.hasMore = Boolean(data.has_more);

    if (data.stats) {
      const elTotal = document.getElementById('log-stat-total');
      const elOk = document.getElementById('log-stat-success');
      const elFail = document.getElementById('log-stat-failed');
      if (elTotal) elTotal.innerText = `Tổng: ${data.stats.total || 0}`;
      if (elOk) elOk.innerText = `Hoàn thành: ${data.stats.success || 0}`;
      if (elFail) elFail.innerText = `Thất bại: ${data.stats.failed || 0}`;
    }
    _updateLogAccountOptions(data.accounts);

    _logState.loading = false;
    renderActivityLogList(!reset, incoming);
  } catch (err) {
    _logState.loading = false;
    if (sentinel) sentinel.innerText = 'Lỗi tải log: ' + (err.message || err);
  }
}

async function clearActivityLogs() {
  try {
    const res = await fetch('/api/logs', { method: 'DELETE' });
    if (!res.ok) throw new Error('Không thể xóa log.');
    if (typeof showToast === 'function') showToast('Đã xóa toàn bộ log lịch sử.', 'success');
    loadActivityLogs(true);
  } catch (err) {
    if (typeof showToast === 'function') showToast(err.message || 'Lỗi xóa log', 'error');
  }
}
