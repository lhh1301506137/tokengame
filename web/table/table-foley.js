"use strict";

// 桌边拟音只接收公开动作类别和翻牌间隔。无需下载采样，也不使用牌局随机源。
function createTableFoley(context) {
  const { beats } = typeof module === "object" && module.exports
    ? require("./table-motion.js") : globalThis.TokenGoldTableMotion;
  const rate = 32000;
  const buffers = new Map();
  const frames = ms => Math.round(ms * rate / 1000);
  return function sample(cue, flips = [], collectAt = 0, recipients = 2) {
    const pay = cue === "payout" || cue === "split";
    // 只有本帧有新公牌时才缓存复合段，跨帧余下的等待时间由播放端控制。
    const end = flips.length ? Math.max(flips.at(-1) + beats.flip, pay ? collectAt : 0) : 0;
    const shares = cue === "split" && [3, 4].includes(recipients) ? recipients : 2;
    const key = cue + "/" + shares + "/" + flips.join(",") + "/" + end;
    if (buffers.has(key)) return buffers.get(key);
    const length = pay ? end + 580 : cue === "board" ? end :
      cue === "dealThree" || cue === "all_in" ? 400 : cue === "deal" ? 290 : 280;
    const buffer = context.createBuffer(1, frames(length), rate);
    const data = buffer.getChannelData(0);
    // 固定的短噪声源，纸面摩擦和撞击有细节，刷新后响度一致。
    let state = 0x1eaf031;
    function noise() {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return state / 2147483648;
    }
    function vibrate(ms, hz, decay, gain) {
      const start = frames(ms), count = Math.min(frames(decay * 7), data.length - start);
      const step = 2 * Math.PI * hz / rate, fade = Math.exp(-1000 / (rate * decay));
      for (let i = 0; i < count; i++) {
        data[start + i] += gain * Math.sin(i * step);
        gain *= fade;
      }
    }
    // 两个一阶低通相减，形成不同材质的窄带摩擦和瞬态。结尾收至零。
    function brush(ms, span, attack, low, high, gain) {
      const start = frames(ms), count = Math.min(frames(span), data.length - start);
      const a = 1 - Math.exp(-2 * Math.PI * low / rate), b = 1 - Math.exp(-2 * Math.PI * high / rate);
      let slow = 0, fast = 0;
      for (let i = 0; i < count; i++) {
        const n = noise();
        slow += (n - slow) * a;
        fast += (n - fast) * b;
        const t = i / count;
        const envelope = t < attack ? t / attack : (1 - t) / (1 - attack);
        data[start + i] += gain * envelope * envelope * (fast - slow);
      }
    }
    function paper(at, pitch, gain) {
      // 指尖拨动、纸面掠过、牌角触毡的先后顺序。
      brush(at, 29, .09, 1750, 9400, .24 * gain);
      brush(at + 4, 109, .33, 570, 4400 * pitch, .29 * gain);
      brush(at + 25, 75, .39, 3700, 9900, .13 * gain);
      brush(at + 48, 74, .23, 260, 1480, .21 * gain);
      const land = at + 79 / pitch;
      brush(land, 28, .04, 280, 6500, .58 * gain);
      vibrate(land, 245 * pitch, 10, .28 * gain);
      vibrate(land, 541 * pitch, 5, .19 * gain);
      vibrate(land + 11, 157 * pitch, 14, .13 * gain);
      brush(land + 12, 31, .06, 440, 3500, .27 * gain);
    }
    function chip(at, pitch, gain) {
      // 先有底面的闷响，随后是两枚筹码边缘接触时短促、不等频的共振。
      vibrate(at, 201 * pitch, 10, .24 * gain);
      brush(at, 14, .04, 460, 9800, .72 * gain);
      brush(at + 1, 31, .07, 120, 1600, .56 * gain);
      vibrate(at + .4, 1150 * pitch, 4.8, .26 * gain);
      vibrate(at + .7, 2317 * pitch, 5.8, .29 * gain);
      vibrate(at + .5, 4163 * pitch, 3.7, .2 * gain);
      vibrate(at + 1, 6381 * pitch, 2.8, .13 * gain);
      brush(at + 6, 7, .03, 1100, 7200, .22 * gain);
    }
    function knock(at, pitch, gain) {
      // 指节先触绒面，木板随后共振。两下的力度和位置略有区别。
      brush(at, 18, .045, 400, 3800, .53 * gain);
      vibrate(at, 174 * pitch, 16, .4 * gain);
      vibrate(at + .8, 378 * pitch, 10, .35 * gain);
      vibrate(at + 1, 833 * pitch, 6, .21 * gain);
    }
    // 气泡的弯音只用于可见消息，不依赖内容、昵称或牌面。
    function bubble(at, base, span, gain) {
      const start = frames(at), count = frames(span);
      let phase = 0;
      for (let i = 0; i < count; i++) {
        const t = i / count;
        phase += 2 * Math.PI * base * (1 + .86 * Math.sin(t * Math.PI * .72)) / rate;
        data[start + i] += gain * Math.sin(phase) * Math.min(1, t * 18) * (1 - t) ** 3;
      }
    }
    // 加注是一小叠筹码前推，多人收池分两次落下，单人收池逐渐收拢。
    function stack(at, pitch, gain) {
      brush(at, 142, .4, 137, 1980, .59 * gain);
      brush(at + 16, 71, .27, 1120, 4890, .17 * gain);
      chip(at + 9, pitch * .84, gain * .34);
      chip(at + 71, pitch, gain);
      chip(at + 88, pitch * 1.11, gain * .62);
      chip(at + 119, pitch * .93, gain * .55);
      chip(at + 135, pitch * 1.04, gain * .26);
    }
    flips.forEach((ms, i) => paper(ms, [.95, 1.09, .9, 1.05, 1][i], flips.length > 1 ? .76 : 1));
    let level = .09;
    switch (cue) {
      case "join":
        level = .064;
        vibrate(2, 216, 15, .23);
        brush(2, 52, .06, 188, 2210, .66);
        chip(69, .8, .48);
        break;
      case "leave":
        level = .055;
        chip(0, .82, .42);
        brush(16, 172, .18, 145, 2110, .52);
        break;
      case "offline":
      case "back": {
        level = .045;
        const lost = cue === "offline";
        knock(0, lost ? 1.48 : .92, .64);
        knock(93, lost ? .92 : 1.48, .63);
        break;
      }
      case "ready":
        level = .067;
        chip(0, .83, .65);
        chip(62, 1.04, .75);
        chip(133, 1.14, .9);
        break;
      case "dealThree":
      case "deal":
        level = .103;
        paper(beats.deal[0], .96, .87);
        paper(beats.deal[1], 1.08, 1);
        if (cue === "dealThree") paper(beats.deal[2], .88, .86);
        break;
      case "board": level = .103; break;
      case "round":
        level = .055;
        brush(0, 123, .38, 190, 2290, .6);
        knock(87, 1.19, .62);
        break;
      case "check":
        level = .082;
        knock(1, 1, 1);
        knock(1 + beats.check, 1.06, .78);
        break;
      case "fold":
        // 弃牌以掠过桌面的摩擦收尾，区别于发牌时明显的落桌声。
        level = .072;
        brush(0, 39, .09, 1130, 7700, .29);
        brush(4, 195, .29, 420, 3910, .64);
        brush(29, 148, .33, 2430, 8230, .2);
        brush(121, 83, .15, 160, 1470, .35);
        break;
      case "look":
        level = .058;
        brush(2, 97, .38, 1750, 8680, .47);
        brush(60, 75, .06, 643, 2930, .51);
        vibrate(70, 460, 9, .19);
        break;
      case "show":
        paper(0, 1.27, .64);
        brush(58, 97, .39, 130, 1810, .49);
        knock(123, .9, .72);
        break;
      case "compare":
        paper(0, 1.2, .83);
        paper(53, .92, .77);
        chip(171, 1.17, .92);
        break;
      case "call":
        level = .078;
        chip(2, 1.08, .85);
        chip(27, .94, .29);
        break;
      case "bet":
        chip(2, .92, .84);
        chip(70, 1.02, .82);
        chip(86, 1.09, .35);
        break;
      case "raise":
        stack(0, .97, 1);
        chip(169, 1.13, .74);
        break;
      case "all_in":
        level = .1;
        brush(0, 257, .44, 90, 1640, .84);
        stack(2, .78, .78);
        stack(77, .96, 1);
        chip(226, 1.1, .58);
        chip(256, .91, .45);
        chip(306, 1.07, .3);
        break;
      case "chat":
        level = .025;
        bubble(1, 412, 103, 1);
        break;
      case "reaction":
        level = .023;
        bubble(0, 510, 75, .85);
        bubble(55, 764, 88, .64);
        break;
      case "wager": stack(0, 1, 1); break;
      case "payout":
        stack(end, .9, .76);
        stack(end + 100, 1, 1);
        chip(end + 266, 1.06, .6);
        chip(end + 313, .94, .4);
        chip(end + 339, 1.1, .21);
        break;
      case "split":
        stack(end, .91, 1);
        if (shares === 2) stack(end + beats.split, 1.08, .96);
        else for (let i = 1; i < shares; i++) stack(end + i * beats.multi, .95 + i * .06, .92);
        break;
      default: throw new RangeError("unknown_table_sound");
    }
    let peak = .01;
    for (const value of data) peak = Math.max(peak, Math.abs(value));
    const scale = level / peak;
    for (let i = 0; i < data.length; i++) data[i] *= scale;
    // 复合翻牌的时间组合随网络合帧而变，长时间留在牌桌也只保留有限采样。
    if (buffers.size >= 48) buffers.delete(buffers.keys().next().value);
    buffers.set(key, buffer);
    return buffer;
  };
}

if (typeof module === "object" && module.exports) module.exports = createTableFoley;
else globalThis.TokenGoldTableFoley = createTableFoley;
