"use strict";

// 权威侧每一处从时钟流出来的比较，都必须回答同一个问题：到期那一刻，权威需要「做」
// 什么吗？需要，就得有一个到期驱动步骤按时去做；不需要，就得说清为什么不需要。
//
// 刚修掉的缺陷正是这个问题没被问过：评估回合有了 lease_deadline_at，却没有任何一步
// 按时去回收，于是适配器一崩，那一席永久静默。所以不止修那一处，还要让这一类在结构上
// 做不到——新增一处时钟比较就必须归类，否则本文件失败。
//
// 为什么按污点找而不是按名字找：
// 名字启发式（含 deadline / expires / at 就算时钟）一改名就绕过去了，而且实测已经漏
// 掉两处——rolling window 的 cutoff 和规则 3 的 cooldown，两者都从 now() 流出来，
// 名字里却没有任何时钟字样。时钟进内核只有一个入口 this.now()，从它流出的才是期限，
// 所以这里追的是数据流，不是命名。
//
// 污点传播是过近似的（宁可多染，不可漏染）：多染只会要求多归类一条，漏染才会放过洞。

const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "src");

// 权威核心的文件集：按 require 图从 command-server.cjs 可达的那些，外加牌局引擎。
// 刻意不含 server.cjs / table-store.cjs / event-store.cjs 的 EventStore——那是另一个
// 栈（浏览器探针栈），它的行动窗口不由到期驱动推进，也带着已验收的证据，不该被本文件
// 顺手拉进来造成「已归属」的假象。
const CORE_FILES = Object.freeze([
  "authority/command-server.cjs",
  "authority/command-surface.cjs",
  "authority/due-work.cjs",
  "authority/host-surface.cjs",
  "authority/room-store.cjs",
  "authority/seat-ai-store.cjs",
  "authority/table-orchestrator.cjs",
  "game/holdem.cjs",
]);

// 到期驱动的各步。owner 只能取其中之一，而且下面有一条测试反过来要求 tick() 里
// 真的调了它——光在登记表里写个名字太便宜，字符串可以是任何东西。
const DRIVER_STEPS = Object.freeze([
  "settleExpiredAction",
  "releaseExpiredSeats",
  "reclaimExpiredEvaluations",
  // F5 新增两步。意图 claim 的租约到期要放回可领状态；冷却到期要把唯一 dirty context
  // 变成可领工作项。两者都是纯时间事件，没有任何命令会顺带触发。
  "releaseExpiredIntentClaims",
  "promotePendingContexts",
  "startHandIfDue",
]);

