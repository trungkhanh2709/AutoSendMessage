const { contextBridge, ipcRenderer } = require('electron');

function normalizeGetResult(keys, data) {
  if (keys == null) return data;
  if (typeof keys === 'string') return { [keys]: data[keys] };
  if (Array.isArray(keys)) {
    return keys.reduce((result, key) => {
      result[key] = data[key];
      return result;
    }, {});
  }
  if (typeof keys === 'object') {
    return Object.keys(keys).reduce((result, key) => {
      result[key] = data[key] === undefined ? keys[key] : data[key];
      return result;
    }, {});
  }
  return {};
}

const desktopApi = {
  storage: {
    local: {
      get(keys, callback) {
        ipcRenderer.invoke('storage:get', keys).then((data) => {
          callback(normalizeGetResult(keys, data || {}));
        });
      },
      set(values, callback) {
        ipcRenderer.invoke('storage:set', values || {}).then(() => {
          if (callback) callback();
        });
      }
    }
  },
  runtime: {
    lastError: null,
    sendMessage(message, callback) {
      desktopApi.runtime.lastError = null;
      ipcRenderer.invoke('runtime:message', message).then((response) => {
        if (callback) callback(response);
      }).catch((error) => {
        desktopApi.runtime.lastError = { message: error.message };
        if (callback) callback({ success: false, reason: error.message });
      });
    }
  },
  system: {
    requestShutdown() {
      return ipcRenderer.invoke('system:shutdown');
    }
  },
  config: {
    get() {
      return ipcRenderer.invoke('config:get');
    }
  }
};

ipcRenderer.on('scheduler:update', (_event, payload) => {
  window.dispatchEvent(new CustomEvent('scheduler:update', { detail: payload }));
});

contextBridge.exposeInMainWorld('messengerScheduler', desktopApi);
