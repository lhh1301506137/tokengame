"use strict";

// Playwright's serviceWorkers: "block" reads navigator.serviceWorker even
// inside the opaque replay iframe. Deny registration without granting the
// iframe same-origin access or discarding its errors. Use fresh contexts only.
async function denyWorkers(context, unexpected) {
  context.on("serviceworker", () => unexpected("unexpected service worker"));
  await context.addInitScript(() => {
    if (typeof ServiceWorkerContainer !== "undefined") {
      Object.defineProperty(ServiceWorkerContainer.prototype, "register", {
        value: () => Promise.reject(new Error("禁止在测试浏览器注册后台服务")),
      });
    }
  });
}

module.exports = { denyWorkers };
