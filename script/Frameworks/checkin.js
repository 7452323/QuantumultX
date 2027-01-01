/*
 * Checkin Framework v5
 * 整合 chavyleung Env 经验 + BoxJS 订阅体系 + 多账号持久化 + 青龙兼容
 * 支持: QX / Surge / Loon / Stash / Shadowrocket / Egern / Node.js / 青龙
 *
 * v5 改进 (2027-01-01, 对照 152 仓学习):
 * - 修: module.exports 在 QX/Surge 无 module 时直接崩溃 -> 全局挂载 + typeof 守卫
 * - 补: Env 缺失的 getjson/setjson/toObj/toStr/queryStr/http/time/isEgern/日志分级
 * - 补: run() 账号编排 (逐账号 try/catch 隔离 + 成功计数 + 汇总通知, 学 Sliverkiss UserInfo)
 * - 补: Request 封装 (超时竞速/dataType json|form/自动解析, 学 Sliverkiss Request)
 * - 补: retry 重试、rwait 随机等待、账号 JSON 数组格式 (mjmsh_data 式) 读取
 * - 修: dedupPattern 写了没用 -> collectCookie 按去重键更新已有账号
 * - 修: Node done() 强制 exit 杀青龙聚合 -> 默认不 exit, cfg.exitOnDone 才 exit
 * - 修: http 无超时/Node 缺端口 -> 全平台超时 + Node 带端口
 *
 * ===== 使用方法 =====
 * 代理端 (QX/Surge/Loon): 把本文件内容拼到脚本尾部, 或远程引用后:
 *   const app = new CheckinFramework('酷我音乐');
 *   app.setConfig({ storageKey: 'kuwo_data' });
 *   if (app.isRequest) { app.collectCookie(提取到的值); app.done(); }
 *   else app.run(async (acc, i) => { ...单账号逻辑, 返回通知行字符串... });
 * Node/青龙: const CheckinFramework = require('./Frameworks/checkin.js');
 *
 * ===== BoxJS 订阅 =====
 * BoxJS 订阅格式: https://raw.githubusercontent.com/7452323/QuantumultX/main/script/Frameworks/boxjs/<app>.boxjs.json
 *
 * ===== 免责声明 =====
 * 仅供学习研究，请于下载后24小时内删除。
 */

class CheckinFramework {
  constructor(name) {
    this.name = name || '签到';
    this.storageKey = name || 'app_checkin';
    this.cookiePattern = /([^@]+)/;
    this.accountSeparator = '&';
    this.dedupPattern = null; // RegExp: 从 cookie 值提取去重键 (如 /userid=(\d+)/), 同键更新不新增
    this.cookieTrigger = '';
    this.notifyTitle = '签到完成';
    this.timeout = 10000; // 请求默认超时 ms
    this.exitOnDone = false; // Node 下 done 是否 process.exit
    this.$ = new Env(this.name);
    this._config = {};
    this._accounts = [];
  }

  // 判断是否在Cookie采集模式
  get isRequest() {
    return typeof $request !== 'undefined';
  }

  // 判断平台
  isNode() { return this.$.isNode(); }
  isQuanX() { return this.$.isQuanX(); }
  isSurge() { return this.$.isSurge(); }
  isLoon() { return this.$.isLoon(); }
  isShadowrocket() { return this.$.isShadowrocket(); }
  isStash() { return this.$.isStash(); }
  isEgern() { return this.$.isEgern(); }

  // 设置配置
  setConfig(cfg) {
    if (cfg) {
      this.name = cfg.name || this.name;
      this.$.name = this.name;
      this.storageKey = cfg.storageKey || this.storageKey;
      this.cookiePattern = cfg.cookiePattern || this.cookiePattern;
      this.accountSeparator = cfg.accountSeparator || this.accountSeparator;
      this.dedupPattern = cfg.dedupPattern || this.dedupPattern;
      this.cookieTrigger = cfg.cookieTrigger || this.cookieTrigger;
      this.notifyTitle = cfg.notifyTitle || this.notifyTitle;
      if (cfg.timeout) this.timeout = cfg.timeout;
      if (cfg.exitOnDone !== undefined) this.exitOnDone = cfg.exitOnDone;
      this._config = cfg;
    }
    return this;
  }

