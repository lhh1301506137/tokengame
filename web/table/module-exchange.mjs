const schema = "tokengold.ai.module.v1";
const fields = ["schema", "kind", "name", "scope", "text"];
export const maxModuleBytes = 16 * 1024;
const templates = [
  { schema, kind: "skill_prompt", scope: "global", name: "观察后再判断",
    text: "先说一条刚发生的公开事实，再给出你的判断。证据不足时保留两种解释，不披露我的未公开信息。" },
  { schema, kind: "skill_prompt", scope: "holdem", name: "按街梳理行动",
    text: "只在公开牌面或下注节奏有变化时开口。对比这一街和上一街的行动，提醒一个值得留意的变化，不说出我的底牌。" },
  { schema, kind: "growth_note", scope: "global", name: "复盘提示",
    text: "把一次结果和长期规律分开。相似局面再出现时，先核对条件是否相同，再决定要不要提起上次的经验。" },
];
function invalid() { throw new Error("invalid_module"); }

function checked(data, rules) {
  const value = rules.exact(data, fields);
  if (value.schema !== schema || typeof value.text !== "string" || !value.text.trim()) invalid();
  // Delegate every text, kind and game constraint to the actual profile
  // validator, with a non-player placeholder used only for this check.
  rules.validateProfileContent({ ...rules.defaultProfileContent(), modules: [{
    id: "00000000-0000-4000-8000-000000000001", kind: value.kind, name: value.name,
    scope: value.scope, enabled: false, config: { text: value.text },
  }] });
  return Object.freeze(value);
}

export function exportModule(item, rules) {
  const value = checked({ schema, kind: item.kind, name: item.name, scope: item.scope, text: item.config.text }, rules);
  const json = JSON.stringify(value, null, 2) + "\n";
  if (new TextEncoder().encode(json).length > maxModuleBytes) invalid();
  return json;
}

export async function readModuleFile(file, rules) {
  if (!Number.isSafeInteger(file?.size) || file.size < 1 || file.size > maxModuleBytes) invalid();
  const bytes = await file.arrayBuffer();
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength !== file.size) invalid();
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const data = checked(JSON.parse(text), rules);
  // Only five string keys and five string values are valid. Any duplicate
  // key hidden by JSON.parse necessarily adds at least one string token.
  if (text.match(/"(?:[^"\\]|\\.)*"/gu)?.length !== fields.length * 2) invalid();
  return data;
}

export function createModuleDraft(data, scope, rules) {
  const value = checked(data, rules);
  checked({ ...value, scope }, rules);
  return { id: globalThis.crypto.randomUUID(), kind: value.kind, name: value.name,
    scope, enabled: false, config: { text: value.text } };
}

