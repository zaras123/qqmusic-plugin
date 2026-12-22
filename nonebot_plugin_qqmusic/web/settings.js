const bridge = window.QQMusicBridge || {};
const $ = (id) => document.getElementById(id);
const THEME_KEY = bridge.themeKey || "qqmusic.console.theme";
let pluginSchema = [];
const pluginFields = new Map();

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
    $("card-output-mode").value = data.cardOutputMode === "video" ? "video" : "static";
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

function fieldValue(spec, value) {
  const control = document.createElement(spec.type === "select" ? "select" : spec.type === "multi" ? "div" : "input");
  if (spec.type === "bool") {
    control.type = "checkbox";
    control.role = "switch";
    control.checked = value === true;
  } else if (spec.type === "int") {
    control.type = "number";
    control.min = String(spec.min);
    control.max = String(spec.max);
    control.step = "1";
    control.value = String(value);
  } else if (spec.type === "select") {
    for (const option of spec.options || []) {
      const node = document.createElement("option");
      node.value = String(option.value);
      node.textContent = String(option.label);
      control.append(node);
    }
    control.value = String(value);
  } else if (spec.type === "multi") {
    control.className = "multi-options";
    const selected = new Set(Array.isArray(value) ? value : []);
    for (const option of spec.options || []) {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = String(option.value);
      box.checked = selected.has(String(option.value));
      const text = document.createElement("span");
      text.textContent = String(option.label);
      label.append(box, text);
      control.append(label);
    }
  } else {
    control.type = spec.type === "secret" ? "password" : "text";
    control.autocomplete = spec.type === "secret" ? "off" : "on";
    control.value = spec.type === "secret" ? "" : String(value ?? "");
    if (spec.type === "secret") {
      control.placeholder = spec.key + "Set" in value ? "已设置，留空保留原值" : "未设置";
    }
  }
  if (spec.type !== "multi") control.classList.add("setting-control");
  control.setAttribute("aria-label", spec.label);
  return control;
}

function renderPluginSettings(schema, values) {
  pluginSchema = Array.isArray(schema) ? schema : [];
  pluginFields.clear();
  const host = $("plugin-settings-groups");
  host.replaceChildren();
  for (const group of pluginSchema) {
    const section = document.createElement("section");
    section.className = "setting-subgroup";
    const title = document.createElement("h3");
    title.textContent = group.title || "";
    section.append(title);
    for (const spec of group.items || []) {
      const row = document.createElement("div");
      row.className = "setting-row" + (spec.type === "bool" ? " setting-row-switch" : "");
      const copy = document.createElement("span");
      copy.className = "setting-copy";
      const strong = document.createElement("strong");
      strong.textContent = spec.label || spec.key;
      const help = document.createElement("small");
      help.textContent = spec.help || "";
      copy.append(strong);
      if (spec.help) copy.append(help);
      const control = fieldValue(spec, values || {});
      if (spec.type === "secret") {
        control.placeholder = values && values[spec.key + "Set"] ? "已设置，留空保留原值" : "未设置";
      }
      row.append(copy, control);
      section.append(row);
      pluginFields.set(spec.key, { spec, control });
    }
    host.append(section);
  }
}

function collectPluginSettings() {
  const payload = {};
  for (const [key, { spec, control }] of pluginFields) {
    if (spec.type === "bool") payload[key] = control.checked;
    else if (spec.type === "int") {
      if (control.value === "" || !Number.isInteger(Number(control.value))) {
        throw new Error(`${spec.label || key} 需要整数`);
      }
      const number = Number(control.value);
      if (number < spec.min || number > spec.max) {
        throw new Error(`${spec.label || key} 应在 ${spec.min}-${spec.max} 之间`);
      }
      payload[key] = number;
    } else if (spec.type === "select") payload[key] = control.value;
    else if (spec.type === "multi") {
      payload[key] = [...control.querySelectorAll("input:checked")].map((node) => node.value);
    } else if (spec.type === "secret") {
      const value = control.value.trim();
      if (value) payload[key] = value;
    } else payload[key] = control.value;
  }
  return payload;
}

async function loadPluginSettings() {
  if (typeof bridge.getPluginConfig !== "function" || typeof bridge.savePluginConfig !== "function") return;
  $("plugin-settings").hidden = false;
  $("plugin-settings-status").textContent = "正在读取插件设置…";
  try {
    const data = await bridge.getPluginConfig();
    renderPluginSettings(data.schema, data.values);
    $("save-plugin-settings").disabled = false;
    $("plugin-settings-status").textContent = "已读取；修改后点击「保存插件设置」。";
  } catch (error) {
    $("save-plugin-settings").disabled = true;
    $("plugin-settings-status").textContent = `读取失败：${error.message || error}`;
  }
}

async function savePluginSettings() {
  const button = $("save-plugin-settings");
  const status = $("plugin-settings-status");
  let payload;
  try {
    payload = collectPluginSettings();
  } catch (error) {
    status.textContent = error.message || String(error);
    return;
  }
  button.disabled = true;
  status.textContent = "正在保存插件设置…";
  try {
    const data = await bridge.savePluginConfig(payload);
    renderPluginSettings(data.schema || pluginSchema, data.values);
    status.textContent = data.message || "插件设置已保存";
    setStatus("设置已保存");
  } catch (error) {
    status.textContent = `保存失败：${error.message || error}`;
    setStatus("保存失败", true);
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
  $("save-plugin-settings").addEventListener("click", savePluginSettings);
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
  await Promise.all([loadConfig(), loadPluginSettings(), loadMcp()]);
}

main().catch((error) => {
  setStatus("连接失败", true);
  $("settings-status").textContent = error.message || String(error);
});