// 登记表。每条归三类之一：
//
//   driver    到期必须有人做事，owner 指明是驱动里的哪一步。驱动提供**活性**：
//             没人来问的时候，事情照样发生。
//   enforced  在被问到的那一刻现场判定同一条期限，让答案不取决于 tick 落在请求的
//             哪一边。这一类提供**正确性**，必须写出同一条期限的 owner——只有正确性
//             没有活性，等于没人来问就永远不发生。
//   on_demand 到期本身没有后果，值只在有人问的时候才读，reason 说明为什么不需要做事。
//
// 为什么要有 enforced 这一类：期限只在 tick 里检查的话，宽限期就等于 tick 间隔，而
// tick 间隔 dueWorkIntervalMs 是宿主建服务时传的选项。宿主传 60000 就把规则的宽限期
// 一起放宽到一分钟——宿主中立的权威核心存在的意义正是「宿主配置不能改变规则结果」。
//
// on_demand 不是豁免通道，是一句需要成立的断言：「这个期限过去时，桌面状态不需要
// 任何改变」。写错了就是下一个静默缺陷，所以每条都得写清理由让人能反驳。
//
// 注意 driver 与 enforced 有时是同一行代码：seat-ai 与 room-store 把判定收进了单席版
// helper（reclaimSeatIfExpired / releaseSeatIfExpired），驱动那一步和各入口调的是同一个
// 谓词，所以只登记一条 driver。holdem 不同：自动行动（到期代为 check/fold）与拒绝迟到
// 行动是两个不同的谓词，所以是两条。
const CLOCK_COMPARISONS = Object.freeze([
  {
    file: "authority/seat-ai-store.cjs",
    code: "const active = turn && (turn.response_deadline_at === undefined || this.now() < turn.response_deadline_at)",
    kind: "on_demand",
    reason: "只在读取本席提问状态时判断能否继续等待公开回答。到期只改变这次投影，工作回收仍由评估租约驱动，迟到输出由发布入口拒收。",
  },
  {
    file: "authority/seat-ai-store.cjs",
    code: '&& this.handIndex > 0 && !crossedStreet && typeof steps?.hand_id === "string" && steps.start === steps.published;',
    kind: "on_demand",
    reason: "发言时核对已开手且起评和发布的公开复盘步数相同。这里只比较手号、牌局阶段和步数，没有时限或到期动作。",
  },
  {
    file: "authority/seat-ai-store.cjs",
    code: "if (turn.response_deadline_at !== undefined && this.now() >= turn.response_deadline_at) {",
    kind: "on_demand",
    reason: "配置响应截止只决定到达的输出是否可公开，到期不代发消息、不推进真人时钟。" +
      "尚未返回的回合继续占用独立清理租约，活性由既有 lease_deadline_at/reclaimExpiredEvaluations 保证；" +
      "不能把这条25秒发布界限错误归给120秒回收步骤。配置测试覆盖前/等于/之后及租约仍独立。",
  },
  // 配置对象含 responseTimeoutMs，名字级过近似传播连带染色了同对象的额度字段。
  // 保留扫描器强度并逐条登记；这些计数/范围校验不是时钟到期，不需要新建驱动步骤。
  ...[
    "|| !Number.isSafeInteger(configuration.maxPublicPerHand) || configuration.maxPublicPerHand < 1",
    "|| configuration.maxPublicPerHand > 12 || !Number.isSafeInteger(configuration.responseTimeoutMs)",
    "|| configuration.responseTimeoutMs < 1_000 || configuration.responseTimeoutMs > 25_000) {",
  ].map((code) => ({ file: "authority/seat-ai-store.cjs", code, kind: "on_demand",
    reason: "配置输入范围验证，不比较当前时间；合法时限与条数只能由显式配置写入，时间流逝本身不修改配置。" })),
  // 时间线构造同时处理响应时限和复盘位置。后两次比较只检查同手动作先后。
  ...[
    "Number.isSafeInteger(steps.start) && origin.step <= steps.start &&",
    "Number.isSafeInteger(steps.published) && steps.start <= steps.published) {",
  ].map((code) => ({ file: "authority/seat-ai-store.cjs", code, kind: "on_demand",
    reason: "查看本人发言时，校验提问、起评、公开的牌局步骤顺序。步骤只随出牌和发街推进，时间流逝不会触发处理。" })),
  ...[
    "if (seat.player_published_this_hand >= this.limits.playerMaxPerHand) {",
    "seat.player_recent_timestamps.length >= this.limits.playerMaxPerRollingWindow",
    "if (seat.configuration !== null && seat.ai_published_this_hand >= this.effectiveAiMaxPublicPerHand(seat)) continue;",
    "if (seat.ai_published_this_hand >= this.effectiveAiMaxPublicPerHand(seat)) {",
    "if (seat.ai_published_this_hand >= this.effectiveAiMaxPublicPerHand(seat)) {",
    "if (seat.ai_published_this_hand >= this.effectiveAiMaxPublicPerHand(seat)) {",
    "if (seat.ai_published_this_hand >= this.effectiveAiMaxPublicPerHand(seat)) {",
  ].map((code) => ({ file: "authority/seat-ai-store.cjs", code, kind: "on_demand",
    reason: "公开计数与额度的请求时检查，时间流逝不会增加公开计数或改写每手上限。滚动记录另由 cutoff 剪枝，" +
      "手序切换重置本手计数；pending 的冷却促进仍由已登记 promotePendingContexts 驱动，不由这行新增时限。" })),
  {
    file: "authority/room-store.cjs",
    code: "if (at < this.interHandEndsAt) {",
    kind: "driver",
    owner: "startHandIfDue",
    // 手间展示窗结束就该开下一手，没人在场也一样。
  },
  {
    file: "authority/room-store.cjs",
    code: "if (at < this.countdown.ends_at) {",
    kind: "driver",
    owner: "startHandIfDue",
    // 开局倒计时归零就该发牌，这正是「玩家都不点，规则照样前进」的那条。
  },
  {
    file: "authority/room-store.cjs",
    code: "if (this.now() < seat.retention_expires_at) return false;",
    kind: "driver",
    owner: "releaseExpiredSeats",
    // 保留期满必须释放原席与恢复凭据，否则座位被永久占住。判定住在单席版
    // releaseSeatIfExpired 里，recoverSeat 也调它；驱动那一步只提供活性。
  },
  {
    file: "authority/seat-ai-store.cjs",
    code: "if (turn.lease_deadline_at === null || at < turn.lease_deadline_at) return null;",
    kind: "driver",
    owner: "reclaimExpiredEvaluations",
    // 租约到期必须收回回合，否则崩掉的适配器把那一席永久锁在「已有回合在飞」。
    // 判定住在单席版 reclaimSeatIfExpired 里，每个会读 active_turn 的入口都调它；
    // 驱动那一步只是「没人问的时候也照样问一遍」。
  },
  {
    file: "game/holdem.cjs",
    code: "if (this.now() < this.actionDeadlineAt) return null;",
    kind: "driver",
    owner: "settleExpiredAction",
    // 行动超时必须代为过牌或弃牌，否则一个走开的玩家能无限期挂住整桌。
  },
  {
    file: "game/holdem.cjs",
    code: "this.now() >= this.actionDeadlineAt",
    kind: "enforced",
    owner: "settleExpiredAction",
    // 时限过后本人的行动不再被接受。与上一条是同一条期限的两面：上面回答「到期时
    // 权威做什么」，这里回答「到期后本人还能不能行动」。只有上面那条时，迟到 10 毫秒
    // 的行动抢在 tick 前到达就照常生效。
  },
  {
    file: "authority/room-store.cjs",
    code: "for (const [id, lease] of seat.webLeases) if (lease.deadline <= now) due.push([id, lease.deadline]);",
    kind: "driver",
    owner: "releaseExpiredSeats",
    // 独立 Web 退出后没有下一次请求。每次扫席先按连接到期顺序判掉线，
    // 从最后一条连接的实际截止时刻起算保留期，再在同一次扫描里判断是否释放。
  },
  {
    file: "authority/room-store.cjs",
    code: "return expires === null || expires > now || this.inCurrentHand(seat);",
    kind: "on_demand",
    reason: "邀请预览按请求时刻统计仍占用的席位。在局席保留，正式回收和退筹仍由 releaseExpiredSeats 负责。",
  },
  {
    file: "authority/room-store.cjs",
    code: "return remaining > 0 ? remaining : 0;",
    kind: "on_demand",
    reason: "倒计时剩余毫秒的下限截断，只在快照里显示；归零本身由上面的 ends_at 那条负责推进",
  },
  {
    file: "authority/seat-ai-store.cjs",
    code: "(stamp) => stamp > cutoff,",
    kind: "on_demand",
    reason: "规则 3 滚动窗口剪枝。窗口滑过去不需要发生任何事——没人发言就没什么要剪",
  },
  {
    file: "authority/seat-ai-store.cjs",
    code: "return remaining > 0 ? remaining : 0;",
    kind: "on_demand",
    reason: "冷却剩余毫秒的下限截断，只用于报给宿主显示",
  },
  {
    file: "authority/seat-ai-store.cjs",
    code: "if (seat.active_turn !== null || cooldown > 0) {",
    kind: "on_demand",
    reason:
      "规则 3 最小评估间隔的闸门，在唤醒到达时才检查。这一行本身到期时不需要做事——" +
      "它只决定这一条事件是合并还是直接起回合。但合并进 pending_context 之后确实有事" +
      "要做（把它变成可领工作项），那件事由 promotePendingContexts 那条 driver 负责。" +
      "F5 之前这里写的理由是「下一个来源事件照样唤醒，所以不会永久静默」——那句话是错的：" +
      "牌局可以就此再无白名单事件（比如所有人都已行动完、等着某一席回话），于是那份最新" +
      "上下文永远搁着。错的不是这一行，是「没有跟进步骤」，所以补的是一条 driver",
  },
  {
    file: "authority/seat-ai-store.cjs",
    code: "if (event.at < since) continue;",
    kind: "on_demand",
    reason: "网页按本次读取时间给出气泡显示下界。过期只改变当前投影，不删除发言，不推进任何牌桌或 AI 规则。",
  },
  {
    file: "authority/seat-ai-store.cjs",
    code: "if (count >= limit) continue;",
    kind: "on_demand",
    reason: "在显示时段内按席位倒序计数，只限制本次取回的气泡数量，不改变发言配额。",
  },
  {
    file: "authority/seat-ai-store.cjs",
    code: "? recentForView(speech, check, this.handIndex, progress.length > 0) : speech);",
    kind: "on_demand",
    reason: "只决定本次投影是否还需要本手问题。等待或静默进度由既有评估流程推进，复用读没有新的截止动作。",
  },
  {
    file: "authority/seat-ai-store.cjs",
    code: "if (cooldown > 0) {",
    kind: "on_demand",
    reason:
      "同上，startEvaluation 侧的同一道闸门。F5 之后走公开接口撞不到它（工作项只在" +
      "冷却为 0 时才登记），保留它是因为回合创建点该有的检查就得在回合创建点",
  },
  {
    file: "authority/seat-ai-store.cjs",
    code: "if (item.claim_deadline_at === null || at < item.claim_deadline_at) continue;",
    kind: "driver",
    owner: "releaseExpiredIntentClaims",
    // 领走工作项之后、调 ai.start 之前崩掉的适配器：不放回去，那个工作项就永远挂在
    // 一个不会回来的领取者名下。判定住在 releaseExpiredIntentClaims 里，claimIntents
    // 每次也先调它，驱动那一步只是「没人来领的时候也照样放回去」。
  },
  {
    file: "authority/seat-ai-store.cjs",
    code: "if (this.cooldownRemainingMs(seat, this.now()) > 0) return null;",
    kind: "driver",
    owner: "promotePendingContexts",
    // 冷却到期就该把那份唯一 dirty context 变成可领工作项，没人在场也一样。缺了这一步，
    // 思考中或冷却内到达的最新上下文只写进 pending_context 然后停在那儿——宿主除了自己
    // 去 view.seat 里翻 has_pending_context 之外无从知道有活要干，而那等于把受保护的
    // 跟进时序交回宿主。
  },
]);

