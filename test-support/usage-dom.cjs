"use strict";

// Tiny, in-memory DOM for the two local panels. No browser, persistence,
// executable file, network request or real model is needed.
function fakeRoot() {
  const elements = [];
  const document = { createElement(tag) {
    const element = Object.assign(new EventTarget(), {
      tag, ownerDocument: document, textContent: "", value: "", children: [], hidden: false,
      closest() { return null; }, setAttribute(key, value) { this[key] = value; },
      append(node) {
        node.parentElement = this;
        this.children.push(node);
        if (this.tag === "select" && this.children.length === 1) {
          Object.defineProperty(node, "value", { set: value => { this.value = value; } });
        }
      },
      replaceChildren() { this.children = []; this.value = ""; },
      click() { if (!this.disabled) this.dispatchEvent(new Event("click")); },
    });
    elements.push(element);
    return element;
  } };
  const root = document.createElement("div");
  return { root, all: tag => elements.filter(e => e.tag === tag),
    button: label => elements.find(e => e.tag === "button" && e.textContent === label),
    status: () => elements.find(e => e.role === "status").textContent };
}

module.exports = { fakeRoot };