  // Cookie 采集 (dedupPattern 命中同键则更新已有账号, 否则去重追加)
  collectCookie(cookieValue) {
    if (!cookieValue) return false;
    let list = (this.$.getdata(this.storageKey) || '').split(this.accountSeparator).filter(Boolean);
    const keyOf = (v) => {
      if (!this.dedupPattern) return v;
      const m = String(v).match(this.dedupPattern);
      return m ? m[1] || m[0] : v;
    };
    const idx = list.findIndex(v => keyOf(v) === keyOf(cookieValue));
    if (idx >= 0) {
      if (list[idx] === cookieValue) return false;
      list[idx] = cookieValue;
    } else {
      list.push(cookieValue);
    }
    this.$.setdata(list.join(this.accountSeparator), this.storageKey);
    this.$.msg(this.name, `Cookie 已保存 (${list.length} 个账号)`, '');
    return true;
  }

  // 读取账号列表 (兼容 & 分隔字符串 与 JSON 数组两种存储)
  getAccounts() {
    let raw = this.$.getdata(this.storageKey) || '';
    if (this.isNode()) {
      const envKey = this.storageKey.toUpperCase();
      raw = process.env[envKey] || process.env[this.storageKey] || raw;
    }
    raw = String(raw).trim();
    if (!raw) return [];
    if (raw.startsWith('[')) {
      const arr = this.$.toObj(raw);
      if (Array.isArray(arr)) return arr.filter(Boolean);
    }
    return raw.split(this.accountSeparator).map(a => a.trim()).filter(Boolean);
  }

  // HTTP 请求 (全平台超时; options: {url, method, headers, body, timeout})
  async http(options) {
    const method = (options.method || 'GET').toUpperCase();
    const url = options.url;
    const headers = { ...(options.headers || {}) };
    const timeout = options.timeout || this.timeout;
    let body = options.body;
    if (body && typeof body === 'object') {
      body = JSON.stringify(body);
      if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
    }
    const raw = new Promise((resolve, reject) => {
      switch (this.$.getEnv()) {
        case 'Quantumult X':
          $task.fetch({ url, headers, method, body: body || undefined })
            .then(r => resolve({ status: r.statusCode, body: r.body, headers: r.headers }))
            .catch(e => reject(e));
          break;
        case 'Node.js':
          try {
            const mod = require(url.startsWith('https') ? 'https' : 'http');
            const u = new URL(url);
            const req = mod.request({
              hostname: u.hostname, port: u.port || undefined,
              path: u.pathname + u.search, method, headers
            }, resp => {
              let data = '';
              resp.on('data', c => data += c);
              resp.on('end', () => resolve({ status: resp.statusCode, body: data, headers: resp.headers }));
            });
            req.on('error', reject);
            if (body) req.write(body);
            req.end();
          } catch (e) { reject(e); }
          break;
        case 'Surge': case 'Loon': case 'Stash': case 'Shadowrocket': case 'Egern': default:
          const cb = (err, resp, respBody) => {
            if (err) reject(err);
            else resolve({ status: resp.status || resp.statusCode, body: respBody, headers: resp.headers || {} });
          };
          const opts = { url, headers };
          if (body) opts.body = body;
          if (method === 'GET') $httpClient.get(opts, cb);
          else if (method === 'POST') $httpClient.post(opts, cb);
          else $httpClient[method.toLowerCase()](opts, cb);
          break;
      }
    });
    return Promise.race([
      raw,
      this.wait(timeout).then(() => { throw new Error(`请求超时 ${timeout}ms: ${url.split('?')[0]}`); })
    ]);
  }

  // Request 封装 (学 Sliverkiss): {url, type, headers, body, params, dataType:'json'|'form', timeout}
  // 返回解析后的 JSON 对象 (解析失败返回原文), 失败抛错由调用方隔离
  async request(options) {
    const o = typeof options === 'string' ? { url: options } : { ...options };
    const method = (o.type || o.method || (o.body ? 'POST' : 'GET')).toUpperCase();
    let url = o.url;
    if (o.params && method === 'GET') {
      url += (url.includes('?') ? '&' : '?') + this.$.queryStr(o.params);
    }
    const headers = { ...(o.headers || {}) };
    let body = o.body;
    if (body && typeof body === 'object') {
      if ((o.dataType || 'form') === 'json') {
        body = JSON.stringify(body);
        if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json;charset=UTF-8';
      } else {
        body = this.$.queryStr(body);
        if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/x-www-form-urlencoded';
      }
    }
    const res = await this.http({ url, method, headers, body, timeout: o.timeout });
    return this.$.toObj(res.body) ?? res.body;
  }

  // 重试 (fn 抛错才重试, 间隔随机)
  async retry(fn, times = 2, minWait = 1000, maxWait = 3000) {
    let lastErr;
    for (let i = 0; i <= times; i++) {
      try { return await fn(i); }
      catch (e) {
        lastErr = e;
        if (i < times) await this.rwait(minWait, maxWait);
      }
    }
    throw lastErr;
  }