// ---- 扫描器：找出操作数从 this.now() 流出来的比较 ----

function codeLines(source) {
  return source.split("\n").map((line, index) => {
    const trimmed = line.trim();
    const isComment =
      trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*");
    return { no: index + 1, text: isComment ? "" : trimmed };
  });
}

function mentions(expr, name) {
  return new RegExp(`(^|[^\\w$.])${name}\\b|\\.${name}\\b`).test(expr);
}

// 逐文件求污点名字集的不动点。种子是 now() 调用本身，然后沿赋值一跳一跳往外染。
function taintedNames(lines) {
  const tainted = new Set();
  const hasTaint = (expr) =>
    /\bnow\s*\(\s*\)/.test(expr) || [...tainted].some((name) => mentions(expr, name));

  for (let pass = 0; pass < 8; pass += 1) {
    const before = tainted.size;
    for (const { text } of lines) {
      if (text === "") continue;
      // const at = this.now()  /  const cutoff = at - windowMs
      let m = text.match(/^(?:const|let|var)\s+([\w$]+)\s*=\s*(.+)$/);
      if (m !== null && hasTaint(m[2])) tainted.add(m[1]);
      // this.interHandEndsAt = at + ...  /  seat.retention_expires_at = at + ...
      m = text.match(/^(?:this|[\w$]+(?:\.[\w$]+)*)\.([\w$]+)\s*=\s*(.+)$/);
      if (m !== null && hasTaint(m[2])) tainted.add(m[1]);
      // 对象字面量字段：lease_deadline_at: at + this.evaluationLeaseMs,
      m = text.match(/^([\w$]+)\s*:\s*(.+?),?$/);
      if (m !== null && hasTaint(m[2])) tainted.add(m[1]);
    }
    if (tainted.size === before) break;
  }
  return tainted;
}

