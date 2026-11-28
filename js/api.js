/* ==========================================================================
   校園交接通 v2.0 — 前端 REST API 封裝層 (js/api.js)
   零外部依賴，統一處理認證 Cookie、CSRF 標頭、401 逾時通知與友善中文錯誤。
   ========================================================================== */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.HandoverAPI = api;
})(typeof globalThis !== 'undefined' ? globalThis : window, function (root) {
  'use strict';

  var unauthorizedHandler = null;

  function isFileProtocol() {
    return Boolean(root.location && root.location.protocol === 'file:');
  }

  function setUnauthorizedHandler(fn) {
    unauthorizedHandler = typeof fn === 'function' ? fn : null;
  }

  function encodePart(val) {
    return encodeURIComponent(String(val || ''));
  }

  function createApiError(message, status, payload) {
    var err = new Error(message || '操作失敗，請稍後再試。');
    err.status = status || 0;
    err.payload = payload || null;
    return err;
  }

  function request(method, url, body, options) {
    var opts = options || {};

    if (isFileProtocol()) {
      return Promise.reject(
        createApiError(
          '偵測到您直接雙擊開啟 HTML 檔（file://）。v2.0 多人權限版請先在專案資料夾執行「node server.mjs」，再用瀏覽器開啟「http://localhost:3000」。',
          0
        )
      );
    }

    var headers = {
      Accept: 'application/json',
      'X-Requested-With': 'CampusHandover'
    };

    var fetchOpts = {
      method: method,
      credentials: 'same-origin',
      headers: headers
    };

    if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      fetchOpts.body = JSON.stringify(body);
    }

    return root.fetch(url, fetchOpts).then(
      function (res) {
        return res
          .text()
          .then(function (text) {
            var data = null;
            if (text) {
              try {
                data = JSON.parse(text);
              } catch (_err) {
                data = null;
              }
            }

            if (res.status === 401 && !opts.skipUnauthorizedHook && unauthorizedHandler) {
              unauthorizedHandler(
                (data && data.error) || '登入已逾時或已在其他裝置登出，請重新登入。'
              );
            }

            if (!res.ok) {
              var msg =
                (data && data.error) ||
                (res.status === 403
                  ? '您沒有權限執行此操作。'
                  : res.status === 404
                    ? '找不到指定的資料。'
                    : '伺服器回應錯誤（HTTP ' + res.status + '）。');
              throw createApiError(msg, res.status, data);
            }

            return data !== null ? data : { ok: true, rawText: text };
          });
      },
      function () {
        throw createApiError(
          '無法連線到校內伺服器，請確認「node server.mjs」是否已啟動。',
          0
        );
      }
    );
  }

  return {
    isFileProtocol: isFileProtocol,
    setUnauthorizedHandler: setUnauthorizedHandler,

    // 認證
    getMe: function () {
      return request('GET', '/api/auth/me', undefined, { skipUnauthorizedHook: true });
    },
    login: function (username, password) {
      return request(
        'POST',
        '/api/auth/login',
        { username: username, password: password },
        { skipUnauthorizedHook: true }
      );
    },
    logout: function () {
      return request('POST', '/api/auth/logout', {}, { skipUnauthorizedHook: true });
    },
    changePassword: function (oldPassword, newPassword) {
      return request('POST', '/api/auth/change-password', {
        oldPassword: oldPassword,
        newPassword: newPassword
      });
    },

    // 工作台總覽
    getWorkspace: function () {
      return request('GET', '/api/workspace');
    },

    // 單一組別
    getUnit: function (unitId) {
      return request('GET', '/api/units/' + encodePart(unitId));
    },
    updateUnitMeta: function (unitId, patch) {
      return request('PATCH', '/api/units/' + encodePart(unitId) + '/meta', patch);
    },
    updateUnitReview: function (unitId, payload) {
      return request('PATCH', '/api/units/' + encodePart(unitId) + '/review', payload);
    },
    addTask: function (unitId, taskInput) {
      return request('POST', '/api/units/' + encodePart(unitId) + '/tasks', taskInput);
    },
    addTasksBatch: function (unitId, tasks) {
      return request('POST', '/api/units/' + encodePart(unitId) + '/tasks/batch', {
        tasks: tasks
      });
    },
    parseUnitFile: function (unitId, payload) {
      return request('POST', '/api/units/' + encodePart(unitId) + '/files/parse', payload);
    },
    getAttachmentDownloadUrl: function (unitId, attachmentId) {
      return (
        '/api/units/' +
        encodePart(unitId) +
        '/attachments/' +
        encodePart(attachmentId) +
        '/download'
      );
    },
    deleteAttachment: function (unitId, attachmentId) {
      return request(
        'DELETE',
        '/api/units/' + encodePart(unitId) + '/attachments/' + encodePart(attachmentId)
      );
    },
    updateTask: function (unitId, taskId, patch) {
      return request(
        'PATCH',
        '/api/units/' + encodePart(unitId) + '/tasks/' + encodePart(taskId),
        patch
      );
    },
    cycleTask: function (unitId, taskId) {
      return request(
        'POST',
        '/api/units/' + encodePart(unitId) + '/tasks/' + encodePart(taskId) + '/cycle',
        {}
      );
    },
    deleteTask: function (unitId, taskId) {
      return request(
        'DELETE',
        '/api/units/' + encodePart(unitId) + '/tasks/' + encodePart(taskId)
      );
    },
    addCalendar: function (unitId, item) {
      return request('POST', '/api/units/' + encodePart(unitId) + '/calendar', item);
    },
    deleteCalendar: function (unitId, itemId) {
      return request(
        'DELETE',
        '/api/units/' + encodePart(unitId) + '/calendar/' + encodePart(itemId)
      );
    },
    addAsset: function (unitId, asset) {
      return request('POST', '/api/units/' + encodePart(unitId) + '/assets', asset);
    },
    toggleAsset: function (unitId, assetId) {
      return request(
        'POST',
        '/api/units/' + encodePart(unitId) + '/assets/' + encodePart(assetId) + '/toggle',
        {}
      );
    },
    deleteAsset: function (unitId, assetId) {
      return request(
        'DELETE',
        '/api/units/' + encodePart(unitId) + '/assets/' + encodePart(assetId)
      );
    },
    addContact: function (unitId, contact) {
      return request('POST', '/api/units/' + encodePart(unitId) + '/contacts', contact);
    },
    deleteContact: function (unitId, contactId) {
      return request(
        'DELETE',
        '/api/units/' + encodePart(unitId) + '/contacts/' + encodePart(contactId)
      );
    },
    exportUnit: function (unitId) {
      return request('GET', '/api/units/' + encodePart(unitId) + '/export');
    },
    importUnit: function (unitId, jsonString) {
      return request('POST', '/api/units/' + encodePart(unitId) + '/import', {
        jsonString: jsonString
      });
    },
    applyUnitPreset: function (unitId, departmentId, clear) {
      return request('POST', '/api/units/' + encodePart(unitId) + '/preset', {
        departmentId: departmentId,
        clear: Boolean(clear)
      });
    },

    // 系統管理者專屬 API
    updateSchool: function (patch) {
      return request('PATCH', '/api/admin/school', patch);
    },
    listUsers: function () {
      return request('GET', '/api/admin/users');
    },
    createUser: function (payload) {
      return request('POST', '/api/admin/users', payload);
    },
    updateUser: function (userId, payload) {
      return request('PATCH', '/api/admin/users/' + encodePart(userId), payload);
    },
    resetUserPassword: function (userId, newPassword) {
      return request(
        'POST',
        '/api/admin/users/' + encodePart(userId) + '/reset-password',
        { newPassword: newPassword }
      );
    },
    createUnit: function (payload) {
      return request('POST', '/api/admin/units', payload);
    },
    updateUnitDefinition: function (unitId, payload) {
      return request('PATCH', '/api/admin/units/' + encodePart(unitId), payload);
    },
    deleteUnit: function (unitId) {
      return request('DELETE', '/api/admin/units/' + encodePart(unitId));
    },
    getSchoolBackup: function () {
      return request('GET', '/api/admin/backup');
    },
    restoreSchoolBackup: function (jsonString) {
      return request('POST', '/api/admin/restore', { jsonString: jsonString });
    }
  };
});
