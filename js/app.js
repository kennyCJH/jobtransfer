/* ==========================================================================
   校園交接通 v2.0 — 應用主控制器 (js/app.js)
   串接 HandoverTemplates、HandoverStore、HandoverAPI 與 HandoverUI。
   支援帳號登入登出、雙重身份跨處室切換、監交核閱與系統管理中心。
   ========================================================================== */
(function (root) {
  'use strict';

  var MAX_IMPORT_BYTES = 20 * 1024 * 1024;
  var MAX_SMART_UPLOAD_BYTES = 20 * 1024 * 1024;

  function readFileAsBase64(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var result = typeof reader.result === 'string' ? reader.result : '';
        var commaIdx = result.indexOf(',');
        var base64 = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
        resolve(base64);
      };
      reader.onerror = function () {
        reject(new Error('讀取檔案「' + (file && file.name ? file.name : '') + '」失敗。'));
      };
      reader.readAsDataURL(file);
    });
  }

  function sanitizeFilenamePart(text, fallback) {
    var cleaned = String(text || '')
      .trim()
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .slice(0, 32);
    return cleaned || fallback;
  }

  function formatNowTime() {
    var d = new Date();
    var pad = function (n) {
      return n < 10 ? '0' + n : String(n);
    };
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function formatTodayDate() {
    var d = new Date();
    var pad = function (n) {
      return n < 10 ? '0' + n : String(n);
    };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function downloadTextFile(filename, content, mimeType) {
    var blob = new Blob([content], { type: mimeType || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  function fallbackCopyText(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (_err) {
      ok = false;
    }
    document.body.removeChild(ta);
    if (!ok) {
      throw new Error('無法自動複製，請改用「下載文字摘要 (.md)」');
    }
  }

  function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).catch(function () {
        return fallbackCopyText(text);
      });
    }
    return Promise.resolve().then(function () {
      return fallbackCopyText(text);
    });
  }

  function initApp() {
    var templatesApi = root.HandoverTemplates;
    var store = root.HandoverStore;
    var api = root.HandoverAPI;
    var ui = root.HandoverUI;

    if (!templatesApi || !store || !api || !ui) {
      // eslint-disable-next-line no-console
      console.error('校園交接通初始化失敗：缺少必要的模組檔案。');
      return;
    }

    var labels = {
      STATUS_LABELS: templatesApi.STATUS_LABELS || { todo: '待處理', doing: '交接中', done: '已完成' },
      PRIORITY_LABELS: templatesApi.PRIORITY_LABELS || { high: '必做急件', normal: '一般事項', low: '參考資訊' }
    };

    // 應用程式狀態
    var workspace = null; // { user, school, departments, unitsSummary, usersDirectory, permissions, roleLabels }
    var adminUsers = [];
    var currentView = 'overview'; // 'overview' | 'unit' | 'admin' | 'empty'
    var currentUnitId = null;
    var currentUnit = null;
    var currentUnitStats = null;
    var currentUnitPerms = { canEdit: false, canReview: false };
    var activeTab = 'tasks';
    var activeAdminTab = 'users';
    var pendingCandidates = [];
    var parsedFileSummaries = [];
    var isParsingFiles = false;
    var filters = {
      keyword: '',
      category: '',
      status: '',
      priority: ''
    };

    // 初始化靜態下拉選單（篩選與任務彈窗）
    ui.populateSelectOptions(document.getElementById('filter-category'), templatesApi.CATEGORIES, null, '全部分類');
    ui.populateSelectOptions(document.getElementById('filter-status'), templatesApi.STATUSES, labels.STATUS_LABELS, '全部狀態');
    ui.populateSelectOptions(document.getElementById('filter-priority'), templatesApi.PRIORITIES, labels.PRIORITY_LABELS, '全部優先級');
    ui.populateSelectOptions(document.getElementById('task-category'), templatesApi.CATEGORIES, null, null);
    ui.populateSelectOptions(document.getElementById('task-priority'), templatesApi.PRIORITIES, labels.PRIORITY_LABELS, null);
    ui.populateSelectOptions(document.getElementById('task-status'), templatesApi.STATUSES, labels.STATUS_LABELS, null);

    // ------------------------------------------------------------------------
    // 共用輔助函式
    // ------------------------------------------------------------------------
    function updateSyncStatus(text) {
      var el = document.getElementById('sync-status');
      if (!el) return;
      if (text) {
        el.textContent = text;
        return;
      }
      if (api.isStaticDemoMode && api.isStaticDemoMode()) {
        el.textContent = '💾 瀏覽器本機儲存 ' + formatNowTime();
      } else {
        el.textContent = '☁️ 已同步 ' + formatNowTime();
      }
    }

    function openModal(id) {
      var el = document.getElementById(id);
      if (el) el.hidden = false;
    }

    function closeModal(id) {
      var el = document.getElementById(id);
      if (el) el.hidden = true;
    }

    function closeAllModals() {
      ['modal-task', 'modal-change-password', 'modal-admin-user', 'modal-admin-reset-pwd', 'modal-admin-unit'].forEach(closeModal);
    }

    function closeMobileSidebar() {
      var sidebar = document.getElementById('app-sidebar');
      var backdrop = document.getElementById('sidebar-backdrop');
      var btn = document.getElementById('btn-mobile-sidebar');
      if (sidebar) sidebar.classList.remove('open');
      if (backdrop) backdrop.hidden = true;
      if (btn) btn.setAttribute('aria-expanded', 'false');
    }

    function toggleMobileSidebar() {
      var sidebar = document.getElementById('app-sidebar');
      var backdrop = document.getElementById('sidebar-backdrop');
      var btn = document.getElementById('btn-mobile-sidebar');
      if (!sidebar) return;
      var willOpen = !sidebar.classList.contains('open');
      sidebar.classList.toggle('open', willOpen);
      if (backdrop) backdrop.hidden = !willOpen;
      if (btn) btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    }

    function resetFilters() {
      filters.keyword = '';
      filters.category = '';
      filters.status = '';
      filters.priority = '';
      ['filter-keyword', 'filter-category', 'filter-status', 'filter-priority'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.value = '';
      });
    }

    function clearPendingPreview() {
      pendingCandidates = [];
      parsedFileSummaries = [];
      var previewSection = document.getElementById('file-preview-section');
      if (previewSection) previewSection.hidden = true;
      var progressEl = document.getElementById('file-parse-progress');
      if (progressEl) {
        progressEl.hidden = true;
        progressEl.textContent = '';
      }
    }

    function renderFilePreview() {
      var previewSection = document.getElementById('file-preview-section');
      if (!previewSection) return;
      if (!currentUnitPerms.canEdit || pendingCandidates.length === 0) {
        previewSection.hidden = true;
        return;
      }
      previewSection.hidden = false;
      ui.renderParsedPreviewList(
        document.getElementById('file-preview-list'),
        document.getElementById('file-preview-summary'),
        document.getElementById('btn-commit-batch-tasks'),
        pendingCandidates,
        parsedFileSummaries,
        templatesApi.CATEGORIES,
        labels.PRIORITY_LABELS
      );
    }

    function updatePreviewCommitCount() {
      var commitBtn = document.getElementById('btn-commit-batch-tasks');
      if (!commitBtn) return;
      var count = pendingCandidates.filter(function (c) {
        return c && c.selected;
      }).length;
      commitBtn.textContent = '✅ 一鍵加入交接清冊（已選 ' + count + ' 筆）';
      commitBtn.disabled = count === 0;
    }

    function showLoginScreen(errMessage) {
      workspace = null;
      currentUnitId = null;
      currentUnit = null;
      adminUsers = [];
      clearPendingPreview();
      resetFilters();
      switchUnitTab('tasks');
      var metaBodyEl = document.getElementById('meta-form-body');
      var metaToggleEl = document.getElementById('btn-toggle-meta');
      if (metaBodyEl) metaBodyEl.hidden = false;
      if (metaToggleEl) {
        metaToggleEl.setAttribute('aria-expanded', 'true');
        metaToggleEl.textContent = '收合資料';
      }
      closeAllModals();
      closeMobileSidebar();

      document.getElementById('app-view').hidden = true;
      document.getElementById('login-view').hidden = false;

      var errBox = document.getElementById('login-error');
      if (errBox) {
        if (errMessage) {
          errBox.textContent = errMessage;
          errBox.hidden = false;
        } else {
          errBox.hidden = true;
          errBox.textContent = '';
        }
      }
    }

    function showAppScreen() {
      document.getElementById('login-view').hidden = true;
      document.getElementById('app-view').hidden = false;
    }

    function switchWorkspaceView(viewName) {
      currentView = viewName;
      document.getElementById('view-overview').hidden = viewName !== 'overview';
      document.getElementById('view-unit').hidden = viewName !== 'unit';
      document.getElementById('view-admin').hidden = viewName !== 'admin';
      document.getElementById('view-empty-access').hidden = viewName !== 'empty';

      var btnOverview = document.getElementById('nav-btn-overview');
      var btnAdmin = document.getElementById('nav-btn-admin');
      if (btnOverview) btnOverview.classList.toggle('active', viewName === 'overview');
      if (btnAdmin) btnAdmin.classList.toggle('active', viewName === 'admin');

      if (viewName !== 'unit') {
        renderSidebar();
      }
      closeMobileSidebar();
    }

    function switchUnitTab(tabName) {
      activeTab = tabName;
      document.querySelectorAll('.tab-btn').forEach(function (btn) {
        var isTarget = btn.getAttribute('data-tab') === tabName;
        btn.classList.toggle('active', isTarget);
        btn.setAttribute('aria-selected', isTarget ? 'true' : 'false');
      });
      document.querySelectorAll('.tab-panel').forEach(function (panel) {
        var isTarget = panel.id === 'panel-' + tabName;
        panel.hidden = !isTarget;
        panel.classList.toggle('active', isTarget);
      });
    }

    function switchAdminTab(tabName) {
      activeAdminTab = tabName;
      document.querySelectorAll('.admin-subtab-btn').forEach(function (btn) {
        var isTarget = btn.getAttribute('data-admin-tab') === tabName;
        btn.classList.toggle('active', isTarget);
        btn.setAttribute('aria-selected', isTarget ? 'true' : 'false');
      });
      document.getElementById('admin-panel-users').hidden = tabName !== 'users';
      document.getElementById('admin-panel-org').hidden = tabName !== 'org';
    }

    function findDeptById(deptId) {
      if (!workspace || !Array.isArray(workspace.departments)) return null;
      return workspace.departments.find(function (d) {
        return d.id === deptId;
      }) || null;
    }

    function renderHeaderAndNav() {
      if (!workspace) return;
      var school = workspace.school || {};
      var user = workspace.user || {};
      var perms = workspace.permissions || {};

      document.getElementById('header-school-name').textContent = school.name || '校園交接通';
      document.getElementById('header-academic-year').textContent = school.academicYear || '';
      document.getElementById('header-user-name').textContent = user.displayName || user.username || '';

      ui.renderUserIdentityBadges(
        document.getElementById('header-identities'),
        user.identities || [],
        workspace.departments || [],
        workspace.unitsSummary || [],
        workspace.roleLabels
      );

      var btnOverview = document.getElementById('nav-btn-overview');
      var btnAdmin = document.getElementById('nav-btn-admin');
      if (btnOverview) btnOverview.hidden = !perms.canViewSchoolOverview;
      if (btnAdmin) btnAdmin.hidden = !perms.canManageSystem;

      var visibleCountEl = document.getElementById('sidebar-visible-count');
      if (visibleCountEl) {
        visibleCountEl.textContent = (workspace.unitsSummary || []).length + ' 組';
      }
    }

    function renderSidebar() {
      if (!workspace) return;
      ui.renderSidebarDeptTree(
        document.getElementById('sidebar-dept-tree'),
        workspace.departments || [],
        workspace.unitsSummary || [],
        currentView === 'unit' ? currentUnitId : null
      );
    }

    function renderOverview() {
      if (!workspace) return;
      var titleEl = document.getElementById('overview-title');
      if (titleEl) {
        var isFullSchool = (workspace.user && workspace.user.identities || []).some(function (i) {
          return i.role === 'admin' || i.role === 'principal';
        });
        titleEl.textContent = isFullSchool
          ? '📊 全校業務交接進度總覽'
          : '📊 本處室業務交接進度總覽';
      }
      ui.renderSchoolOverview(
        document.getElementById('overview-kpi-grid'),
        document.getElementById('overview-dept-groups'),
        workspace.departments || [],
        workspace.unitsSummary || []
      );
    }

    function renderCurrentUnit() {
      if (!currentUnit || !workspace) return;
      var dept = findDeptById(currentUnit.departmentId);
      var stats = currentUnitStats || store.computeStats(currentUnit);
      var sortedCalendar = store.sortCalendarByAcademicYear(currentUnit.calendar || []);

      ui.renderUnitMetaForm(
        currentUnit,
        dept,
        workspace.usersDirectory || [],
        currentUnitPerms.canEdit
      );
      ui.renderReviewSection(currentUnit, currentUnitPerms.canReview);
      ui.renderDashboard(currentUnit, stats);

      var filteredTasks = store.filterTasks(currentUnit.tasks || [], filters);
      ui.renderTaskList(
        document.getElementById('task-list'),
        document.getElementById('tasks-filter-hint'),
        filteredTasks,
        (currentUnit.tasks || []).length,
        labels
      );

      ui.renderCalendarList(document.getElementById('calendar-list'), sortedCalendar);
      ui.renderAssetList(document.getElementById('asset-list'), currentUnit.assets || []);
      ui.renderContactList(document.getElementById('contact-list'), currentUnit.contacts || []);
      ui.renderPrintSheet(
        document.getElementById('print-sheet'),
        currentUnit,
        workspace.school,
        dept,
        stats,
        labels,
        sortedCalendar
      );

      // v2.1 上傳辨識區權限控制與本組參考附件渲染
      var uploadControls = document.getElementById('file-upload-controls');
      if (uploadControls) uploadControls.hidden = !currentUnitPerms.canEdit;
      var jumpUploadBtn = document.getElementById('btn-jump-smart-upload');
      if (jumpUploadBtn) jumpUploadBtn.hidden = !currentUnitPerms.canEdit;
      var addTaskBtn = document.getElementById('btn-add-task');
      if (addTaskBtn) addTaskBtn.hidden = !currentUnitPerms.canEdit;

      renderFilePreview();
      ui.renderUnitAttachments(
        document.getElementById('unit-attachments-list'),
        document.getElementById('unit-attachments-count'),
        currentUnit.attachments || [],
        currentUnit.id,
        currentUnitPerms.canEdit,
        api.getAttachmentDownloadUrl
      );
    }

    function syncUnitIntoWorkspaceSummary(unit, stats) {
      if (!workspace || !Array.isArray(workspace.unitsSummary) || !unit) return;
      var meta = unit.meta || {};
      workspace.unitsSummary = workspace.unitsSummary.map(function (item) {
        if (item.id !== unit.id) return item;
        return Object.assign({}, item, {
          name: unit.name,
          description: unit.description || '',
          meta: Object.assign({}, item.meta || {}, {
            roleName: meta.roleName || unit.name,
            outgoingUserId: meta.outgoingUserId || null,
            incomingUserId: meta.incomingUserId || null,
            outgoingPerson: meta.outgoingPerson || '',
            incomingPerson: meta.incomingPerson || '',
            handoverDate: meta.handoverDate || '',
            reviewStatus: meta.reviewStatus || 'pending',
            reviewNote: meta.reviewNote || '',
            reviewedBy: meta.reviewedBy || '',
            reviewedAt: meta.reviewedAt || ''
          }),
          stats: stats || item.stats,
          updatedAt: unit.updatedAt || item.updatedAt
        });
      });
      renderSidebar();
      if (workspace.permissions && workspace.permissions.canViewSchoolOverview) {
        renderOverview();
      }
    }

    function applyUnitResponse(res, toastMsg, toastType) {
      if (!res || !res.unit) return;
      currentUnit = res.unit;
      currentUnitStats = res.stats || store.computeStats(res.unit);
      syncUnitIntoWorkspaceSummary(currentUnit, currentUnitStats);
      renderCurrentUnit();
      updateSyncStatus('☁️ 已同步 ' + formatNowTime());
      if (toastMsg) {
        ui.showToast(toastMsg, toastType || 'success');
      }
    }

    // ------------------------------------------------------------------------
    // 載入工作台與切換組別
    // ------------------------------------------------------------------------
    function loadWorkspace(options) {
      var opts = options || {};
      return api.getWorkspace().then(function (data) {
        workspace = data;
        showAppScreen();
        renderHeaderAndNav();
        renderSidebar();
        updateSyncStatus('☁️ 已同步 ' + formatNowTime());

        if (workspace.permissions && workspace.permissions.canViewSchoolOverview) {
          renderOverview();
        }

        // 決定目標視圖
        if (
          (opts.targetView === 'admin' || (opts.keepView && currentView === 'admin')) &&
          workspace.permissions.canManageSystem
        ) {
          renderAdminView();
          switchWorkspaceView('admin');
          return;
        }

        if (opts.unitId) {
          return selectUnit(opts.unitId);
        }

        if (opts.keepView && currentView === 'unit' && currentUnitId) {
          var stillVisible = (workspace.unitsSummary || []).some(function (u) {
            return u.id === currentUnitId;
          });
          if (stillVisible) {
            return selectUnit(currentUnitId);
          }
        }

        if (workspace.permissions && workspace.permissions.canViewSchoolOverview) {
          switchWorkspaceView('overview');
          return;
        }

        if (workspace.unitsSummary && workspace.unitsSummary.length > 0) {
          return selectUnit(workspace.unitsSummary[0].id);
        }

        switchWorkspaceView('empty');
      });
    }

    function selectUnit(unitId) {
      if (!unitId) return Promise.resolve();
      resetFilters();
      clearPendingPreview();
      return api
        .getUnit(unitId)
        .then(function (data) {
          currentUnitId = data.unit.id;
          currentUnit = data.unit;
          currentUnitStats = data.stats;
          currentUnitPerms = data.permissions || { canEdit: true, canReview: false };
          switchWorkspaceView('unit');
          renderSidebar();
          renderCurrentUnit();
          updateSyncStatus('☁️ 已同步 ' + formatNowTime());
        })
        .catch(function (err) {
          ui.showToast(err.message || '載入組別資料失敗。', 'error');
        });
    }

    // ------------------------------------------------------------------------
    // 系統管理中心邏輯（僅系統管理者）
    // ------------------------------------------------------------------------
    function loadAdminUsers() {
      return api.listUsers().then(function (res) {
        adminUsers = Array.isArray(res.users) ? res.users : [];
        ui.renderAdminUsersTable(
          document.getElementById('admin-users-tbody'),
          adminUsers,
          (workspace && workspace.departments) || [],
          (workspace && workspace.unitsSummary) || [],
          workspace && workspace.roleLabels
        );
      });
    }

    function renderAdminView() {
      if (!workspace || !workspace.permissions || !workspace.permissions.canManageSystem) return;
      var school = workspace.school || {};
      document.getElementById('admin-school-name').value = school.name || '';
      document.getElementById('admin-school-year').value = school.academicYear || '';

      ui.renderAdminOrgDepts(
        document.getElementById('admin-org-depts'),
        workspace.departments || [],
        workspace.unitsSummary || []
      );
      loadAdminUsers().catch(function (err) {
        ui.showToast(err.message || '讀取帳號清單失敗。', 'error');
      });
    }

    function populateDeptSelect(selectEl, selectedDeptId) {
      if (!selectEl || !workspace) return;
      var depts = (workspace.departments || []).slice().sort(function (a, b) {
        return (Number(a.order) || 0) - (Number(b.order) || 0);
      });
      selectEl.innerHTML = depts
        .map(function (d) {
          var sel = d.id === selectedDeptId ? ' selected' : '';
          return '<option value="' + store.escapeHtml(d.id) + '"' + sel + '>' + store.escapeHtml((d.icon || '') + ' ' + d.name) + '</option>';
        })
        .join('');
    }

    function populateUnitsForDept(selectEl, deptId, selectedUnitId) {
      if (!selectEl || !workspace) return;
      var list = (workspace.unitsSummary || []).filter(function (u) {
        return u.departmentId === deptId;
      });
      if (list.length === 0) {
        selectEl.innerHTML = '<option value="">（此處室尚無組別）</option>';
        return;
      }
      selectEl.innerHTML = list
        .map(function (u) {
          var sel = u.id === selectedUnitId ? ' selected' : '';
          return '<option value="' + store.escapeHtml(u.id) + '"' + sel + '>' + store.escapeHtml(u.name) + '</option>';
        })
        .join('');
    }

    function syncIdentitySelectors(prefix, desiredDeptId, desiredUnitId) {
      var roleEl = document.getElementById(prefix + '-role');
      var deptWrap = document.getElementById(prefix + '-dept-wrap');
      var unitWrap = document.getElementById(prefix + '-unit-wrap');
      var deptEl = document.getElementById(prefix + '-dept');
      var unitEl = document.getElementById(prefix + '-unit');
      if (!roleEl || !deptEl || !unitEl) return;

      var role = roleEl.value;
      if (role === 'admin' || role === 'principal') {
        deptWrap.hidden = true;
        unitWrap.hidden = true;
        return;
      }

      deptWrap.hidden = false;
      var curDept = desiredDeptId || deptEl.value || (workspace && workspace.departments[0] && workspace.departments[0].id) || '';
      populateDeptSelect(deptEl, curDept);
      var effectiveDept = deptEl.value;

      if (role === 'director') {
        unitWrap.hidden = true;
        return;
      }

      unitWrap.hidden = false;
      populateUnitsForDept(unitEl, effectiveDept, desiredUnitId || unitEl.value);
    }

    function readIdentityFromForm(prefix) {
      var role = document.getElementById(prefix + '-role').value;
      if (role === 'admin' || role === 'principal') {
        return { role: role, departmentId: null, unitId: null };
      }
      var deptId = document.getElementById(prefix + '-dept').value || null;
      if (role === 'director') {
        return { role: role, departmentId: deptId, unitId: null };
      }
      var unitId = document.getElementById(prefix + '-unit').value || null;
      return { role: role, departmentId: deptId, unitId: unitId };
    }

    function openAdminUserModal(userObj) {
      var isEdit = Boolean(userObj);
      document.getElementById('modal-admin-user-title').textContent = isEdit
        ? '✏️ 編輯帳號與雙重身份'
        : '➕ 新增校內帳號';
      document.getElementById('admin-user-id').value = isEdit ? userObj.id : '';

      var usernameEl = document.getElementById('admin-user-username');
      usernameEl.value = isEdit ? userObj.username : '';
      usernameEl.disabled = isEdit;

      document.getElementById('admin-user-displayName').value = isEdit ? userObj.displayName : '';
      document.getElementById('admin-user-active').checked = isEdit ? Boolean(userObj.active) : true;

      var pwdWrap = document.getElementById('admin-user-password-wrap');
      var pwdInput = document.getElementById('admin-user-password');
      pwdWrap.hidden = isEdit;
      pwdInput.required = !isEdit;
      pwdInput.value = '';

      var ids = isEdit && Array.isArray(userObj.identities) ? userObj.identities : [];
      var id1 = ids[0] || { role: 'section_chief', departmentId: null, unitId: null };
      document.getElementById('id1-role').value = id1.role || 'section_chief';
      syncIdentitySelectors('id1', id1.departmentId, id1.unitId);

      var id2EnabledEl = document.getElementById('id2-enabled');
      var id2Wrap = document.getElementById('id2-fields-wrap');
      if (ids.length >= 2) {
        id2EnabledEl.checked = true;
        id2Wrap.hidden = false;
        document.getElementById('id2-role').value = ids[1].role || 'section_chief';
        syncIdentitySelectors('id2', ids[1].departmentId, ids[1].unitId);
      } else {
        id2EnabledEl.checked = false;
        id2Wrap.hidden = true;
        document.getElementById('id2-role').value = 'section_chief';
        syncIdentitySelectors('id2', null, null);
      }

      openModal('modal-admin-user');
    }

    function openAdminUnitModal(unitObj, defaultDeptId) {
      var isEdit = Boolean(unitObj);
      document.getElementById('modal-admin-unit-title').textContent = isEdit
        ? '✏️ 編輯組別／班級'
        : '➕ 新增組別／班級';
      document.getElementById('admin-unit-id').value = isEdit ? unitObj.id : '';
      populateDeptSelect(
        document.getElementById('admin-unit-dept'),
        isEdit ? unitObj.departmentId : defaultDeptId
      );
      document.getElementById('admin-unit-name').value = isEdit ? unitObj.name : '';
      document.getElementById('admin-unit-desc').value = isEdit ? (unitObj.description || '') : '';
      document.getElementById('admin-unit-preset-wrap').hidden = isEdit;
      document.getElementById('admin-unit-preset').checked = true;
      openModal('modal-admin-unit');
    }

    // ------------------------------------------------------------------------
    // 事件綁定
    // ------------------------------------------------------------------------

    // 401 全域逾時處理
    api.setUnauthorizedHandler(function (msg) {
      showLoginScreen(msg);
      ui.showToast(msg, 'warning');
    });

    // 登入頁：點選示範帳號速查卡自動填入
    document.getElementById('demo-accounts-list').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action="fill-demo"]');
      if (!btn) return;
      document.getElementById('login-username').value = btn.getAttribute('data-username') || '';
      document.getElementById('login-password').value = btn.getAttribute('data-password') || '';
      document.getElementById('login-error').hidden = true;
      document.getElementById('btn-login-submit').focus();
      ui.showToast('已帶入示範帳號，按下「登入校園交接通」即可體驗！', 'info');
    });

    // 登入送出
    document.getElementById('form-login').addEventListener('submit', function (e) {
      e.preventDefault();
      var username = document.getElementById('login-username').value.trim();
      var password = document.getElementById('login-password').value;
      var errBox = document.getElementById('login-error');
      var submitBtn = document.getElementById('btn-login-submit');

      errBox.hidden = true;
      submitBtn.disabled = true;

      api
        .login(username, password)
        .then(function () {
          document.getElementById('login-password').value = '';
          return loadWorkspace();
        })
        .then(function () {
          ui.showToast('歡迎回來！已依您的職務身份載入專屬交接工作台。', 'success');
        })
        .catch(function (err) {
          errBox.textContent = err.message || '登入失敗，請確認帳號與密碼。';
          errBox.hidden = false;
        })
        .finally(function () {
          submitBtn.disabled = false;
        });
    });

    // 登出
    document.getElementById('btn-logout').addEventListener('click', function () {
      api
        .logout()
        .catch(function () {
          return null;
        })
        .finally(function () {
          showLoginScreen('');
          ui.showToast('您已安全登出校園交接通。', 'info');
        });
    });

    // 自行修改密碼
    document.getElementById('btn-open-change-password').addEventListener('click', function () {
      document.getElementById('form-change-password').reset();
      openModal('modal-change-password');
    });

    document.getElementById('form-change-password').addEventListener('submit', function (e) {
      e.preventDefault();
      var oldPwd = document.getElementById('chpwd-old').value;
      var newPwd = document.getElementById('chpwd-new').value;
      var confirmPwd = document.getElementById('chpwd-confirm').value;

      if (newPwd.length < 6) {
        ui.showToast('新密碼長度至少需要 6 個字元。', 'warning');
        return;
      }
      if (newPwd !== confirmPwd) {
        ui.showToast('兩次輸入的新密碼不一致，請重新確認。', 'warning');
        return;
      }

      api
        .changePassword(oldPwd, newPwd)
        .then(function (res) {
          closeModal('modal-change-password');
          ui.showToast((res && res.message) || '密碼已成功更新！', 'success');
        })
        .catch(function (err) {
          ui.showToast(err.message || '修改密碼失敗。', 'error');
        });
    });

    // 手機側邊欄抽屜切換
    document.getElementById('btn-mobile-sidebar').addEventListener('click', toggleMobileSidebar);
    document.getElementById('sidebar-backdrop').addEventListener('click', closeMobileSidebar);

    // 側邊欄視角捷徑切換（總覽 / 系統管理）
    document.getElementById('nav-btn-overview').addEventListener('click', function () {
      loadWorkspace().then(function () {
        switchWorkspaceView('overview');
      }).catch(function (err) {
        ui.showToast(err.message || '重新載入總覽失敗。', 'error');
      });
    });

    document.getElementById('nav-btn-admin').addEventListener('click', function () {
      loadWorkspace({ keepView: false, targetView: 'admin' }).catch(function (err) {
        ui.showToast(err.message || '載入系統管理中心失敗。', 'error');
      });
    });

    document.getElementById('btn-refresh-overview').addEventListener('click', function () {
      loadWorkspace().then(function () {
        switchWorkspaceView('overview');
        ui.showToast('已更新全校／處室最新交接進度！', 'success');
      }).catch(function (err) {
        ui.showToast(err.message || '更新失敗。', 'error');
      });
    });

    // 側邊欄與總覽卡片選擇組別（事件委派）
    ['sidebar-dept-tree', 'overview-dept-groups'].forEach(function (containerId) {
      var el = document.getElementById(containerId);
      if (!el) return;
      el.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-action="select-unit"]');
        if (!btn) return;
        var uid = btn.getAttribute('data-unit-id');
        if (uid) selectUnit(uid);
      });
    });

    // 單組基本資料表單：收合、選帳號自動帶入姓名、儲存
    var btnToggleMeta = document.getElementById('btn-toggle-meta');
    var metaFormBody = document.getElementById('meta-form-body');
    btnToggleMeta.addEventListener('click', function () {
      var willHide = !metaFormBody.hidden;
      metaFormBody.hidden = willHide;
      btnToggleMeta.setAttribute('aria-expanded', willHide ? 'false' : 'true');
      btnToggleMeta.textContent = willHide ? '展開資料' : '收合資料';
    });

    ['outgoing', 'incoming'].forEach(function (dir) {
      var selectEl = document.getElementById('meta-' + dir + 'UserId');
      var nameEl = document.getElementById('meta-' + dir + 'Person');
      if (!selectEl || !nameEl) return;
      selectEl.addEventListener('change', function () {
        var uid = selectEl.value;
        if (!uid || !workspace) return;
        var found = (workspace.usersDirectory || []).find(function (u) {
          return u.id === uid;
        });
        if (found) {
          nameEl.value = found.displayName || found.username;
        }
      });
    });

    document.getElementById('form-unit-meta').addEventListener('submit', function (e) {
      e.preventDefault();
      if (!currentUnitId) return;
      var patch = {
        roleName: document.getElementById('meta-roleName').value.trim(),
        outgoingUserId: document.getElementById('meta-outgoingUserId').value || null,
        outgoingPerson: document.getElementById('meta-outgoingPerson').value.trim(),
        incomingUserId: document.getElementById('meta-incomingUserId').value || null,
        incomingPerson: document.getElementById('meta-incomingPerson').value.trim(),
        handoverDate: document.getElementById('meta-handoverDate').value,
        notes: document.getElementById('meta-notes').value.trim()
      };

      api
        .updateUnitMeta(currentUnitId, patch)
        .then(function (res) {
          applyUnitResponse(res, '💾 本組基本資料與交接人員設定已儲存！', 'success');
        })
        .catch(function (err) {
          ui.showToast(err.message || '儲存基本資料失敗。', 'error');
        });
    });

    // 校長／主任監交核閱提交
    document.getElementById('form-unit-review').addEventListener('submit', function (e) {
      e.preventDefault();
      if (!currentUnitId) return;
      var payload = {
        reviewStatus: document.getElementById('review-status').value,
        reviewNote: document.getElementById('review-note').value.trim()
      };
      api
        .updateUnitReview(currentUnitId, payload)
        .then(function (res) {
          applyUnitResponse(res, '✍️ 已儲存監交核閱結果與批示！', 'success');
        })
        .catch(function (err) {
          ui.showToast(err.message || '儲存核閱結果失敗。', 'error');
        });
    });

    // 五大分頁切換
    document.querySelector('.tabs-nav').addEventListener('click', function (e) {
      var btn = e.target.closest('.tab-btn');
      if (!btn) return;
      var target = btn.getAttribute('data-tab');
      if (target && target !== activeTab) {
        switchUnitTab(target);
      }
    });

    // ------------------------------------------------------------------------
    // v2.1 個人處組檔案上傳自動辨識、預覽微調、批次入庫與附件刪除
    // ------------------------------------------------------------------------
    var btnToggleFileImport = document.getElementById('btn-toggle-file-import');
    var fileImportBody = document.getElementById('file-import-body');
    if (btnToggleFileImport && fileImportBody) {
      btnToggleFileImport.addEventListener('click', function () {
        var willHide = !fileImportBody.hidden;
        fileImportBody.hidden = willHide;
        btnToggleFileImport.setAttribute('aria-expanded', willHide ? 'false' : 'true');
        btnToggleFileImport.textContent = willHide ? '展開上傳區' : '收合上傳區';
      });
    }

    var smartFileInput = document.getElementById('input-smart-files');
    var dropzoneEl = document.getElementById('file-dropzone');

    function openSmartFilePicker() {
      if (!currentUnitId || !currentUnitPerms.canEdit) {
        ui.showToast('您目前為唯讀模式，無法上傳檔案至此組別。', 'warning');
        return;
      }
      if (isParsingFiles) {
        ui.showToast('正在辨識檔案中，請稍候完成後再選取新檔案。', 'info');
        return;
      }
      if (fileImportBody && fileImportBody.hidden) {
        fileImportBody.hidden = false;
        if (btnToggleFileImport) {
          btnToggleFileImport.setAttribute('aria-expanded', 'true');
          btnToggleFileImport.textContent = '收合上傳區';
        }
      }
      if (smartFileInput) smartFileInput.click();
    }

    var btnPickSmartFiles = document.getElementById('btn-pick-smart-files');
    if (btnPickSmartFiles) {
      btnPickSmartFiles.addEventListener('click', openSmartFilePicker);
    }

    var btnJumpSmartUpload = document.getElementById('btn-jump-smart-upload');
    if (btnJumpSmartUpload) {
      btnJumpSmartUpload.addEventListener('click', function () {
        var card = document.getElementById('file-import-card');
        if (card && typeof card.scrollIntoView === 'function') {
          card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        openSmartFilePicker();
      });
    }

    function handleSmartFilesSelected(fileList) {
      if (!currentUnitId || !currentUnitPerms.canEdit) return;
      var files = Array.prototype.slice.call(fileList || []);
      if (files.length === 0) return;

      var saveAttachment = Boolean(
        document.getElementById('chk-save-attachment') &&
          document.getElementById('chk-save-attachment').checked
      );
      var progressEl = document.getElementById('file-parse-progress');
      var targetUnitId = currentUnitId;
      isParsingFiles = true;

      var totalParsedTasks = 0;
      var successFiles = 0;
      var failedMessages = [];

      var chain = Promise.resolve();
      files.forEach(function (file, idx) {
        chain = chain.then(function () {
          // 若使用者中途切換組別或登出則停止處理
          if (currentUnitId !== targetUnitId) return;

          if (typeof file.size === 'number' && file.size > MAX_SMART_UPLOAD_BYTES) {
            failedMessages.push('「' + file.name + '」超過 20MB 上限，已略過');
            return;
          }

          if (progressEl) {
            progressEl.hidden = false;
            progressEl.textContent =
              '⏳ 正在校內本機辨識第 ' +
              (idx + 1) +
              ' / ' +
              files.length +
              ' 個檔案：' +
              file.name +
              '...';
          }

          return readFileAsBase64(file)
            .then(function (contentBase64) {
              return api.parseUnitFile(targetUnitId, {
                filename: file.name,
                mimeType: file.type || '',
                contentBase64: contentBase64,
                saveAttachment: saveAttachment
              });
            })
            .then(function (res) {
              if (currentUnitId !== targetUnitId) return;
              successFiles += 1;
              var pr = (res && res.parseResult) || {};
              var suggested = Array.isArray(pr.suggestedTasks) ? pr.suggestedTasks : [];

              suggested.forEach(function (t) {
                if (!t || !String(t.title || '').trim()) return;
                pendingCandidates.push({
                  selected: true,
                  title: String(t.title || '').trim(),
                  category:
                    t.category && (templatesApi.CATEGORIES || []).indexOf(t.category) >= 0
                      ? t.category
                      : '文件檔案',
                  priority:
                    t.priority === 'high' || t.priority === 'low' ? t.priority : 'normal',
                  location: String(t.location || '').trim() || '參考附件：' + file.name,
                  detail: String(t.detail || '').trim(),
                  sourceFile: file.name
                });
                totalParsedTasks += 1;
              });

              parsedFileSummaries.push({
                filename: file.name,
                fileTypeLabel: pr.fileTypeLabel || pr.parserType || '',
                notice: pr.notice || '',
                count: suggested.length
              });

              if (res && res.unit) {
                currentUnit = res.unit;
                ui.renderUnitAttachments(
                  document.getElementById('unit-attachments-list'),
                  document.getElementById('unit-attachments-count'),
                  currentUnit.attachments || [],
                  currentUnit.id,
                  currentUnitPerms.canEdit,
                  api.getAttachmentDownloadUrl
                );
              }
            })
            .catch(function (err) {
              failedMessages.push('「' + file.name + '」：' + (err.message || '解析失敗'));
            });
        });
      });

      chain.finally(function () {
        isParsingFiles = false;
        if (smartFileInput) smartFileInput.value = '';
        if (progressEl) {
          progressEl.hidden = true;
          progressEl.textContent = '';
        }
        if (currentUnitId !== targetUnitId) return;

        renderFilePreview();

        if (successFiles > 0 && totalParsedTasks > 0) {
          ui.showToast(
            '✨ 已辨識 ' +
              successFiles +
              ' 份檔案，共抽出 ' +
              totalParsedTasks +
              ' 筆候選交接項目！微調後按「一鍵加入交接清冊」即可入庫。',
            'success'
          );
        } else if (successFiles > 0) {
          ui.showToast(
            '📎 已保存 ' + successFiles + ' 份參考檔案（未自動抽出條目，您仍可從下方隨時下載原檔）。',
            'info'
          );
        }

        if (failedMessages.length > 0) {
          ui.showToast('部分檔案未完成辨識：' + failedMessages.join('；'), 'warning');
        }
      });
    }

    if (smartFileInput) {
      smartFileInput.addEventListener('change', function (e) {
        handleSmartFilesSelected(e.target.files);
      });
    }

    if (dropzoneEl) {
      dropzoneEl.addEventListener('click', openSmartFilePicker);
      dropzoneEl.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openSmartFilePicker();
        }
      });
      ['dragenter', 'dragover'].forEach(function (evtName) {
        dropzoneEl.addEventListener(evtName, function (e) {
          e.preventDefault();
          e.stopPropagation();
          dropzoneEl.classList.add('is-dragover');
        });
      });
      ['dragleave', 'drop'].forEach(function (evtName) {
        dropzoneEl.addEventListener(evtName, function (e) {
          e.preventDefault();
          e.stopPropagation();
          dropzoneEl.classList.remove('is-dragover');
        });
      });
      dropzoneEl.addEventListener('drop', function (e) {
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          handleSmartFilesSelected(e.dataTransfer.files);
        }
      });
    }

    // 預覽候選項目雙向同步（勾選與即時修改）
    var previewListEl = document.getElementById('file-preview-list');
    if (previewListEl) {
      var syncPreviewField = function (e) {
        var target = e.target;
        var idxStr = target && target.getAttribute('data-preview-index');
        var field = target && target.getAttribute('data-field');
        if (idxStr === null || !field) return;
        var idx = Number(idxStr);
        if (Number.isNaN(idx) || !pendingCandidates[idx]) return;

        if (field === 'selected') {
          pendingCandidates[idx].selected = Boolean(target.checked);
          var rowEl = previewListEl.querySelector('[data-preview-row="' + idx + '"]');
          if (rowEl) rowEl.classList.toggle('is-unchecked', !target.checked);
          updatePreviewCommitCount();
        } else {
          pendingCandidates[idx][field] = target.value;
        }
      };
      previewListEl.addEventListener('input', syncPreviewField);
      previewListEl.addEventListener('change', syncPreviewField);
    }

    var btnSelectAllPreview = document.getElementById('btn-preview-select-all');
    if (btnSelectAllPreview) {
      btnSelectAllPreview.addEventListener('click', function () {
        pendingCandidates.forEach(function (c) {
          c.selected = true;
        });
        renderFilePreview();
      });
    }

    var btnDeselectAllPreview = document.getElementById('btn-preview-deselect-all');
    if (btnDeselectAllPreview) {
      btnDeselectAllPreview.addEventListener('click', function () {
        pendingCandidates.forEach(function (c) {
          c.selected = false;
        });
        renderFilePreview();
      });
    }

    var btnClearPreview = document.getElementById('btn-preview-clear');
    if (btnClearPreview) {
      btnClearPreview.addEventListener('click', function () {
        clearPendingPreview();
        ui.showToast('已清空辨識預覽清單（已上傳的參考原檔仍保留於下方清單）。', 'info');
      });
    }

    // 一鍵批次加入交接清冊（無上限，防切組競態覆寫畫面）
    var btnCommitBatch = document.getElementById('btn-commit-batch-tasks');
    if (btnCommitBatch) {
      btnCommitBatch.addEventListener('click', function () {
        if (!currentUnitId) return;
        var targetUnitId = currentUnitId;
        var selectedTasks = pendingCandidates
          .filter(function (c) {
            return c && c.selected && String(c.title || '').trim().length > 0;
          })
          .map(function (c) {
            return {
              title: String(c.title || '').trim(),
              category: c.category || '文件檔案',
              priority: c.priority || 'normal',
              status: 'todo',
              location: String(c.location || '').trim(),
              detail: String(c.detail || '').trim()
            };
          });

        if (selectedTasks.length === 0) {
          ui.showToast('請至少勾選 1 筆有效項目再加入清冊。', 'warning');
          return;
        }

        btnCommitBatch.disabled = true;
        api
          .addTasksBatch(targetUnitId, selectedTasks)
          .then(function (res) {
            var addedCount =
              typeof res.addedCount === 'number' ? res.addedCount : selectedTasks.length;
            if (currentUnitId !== targetUnitId) {
              // 使用者已切換至其他組別：僅同步目標組別側邊欄進度與顯示通知，不覆寫目前畫面
              if (res && res.unit) {
                syncUnitIntoWorkspaceSummary(res.unit, res.stats);
              }
              ui.showToast(
                '🎉 已成功批次加入 ' + addedCount + ' 筆交接項目至原組別清冊！',
                'success'
              );
              return;
            }
            clearPendingPreview();
            applyUnitResponse(
              res,
              '🎉 已成功批次加入 ' + addedCount + ' 筆交接項目至本組清冊！',
              'success'
            );
          })
          .catch(function (err) {
            if (currentUnitId === targetUnitId) {
              btnCommitBatch.disabled = false;
            }
            ui.showToast(err.message || '批次加入交接項目失敗。', 'error');
          });
      });
    }

    // 刪除已上傳參考附件
    var attachmentsListEl = document.getElementById('unit-attachments-list');
    if (attachmentsListEl) {
      attachmentsListEl.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-action="delete-attachment"]');
        if (!btn || !currentUnitId) return;
        var attId = btn.getAttribute('data-id');
        if (!root.confirm('確定要刪除這份參考附件原檔嗎？（已加入清冊的交接項目不會受影響）')) {
          return;
        }
        api
          .deleteAttachment(currentUnitId, attId)
          .then(function (res) {
            applyUnitResponse(res, '已刪除參考附件原檔。', 'warning');
          })
          .catch(function (err) {
            ui.showToast(err.message || '刪除附件失敗。', 'error');
          });
      });
    }

    // 單組搜尋與篩選
    var onFilterChange = function () {
      if (!currentUnit) return;
      filters.keyword = document.getElementById('filter-keyword').value || '';
      filters.category = document.getElementById('filter-category').value || '';
      filters.status = document.getElementById('filter-status').value || '';
      filters.priority = document.getElementById('filter-priority').value || '';

      var filteredTasks = store.filterTasks(currentUnit.tasks || [], filters);
      ui.renderTaskList(
        document.getElementById('task-list'),
        document.getElementById('tasks-filter-hint'),
        filteredTasks,
        (currentUnit.tasks || []).length,
        labels
      );
    };

    document.getElementById('filter-keyword').addEventListener('input', onFilterChange);
    document.getElementById('filter-category').addEventListener('change', onFilterChange);
    document.getElementById('filter-status').addEventListener('change', onFilterChange);
    document.getElementById('filter-priority').addEventListener('change', onFilterChange);
    document.getElementById('btn-reset-filters').addEventListener('click', function () {
      resetFilters();
      onFilterChange();
    });

    // 交接清冊 CRUD
    document.getElementById('btn-add-task').addEventListener('click', function () {
      document.getElementById('form-task').reset();
      document.getElementById('task-id').value = '';
      document.getElementById('modal-task-title').textContent = '➕ 新增交接項目';
      if (templatesApi.CATEGORIES && templatesApi.CATEGORIES.length > 0) {
        document.getElementById('task-category').value = templatesApi.CATEGORIES[0];
      }
      document.getElementById('task-priority').value = 'normal';
      document.getElementById('task-status').value = 'todo';
      openModal('modal-task');
      document.getElementById('task-title').focus();
    });

    document.getElementById('task-list').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action]');
      if (!btn || !currentUnitId || !currentUnit) return;
      var action = btn.getAttribute('data-action');
      var id = btn.getAttribute('data-id');

      if (action === 'cycle-task') {
        api
          .cycleTask(currentUnitId, id)
          .then(function (res) {
            applyUnitResponse(res);
          })
          .catch(function (err) {
            ui.showToast(err.message || '切換狀態失敗。', 'error');
          });
      } else if (action === 'edit-task') {
        var task = (currentUnit.tasks || []).find(function (t) {
          return t.id === id;
        });
        if (!task) return;
        document.getElementById('task-id').value = task.id;
        document.getElementById('modal-task-title').textContent = '✏️ 編輯交接項目';
        document.getElementById('task-title').value = task.title || '';
        document.getElementById('task-category').value = task.category || templatesApi.CATEGORIES[0];
        document.getElementById('task-priority').value = task.priority || 'normal';
        document.getElementById('task-status').value = task.status || 'todo';
        document.getElementById('task-location').value = task.location || '';
        document.getElementById('task-detail').value = task.detail || '';
        openModal('modal-task');
        document.getElementById('task-title').focus();
      } else if (action === 'delete-task') {
        var target = (currentUnit.tasks || []).find(function (t) {
          return t.id === id;
        });
        if (!root.confirm('確定要刪除交接項目「' + (target ? target.title : '此項目') + '」嗎？')) {
          return;
        }
        api
          .deleteTask(currentUnitId, id)
          .then(function (res) {
            applyUnitResponse(res, '已刪除交接項目。', 'warning');
          })
          .catch(function (err) {
            ui.showToast(err.message || '刪除項目失敗。', 'error');
          });
      }
    });

    document.getElementById('form-task').addEventListener('submit', function (e) {
      e.preventDefault();
      if (!currentUnitId) return;
      var title = document.getElementById('task-title').value.trim();
      if (!title) {
        ui.showToast('請輸入交接項目名稱。', 'warning');
        return;
      }

      var payload = {
        title: title,
        category: document.getElementById('task-category').value,
        priority: document.getElementById('task-priority').value,
        status: document.getElementById('task-status').value,
        location: document.getElementById('task-location').value.trim(),
        detail: document.getElementById('task-detail').value.trim()
      };

      var editId = document.getElementById('task-id').value;
      var reqPromise = editId
        ? api.updateTask(currentUnitId, editId, payload)
        : api.addTask(currentUnitId, payload);

      reqPromise
        .then(function (res) {
          closeModal('modal-task');
          applyUnitResponse(res, editId ? '已更新交接項目！' : '已新增交接項目！', 'success');
        })
        .catch(function (err) {
          ui.showToast(err.message || '儲存交接項目失敗。', 'error');
        });
    });

    // 學年行事曆 CRUD
    document.getElementById('form-add-calendar').addEventListener('submit', function (e) {
      e.preventDefault();
      if (!currentUnitId) return;
      var monthVal = Number(document.getElementById('cal-month').value);
      var titleVal = document.getElementById('cal-title').value.trim();
      var noteVal = document.getElementById('cal-note').value.trim();
      if (!titleVal) {
        ui.showToast('請輸入重要事項名稱。', 'warning');
        return;
      }

      api
        .addCalendar(currentUnitId, { month: monthVal, title: titleVal, note: noteVal })
        .then(function (res) {
          document.getElementById('cal-title').value = '';
          document.getElementById('cal-note').value = '';
          applyUnitResponse(res, '已新增 ' + monthVal + ' 月份行事曆提醒！', 'success');
        })
        .catch(function (err) {
          ui.showToast(err.message || '新增行事曆失敗。', 'error');
        });
    });

    document.getElementById('calendar-list').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action="delete-calendar"]');
      if (!btn || !currentUnitId) return;
      if (!root.confirm('確定要刪除這筆月份提醒嗎？')) return;
      api
        .deleteCalendar(currentUnitId, btn.getAttribute('data-id'))
        .then(function (res) {
          applyUnitResponse(res, '已刪除行事曆提醒。', 'warning');
        })
        .catch(function (err) {
          ui.showToast(err.message || '刪除失敗。', 'error');
        });
    });

    // 系統與物品清點 CRUD
    document.getElementById('form-add-asset').addEventListener('submit', function (e) {
      e.preventDefault();
      if (!currentUnitId) return;
      var typeVal = document.getElementById('asset-type').value;
      var nameVal = document.getElementById('asset-name').value.trim();
      var placeVal = document.getElementById('asset-accessOrPlace').value.trim();
      var noteVal = document.getElementById('asset-handoffNote').value.trim();
      if (!nameVal) {
        ui.showToast('請輸入系統或物品名稱。', 'warning');
        return;
      }

      api
        .addAsset(currentUnitId, {
          type: typeVal,
          name: nameVal,
          accessOrPlace: placeVal,
          handoffNote: noteVal,
          checked: false
        })
        .then(function (res) {
          document.getElementById('asset-name').value = '';
          document.getElementById('asset-accessOrPlace').value = '';
          document.getElementById('asset-handoffNote').value = '';
          applyUnitResponse(res, '已新增「' + nameVal + '」到清點表！', 'success');
        })
        .catch(function (err) {
          ui.showToast(err.message || '新增清點項目失敗。', 'error');
        });
    });

    document.getElementById('asset-list').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action]');
      if (!btn || !currentUnitId) return;
      var action = btn.getAttribute('data-action');
      var id = btn.getAttribute('data-id');

      if (action === 'toggle-asset') {
        api
          .toggleAsset(currentUnitId, id)
          .then(function (res) {
            applyUnitResponse(res);
          })
          .catch(function (err) {
            ui.showToast(err.message || '切換點交狀態失敗。', 'error');
          });
      } else if (action === 'delete-asset') {
        if (!root.confirm('確定要刪除這筆系統或物品紀錄嗎？')) return;
        api
          .deleteAsset(currentUnitId, id)
          .then(function (res) {
            applyUnitResponse(res, '已刪除清點項目。', 'warning');
          })
          .catch(function (err) {
            ui.showToast(err.message || '刪除失敗。', 'error');
          });
      }
    });

    // 重要聯絡窗口 CRUD
    document.getElementById('form-add-contact').addEventListener('submit', function (e) {
      e.preventDefault();
      if (!currentUnitId) return;
      var nameVal = document.getElementById('contact-name').value.trim();
      var orgVal = document.getElementById('contact-org').value.trim();
      var phoneVal = document.getElementById('contact-phone').value.trim();
      var noteVal = document.getElementById('contact-note').value.trim();
      if (!nameVal) {
        ui.showToast('請輸入聯絡人或窗口名稱。', 'warning');
        return;
      }

      api
        .addContact(currentUnitId, { name: nameVal, org: orgVal, phone: phoneVal, note: noteVal })
        .then(function (res) {
          document.getElementById('contact-name').value = '';
          document.getElementById('contact-org').value = '';
          document.getElementById('contact-phone').value = '';
          document.getElementById('contact-note').value = '';
          applyUnitResponse(res, '已新增聯絡窗口「' + nameVal + '」！', 'success');
        })
        .catch(function (err) {
          ui.showToast(err.message || '新增聯絡窗口失敗。', 'error');
        });
    });

    document.getElementById('contact-list').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action="delete-contact"]');
      if (!btn || !currentUnitId) return;
      if (!root.confirm('確定要刪除這位聯絡窗口嗎？')) return;
      api
        .deleteContact(currentUnitId, btn.getAttribute('data-id'))
        .then(function (res) {
          applyUnitResponse(res, '已刪除聯絡窗口。', 'warning');
        })
        .catch(function (err) {
          ui.showToast(err.message || '刪除失敗。', 'error');
        });
    });

    // 單組匯出 / 匯入 .json
    document.getElementById('btn-export-json').addEventListener('click', function () {
      if (!currentUnitId || !currentUnit) return;
      api
        .exportUnit(currentUnitId)
        .then(function (exportedObj) {
          var school = (workspace && workspace.school) || {};
          var filename =
            '校園交接檔_' +
            sanitizeFilenamePart(school.academicYear, '學年度') +
            '_' +
            sanitizeFilenamePart(currentUnit.name, '組別交接') +
            '_' +
            formatTodayDate() +
            '.json';
          downloadTextFile(filename, JSON.stringify(exportedObj, null, 2), 'application/json;charset=utf-8');
          ui.showToast('📤 已下載本組交接檔 (.json)！', 'success');
        })
        .catch(function (err) {
          ui.showToast(err.message || '匯出交接檔失敗。', 'error');
        });
    });

    var importInput = document.getElementById('input-import-file');
    document.getElementById('btn-import-json').addEventListener('click', function () {
      importInput.click();
    });

    importInput.addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      if (!file || !currentUnitId) return;

      if (typeof file.size === 'number' && file.size > MAX_IMPORT_BYTES) {
        ui.showToast('匯入失敗：檔案超過 20MB 上限，請確認選擇的是本工具匯出的交接檔 (.json)。', 'error');
        importInput.value = '';
        return;
      }

      var hasExisting =
        currentUnit &&
        ((currentUnit.tasks && currentUnit.tasks.length > 0) ||
          (currentUnit.assets && currentUnit.assets.length > 0) ||
          (currentUnit.calendar && currentUnit.calendar.length > 0));

      if (hasExisting) {
        if (!root.confirm('本組目前已有交接紀錄，匯入將會覆蓋本組的清冊、行事曆、系統物品與聯絡窗口。\n\n確定要匯入嗎？')) {
          importInput.value = '';
          return;
        }
      }

      var reader = new FileReader();
      reader.onload = function () {
        var text = typeof reader.result === 'string' ? reader.result : '';
        api
          .importUnit(currentUnitId, text)
          .then(function (res) {
            resetFilters();
            applyUnitResponse(res, '🎉 匯入成功！已還原本組交接清冊與紀錄。', 'success');
          })
          .catch(function (err) {
            ui.showToast('匯入失敗：' + (err.message || '檔案格式不正確。'), 'error');
          })
          .finally(function () {
            importInput.value = '';
          });
      };
      reader.onerror = function () {
        ui.showToast('讀取檔案失敗，請重新選擇。', 'error');
        importInput.value = '';
      };
      reader.readAsText(file, 'utf-8');
    });

    // 列印與 Markdown 摘要
    function triggerPrint() {
      if (!currentUnit) return;
      renderCurrentUnit();
      root.print();
    }

    function buildCurrentUnitMarkdown() {
      if (!currentUnit) return '';
      var school = (workspace && workspace.school) || {};
      var dept = findDeptById(currentUnit.departmentId);
      var meta = currentUnit.meta || {};
      var deptName = (dept && dept.name) || '';
      var unitTitle = meta.roleName || currentUnit.name || '';
      var fullRole =
        deptName && unitTitle && unitTitle.indexOf(deptName) === -1
          ? deptName + ' － ' + unitTitle
          : (unitTitle || deptName);

      var v1LikeState = {
        meta: {
          schoolName: school.name || '',
          academicYear: school.academicYear || '',
          roleName: fullRole,
          outgoingPerson: meta.outgoingPerson || '',
          incomingPerson: meta.incomingPerson || '',
          handoverDate: meta.handoverDate || '',
          notes: meta.notes || ''
        },
        tasks: currentUnit.tasks || [],
        calendar: currentUnit.calendar || [],
        assets: currentUnit.assets || [],
        contacts: currentUnit.contacts || []
      };

      var reviewStatusMap = {
        pending: '待核閱',
        reviewed: '已核閱通過',
        needs_revision: '需補充修正'
      };
      var reviewLabel = Object.prototype.hasOwnProperty.call(reviewStatusMap, meta.reviewStatus)
        ? reviewStatusMap[meta.reviewStatus]
        : '待核閱';
      var reviewBlock =
        '\n\n## 監交核閱紀錄\n' +
        '- 核閱狀態：' + reviewLabel + '\n' +
        '- 核閱主管：' + (meta.reviewedBy || '（尚未核閱）') +
        (meta.reviewedAt ? '（' + String(meta.reviewedAt).slice(0, 10) + '）' : '') + '\n' +
        '- 監交批示：' + (meta.reviewNote || '（無）') + '\n';

      return store.generateMarkdownSummary(v1LikeState) + reviewBlock;
    }

    document.getElementById('btn-print-quick').addEventListener('click', triggerPrint);
    document.getElementById('btn-print-sheet').addEventListener('click', triggerPrint);

    document.getElementById('btn-copy-markdown').addEventListener('click', function () {
      var md = buildCurrentUnitMarkdown();
      copyTextToClipboard(md)
        .then(function () {
          ui.showToast('📋 已複製本組交接文字摘要！', 'success');
        })
        .catch(function (err) {
          ui.showToast((err && err.message) || '複製失敗，請改用下載 (.md)。', 'error');
        });
    });

    document.getElementById('btn-download-markdown').addEventListener('click', function () {
      if (!currentUnit) return;
      var md = buildCurrentUnitMarkdown();
      var school = (workspace && workspace.school) || {};
      var filename =
        '校園交接摘要_' +
        sanitizeFilenamePart(school.academicYear, '學年度') +
        '_' +
        sanitizeFilenamePart(currentUnit.name, '組別') +
        '_' +
        formatTodayDate() +
        '.md';
      downloadTextFile(filename, md, 'text/markdown;charset=utf-8');
      ui.showToast('⬇️ 已下載本組 Markdown 文字摘要 (.md)！', 'success');
    });

    // ------------------------------------------------------------------------
    // 系統管理中心事件綁定
    // ------------------------------------------------------------------------
    document.querySelector('.admin-subtabs').addEventListener('click', function (e) {
      var btn = e.target.closest('.admin-subtab-btn');
      if (!btn) return;
      var tab = btn.getAttribute('data-admin-tab');
      if (tab && tab !== activeAdminTab) {
        switchAdminTab(tab);
      }
    });

    // 下載全校備份
    document.getElementById('btn-admin-backup').addEventListener('click', function () {
      api
        .getSchoolBackup()
        .then(function (data) {
          var school = (workspace && workspace.school) || {};
          var filename =
            '全校交接備份_' +
            sanitizeFilenamePart(school.name, '學校') +
            '_' +
            formatTodayDate() +
            '.json';
          downloadTextFile(filename, JSON.stringify(data, null, 2), 'application/json;charset=utf-8');
          ui.showToast('💾 已下載全校安全備份檔 (.json，不含密碼雜湊)！', 'success');
        })
        .catch(function (err) {
          ui.showToast(err.message || '下載全校備份失敗。', 'error');
        });
    });

    // 還原全校備份（5MB 上限 + 醒目二次確認）
    var adminRestoreInput = document.getElementById('input-admin-restore-file');
    document.getElementById('btn-admin-restore').addEventListener('click', function () {
      adminRestoreInput.click();
    });

    adminRestoreInput.addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      if (!file) return;

      if (typeof file.size === 'number' && file.size > MAX_IMPORT_BYTES) {
        ui.showToast('還原失敗：備份檔超過 20MB 上限，請確認選擇的是本系統匯出的全校備份檔 (.json)。', 'error');
        adminRestoreInput.value = '';
        return;
      }

      var firstConfirm = root.confirm(
        '⚠️ 重要警告：還原全校備份將會覆蓋目前的「學校設定、處室與組別架構、以及所有組別的交接清冊與紀錄」（現有校內帳號與密碼會安全保留）。\n\n建議先按右上角「下載全校備份 (.json)」留存現狀，確定要繼續還原嗎？'
      );
      if (!firstConfirm) {
        adminRestoreInput.value = '';
        return;
      }

      var secondConfirm = root.confirm(
        '請再次確認：您即將以檔案「' + file.name + '」覆蓋全校業務交接資料，確定執行還原？'
      );
      if (!secondConfirm) {
        adminRestoreInput.value = '';
        return;
      }

      var reader = new FileReader();
      reader.onload = function () {
        var text = typeof reader.result === 'string' ? reader.result : '';
        api
          .restoreSchoolBackup(text)
          .then(function (res) {
            currentUnitId = null;
            currentUnit = null;
            resetFilters();
            return loadWorkspace({ keepView: false, targetView: 'admin' }).then(function () {
              ui.showToast(
                '🎉 全校備份還原成功！已載入 ' +
                  (res.departmentCount || 0) +
                  ' 個處室、' +
                  (res.unitCount || 0) +
                  ' 個組別資料。',
                'success'
              );
            });
          })
          .catch(function (err) {
            ui.showToast('還原失敗：' + (err.message || '備份檔格式不正確。'), 'error');
          })
          .finally(function () {
            adminRestoreInput.value = '';
          });
      };
      reader.onerror = function () {
        ui.showToast('讀取備份檔時發生錯誤，請重新選擇。', 'error');
        adminRestoreInput.value = '';
      };
      reader.readAsText(file, 'utf-8');
    });

    // 更新學校名稱與學年度
    document.getElementById('form-admin-school').addEventListener('submit', function (e) {
      e.preventDefault();
      var name = document.getElementById('admin-school-name').value.trim();
      var academicYear = document.getElementById('admin-school-year').value.trim();
      api
        .updateSchool({ name: name, academicYear: academicYear })
        .then(function () {
          return loadWorkspace({ keepView: true });
        })
        .then(function () {
          ui.showToast('🏫 已更新學校名稱與學年度！', 'success');
        })
        .catch(function (err) {
          ui.showToast(err.message || '更新學校設定失敗。', 'error');
        });
    });

    // 帳號新增／編輯／重設密碼／停用啟用
    document.getElementById('btn-admin-add-user').addEventListener('click', function () {
      openAdminUserModal(null);
    });

    document.getElementById('id1-role').addEventListener('change', function () {
      syncIdentitySelectors('id1');
    });
    document.getElementById('id1-dept').addEventListener('change', function () {
      syncIdentitySelectors('id1', this.value);
    });
    document.getElementById('id2-role').addEventListener('change', function () {
      syncIdentitySelectors('id2');
    });
    document.getElementById('id2-dept').addEventListener('change', function () {
      syncIdentitySelectors('id2', this.value);
    });
    document.getElementById('id2-enabled').addEventListener('change', function () {
      var wrap = document.getElementById('id2-fields-wrap');
      wrap.hidden = !this.checked;
      if (this.checked) {
        syncIdentitySelectors('id2');
      }
    });

    document.getElementById('form-admin-user').addEventListener('submit', function (e) {
      e.preventDefault();
      var editUserId = document.getElementById('admin-user-id').value;
      var username = document.getElementById('admin-user-username').value.trim();
      var displayName = document.getElementById('admin-user-displayName').value.trim();
      var password = document.getElementById('admin-user-password').value;
      var active = document.getElementById('admin-user-active').checked;

      var identities = [readIdentityFromForm('id1')];
      if (document.getElementById('id2-enabled').checked) {
        identities.push(readIdentityFromForm('id2'));
      }

      var reqPromise = editUserId
        ? api.updateUser(editUserId, { displayName: displayName, identities: identities, active: active })
        : api.createUser({ username: username, displayName: displayName, password: password, identities: identities, active: active });

      reqPromise
        .then(function () {
          closeModal('modal-admin-user');
          return loadWorkspace({ keepView: true });
        })
        .then(function () {
          ui.showToast(editUserId ? '已更新帳號與身份權限設定！' : '已成功建立校內新帳號！', 'success');
        })
        .catch(function (err) {
          ui.showToast(err.message || '儲存帳號設定失敗。', 'error');
        });
    });

    document.getElementById('admin-users-tbody').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action]');
      if (!btn) return;
      var action = btn.getAttribute('data-action');
      var uid = btn.getAttribute('data-user-id');
      var userObj = adminUsers.find(function (u) {
        return u.id === uid;
      });
      if (!userObj) return;

      if (action === 'admin-edit-user') {
        openAdminUserModal(userObj);
      } else if (action === 'admin-reset-pwd') {
        document.getElementById('reset-pwd-user-id').value = userObj.id;
        document.getElementById('reset-pwd-target-label').textContent =
          '正在重設「' + userObj.displayName + ' (' + userObj.username + ')」的登入密碼，重設後將強制登出該帳號的舊登入狀態。';
        document.getElementById('reset-pwd-new').value = '';
        openModal('modal-admin-reset-pwd');
        document.getElementById('reset-pwd-new').focus();
      } else if (action === 'admin-toggle-user') {
        var nextActive = !userObj.active;
        var verb = nextActive ? '啟用' : '停用';
        if (!root.confirm('確定要' + verb + '「' + userObj.displayName + ' (' + userObj.username + ')」的帳號嗎？')) {
          return;
        }
        api
          .updateUser(userObj.id, {
            displayName: userObj.displayName,
            identities: userObj.identities,
            active: nextActive
          })
          .then(function () {
            return loadWorkspace({ keepView: true });
          })
          .then(function () {
            ui.showToast('已' + verb + '帳號「' + userObj.displayName + '」。', nextActive ? 'success' : 'warning');
          })
          .catch(function (err) {
            ui.showToast(err.message || '變更帳號狀態失敗。', 'error');
          });
      }
    });

    document.getElementById('form-admin-reset-pwd').addEventListener('submit', function (e) {
      e.preventDefault();
      var uid = document.getElementById('reset-pwd-user-id').value;
      var newPwd = document.getElementById('reset-pwd-new').value;
      api
        .resetUserPassword(uid, newPwd)
        .then(function (res) {
          closeModal('modal-admin-reset-pwd');
          ui.showToast((res && res.message) || '已重設密碼並踢出舊登入狀態。', 'success');
        })
        .catch(function (err) {
          ui.showToast(err.message || '重設密碼失敗。', 'error');
        });
    });

    // 處組架構：新增／編輯／刪除組別
    document.getElementById('btn-admin-add-unit').addEventListener('click', function () {
      var firstDept = workspace && workspace.departments && workspace.departments[0];
      openAdminUnitModal(null, firstDept ? firstDept.id : '');
    });

    document.getElementById('admin-org-depts').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action]');
      if (!btn || !workspace) return;
      var action = btn.getAttribute('data-action');

      if (action === 'admin-add-unit-in-dept') {
        openAdminUnitModal(null, btn.getAttribute('data-dept-id'));
      } else if (action === 'admin-edit-unit') {
        var unitId = btn.getAttribute('data-unit-id');
        var unitObj = (workspace.unitsSummary || []).find(function (u) {
          return u.id === unitId;
        });
        if (unitObj) openAdminUnitModal(unitObj);
      } else if (action === 'admin-delete-unit') {
        var delId = btn.getAttribute('data-unit-id');
        var delObj = (workspace.unitsSummary || []).find(function (u) {
          return u.id === delId;
        });
        if (!root.confirm('確定要刪除組別「' + (delObj ? delObj.name : delId) + '」及其內所有交接紀錄嗎？\n建議先下載全校備份檔。')) {
          return;
        }
        api
          .deleteUnit(delId)
          .then(function () {
            if (currentUnitId === delId) {
              currentUnitId = null;
              currentUnit = null;
            }
            return loadWorkspace({ keepView: true });
          })
          .then(function () {
            ui.showToast('已刪除指定組別。', 'warning');
          })
          .catch(function (err) {
            ui.showToast(err.message || '刪除組別失敗。', 'error');
          });
      }
    });

    document.getElementById('form-admin-unit').addEventListener('submit', function (e) {
      e.preventDefault();
      var editId = document.getElementById('admin-unit-id').value;
      var departmentId = document.getElementById('admin-unit-dept').value;
      var name = document.getElementById('admin-unit-name').value.trim();
      var description = document.getElementById('admin-unit-desc').value.trim();
      var usePreset = document.getElementById('admin-unit-preset').checked;

      var reqPromise = editId
        ? api.updateUnitDefinition(editId, { departmentId: departmentId, name: name, description: description })
        : api.createUnit({ departmentId: departmentId, name: name, description: description, usePreset: usePreset });

      reqPromise
        .then(function () {
          closeModal('modal-admin-unit');
          return loadWorkspace({ keepView: true });
        })
        .then(function () {
          ui.showToast(editId ? '已更新組別設定！' : '已成功新增組別！', 'success');
        })
        .catch(function (err) {
          ui.showToast(err.message || '儲存組別失敗。', 'error');
        });
    });

    // Modal 通用關閉（按鈕、遮罩、Escape）
    document.addEventListener('click', function (e) {
      var closeBtn = e.target.closest('[data-close-modal]');
      if (closeBtn) {
        closeModal(closeBtn.getAttribute('data-close-modal'));
        return;
      }
      if (e.target.classList && e.target.classList.contains('modal-backdrop')) {
        e.target.hidden = true;
      }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        closeAllModals();
        closeMobileSidebar();
      }
    });

    // ------------------------------------------------------------------------
    // 啟動檢查
    // ------------------------------------------------------------------------
    if (api.isFileProtocol()) {
      showLoginScreen('');
      document.getElementById('file-protocol-alert').hidden = false;
      document.getElementById('btn-login-submit').disabled = true;
      return;
    }

    api
      .getMe()
      .then(function (me) {
        var school = (me && me.school) || {};
        var subtitleEl = document.getElementById('login-school-subtitle');
        if (subtitleEl && school.name) {
          subtitleEl.textContent = school.name + (school.academicYear ? '（' + school.academicYear + '）' : '');
        }
        ui.renderDemoAccounts(document.getElementById('demo-accounts-list'), me && me.demoHints);

        if (me && me.authenticated) {
          return loadWorkspace();
        }
        showLoginScreen('');
      })
      .catch(function (err) {
        showLoginScreen(err.message || '無法連線至校內伺服器，請確認 node server.mjs 已啟動。');
      });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initApp);
    } else {
      initApp();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