function scanClockComparisons() {
  const found = [];
  for (const file of CORE_FILES) {
    const lines = codeLines(fs.readFileSync(path.join(ROOT, file), "utf8"));
    const tainted = taintedNames(lines);
    const touchesClock = (expr) =>
      /\bnow\s*\(\s*\)/.test(expr) || [...tainted].some((name) => mentions(expr, name));

    for (const { no, text } of lines) {
      if (text === "") continue;
      // 去掉箭头函数与位移再看关系运算符：() => 里的 => 不是比较，把它算进来会让
      // 六个 now = () => Date.now() 构造器默认值伪装成六处到期判定。
      const stripped = text.replace(/=>/g, "").replace(/<<|>>/g, "");
      if (!/[<>]/.test(stripped)) continue;
      if (!touchesClock(text)) continue;
      found.push({ file, no, code: text.replace(/\s+/g, " ") });
    }
  }
  return found;
}

// 稳定标识：文件 + 该行源码（空白归一），不含行号——行号一动就假失败，而假失败会让人
// 把守卫当噪音删掉。刻意保留整行而不抽取表达式：改判定条件就必须重新过一遍归属。
const keyOf = (entry) => `${entry.file} :: ${entry.code}`;

// ---- 断言 ----

// 本文件的重点。「每处时钟比较都已归类」比「刚修的那处有测试」强得多：后者只覆盖已经
// 想到的那一个洞，前者迫使下一个从时钟流出来的状态一出现就得说清到期时谁做事。
test("到期：权威核心每一处时钟比较都已归类", () => {
  const found = scanClockComparisons();
  // 用多重集比较：同一文件里出现两行一模一样的比较，登记表就得写两条，
  // 否则第二处会藏在第一处的 key 后面。
  const foundKeys = found.map(keyOf).sort();
  const registeredKeys = CLOCK_COMPARISONS.map(keyOf).sort();

  const registeredSet = new Set(registeredKeys);
  const unclassified = found.filter((entry) => !registeredSet.has(keyOf(entry)));
  assert.deepEqual(
    unclassified.map((entry) => `${entry.file}:${entry.no} ${entry.code}`),
    [],
    "新增了从 now() 流出来的比较但没归类：到期那一刻要么有驱动步骤去做事，" +
      "要么写明为什么什么都不用做",
  );

  const foundSet = new Set(foundKeys);
  assert.deepEqual(
    registeredKeys.filter((key) => !foundSet.has(key)),
    [],
    "登记表里有源码中已不存在的比较，说明它过期了",
  );

  assert.deepEqual(foundKeys, registeredKeys, "登记表必须与源码逐条相等（含重复行）");
});