export function mountModuleExchange(root, { rules, getModules, addDraft }) {
  const doc = root.ownerDocument;
  function append(parent, tag, text = "", className = "") {
    const node = doc.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    parent.append(node);
    return node;
  }
  function button(parent, label, handler) {
    const node = append(parent, "button", label, "ghost");
    node.type = "button";
    node.addEventListener("click", handler);
    return node;
  }
  const select = (parent, title) => append(append(parent, "label", title, "full-field"), "select");
  const scopeName = scope => scope === "global" ? "全平台" : rules.games.find(game => game.id === scope)?.name;
  const kindName = kind => kind === "growth_note" ? "成长笔记" : "能力提示";
  const formBusy = () => root.closest("form")?.getAttribute("aria-busy") === "true";
  // Preview settings must not count as edits to the surrounding profile.
  for (const name of ["input", "change"]) root.addEventListener(name, event => event.stopPropagation());
  const panel = append(root, "details", "", "studio-history");
  append(panel, "summary", "套用模板 · 导入或导出单个模块");
  append(panel, "p", "仅在本机处理文字 JSON，最大 16 KiB。分享前请检查名称和正文中是否含私人信息。", "hint");
  const source = append(panel, "div", "", "settings-fields");
  const template = select(source, "内置模板");
  for (const [i, entry] of templates.entries()) append(template, "option", entry.name).value = String(i);
  button(source, "预览模板", () => preview(templates[Number(template.value)]));
  const file = append(append(source, "label", "从本机选择模块", "full-field"), "input");
  file.type = "file"; file.accept = ".json,application/json";
  const existing = select(source, "导出当前编辑区的模块");
  const prepare = button(source, "预览导出", () => {
    const item = getModules().find(entry => entry.id === existing.value);
    try { preview(JSON.parse(exportModule(item, rules)), item.id); }
    catch { clear("请先检查模块名称和范围，并填写有效的配置正文。"); }
  });
  const area = append(panel, "div", "", "settings-fields");
  const label = append(area, "p", "", "full-field");
  const body = append(append(area, "label", "正文预览", "full-field"), "textarea");
  body.readOnly = true; body.rows = 4;
  const target = select(area, "确认导入范围");
  append(target, "option", "请选择使用范围").value = "";
  append(target, "option", "全平台").value = "global";
  for (const game of rules.games) append(target, "option", "仅" + game.name).value = game.id;
  const add = button(area, "加入停用草稿", () => {
    if (!current || current.id || !target.value || owner !== getModules()) return;
    if (formBusy()) { status.textContent = "请等待档案操作完成。"; return; }
    if (owner.length >= rules.maxModules) { status.textContent = "模块数量已达上限，请先腾出位置。"; return; }
    try {
      addDraft(createModuleDraft(current.data, target.value, rules));
      clear("已加入停用草稿。请检查内容，自行启用并保存档案。");
      render();
    } catch { status.textContent = "无法加入草稿，请核对档案内容、大小和模块数量后重试。"; }
  });
  const download = button(area, "下载这份 JSON", () => {
    if (!current?.id || owner !== getModules()) return;
    const item = owner.find(entry => entry.id === current.id);
    let json;
    try { json = exportModule(item, rules); } catch { clear("模块已变化，请重新预览。"); return; }
    if (json !== JSON.stringify(current.data, null, 2) + "\n") { clear("模块已变化，请重新预览。"); return; }
    const link = doc.createElement("a");
    const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    link.href = url;
    link.download = "tokengold-module.json";
    try { link.click(); clear("已请求下载单个模块。"); }
    finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  });
  button(area, "取消预览", () => clear());
  const status = append(panel, "p", "", "local-status");
  status.setAttribute("role", "status");
  let current = null, owner, generation = 0;
  function clear(message = "") {
    generation++;
    current = null;
    area.hidden = true;
    label.textContent = ""; body.value = ""; target.value = ""; file.value = "";
    status.textContent = message;
  }
  function preview(data, id = null) {
    clear();
    current = { data: checked(data, rules), id };
    label.textContent = [kindName(data.kind), data.name, scopeName(data.scope)].join(" · ");
    body.value = data.text;
    area.hidden = false;
    target.parentElement.hidden = add.hidden = !!id;
    add.disabled = true;
    download.hidden = !id;
    status.textContent = id ? "文件包含上面的模块名称、类型、范围和正文，不附档案身份和开关。" :
      "请检查来源和内容。启用并保存后，支持此模块的模型会读取这段文字。";
  }
  target.addEventListener("change", () => { add.disabled = !target.value; });
  template.addEventListener("change", () => clear());
  existing.addEventListener("change", () => clear());
  file.addEventListener("change", async () => {
    const chosen = file.files?.[0];
    clear();
    if (!chosen) return;
    const ticket = generation;
    status.textContent = "正在本机读取模块。";
    try {
      const data = await readModuleFile(chosen, rules);
      if (ticket === generation && owner === getModules()) preview(data);
    } catch {
      if (ticket === generation) clear("文件无效。请选择 16 KiB 以内、使用 UTF-8 的单模块 JSON。");
    }
  });
  function render() {
    if (owner !== getModules()) {
      owner = getModules();
      clear();
    }
    const chosen = existing.value;
    existing.replaceChildren();
    for (const [index, item] of owner.entries()) {
      append(existing, "option", (index + 1) + " · " + (item.name || "未命名") + " · " + kindName(item.kind)).value = item.id;
    }
    if (owner.some(item => item.id === chosen)) existing.value = chosen;
    prepare.disabled = existing.disabled = !owner.length;
  }
  root.closest("form")?.addEventListener("change", event => {
    if (event.target?.closest("#ai-module-list")) {
      if (current?.id) clear("模块已变化，请重新预览。");
      render();
    }
  });
  render();
  return { render };
}