  rwait(min, max) { return this.wait(min + Math.floor(Math.random() * (max - min))); }

  // 账号编排: 逐账号执行 handler(acc, index), 单账号失败不影响其他账号
  // handler 返回字符串 = 该账号通知行; 抛错 = 该账号失败行
  async run(handler, opts = {}) {
    const accounts = this.getAccounts();
    if (!accounts.length) {
      this.$.msg(this.name, '', `⚠️ 未获取到 Cookie\n请先登录触发采集\n🎯 失败`);
      this.done();
      return { total: 0, success: 0 };
    }
    this.log(`检测到 ${accounts.length} 个账号`);
    const lines = [];
    let success = 0;
    for (let i = 0; i < accounts.length; i++) {
      try {
        const line = await handler(accounts[i], i);
        success++;
        if (line) lines.push(line);
      } catch (e) {
        this.$.error(`账号${i + 1} 失败: ${e.message || e}`);
        lines.push(`❌ 账号${i + 1}: ${e.message || e}`);
      }
      if (i < accounts.length - 1 && opts.accountWait) {
        await this.rwait(opts.accountWait[0], opts.accountWait[1]);
      }
    }
    const title = opts.title || `共${accounts.length}个账号,成功${success}个,失败${accounts.length - success}个`;
    if (opts.notify !== false) this.$.msg(this.name, title, lines.join('\n'));
    this.done();
    return { total: accounts.length, success };
  }

  log(msg) { this.$.log(msg); }
  logErr(e) { this.$.logErr(e); }
  wait(ms) { return new Promise(r => setTimeout(r, ms)); }
  msg(title, subtitle, content) { this.$.msg(title, subtitle, content); }
  notify(title, content) { this.$.msg(this.notifyTitle, title, content); }
  done() {
    if (this.isNode() && !this.exitOnDone) { this.$.log('结束!'); return; }
    this.$.done();
  }
}

// 全局挂载 (代理端) + CommonJS 导出 (Node/青龙), 两边都不崩
if (typeof module !== 'undefined' && module.exports) module.exports = CheckinFramework;
if (typeof globalThis !== 'undefined') globalThis.CheckinFramework = CheckinFramework;