// 每条 driver 归属的 owner 必须真的是 tick() 会调的方法。这条把「已归属」从纸面
// 声明变成可验证的事实——删掉驱动里的一步，这里立刻失败。
test("到期：driver 归属的 owner 都是 tick() 真的会调的方法", () => {
  const source = fs.readFileSync(path.join(ROOT, "authority", "due-work.cjs"), "utf8");
  const tickBody = source.slice(source.indexOf("function tickRoom(orchestrator)"), source.indexOf("function tick()"));
  const dispatch = source.slice(source.indexOf("function tick()"), source.indexOf("    get ticks()"));
  assert.ok(dispatch.includes("tickRoom(orchestrator)") && dispatch.includes("tickRoom(surface.orchestrator)"));
  assert.ok(tickBody.length > 100, "没能截出 tick() 函数体，本条断言会变成空跑");

  const owners = CLOCK_COMPARISONS.filter((entry) => entry.kind !== "on_demand").map(
    (entry) => entry.owner,
  );
  assert.ok(owners.length > 0, "登记表里一条 driver 都没有，本条断言会变成空跑");
  for (const owner of new Set(owners)) {
    assert.ok(DRIVER_STEPS.includes(owner), `${owner} 不是到期驱动的步骤之一`);
    assert.ok(tickBody.includes(`${owner}(`), `登记表把比较归给了 ${owner}，但 tick() 里没调它`);
  }
});

