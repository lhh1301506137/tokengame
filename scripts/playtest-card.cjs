"use strict";

// Optional tester companion. Keep it outside the verified program directory.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { collect, build } = require("./package-friends.cjs");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

function buildPlaytestCard(out) {
  const bundle = build(out);
  const zip = path.basename(bundle.file);
  const practice = path.basename(bundle.practice.file);
  const version = collect().get("scripts/friend-start.cjs").toString().match(/const packageVersion = "([a-f0-9]{12})";/)?.[1];
  if (!version || zip !== "TokenGold-Alpha-" + bundle.sha256.slice(0, 12) + ".zip" ||
      practice !== "TokenGold-Practice-" + bundle.practice.sha256.slice(0, 12) + ".html") {
    throw new Error("请先核对好友包版本。");
  }
  const template = fs.readFileSync(path.join(__dirname, "../docs/playtest-card.html"), "utf8").replaceAll("\r\n","\n");
  const html = template.replace("Windows · 可信好友内测", "Windows · " + version)
    .replace("<!-- release-links -->",
      '<div><a href="./'+zip+'" download>好友 ZIP</a><a href="./'+practice+'" target="_blank" rel="noopener noreferrer">离线练习 ↗</a></div>');
  if (!html.includes(zip) || !html.includes(practice) || !html.includes(version)) throw new Error("请检查体验卡模板。");
  const sha256 = digest(html);
  const file = path.join(path.dirname(bundle.file), "TokenGold-Playtest-" + sha256.slice(0, 12) + ".html");
  try { fs.writeFileSync(file, html, {flag:"wx"}); }
  catch (error) {
    if (error.code !== "EEXIST" || !fs.lstatSync(file).isFile() || fs.readFileSync(file, "utf8") !== html) throw error;
  }
  return { file, version, sha256, bundle };
}

module.exports = { buildPlaytestCard };
if (require.main === module) console.log(JSON.stringify(buildPlaytestCard()));