// ===================== Env.js (from chavyleung, 精简补全版) =====================
function Env(name, opts) {
  return new (class {
    constructor(name, opts) {
      this.name = name;
      this.data = null;
      this.logs = [];
      this.startTime = Date.now();
      this.logLevels = { debug: 0, info: 1, warn: 2, error: 3 };
      this.logLevel = (opts && opts.logLevel) || 'info';
      this.log(`🔔 ${this.name}, 开始!`);
    }
    getEnv() {
      if (typeof $environment !== 'undefined' && $environment['surge-version']) return 'Surge';
      if (typeof $environment !== 'undefined' && $environment['stash-version']) return 'Stash';
      if (typeof $environment !== 'undefined' && $environment['egern-version']) return 'Egern';
      if (typeof module !== 'undefined' && module.exports) return 'Node.js';
      if (typeof $task !== 'undefined') return 'Quantumult X';
      if (typeof $loon !== 'undefined') return 'Loon';
      if (typeof $rocket !== 'undefined') return 'Shadowrocket';
      return 'Unknown';
    }
    isNode() { return this.getEnv() === 'Node.js'; }
    isQuanX() { return this.getEnv() === 'Quantumult X'; }
    isSurge() { return this.getEnv() === 'Surge'; }
    isLoon() { return this.getEnv() === 'Loon'; }
    isShadowrocket() { return this.getEnv() === 'Shadowrocket'; }
    isStash() { return this.getEnv() === 'Stash'; }
    isEgern() { return this.getEnv() === 'Egern'; }
    toObj(str, def = null) { try { return JSON.parse(str); } catch { return def; } }
    toStr(obj, def = null) { try { return JSON.stringify(obj); } catch { return def; } }
    queryStr(obj) {
      return Object.entries(obj || {})
        .filter(([, v]) => v !== null && v !== undefined && v !== '')
        .map(([k, v]) => `${k}=${encodeURIComponent(typeof v === 'object' ? JSON.stringify(v) : v)}`)
        .join('&');
    }
    getdata(key) {
      switch (this.getEnv()) {
        case 'Surge': case 'Loon': case 'Stash': case 'Shadowrocket': case 'Egern': return $persistentStore.read(key) || '';
        case 'Quantumult X': return $prefs.valueForKey(key) || '';
        case 'Node.js': return (this.data && this.data[key]) || process.env[key] || '';
        default: return '';
      }
    }
    setdata(val, key) {
      switch (this.getEnv()) {
        case 'Surge': case 'Loon': case 'Stash': case 'Shadowrocket': case 'Egern': return $persistentStore.write(val, key);
        case 'Quantumult X': return $prefs.setValueForKey(val, key);
        case 'Node.js': this.data = this.data || {}; this.data[key] = val; return true;
        default: return false;
      }
    }
    getjson(key, def = null) {
      const raw = this.getdata(key);
      return raw ? (this.toObj(raw) ?? def) : def;
    }
    setjson(obj, key) {
      const str = this.toStr(obj);
      return str === null ? false : this.setdata(str, key);
    }
    // Promise 版请求 (回调版兼容 chavyleung $.get/$.post 签名)
    get(opts, cb) { return this._http('GET', opts, cb); }
    post(opts, cb) { return this._http('POST', opts, cb); }
    _http(method, opts, cb) {
      const o = typeof opts === 'string' ? { url: opts } : opts;
      const p = (async () => {
        switch (this.getEnv()) {
          case 'Quantumult X': {
            const r = await $task.fetch({ ...o, method });
            return { status: r.statusCode, statusCode: r.statusCode, headers: r.headers, body: r.body };
          }
          case 'Node.js': {
            const mod = require(o.url.startsWith('https') ? 'https' : 'http');
            const u = new URL(o.url);
            return await new Promise((resolve, reject) => {
              const req = mod.request({ hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method, headers: o.headers || {} }, resp => {
                let data = '';
                resp.on('data', c => data += c);
                resp.on('end', () => resolve({ status: resp.statusCode, statusCode: resp.statusCode, headers: resp.headers, body: data }));
              });
              req.on('error', reject);
              if (o.body) req.write(typeof o.body === 'object' ? JSON.stringify(o.body) : o.body);
              req.end();
            });
          }
          default: {
            return await new Promise((resolve, reject) => {
              const fn = method === 'GET' ? $httpClient.get : $httpClient.post;
              fn(o, (err, resp, body) => err ? reject(err) : resolve({ status: resp.status || resp.statusCode, statusCode: resp.statusCode || resp.status, headers: resp.headers || {}, body }));
            });
          }
        }
      })();
      if (cb) p.then(r => cb(null, r, r.body)).catch(e => cb(e, null, null));
      return p;
    }
    get http() {
      const self = this;
      return { get: (o) => self.get(o), post: (o) => self.post(o) };
    }
    time(fmt, date = new Date()) {
      const o = { 'M+': date.getMonth() + 1, 'd+': date.getDate(), 'H+': date.getHours(), 'm+': date.getMinutes(), 's+': date.getSeconds(), 'q+': Math.floor((date.getMonth() + 3) / 3), 'S': date.getMilliseconds() };
      if (/(y+)/.test(fmt)) fmt = fmt.replace(RegExp.$1, String(date.getFullYear()).substr(4 - RegExp.$1.length));
      for (const k in o) {
        if (new RegExp(`(${k})`).test(fmt)) {
          fmt = fmt.replace(RegExp.$1, RegExp.$1.length === 1 ? o[k] : ('00' + o[k]).substr(String(o[k]).length));
        }
      }
      return fmt;
    }
    _log(level, t) {
      if (this.logLevels[this.logLevel] > this.logLevels[level]) return;
      if (t.length > 0) this.logs = [...this.logs, ...t];
      console.log(t.map(x => x ?? String(x)).join('\n'));
    }
    debug(...t) { this._log('debug', t); }
    info(...t) { this._log('info', t); }
    warn(...t) { this._log('warn', t); }
    error(...t) { this._log('error', t); }
    log(...t) { t.length > 0 && (this.logs = [...this.logs, ...t]); console.log(t.join('\n')); }
    logErr(t) { this.log('', `❗️${this.name}, 错误!`, t?.message || t); }
    wait(ms) { return new Promise(r => setTimeout(r, ms)); }
    msg(title, subtitle, content, opts) {
      switch (this.getEnv()) {
        case 'Quantumult X': $notify(title, subtitle || '', content || '', opts || {}); break;
        case 'Surge': case 'Loon': case 'Stash': case 'Shadowrocket': case 'Egern': default:
          $notification.post(title, subtitle || '', content || '', opts || {}); break;
        case 'Node.js': console.log(`${title}: ${subtitle} - ${content}`); break;
      }
    }
    done(obj) {
      const elapsed = ((Date.now() - this.startTime) / 1000).toFixed(2);
      this.log(`结束! ${elapsed}s`);
      switch (this.getEnv()) {
        case 'Node.js': process.exit(0); break;
        default: $done(obj || {}); break;
      }
    }
  })(name, opts);
}