// enforced 必须有一条同 owner 的 driver 撑着。这条防的是「只有正确性没有活性」：
// 现场判定让迟到请求被正确拒绝了，但如果没人按时去做该做的事，桌子还是停在那儿——
// 迟到的行动被拒，而自动 check/fold 永远不发生，那一手就永久挂住。
test("到期：每条 enforced 都有同一条期限的 driver 提供活性", () => {
  const driverOwners = new Set(
    CLOCK_COMPARISONS.filter((entry) => entry.kind === "driver").map((entry) => entry.owner),
  );
  const enforced = CLOCK_COMPARISONS.filter((entry) => entry.kind === "enforced");
  assert.ok(enforced.length > 0, "一条 enforced 都没有，本条断言会变成空跑");
  for (const entry of enforced) {
    assert.ok(
      driverOwners.has(entry.owner),
      `${keyOf(entry)} 现场判定了期限，但没有任何 driver 条目按时去做 ${entry.owner}：` +
        "这样迟到请求会被正确拒绝，而该发生的事永远不发生",
    );

    // 光是「owner 是个存在的驱动步骤」还不够——随便填一个真实步骤名也能通过，而那等于
    // 声称由另一条期限的负责人来提供本条的活性。所以还要求两边说的是**同一个期限**：
    // 比较里那个 *At / *_at 标识符必须对得上。
    const deadlineOf = (code) => new Set(code.match(/[A-Za-z_$][\w$]*(?:At|_at)\b/g) ?? []);
    const mine = deadlineOf(entry.code);
    assert.ok(mine.size > 0, `${keyOf(entry)} 里找不出期限标识符，无法核对 owner 是否对应`);
    const theirs = new Set(
      CLOCK_COMPARISONS.filter((other) => other.kind === "driver" && other.owner === entry.owner)
        .flatMap((other) => [...deadlineOf(other.code)]),
    );
    assert.ok(
      [...mine].some((name) => theirs.has(name)),
      `${keyOf(entry)} 归给了 ${entry.owner}，但那一步守的是另一条期限` +
        `（本条 ${[...mine].join("/")}，那一步 ${[...theirs].join("/") || "无"}）`,
    );
  }
});

// 一步都不能少：删掉任一步都会让某一类期限重新变成没人问的状态，而那种失败是
// 静默的——桌子只是不动了，没有任何报错。
test("到期：每步都在，且每步都有归属它的到期状态", () => {
  const source = fs.readFileSync(path.join(ROOT, "authority", "due-work.cjs"), "utf8");
  const owned = new Set(
    CLOCK_COMPARISONS.filter((entry) => entry.kind === "driver").map((entry) => entry.owner),
  );
  assert.deepEqual([...owned].sort(), [...DRIVER_STEPS].sort(), "驱动步骤之外多了或少了一类到期状态");
  for (const step of DRIVER_STEPS) {
    assert.ok(source.includes(step), `due-work.cjs 里找不到 ${step}`);
  }
});

// 登记表本身的形状约束：kind 只有两种，driver 必须有 owner、on_demand 必须有 reason。
// reason 的真假机器验不了，那是给人反驳用的；但「必须写」是能强制的。
test("到期：登记表每条都写全了归类依据", () => {
  for (const entry of CLOCK_COMPARISONS) {
    assert.ok(CORE_FILES.includes(entry.file), `${entry.file} 不在权威核心文件集里`);
    assert.ok(["driver", "enforced", "on_demand"].includes(entry.kind), `未知 kind: ${entry.kind}`);
    if (entry.kind !== "on_demand") {
      assert.equal(typeof entry.owner, "string");
      assert.equal(entry.reason, undefined, "driver/enforced 条目不该有 reason，理由就是 owner");
    } else {
      assert.ok(
        typeof entry.reason === "string" && entry.reason.length >= 10,
        `on_demand 条目必须写明到期时为什么什么都不用做: ${keyOf(entry)}`,
      );
      assert.equal(entry.owner, undefined, "on_demand 条目不该有 owner");
    }
  }
});

// 另一个栈不该被卷进来，而且要确认它真的没被卷进来：权威核心只从 event-store 取
// ProbeError，没有碰它的 EventStore（那条路径带着已验收的证据，不由我改）。
test("到期：权威核心与探针栈没有混", () => {
  for (const file of ["authority/event-store.cjs", "authority/server.cjs", "authority/table-store.cjs"]) {
    assert.ok(!CORE_FILES.includes(file), `${file} 属于探针栈，不该在核心文件集里`);
  }
  for (const file of CORE_FILES) {
    const source = fs.readFileSync(path.join(ROOT, file), "utf8");
    if (!/require\("\.\/event-store\.cjs"\)/.test(source)) continue;
    assert.match(
      source,
      /const \{ ProbeError \} = require\("\.\/event-store\.cjs"\)/,
      `${file} 从 event-store 取了 ProbeError 以外的东西，两个栈开始混了`,
    );
  }
});
