const bridge = window.QQMusicBridge || {};
const $ = (id) => document.getElementById(id);
const THEME_KEY = bridge.themeKey || "qqmusic.console.theme";

function storeGet(key) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function storeSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* iframe sandbox 下忽略 */
  }
}

function applyTheme(theme) {
  const dark = theme === "dark";
  if (dark) document.documentElement.dataset.theme = "dark";
  else delete document.documentElement.dataset.theme;
  $("theme-toggle").textContent = dark ? "LIGHT" : "DARK";
}

function parentTheme() {
  try {
    return window.parent.document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

function setStatus(text, bad = false) {
  const pill = $("status-pill");
  pill.textContent = text;
  pill.classList.toggle("bad", Boolean(bad));
}

async function loadConfig() {
  $("settings-status").textContent = "正在读取 API 配置…";
  try {
    const data = await bridge.getApiConfig();
    const configured = Boolean(data.hasToken || data.apiToken);
    $("api-base").value = String(data.apiBase || "");
    $("api-token").value = "";
    $("api-token").placeholder = configured ? "已配置，留空保留原值" : "API Token";
    $("api-token").disabled = $("api-base").disabled = Boolean(data.managed);
    $("save-settings").hidden = false;
    $("card-output-mode").value = ["motion", "video"].includes(data.cardOutputMode)
      ? data.cardOutputMode
      : "static";
    $("settings-status").textContent = data.managed ? "API 由 NoneBot 环境配置管理；卡片输出方式可在此修改。" : configured
      ? "已配置 API Token；保存后立即生效。"
      : "还没有配置 API Token，填写后保存。";
    setStatus(configured ? "已连接" : "未配置 Token", !configured);
  } catch (error) {
    setStatus("读取失败", true);
    $("settings-status").textContent = `读取失败：${error.message || error}`;
  }
}

async function saveConfig() {
  const button = $("save-settings");
  button.disabled = true;
  $("settings-status").textContent = "正在保存…";
  try {
    const data = await bridge.saveApiConfig({
      apiBase: $("api-base").value.trim(),
      apiToken: $("api-token").value.trim(),
      cardOutputMode: $("card-output-mode").value,
    });
    $("settings-status").textContent = data.message || "保存成功";
    setStatus("已保存");
    await loadConfig();
  } catch (error) {
    setStatus("保存失败", true);
    $("settings-status").textContent = `保存失败：${error.message || error}`;
  } finally {
    button.disabled = false;
  }
}

function showMcp(data) {
  $("mcp-enable").checked = data.mcpEnable === true;
  $("mcp-status").textContent = [data.message, data.status].filter(Boolean).join("\n");
}

async function loadMcp() {
  if (typeof bridge.getMcpConfig !== "function" || typeof bridge.saveMcpConfig !== "function") return;
  $("mcp-settings").hidden = false;
  try {
    showMcp(await bridge.getMcpConfig());
    $("mcp-enable").disabled = false;
    $("save-mcp").disabled = false;
  } catch {
    $("mcp-status").textContent = "MCP 状态读取失败，请刷新页面或检查插件版本；不会自动改动开关。";
  }
}

async function saveMcp() {
  $("save-mcp").disabled = true;
  $("mcp-enable").disabled = true;
  $("mcp-status").textContent = "正在保存并应用 MCP 开关…";
  try {
    showMcp(await bridge.saveMcpConfig({ mcpEnable: $("mcp-enable").checked }));
  } catch {
    // Restore the displayed switch from the actual server state; do not claim success.
    try { showMcp(await bridge.getMcpConfig()); }
    catch { $("save-mcp").dataset.reloadRequired = "1"; }
    $("mcp-status").textContent = "MCP 保存未确认成功，请检查服务器状态或刷新页面，不要把未确认的设置当作已生效。";
  } finally {
    const blocked = $("save-mcp").dataset.reloadRequired === "1";
    $("save-mcp").disabled = blocked;
    $("mcp-enable").disabled = blocked;
  }
}

function bind() {
  $("theme-toggle").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    storeSet(THEME_KEY, next);
    applyTheme(next);
  });
  $("back").addEventListener("click", () => {
    if (history.length > 1) history.back();
    else location.href = "./index.html";
  });
  $("save-settings").addEventListener("click", saveConfig);
  $("save-mcp").addEventListener("click", saveMcp);
}

async function main() {
  applyTheme(storeGet(THEME_KEY) || parentTheme());
  bind();
  if (typeof bridge.getApiConfig !== "function") {
    setStatus("连接失败", true);
    $("settings-status").textContent = "当前框架的 WebUI bridge 未提供 API 配置接口。";
    return;
  }
  await Promise.all([loadConfig(), loadMcp()]);
}

main().catch((error) => {
  setStatus("连接失败", true);
  $("settings-status").textContent = error.message || String(error);
});
