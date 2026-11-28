/* ==========================================================================
   校園交接通 v2.0 — 介面渲染層 (js/ui.js)
   嚴格使用 HandoverStore.escapeHtml() 防範 XSS；URL 僅放行 http/https。
   Dual-Mode Script：同時支援瀏覽器全域 (window.HandoverUI) 與 Node 匯出。
   ========================================================================== */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.HandoverUI = api;
})(typeof globalThis !== 'undefined' ? globalThis : window, function (root) {
  'use strict';

  var DEFAULT_ROLE_LABELS = {
    admin: '系統管理者',
    principal: '校長',
    director: '主任',
    section_chief: '組長',
    teacher: '教師'
  };

  var REVIEW_STATUS_META = {
    pending: { icon: '⏳', label: '待核閱', cls: 'review-badge-pending' },
    reviewed: { icon: '✅', label: '已核閱通過', cls: 'review-badge-reviewed' },
    needs_revision: { icon: '🔁', label: '需補充修正', cls: 'review-badge-revision' }
  };

  function esc(value) {
    if (root.HandoverStore && typeof root.HandoverStore.escapeHtml === 'function') {
      return root.HandoverStore.escapeHtml(value);
    }
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getOwnLabel(map, key, fallback) {
    if (map && typeof map === 'object' && Object.prototype.hasOwnProperty.call(map, key)) {
      var val = map[key];
      if (val !== undefined && val !== null && val !== '') {
        return val;
      }
    }
    return fallback;
  }

  function isSafeHttpUrl(raw) {
    if (typeof raw !== 'string') return false;
    var trimmed = raw.trim();
    if (!/^https?:\/\/[^\s<>"']+$/i.test(trimmed)) {
      return false;
    }
    try {
      var parsed = new URL(trimmed);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch (_err) {
      return false;
    }
  }

  function formatSafeAccessOrPlace(raw) {
    var text = raw === null || raw === undefined ? '' : String(raw).trim();
    if (!text) return '（未填寫）';
    if (isSafeHttpUrl(text)) {
      var safeHref = esc(text);
      return (
        '<a class="safe-ext-link" href="' +
        safeHref +
        '" target="_blank" rel="noopener noreferrer">' +
        safeHref +
        ' ↗</a>'
      );
    }
    return esc(text);
  }

  function getStatusMeta(status, statusLabels) {
    var labels = statusLabels || { todo: '待處理', doing: '交接中', done: '已完成' };
    if (status === 'done') {
      return { icon: '✅', label: getOwnLabel(labels, 'done', '已完成'), cls: 'status-done' };
    }
    if (status === 'doing') {
      return { icon: '🔄', label: getOwnLabel(labels, 'doing', '交接中'), cls: 'status-doing' };
    }
    return { icon: '⬜', label: getOwnLabel(labels, 'todo', '待處理'), cls: 'status-todo' };
  }

  function getPriorityMeta(priority, priorityLabels) {
    var labels = priorityLabels || { high: '必做急件', normal: '一般事項', low: '參考資訊' };
    if (priority === 'high') {
      return { icon: '🔥', label: getOwnLabel(labels, 'high', '必做急件'), cls: 'badge-priority-high' };
    }
    if (priority === 'low') {
      return { icon: '💡', label: getOwnLabel(labels, 'low', '參考資訊'), cls: 'badge-priority-low' };
    }
    return { icon: '📌', label: getOwnLabel(labels, 'normal', '一般事項'), cls: 'badge-priority-normal' };
  }

  function getReviewMeta(reviewStatus) {
    return getOwnLabel(REVIEW_STATUS_META, reviewStatus, REVIEW_STATUS_META.pending);
  }

  function formatIdentityLabel(identity, departments, units, roleLabels) {
    if (!identity || typeof identity !== 'object') return '未設定身份';
    var labels = roleLabels || DEFAULT_ROLE_LABELS;
    var roleName = getOwnLabel(labels, identity.role, identity.role || '未知角色');

    if (identity.role === 'admin' || identity.role === 'principal') {
      return roleName + '（全校）';
    }

    var dept = (departments || []).find(function (d) {
      return d.id === identity.departmentId;
    });
    var deptName = dept ? dept.name : '';

    if (identity.role === 'director') {
      return deptName ? roleName + '｜' + deptName : roleName;
    }

    var unit = (units || []).find(function (u) {
      return u.id === identity.unitId;
    });
    var unitName = unit ? unit.name : '';

    if (deptName && unitName) {
      return roleName + '｜' + deptName + '・' + unitName;
    }
    if (unitName) return roleName + '｜' + unitName;
    if (deptName) return roleName + '｜' + deptName;
    return roleName;
  }

  // --------------------------------------------------------------------------
  // 登入頁：開箱示範帳號速查卡
  // --------------------------------------------------------------------------
  function renderDemoAccounts(container, demoHints) {
    if (!container) return;
    var list = Array.isArray(demoHints) ? demoHints : [];
    if (list.length === 0) {
      container.innerHTML =
        '<p class="card-hint">請向系統管理者取得登入帳號與密碼。</p>';
      return;
    }

    container.innerHTML = list
      .map(function (item) {
        var username = item.username || '';
        var password = item.passwordHint || item.password || item.defaultPassword || '';
        var title = item.displayName || item.label || item.roleLabel || username;
        var desc = item.roleSummary || item.description || item.roleDesc || item.note || '';
        return (
          '<button type="button" class="demo-account-btn" data-action="fill-demo" data-username="' +
          esc(username) +
          '" data-password="' +
          esc(password) +
          '">' +
            '<div>' +
              '<div class="demo-account-title">' + esc(title) + '</div>' +
              (desc ? '<div class="demo-account-desc">' + esc(desc) + '</div>' : '') +
            '</div>' +
            '<span class="demo-account-cred">' + esc(username) + ' / ' + esc(password) + '</span>' +
          '</button>'
        );
      })
      .join('');
  }

  // --------------------------------------------------------------------------
  // 頂部列與側邊欄渲染
  // --------------------------------------------------------------------------
  function renderUserIdentityBadges(container, identities, departments, units, roleLabels) {
    if (!container) return;
    var list = Array.isArray(identities) ? identities : [];
    container.innerHTML = list
      .map(function (idObj) {
        var cls = 'identity-pill';
        if (idObj.role === 'admin') cls += ' role-admin';
        else if (idObj.role === 'principal') cls += ' role-principal';
        var label = formatIdentityLabel(idObj, departments, units, roleLabels);
        return '<span class="' + cls + '">' + esc(label) + '</span>';
      })
      .join('');
  }

  function renderSidebarDeptTree(container, departments, unitsSummary, activeUnitId) {
    if (!container) return;
    var depts = Array.isArray(departments) ? departments.slice() : [];
    depts.sort(function (a, b) {
      return (Number(a.order) || 0) - (Number(b.order) || 0);
    });
    var units = Array.isArray(unitsSummary) ? unitsSummary : [];

    if (depts.length === 0) {
      container.innerHTML =
        '<p class="sidebar-hint">尚無已指派的可存取處室組別。</p>';
      return;
    }

    container.innerHTML = depts
      .map(function (dept) {
        var deptUnits = units.filter(function (u) {
          return u.departmentId === dept.id;
        });

        var unitsHtml = deptUnits.length
          ? deptUnits
              .map(function (u) {
                var isActive = u.id === activeUnitId;
                var pct = u.stats ? Number(u.stats.progressPercent) || 0 : 0;
                var rev = getReviewMeta(u.meta && u.meta.reviewStatus);
                return (
                  '<button type="button" class="dept-unit-btn ' +
                  (isActive ? 'active' : '') +
                  '" data-action="select-unit" data-unit-id="' +
                  esc(u.id) +
                  '">' +
                    '<span title="' + esc(rev.label) + '">' + rev.icon + ' ' + esc(u.name) + '</span>' +
                    '<span class="dept-unit-pct">' + pct + '%</span>' +
                  '</button>'
                );
              })
              .join('')
          : '<div class="sidebar-hint" style="padding:4px 6px;margin:0;">（此處室目前尚無組別）</div>';

        return (
          '<div class="dept-group">' +
            '<div class="dept-group-title">' +
              '<span>' + esc(dept.icon || '🏛️') + ' ' + esc(dept.name) + '</span>' +
              '<span style="font-size:0.75rem;color:var(--text-light);">' + deptUnits.length + ' 組</span>' +
            '</div>' +
            '<div class="dept-unit-list">' + unitsHtml + '</div>' +
          '</div>'
        );
      })
      .join('');
  }

  // --------------------------------------------------------------------------
  // 全校／本處室進度總覽
  // --------------------------------------------------------------------------
  function renderSchoolOverview(kpiEl, groupsEl, departments, unitsSummary) {
    var units = Array.isArray(unitsSummary) ? unitsSummary : [];
    var depts = Array.isArray(departments) ? departments.slice() : [];
    depts.sort(function (a, b) {
      return (Number(a.order) || 0) - (Number(b.order) || 0);
    });

    var totalUnits = units.length;
    var sumTasks = 0;
    var sumDone = 0;
    var sumUrgent = 0;
    var reviewedCount = 0;

    units.forEach(function (u) {
      var st = u.stats || {};
      sumTasks += Number(st.total) || 0;
      sumDone += Number(st.done) || 0;
      sumUrgent += Number(st.highPending) || 0;
      if (u.meta && u.meta.reviewStatus === 'reviewed') {
        reviewedCount += 1;
      }
    });

    var overallPct = sumTasks > 0 ? Math.round((sumDone / sumTasks) * 100) : 0;

    if (kpiEl) {
      kpiEl.innerHTML =
        '<div class="stat-box">' +
          '<span class="stat-label">🏛️ 管轄組別總數</span>' +
          '<strong class="stat-value">' + totalUnits + '</strong>' +
        '</div>' +
        '<div class="stat-box stat-done">' +
          '<span class="stat-label">📈 整體項目完成率</span>' +
          '<strong class="stat-value">' + overallPct + '%</strong>' +
        '</div>' +
        '<div class="stat-box stat-urgent ' + (sumUrgent > 0 ? 'has-urgent' : '') + '">' +
          '<span class="stat-label">🔥 待辦必做急件</span>' +
          '<strong class="stat-value">' + sumUrgent + '</strong>' +
        '</div>' +
        '<div class="stat-box stat-doing">' +
          '<span class="stat-label">✍️ 已監交核閱通過</span>' +
          '<strong class="stat-value">' + reviewedCount + ' / ' + totalUnits + '</strong>' +
        '</div>';
    }

    if (!groupsEl) return;
    if (depts.length === 0 || units.length === 0) {
      groupsEl.innerHTML =
        '<div class="card"><div class="empty-state">' +
          '<p class="empty-state-title">目前尚無管轄組別資料</p>' +
        '</div></div>';
      return;
    }

    groupsEl.innerHTML = depts
      .map(function (dept) {
        var deptUnits = units.filter(function (u) {
          return u.departmentId === dept.id;
        });
        if (deptUnits.length === 0) return '';

        var cardsHtml = deptUnits
          .map(function (u) {
            var st = u.stats || { total: 0, done: 0, highPending: 0, progressPercent: 0, assetsChecked: 0, assetsTotal: 0 };
            var meta = u.meta || {};
            var rev = getReviewMeta(meta.reviewStatus);
            var outName = meta.outgoingPerson || '未填寫';
            var inName = meta.incomingPerson || '未填寫';
            return (
              '<article class="unit-summary-card">' +
                '<div>' +
                  '<div class="unit-summary-head">' +
                    '<h4 class="unit-summary-name">' + esc(u.name) + '</h4>' +
                    '<span class="badge ' + rev.cls + '">' + rev.icon + ' ' + esc(rev.label) + '</span>' +
                  '</div>' +
                  '<div class="unit-summary-meta">' +
                    '<span>交接：' + esc(outName) + ' → ' + esc(inName) + '</span>' +
                    '<span>清冊：' + st.done + ' / ' + st.total + ' 項（' + st.progressPercent + '%）｜急件未完 ' + st.highPending + ' 件</span>' +
                    '<span>物品點交：' + st.assetsChecked + ' / ' + st.assetsTotal + ' 項</span>' +
                  '</div>' +
                '</div>' +
                '<div>' +
                  '<div class="mini-progress-track">' +
                    '<div class="mini-progress-fill" style="width:' + Math.max(0, Math.min(100, Number(st.progressPercent) || 0)) + '%"></div>' +
                  '</div>' +
                  '<button type="button" class="btn btn-primary btn-sm" style="width:100%;margin-top:10px;" data-action="select-unit" data-unit-id="' + esc(u.id) + '">' +
                    '進入此組別作業 →' +
                  '</button>' +
                '</div>' +
              '</article>'
            );
          })
          .join('');

        return (
          '<section class="card">' +
            '<div class="card-header-row">' +
              '<h3 class="card-title">' + esc(dept.icon || '🏛️') + ' ' + esc(dept.name) + '（' + deptUnits.length + ' 組）</h3>' +
            '</div>' +
            '<div class="overview-unit-grid">' + cardsHtml + '</div>' +
          '</section>'
        );
      })
      .join('');
  }

  // --------------------------------------------------------------------------
  // 單一組別表單、下拉選單與監交核閱區
  // --------------------------------------------------------------------------
  function populateSelectOptions(selectEl, items, labelMap, allLabel) {
    if (!selectEl) return;
    var html = '';
    if (allLabel !== null && allLabel !== undefined) {
      html += '<option value="">' + esc(allLabel) + '</option>';
    }
    (items || []).forEach(function (val) {
      var text = getOwnLabel(labelMap, val, val);
      html += '<option value="' + esc(val) + '">' + esc(text) + '</option>';
    });
    selectEl.innerHTML = html;
  }

  function renderUserDirectorySelect(selectEl, usersDirectory, selectedUserId) {
    if (!selectEl) return;
    var users = Array.isArray(usersDirectory) ? usersDirectory : [];
    var html = '<option value="">（未指定校內帳號）</option>';
    users.forEach(function (u) {
      if (!u.active && u.id !== selectedUserId) return;
      var suffix = u.active ? '' : '（已停用）';
      var selected = u.id === selectedUserId ? ' selected' : '';
      html +=
        '<option value="' +
        esc(u.id) +
        '"' +
        selected +
        '>' +
        esc(u.displayName + ' (' + u.username + ')' + suffix) +
        '</option>';
    });
    selectEl.innerHTML = html;
  }

  function renderUnitMetaForm(unit, dept, usersDirectory, canEdit) {
    var meta = (unit && unit.meta) || {};
    var rev = getReviewMeta(meta.reviewStatus);

    var deptBadge = document.getElementById('unit-dept-badge');
    if (deptBadge) {
      deptBadge.textContent = (dept ? (dept.icon || '🏛️') + ' ' + dept.name : '處室');
    }

    var revBadge = document.getElementById('unit-review-badge');
    if (revBadge) {
      revBadge.className = 'badge ' + rev.cls;
      revBadge.textContent = rev.icon + ' ' + rev.label;
    }

    var nameEl = document.getElementById('unit-name-heading');
    if (nameEl) nameEl.textContent = (unit && unit.name) || '組別交接';

    var descEl = document.getElementById('unit-desc-text');
    if (descEl) descEl.textContent = (unit && unit.description) || '';

    renderUserDirectorySelect(
      document.getElementById('meta-outgoingUserId'),
      usersDirectory,
      meta.outgoingUserId || ''
    );
    renderUserDirectorySelect(
      document.getElementById('meta-incomingUserId'),
      usersDirectory,
      meta.incomingUserId || ''
    );

    var setVal = function (id, val) {
      var el = document.getElementById(id);
      if (el) el.value = val || '';
    };
    setVal('meta-roleName', meta.roleName || (unit && unit.name) || '');
    setVal('meta-outgoingPerson', meta.outgoingPerson || '');
    setVal('meta-incomingPerson', meta.incomingPerson || '');
    setVal('meta-handoverDate', meta.handoverDate || '');
    setVal('meta-notes', meta.notes || '');

    var editableIds = [
      'meta-roleName',
      'meta-outgoingUserId',
      'meta-outgoingPerson',
      'meta-handoverDate',
      'meta-incomingUserId',
      'meta-incomingPerson',
      'meta-notes'
    ];
    editableIds.forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.disabled = !canEdit;
    });

    var dirtyHint = document.getElementById('meta-dirty-hint');
    if (dirtyHint) dirtyHint.textContent = canEdit ? '修改欄位後請按右側「儲存基本資料」。' : '目前為唯讀檢視模式。';

    var saveBtn = document.getElementById('btn-save-meta');
    if (saveBtn) saveBtn.disabled = !canEdit;
  }

  function renderReviewSection(unit, canReview) {
    var meta = (unit && unit.meta) || {};
    var rev = getReviewMeta(meta.reviewStatus);

    var summaryEl = document.getElementById('review-status-summary');
    if (summaryEl) {
      var info = '目前狀態：' + rev.icon + ' ' + rev.label;
      if (meta.reviewedBy) {
        info += '（核閱人：' + meta.reviewedBy + (meta.reviewedAt ? '｜' + String(meta.reviewedAt).slice(0, 10) : '') + '）';
      }
      summaryEl.textContent = info;
    }

    var formEl = document.getElementById('form-unit-review');
    var readonlyBox = document.getElementById('review-readonly-box');
    var readonlyNote = document.getElementById('review-readonly-note');
    var roleNote = document.getElementById('review-role-note');

    if (canReview) {
      if (formEl) formEl.hidden = false;
      if (readonlyBox) readonlyBox.hidden = true;
      if (roleNote) roleNote.textContent = '✅ 您具備本組監交核閱權限';
      var stSelect = document.getElementById('review-status');
      var noteInput = document.getElementById('review-note');
      if (stSelect) stSelect.value = meta.reviewStatus || 'pending';
      if (noteInput) noteInput.value = meta.reviewNote || '';
    } else {
      if (formEl) formEl.hidden = true;
      if (readonlyBox) readonlyBox.hidden = false;
      if (roleNote) roleNote.textContent = '由校長／本處室主任核閱';
      if (readonlyNote) {
        readonlyNote.textContent = meta.reviewNote
          ? '主管批示：' + meta.reviewNote
          : '尚無主管監交批示。完成清冊整理後，可請處室主任或校長於系統中核閱。';
      }
    }
  }

  function renderDashboard(unit, stats) {
    var s = stats || {
      total: 0,
      todo: 0,
      doing: 0,
      done: 0,
      highPending: 0,
      progressPercent: 0,
      assetsTotal: 0,
      assetsChecked: 0
    };

    var setText = function (id, val) {
      var el = document.getElementById(id);
      if (el) el.textContent = String(val);
    };

    setText('stat-total', s.total);
    setText('stat-done', s.done);
    setText('stat-doing', s.doing);
    setText('stat-todo', s.todo);
    setText('stat-high-pending', s.highPending);
    setText('stat-progress-percent', s.progressPercent);
    setText('stat-assets-progress', s.assetsChecked + ' / ' + s.assetsTotal + ' 項已點交');

    var urgentBox = document.getElementById('stat-urgent-box');
    if (urgentBox) {
      urgentBox.classList.toggle('has-urgent', s.highPending > 0);
    }

    var fill = document.getElementById('dashboard-progress-fill');
    if (fill) {
      fill.style.width = Math.max(0, Math.min(100, Number(s.progressPercent) || 0)) + '%';
    }
    var bar = document.getElementById('dashboard-progressbar');
    if (bar) {
      bar.setAttribute('aria-valuenow', String(s.progressPercent));
    }

    var summaryText = document.getElementById('dashboard-summary-text');
    if (summaryText) {
      if (s.total === 0) {
        summaryText.textContent = '目前本組尚無交接項目，可點選下方「新增交接項目」或匯入交接檔。';
      } else if (s.done === s.total) {
        summaryText.textContent = '🎉 太棒了！全部 ' + s.total + ' 項交接清冊皆已完成，可請主管核閱並列印簽收！';
      } else if (s.highPending > 0) {
        summaryText.textContent =
          '已完成 ' + s.done + ' / ' + s.total + ' 項，尚有 ' + s.highPending + ' 件「🔥 必做急件」待確認。';
      } else {
        summaryText.textContent = '已完成 ' + s.done + ' / ' + s.total + ' 項，穩健推進中！';
      }
    }

    setText('badge-tasks', Array.isArray(unit && unit.tasks) ? unit.tasks.length : 0);
    setText('badge-calendar', Array.isArray(unit && unit.calendar) ? unit.calendar.length : 0);
    setText('badge-assets', s.assetsChecked + '/' + s.assetsTotal);
    setText('badge-contacts', Array.isArray(unit && unit.contacts) ? unit.contacts.length : 0);
  }

  function renderTaskList(container, hintEl, filteredTasks, totalCount, labels) {
    if (!container) return;
    var list = Array.isArray(filteredTasks) ? filteredTasks : [];
    var statusLabels = (labels && labels.STATUS_LABELS) || {};
    var priorityLabels = (labels && labels.PRIORITY_LABELS) || {};

    if (hintEl) {
      if (totalCount === 0) {
        hintEl.textContent = '目前本組清冊為空（0 項）';
      } else if (list.length === totalCount) {
        hintEl.textContent = '共顯示全部 ' + totalCount + ' 項交接事項';
      } else {
        hintEl.textContent = '篩選結果：顯示 ' + list.length + ' 項（共 ' + totalCount + ' 項）';
      }
    }

    if (totalCount === 0) {
      container.innerHTML =
        '<div class="empty-state">' +
          '<div class="empty-state-icon" aria-hidden="true">📂</div>' +
          '<p class="empty-state-title">本組交接清冊目前是空的</p>' +
          '<p class="empty-state-desc">點選右上方「➕ 新增交接項目」，或使用「匯入本組 (.json)」載入既有的交接清冊。</p>' +
        '</div>';
      return;
    }

    if (list.length === 0) {
      container.innerHTML =
        '<div class="empty-state">' +
          '<div class="empty-state-icon" aria-hidden="true">🔍</div>' +
          '<p class="empty-state-title">找不到符合條件的交接項目</p>' +
          '<p class="empty-state-desc">試著換個關鍵字，或點選「清除篩選」查看全部項目。</p>' +
        '</div>';
      return;
    }

    container.innerHTML = list
      .map(function (task) {
        var st = getStatusMeta(task.status, statusLabels);
        var pr = getPriorityMeta(task.priority, priorityLabels);
        var itemCls =
          'task-item ' +
          (task.priority === 'high' ? 'priority-high ' : '') +
          (task.status === 'done' ? 'status-done' : '');

        var locationHtml = task.location
          ? '<p class="task-location">📍 存放位置：' + esc(task.location) + '</p>'
          : '';
        var detailHtml = task.detail
          ? '<p class="task-detail">' + esc(task.detail) + '</p>'
          : '';

        return (
          '<article class="' + itemCls.trim() + '">' +
            '<button type="button" class="task-status-btn ' + st.cls + '" data-action="cycle-task" data-id="' + esc(task.id) + '" title="點擊切換狀態">' +
              '<span>' + st.icon + ' ' + esc(st.label) + '</span>' +
              '<span class="status-click-hint">點一下切換</span>' +
            '</button>' +
            '<div class="task-main">' +
              '<div class="task-header-line">' +
                '<h4 class="task-title">' + esc(task.title) + '</h4>' +
                '<span class="badge ' + pr.cls + '">' + pr.icon + ' ' + esc(pr.label) + '</span>' +
                '<span class="badge badge-category">' + esc(task.category || '一般') + '</span>' +
              '</div>' +
              locationHtml +
              detailHtml +
            '</div>' +
            '<div class="task-actions">' +
              '<button type="button" class="btn-icon" data-action="edit-task" data-id="' + esc(task.id) + '" aria-label="編輯 ' + esc(task.title) + '">✏️ 編輯</button>' +
              '<button type="button" class="btn-icon btn-delete" data-action="delete-task" data-id="' + esc(task.id) + '" aria-label="刪除 ' + esc(task.title) + '">🗑️ 刪除</button>' +
            '</div>' +
          '</article>'
        );
      })
      .join('');
  }

  function renderCalendarList(container, sortedCalendar) {
    if (!container) return;
    var list = Array.isArray(sortedCalendar) ? sortedCalendar : [];

    if (list.length === 0) {
      container.innerHTML =
        '<div class="empty-state">' +
          '<div class="empty-state-icon" aria-hidden="true">📅</div>' +
          '<p class="empty-state-title">尚未建立本組學年行事曆提醒</p>' +
          '<p class="empty-state-desc">可以在上方新增各月份重要業務期限，系統將自動依 8 月到隔年 7 月排列。</p>' +
        '</div>';
      return;
    }

    container.innerHTML = list
      .map(function (item) {
        var noteHtml = item.note ? '<p class="calendar-note">' + esc(item.note) + '</p>' : '';
        return (
          '<article class="calendar-item">' +
            '<div class="month-badge" aria-label="' + esc(item.month) + '月">' +
              '<span class="month-badge-num">' + esc(item.month) + '</span>' +
              '<span class="month-badge-unit">月份</span>' +
            '</div>' +
            '<div>' +
              '<h4 class="calendar-title">' + esc(item.title) + '</h4>' +
              noteHtml +
            '</div>' +
            '<button type="button" class="btn-icon btn-delete" data-action="delete-calendar" data-id="' + esc(item.id) + '" aria-label="刪除 ' + esc(item.title) + '">🗑️ 刪除</button>' +
          '</article>'
        );
      })
      .join('');
  }

  function renderAssetList(container, assets) {
    if (!container) return;
    var list = Array.isArray(assets) ? assets : [];

    if (list.length === 0) {
      container.innerHTML =
        '<div class="empty-state">' +
          '<div class="empty-state-icon" aria-hidden="true">🔑</div>' +
          '<p class="empty-state-title">尚未登記本組系統權限或實體物品</p>' +
          '<p class="empty-state-desc">可於上方新增常用系統網址、鑰匙、職章、隨身碟等，方便點交打勾確認。</p>' +
        '</div>';
      return;
    }

    container.innerHTML = list
      .map(function (asset) {
        var isChecked = Boolean(asset.checked);
        var isItem = asset.type === '物品';
        var typeIcon = isItem ? '🗝️' : '💻';
        var typeCls = isItem ? 'type-item' : '';
        var placeLabel = isItem ? '保管位置' : '系統網址／入口';
        var noteHtml = asset.handoffNote
          ? '<p class="asset-note">📝 移交／點交說明：' + esc(asset.handoffNote) + '</p>'
          : '';

        return (
          '<article class="asset-item ' + (isChecked ? 'asset-checked' : '') + '">' +
            '<button type="button" class="asset-check-btn ' + (isChecked ? 'checked' : '') + '" data-action="toggle-asset" data-id="' + esc(asset.id) + '" aria-pressed="' + (isChecked ? 'true' : 'false') + '">' +
              (isChecked ? '✅ 已點交' : '⬜ 未點交') +
            '</button>' +
            '<div>' +
              '<div class="task-header-line">' +
                '<span class="asset-type-pill ' + typeCls + '">' + typeIcon + ' ' + esc(asset.type || '系統') + '</span>' +
                '<h4 class="asset-name">' + esc(asset.name) + '</h4>' +
              '</div>' +
              '<p class="asset-meta-line">' + placeLabel + '：' + formatSafeAccessOrPlace(asset.accessOrPlace) + '</p>' +
              noteHtml +
            '</div>' +
            '<button type="button" class="btn-icon btn-delete" data-action="delete-asset" data-id="' + esc(asset.id) + '" aria-label="刪除 ' + esc(asset.name) + '">🗑️ 刪除</button>' +
          '</article>'
        );
      })
      .join('');
  }

  function renderContactList(container, contacts) {
    if (!container) return;
    var list = Array.isArray(contacts) ? contacts : [];

    if (list.length === 0) {
      container.innerHTML =
        '<div class="empty-state" style="grid-column:1 / -1;">' +
          '<div class="empty-state-icon" aria-hidden="true">📞</div>' +
          '<p class="empty-state-title">尚未建立本組重要聯絡窗口</p>' +
          '<p class="empty-state-desc">把常用廠商、教育局承辦、維修師傅或合作診所記在這裡，讓接任老師安心交接。</p>' +
        '</div>';
      return;
    }

    container.innerHTML = list
      .map(function (c) {
        var orgHtml = c.org ? '<div class="contact-org">' + esc(c.org) + '</div>' : '';
        var phoneHtml = c.phone
          ? '<p class="contact-phone">☎️ ' + esc(c.phone) + '</p>'
          : '<p class="contact-phone">☎️ （未填寫電話）</p>';
        var noteHtml = c.note ? '<p class="contact-note">備註：' + esc(c.note) + '</p>' : '';

        return (
          '<article class="contact-card">' +
            '<div>' +
              '<div class="contact-top">' +
                '<div>' +
                  '<h4 class="contact-name">' + esc(c.name) + '</h4>' +
                  orgHtml +
                '</div>' +
                '<button type="button" class="btn-icon btn-delete" data-action="delete-contact" data-id="' + esc(c.id) + '" aria-label="刪除 ' + esc(c.name) + '">🗑️</button>' +
              '</div>' +
              phoneHtml +
              noteHtml +
            '</div>' +
          '</article>'
        );
      })
      .join('');
  }

  // --------------------------------------------------------------------------
  // 正式 A4 交接簽收單（含校長／主任監交核閱紀錄與三方簽章欄）
  // --------------------------------------------------------------------------
  function renderPrintSheet(container, unit, school, dept, stats, labels, sortedCalendar) {
    if (!container) return;
    var meta = (unit && unit.meta) || {};
    var tasks = Array.isArray(unit && unit.tasks) ? unit.tasks : [];
    var assets = Array.isArray(unit && unit.assets) ? unit.assets : [];
    var calendar = Array.isArray(sortedCalendar) ? sortedCalendar : [];
    var contacts = Array.isArray(unit && unit.contacts) ? unit.contacts : [];
    var s = stats || { total: 0, done: 0, doing: 0, todo: 0, highPending: 0, progressPercent: 0, assetsTotal: 0, assetsChecked: 0 };
    var statusLabels = (labels && labels.STATUS_LABELS) || { todo: '待處理', doing: '交接中', done: '已完成' };
    var priorityLabels = (labels && labels.PRIORITY_LABELS) || { high: '必做急件', normal: '一般事項', low: '參考資訊' };

    var schoolName = (school && school.name) || meta.schoolName || '';
    var academicYear = (school && school.academicYear) || meta.academicYear || '';
    var deptName = (dept && dept.name) || '';
    var unitTitle = meta.roleName || (unit && unit.name) || '';
    var fullRole = deptName && unitTitle && unitTitle.indexOf(deptName) === -1
      ? deptName + ' － ' + unitTitle
      : (unitTitle || deptName);

    var schoolDisplay = schoolName ? esc(schoolName) : '＿＿＿＿＿＿＿＿（學校／幼兒園名稱）';
    var yearDisplay = academicYear ? esc(academicYear) : '＿＿＿學年度';
    var roleDisplay = fullRole ? esc(fullRole) : '＿＿＿＿＿＿';
    var outgoingDisplay = meta.outgoingPerson ? esc(meta.outgoingPerson) : '＿＿＿＿＿＿';
    var incomingDisplay = meta.incomingPerson ? esc(meta.incomingPerson) : '＿＿＿＿＿＿';
    var dateDisplay = meta.handoverDate ? esc(meta.handoverDate) : '　　年　　月　　日';

    var rev = getReviewMeta(meta.reviewStatus);
    var reviewLine =
      rev.label +
      (meta.reviewedBy ? '（核閱人：' + esc(meta.reviewedBy) + (meta.reviewedAt ? '｜' + esc(String(meta.reviewedAt).slice(0, 10)) : '') + '）' : '') +
      (meta.reviewNote ? ' — ' + esc(meta.reviewNote) : '');

    var tasksRows = tasks.length
      ? tasks
          .map(function (t, idx) {
            var stLabel = getOwnLabel(statusLabels, t.status, t.status || '待處理');
            var prLabel = getOwnLabel(priorityLabels, t.priority, t.priority || '一般事項');
            var detailLine = t.detail
              ? '<div style="margin-top:3px;color:#475569;white-space:pre-line;">' + esc(t.detail) + '</div>'
              : '';
            return (
              '<tr>' +
                '<td style="text-align:center;width:44px;">' + (idx + 1) + '</td>' +
                '<td style="width:86px;">' + esc(t.category || '-') + '</td>' +
                '<td style="width:76px;">' + esc(prLabel) + '</td>' +
                '<td><strong>' + esc(t.title) + '</strong>' + detailLine + '</td>' +
                '<td style="width:150px;">' + esc(t.location || '—') + '</td>' +
                '<td style="width:70px;text-align:center;">' + esc(stLabel) + '</td>' +
              '</tr>'
            );
          })
          .join('')
      : '<tr><td colspan="6" style="text-align:center;color:#64748b;">（尚無交接項目）</td></tr>';

    var assetsRows = assets.length
      ? assets
          .map(function (a, idx) {
            return (
              '<tr>' +
                '<td style="text-align:center;width:44px;">' + (idx + 1) + '</td>' +
                '<td style="width:62px;text-align:center;">' + esc(a.type || '系統') + '</td>' +
                '<td>' + esc(a.name) + '</td>' +
                '<td>' + esc(a.accessOrPlace || '—') + '</td>' +
                '<td>' + esc(a.handoffNote || '—') + '</td>' +
                '<td style="width:76px;text-align:center;">' + (a.checked ? '☑ 已點交' : '☐ 未點交') + '</td>' +
              '</tr>'
            );
          })
          .join('')
      : '<tr><td colspan="6" style="text-align:center;color:#64748b;">（尚無系統或物品清點資料）</td></tr>';

    var calendarRows = calendar.length
      ? calendar
          .map(function (c) {
            return (
              '<tr>' +
                '<td style="width:72px;text-align:center;font-weight:700;">' + esc(c.month) + ' 月</td>' +
                '<td style="width:220px;font-weight:700;">' + esc(c.title) + '</td>' +
                '<td>' + esc(c.note || '—') + '</td>' +
              '</tr>'
            );
          })
          .join('')
      : '<tr><td colspan="3" style="text-align:center;color:#64748b;">（尚無學年行事曆提醒）</td></tr>';

    var contactRows = contacts.length
      ? contacts
          .map(function (c) {
            return (
              '<tr>' +
                '<td style="width:120px;font-weight:700;">' + esc(c.name) + '</td>' +
                '<td style="width:160px;">' + esc(c.org || '—') + '</td>' +
                '<td style="width:150px;">' + esc(c.phone || '—') + '</td>' +
                '<td>' + esc(c.note || '—') + '</td>' +
              '</tr>'
            );
          })
          .join('')
      : '<tr><td colspan="4" style="text-align:center;color:#64748b;">（尚無重要聯絡窗口）</td></tr>';

    var notesBlock = meta.notes
      ? '<div class="sheet-notes-box"><strong>整體交接提醒與備註：</strong><br>' + esc(meta.notes) + '</div>'
      : '';

    container.innerHTML =
      '<div class="sheet-header">' +
        '<p class="sheet-school">' + schoolDisplay + '</p>' +
        '<h2 class="sheet-title">' + yearDisplay + ' 業務交接清冊與簽收單</h2>' +
        '<p class="sheet-subtitle">處室／組別：' + roleDisplay + ' ｜ 交接進度：' + s.done + '/' + s.total + ' 項完成（' + s.progressPercent + '%），物品點交 ' + s.assetsChecked + '/' + s.assetsTotal + ' 項</p>' +
      '</div>' +

      '<section class="sheet-section">' +
        '<h3 class="sheet-section-title">一、交接基本資料與監交核閱紀錄</h3>' +
        '<div class="sheet-table-wrap">' +
          '<table class="sheet-table sheet-meta-table">' +
            '<tbody>' +
              '<tr>' +
                '<th>學校／園所</th><td>' + schoolDisplay + '</td>' +
                '<th>學年度</th><td>' + yearDisplay + '</td>' +
              '</tr>' +
              '<tr>' +
                '<th>處室／組別</th><td>' + roleDisplay + '</td>' +
                '<th>預計交接日</th><td>' + dateDisplay + '</td>' +
              '</tr>' +
              '<tr>' +
                '<th>移交人</th><td>' + outgoingDisplay + '</td>' +
                '<th>接任人</th><td>' + incomingDisplay + '</td>' +
              '</tr>' +
              '<tr>' +
                '<th>監交核閱</th><td colspan="3">' + reviewLine + '</td>' +
              '</tr>' +
            '</tbody>' +
          '</table>' +
        '</div>' +
        notesBlock +
      '</section>' +

      '<section class="sheet-section">' +
        '<h3 class="sheet-section-title">二、業務交接清冊（共 ' + tasks.length + ' 項）</h3>' +
        '<div class="sheet-table-wrap">' +
          '<table class="sheet-table">' +
            '<thead>' +
              '<tr>' +
                '<th>項次</th><th>分類</th><th>優先級</th><th>交接項目與承辦說明</th><th>存放位置</th><th>狀態</th>' +
              '</tr>' +
            '</thead>' +
            '<tbody>' + tasksRows + '</tbody>' +
          '</table>' +
        '</div>' +
      '</section>' +

      '<section class="sheet-section">' +
        '<h3 class="sheet-section-title">三、系統權限與實體物品點交表（共 ' + assets.length + ' 項）</h3>' +
        '<p class="sheet-security-note">※ 資安原則：本表僅記錄系統入口網址與權限移交／重置方式，不記載明文密碼。</p>' +
        '<div class="sheet-table-wrap">' +
          '<table class="sheet-table">' +
            '<thead>' +
              '<tr>' +
                '<th>項次</th><th>類型</th><th>名稱</th><th>系統網址／保管位置</th><th>移交／點交說明</th><th>點交確認</th>' +
              '</tr>' +
            '</thead>' +
            '<tbody>' + assetsRows + '</tbody>' +
          '</table>' +
        '</div>' +
      '</section>' +

      '<section class="sheet-section">' +
        '<h3 class="sheet-section-title">四、學年行事曆重要提醒（8 月 ～ 7 月）</h3>' +
        '<div class="sheet-table-wrap">' +
          '<table class="sheet-table">' +
            '<thead>' +
              '<tr><th>月份</th><th>重要事項</th><th>提醒說明</th></tr>' +
            '</thead>' +
            '<tbody>' + calendarRows + '</tbody>' +
          '</table>' +
        '</div>' +
      '</section>' +

      '<section class="sheet-section">' +
        '<h3 class="sheet-section-title">五、重要聯絡窗口</h3>' +
        '<div class="sheet-table-wrap">' +
          '<table class="sheet-table">' +
            '<thead>' +
              '<tr><th>聯絡人／窗口</th><th>單位／廠商</th><th>聯絡電話</th><th>備註</th></tr>' +
            '</thead>' +
            '<tbody>' + contactRows + '</tbody>' +
          '</table>' +
        '</div>' +
      '</section>' +

      '<section class="signoff-section">' +
        '<p class="signoff-statement">茲確認上述各項業務文件、電子資料、系統權限移交方式及實體物品皆已點交清楚無誤，特此簽章存查。</p>' +
        '<div class="signoff-grid">' +
          '<div class="signoff-box">' +
            '<div><div class="signoff-role">移交人簽章</div><div class="signoff-name">姓名：' + outgoingDisplay + '</div></div>' +
            '<div class="signoff-date">日期：　　年　　月　　日</div>' +
          '</div>' +
          '<div class="signoff-box">' +
            '<div><div class="signoff-role">接任人簽章</div><div class="signoff-name">姓名：' + incomingDisplay + '</div></div>' +
            '<div class="signoff-date">日期：　　年　　月　　日</div>' +
          '</div>' +
          '<div class="signoff-box">' +
            '<div><div class="signoff-role">監交人／主管簽章</div><div class="signoff-name">姓名：' + (meta.reviewedBy ? esc(meta.reviewedBy) : '') + '</div></div>' +
            '<div class="signoff-date">日期：　　年　　月　　日</div>' +
          '</div>' +
        '</div>' +
      '</section>';
  }

  // --------------------------------------------------------------------------
  // 系統管理中心渲染：帳號表格與處組架構卡片
  // --------------------------------------------------------------------------
  function renderAdminUsersTable(tbody, users, departments, unitsSummary, roleLabels) {
    if (!tbody) return;
    var list = Array.isArray(users) ? users : [];
    if (list.length === 0) {
      tbody.innerHTML =
        '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);">尚無使用者資料</td></tr>';
      return;
    }

    tbody.innerHTML = list
      .map(function (u) {
        var idsHtml = (Array.isArray(u.identities) ? u.identities : [])
          .map(function (idObj) {
            return (
              '<span class="admin-id-tag">' +
              esc(formatIdentityLabel(idObj, departments, unitsSummary, roleLabels)) +
              '</span>'
            );
          })
          .join('');

        var statusBadge = u.active
          ? '<span class="badge review-badge-reviewed">✅ 啟用中</span>'
          : '<span class="badge review-badge-revision">⛔ 已停用</span>';

        return (
          '<tr>' +
            '<td><code>' + esc(u.username) + '</code></td>' +
            '<td><strong>' + esc(u.displayName) + '</strong></td>' +
            '<td><div class="admin-user-identities">' + idsHtml + '</div></td>' +
            '<td>' + statusBadge + '</td>' +
            '<td>' +
              '<div class="admin-action-group">' +
                '<button type="button" class="btn-icon" data-action="admin-edit-user" data-user-id="' + esc(u.id) + '">✏️ 編輯身份</button>' +
                '<button type="button" class="btn-icon" data-action="admin-reset-pwd" data-user-id="' + esc(u.id) + '">🔑 重設密碼</button>' +
                '<button type="button" class="btn-icon" data-action="admin-toggle-user" data-user-id="' + esc(u.id) + '">' +
                  (u.active ? '⛔ 停用' : '✅ 啟用') +
                '</button>' +
              '</div>' +
            '</td>' +
          '</tr>'
        );
      })
      .join('');
  }

  function renderAdminOrgDepts(container, departments, unitsSummary) {
    if (!container) return;
    var depts = Array.isArray(departments) ? departments.slice() : [];
    depts.sort(function (a, b) {
      return (Number(a.order) || 0) - (Number(b.order) || 0);
    });
    var units = Array.isArray(unitsSummary) ? unitsSummary : [];

    container.innerHTML = depts
      .map(function (dept) {
        var deptUnits = units.filter(function (u) {
          return u.departmentId === dept.id;
        });

        var rowsHtml = deptUnits.length
          ? deptUnits
              .map(function (u) {
                return (
                  '<div class="admin-unit-row">' +
                    '<div>' +
                      '<strong>' + esc(u.name) + '</strong>' +
                      (u.description
                        ? '<div style="font-size:0.8rem;color:var(--text-muted);">' + esc(u.description) + '</div>'
                        : '') +
                    '</div>' +
                    '<div class="admin-action-group">' +
                      '<button type="button" class="btn-icon" data-action="admin-edit-unit" data-unit-id="' + esc(u.id) + '">✏️</button>' +
                      '<button type="button" class="btn-icon btn-delete" data-action="admin-delete-unit" data-unit-id="' + esc(u.id) + '">🗑️</button>' +
                    '</div>' +
                  '</div>'
                );
              })
              .join('')
          : '<p class="card-hint" style="margin:4px 0;">此處室目前沒有組別，可點右上角新增。</p>';

        return (
          '<article class="admin-dept-card">' +
            '<div class="admin-dept-header">' +
              '<h4 class="admin-dept-name">' + esc(dept.icon || '🏛️') + ' ' + esc(dept.name) + '</h4>' +
              '<button type="button" class="btn btn-secondary btn-sm" data-action="admin-add-unit-in-dept" data-dept-id="' + esc(dept.id) + '">➕ 新增</button>' +
            '</div>' +
            rowsHtml +
          '</article>'
        );
      })
      .join('');
  }

  function formatFileSize(bytes) {
    var num = Number(bytes) || 0;
    if (num < 1024) return num + ' B';
    if (num < 1024 * 1024) return (num / 1024).toFixed(1) + ' KB';
    return (num / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function renderParsedPreviewList(
    container,
    summaryEl,
    commitBtn,
    candidates,
    fileSummaries,
    categories,
    priorityLabels
  ) {
    var list = Array.isArray(candidates) ? candidates : [];
    var files = Array.isArray(fileSummaries) ? fileSummaries : [];
    var catList = Array.isArray(categories) && categories.length
      ? categories
      : ['系統帳號', '實體物品', '文件檔案', '例行業務', '特殊提醒'];
    var prLabels = priorityLabels || { high: '必做急件', normal: '一般事項', low: '參考資訊' };

    var selectedCount = list.filter(function (c) {
      return c && c.selected;
    }).length;

    if (summaryEl) {
      if (files.length === 1) {
        summaryEl.textContent = files[0].notice
          ? '「' + files[0].filename + '」：' + files[0].notice
          : '已從「' +
            files[0].filename +
            '」' +
            (files[0].fileTypeLabel ? '（' + files[0].fileTypeLabel + '）' : '') +
            '辨識出 ' +
            list.length +
            ' 筆候選項目，請勾選或微調後一鍵加入清冊。';
      } else if (files.length > 1) {
        summaryEl.textContent =
          '已從 ' +
          files.length +
          ' 個檔案共辨識出 ' +
          list.length +
          ' 筆候選項目，請勾選或微調後一鍵加入清冊。';
      } else {
        summaryEl.textContent = '共 ' + list.length + ' 筆候選項目。';
      }
    }

    if (commitBtn) {
      commitBtn.textContent = '✅ 一鍵加入交接清冊（已選 ' + selectedCount + ' 筆）';
      commitBtn.disabled = selectedCount === 0;
    }

    if (!container) return;
    if (list.length === 0) {
      container.innerHTML =
        '<p class="card-hint" style="margin:6px 0;">尚無待加入的候選項目。</p>';
      return;
    }

    container.innerHTML = list
      .map(function (item, idx) {
        var isChecked = Boolean(item.selected);
        var catOptions = catList
          .map(function (c) {
            var sel = c === item.category ? ' selected' : '';
            return '<option value="' + esc(c) + '"' + sel + '>' + esc(c) + '</option>';
          })
          .join('');
        var prKeys = ['high', 'normal', 'low'];
        var prOptions = prKeys
          .map(function (k) {
            var sel = k === item.priority ? ' selected' : '';
            return (
              '<option value="' +
              esc(k) +
              '"' +
              sel +
              '>' +
              esc(getOwnLabel(prLabels, k, k)) +
              '</option>'
            );
          })
          .join('');

        return (
          '<article class="preview-task-row ' + (isChecked ? '' : 'is-unchecked') + '" data-preview-row="' + idx + '">' +
            '<div class="preview-check-wrap">' +
              '<input type="checkbox" data-preview-index="' + idx + '" data-field="selected" aria-label="勾選加入第 ' + (idx + 1) + ' 筆"' + (isChecked ? ' checked' : '') + '>' +
            '</div>' +
            '<div class="preview-fields-grid">' +
              '<label class="form-field">' +
                '<span class="field-label">項目名稱</span>' +
                '<input type="text" data-preview-index="' + idx + '" data-field="title" value="' + esc(item.title || '') + '">' +
              '</label>' +
              '<label class="form-field">' +
                '<span class="field-label">分類</span>' +
                '<select data-preview-index="' + idx + '" data-field="category">' + catOptions + '</select>' +
              '</label>' +
              '<label class="form-field">' +
                '<span class="field-label">重要程度</span>' +
                '<select data-preview-index="' + idx + '" data-field="priority">' + prOptions + '</select>' +
              '</label>' +
              '<label class="form-field preview-field-full">' +
                '<span class="field-label">檔案／存放位置</span>' +
                '<input type="text" data-preview-index="' + idx + '" data-field="location" value="' + esc(item.location || '') + '" placeholder="來源檔案或存放路徑">' +
              '</label>' +
              '<label class="form-field preview-field-full">' +
                '<span class="field-label">承辦說明</span>' +
                '<textarea rows="2" data-preview-index="' + idx + '" data-field="detail">' + esc(item.detail || '') + '</textarea>' +
              '</label>' +
              (item.sourceFile
                ? '<div class="preview-source-tag preview-field-full">📄 來源檔案：' + esc(item.sourceFile) + '</div>'
                : '') +
            '</div>' +
          '</article>'
        );
      })
      .join('');
  }

  function renderUnitAttachments(container, countEl, attachments, unitId, canEdit, getDownloadUrlFn) {
    var list = Array.isArray(attachments) ? attachments : [];
    if (countEl) {
      countEl.textContent = list.length + ' 份';
    }
    if (!container) return;

    if (list.length === 0) {
      container.innerHTML =
        '<p class="card-hint" style="margin:2px 0;">尚無已上傳的參考檔案；上傳檔案進行自動辨識時，原檔將安全留存於此處供接任同仁下載。</p>';
      return;
    }

    container.innerHTML = list
      .map(function (att) {
        var dlUrl =
          typeof getDownloadUrlFn === 'function' ? getDownloadUrlFn(unitId, att.id) : '#';
        var safeDlHref = dlUrl.indexOf('/api/units/') === 0 ? esc(dlUrl) : '#';
        var sizeStr = formatFileSize(att.size !== undefined ? att.size : att.sizeBytes);
        var dateStr = att.uploadedAt ? String(att.uploadedAt).slice(0, 10) : '';
        var typeText = att.fileTypeLabel || att.parserType || att.ext || '';
        var typeBadge = typeText
          ? '<span class="badge badge-category">' + esc(typeText) + '</span>'
          : '';
        var genCount =
          typeof att.generatedCount === 'number'
            ? att.generatedCount
            : typeof att.extractedCount === 'number'
              ? att.extractedCount
              : 0;
        var deleteBtnHtml = canEdit
          ? '<button type="button" class="btn-icon btn-delete" data-action="delete-attachment" data-id="' +
            esc(att.id) +
            '" aria-label="刪除附件 ' +
            esc(att.originalName || '') +
            '">🗑️ 刪除</button>'
          : '';

        return (
          '<article class="attachment-item">' +
            '<div class="attachment-info">' +
              '<div class="task-header-line">' +
                '<span class="attachment-name">📄 ' + esc(att.originalName || '未命名檔案') + '</span>' +
                typeBadge +
              '</div>' +
              '<div class="attachment-meta">' +
                '<span>大小：' + esc(sizeStr) + '</span>' +
                (att.uploadedBy ? '<span>上傳者：' + esc(att.uploadedBy) + '</span>' : '') +
                (dateStr ? '<span>日期：' + esc(dateStr) + '</span>' : '') +
                (genCount > 0 ? '<span>辨識 ' + genCount + ' 筆</span>' : '') +
              '</div>' +
            '</div>' +
            '<div class="attachment-actions">' +
              '<a class="btn btn-secondary btn-sm" href="' + safeDlHref + '" download>⬇️ 下載原檔</a>' +
              deleteBtnHtml +
            '</div>' +
          '</article>'
        );
      })
      .join('');
  }

  function showToast(message, type) {
    var container = document.getElementById('toast-container');
    if (!container) return;
    var toast = document.createElement('div');
    var cls = type ? 'toast toast-' + type : 'toast';
    toast.className = cls;
    toast.textContent = String(message || '');
    container.appendChild(toast);

    setTimeout(function () {
      if (toast.parentNode === container) {
        container.removeChild(toast);
      }
    }, 3800);
  }

  return {
    isSafeHttpUrl: isSafeHttpUrl,
    formatIdentityLabel: formatIdentityLabel,
    renderDemoAccounts: renderDemoAccounts,
    renderUserIdentityBadges: renderUserIdentityBadges,
    renderSidebarDeptTree: renderSidebarDeptTree,
    renderSchoolOverview: renderSchoolOverview,
    populateSelectOptions: populateSelectOptions,
    renderUserDirectorySelect: renderUserDirectorySelect,
    renderUnitMetaForm: renderUnitMetaForm,
    renderReviewSection: renderReviewSection,
    renderDashboard: renderDashboard,
    renderTaskList: renderTaskList,
    renderCalendarList: renderCalendarList,
    renderAssetList: renderAssetList,
    renderContactList: renderContactList,
    renderPrintSheet: renderPrintSheet,
    renderAdminUsersTable: renderAdminUsersTable,
    renderAdminOrgDepts: renderAdminOrgDepts,
    formatFileSize: formatFileSize,
    renderParsedPreviewList: renderParsedPreviewList,
    renderUnitAttachments: renderUnitAttachments,
    showToast: showToast
  };
});
