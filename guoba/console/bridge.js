const query = new URLSearchParams(location.search);
const native = window.__GUOBA__;
const token = native?.token || query.get("token") || "";
const nextBase = native?.apiBase || query.get("__apiBase");

function changeView(settings) {
  const target = new URL(location.href);
  if (settings) target.searchParams.set("view", "settings");
  else target.searchParams.delete("view");
  location.replace(target.href);
}

async function request(path, options = {}) {
  const headers = new Headers(options.headers);
  headers.set("Content-Type", "application/json");
  let url;
  if (window.__QQM_NEXT__) {
    if (!nextBase || !token) throw new Error("请从锅巴扩展页面重新打开");
    url = new URL(nextBase + "/" + path, location.href);
    if (url.origin !== location.origin || !url.pathname.includes("/api/custom/")) {
      throw new Error("无效的锅巴接口地址");
    }
    headers.set(native?.tokenKey || "guoba-access-token", token);
  } else {
    url = new URL("./api/" + path, location.href);
    url.searchParams.set("token", token);
  }
  const res = await fetch(url, {
    cache: "no-store",
    ...options,
    headers,
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok || data.ok === false) {
    const error = new Error(data.error || `请求失败（HTTP ${res.status}）`);
    error.status = res.status;
    error.code = data.code || "";
    throw error;
  }
  return data;
}

window.QQMusicBridge = {
  platformLabel: "YUNZAI / GUOBA / QQMUSIC",
  themeKey: "qqmusic.console.theme",
  storageKey: "qqmusic.console.job",
  request,
  async getApiConfig() {
    return request("api-config");
  },
  async saveApiConfig(payload) {
    return request("api-config", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    });
  },
  backToLibrary: window.__QQM_NEXT__ ? () => changeView(false) : null,
  openSettings() {
    if (window.__QQM_NEXT__) return changeView(true);
    location.href = "./settings.html";
  },
  async ready() {},
};
