function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const CHROME_WEB_STORE_URL =
  "https://chromewebstore.google.com/detail/v-browser/ijmfpacelkpbhohdkfkjoicnaeigicpi";

export function renderVBrowserLanding({
  extensionVersion,
  extensionBytes,
  extensionSha256,
  downloadPath,
  privacyPath,
  avatarPath,
  previewImagePath,
  downloadAvailable,
}) {
  const version = escapeHtml(extensionVersion);
  const checksum = escapeHtml(extensionSha256 || "尚未生成");
  const size = extensionBytes ? `${(extensionBytes / 1024).toFixed(1)} KB` : "即将提供";
  const manualDownloadControl = downloadAvailable
    ? `<a href="${escapeHtml(downloadPath)}">下载备用安装包 ${version}</a>`
    : "备用安装包准备中";

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>V Browser — 让 V 在你的 Chrome 里协作</title>
  <meta name="description" content="安装 V Browser，明确授权后让 V 在你的 Chrome 浏览器中协助完成工作。">
  <style>
    :root{--ink:#172033;--muted:#647089;--paper:#f7f9ff;--line:#dbe2f2;--blue:#3d65f5;--violet:#7857e8;--mint:#3bc49b;--white:#fff;--shadow:0 24px 80px rgba(44,64,124,.16)}
    *{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:radial-gradient(circle at 12% 4%,#e7edff 0,transparent 34%),linear-gradient(180deg,#fbfcff 0%,#f4f7ff 100%);color:var(--ink);font:16px/1.65 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Microsoft YaHei",sans-serif}
    a{color:inherit}.shell{width:min(1120px,calc(100% - 40px));margin:0 auto}.nav{height:78px;display:flex;align-items:center;justify-content:space-between}.brand{display:flex;gap:11px;align-items:center;font-weight:750;letter-spacing:-.02em}.brand-mark{display:grid;place-items:center;width:32px;height:32px;border-radius:9px;background:linear-gradient(145deg,var(--blue),var(--violet));color:#fff;box-shadow:0 8px 22px rgba(61,101,245,.3)}.nav a{font-size:14px;color:var(--muted);text-decoration:none}.nav a:hover{color:var(--ink)}
    .hero{display:grid;grid-template-columns:1.02fr .98fr;gap:64px;align-items:center;padding:72px 0 96px}.eyebrow{display:inline-flex;align-items:center;gap:8px;padding:7px 12px;border:1px solid var(--line);border-radius:999px;background:rgba(255,255,255,.72);font:650 12px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;color:#4c5a78}.pulse{width:7px;height:7px;border-radius:50%;background:var(--mint);box-shadow:0 0 0 5px rgba(59,196,155,.13)}h1{max-width:690px;margin:24px 0 22px;font:780 clamp(44px,6vw,78px)/.99 -apple-system,BlinkMacSystemFont,"SF Pro Display","PingFang SC",sans-serif;letter-spacing:-.055em}.lead{max-width:620px;margin:0;color:var(--muted);font-size:19px}.actions{display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-top:34px}.primary,.secondary{display:inline-flex;align-items:center;justify-content:center;min-height:52px;padding:0 21px;border-radius:14px;text-decoration:none;font-weight:720}.primary{background:var(--ink);color:#fff;box-shadow:0 12px 30px rgba(23,32,51,.2)}.primary:hover{transform:translateY(-1px)}.primary.disabled{opacity:.48}.secondary{border:1px solid var(--line);background:rgba(255,255,255,.72);color:var(--ink)}.fine{margin-top:16px;color:#7b869c;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
    .hero-preview{display:flex;align-items:center;justify-content:center;min-height:560px}.hero-preview img{display:block;width:min(100%,492px);height:auto;filter:drop-shadow(0 28px 54px rgba(44,64,124,.18))}
    .section{padding:88px 0;border-top:1px solid var(--line)}.section-head{display:flex;justify-content:space-between;gap:40px;align-items:end;margin-bottom:36px}.section h2{margin:0;font:760 clamp(30px,4vw,48px)/1.05 -apple-system,BlinkMacSystemFont,"SF Pro Display","PingFang SC",sans-serif;letter-spacing:-.045em}.section-head p{max-width:480px;margin:0;color:var(--muted)}.steps{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}.step{padding:26px;border:1px solid var(--line);border-radius:20px;background:rgba(255,255,255,.7)}.step b{display:block;margin-bottom:28px;color:var(--blue);font:700 12px/1 ui-monospace,SFMono-Regular,Menlo,monospace}.step h3{margin:0 0 8px;font-size:19px}.step p{margin:0;color:var(--muted);font-size:14px}.trust{display:grid;grid-template-columns:1fr 1fr;gap:18px}.trust-card{min-height:200px;padding:28px;border:1px solid var(--line);border-radius:22px;background:#fff}.trust-card h3{margin:0 0 10px;font-size:20px}.trust-card p{margin:0;color:var(--muted)}.trust-card code{display:block;overflow-wrap:anywhere;margin-top:26px;padding:12px 14px;border-radius:10px;background:#f3f6fc;color:#52607b;font:11px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace}.footer{display:flex;justify-content:space-between;gap:24px;padding:38px 0 56px;color:var(--muted);font-size:13px;border-top:1px solid var(--line)}.footer a{color:var(--ink)}
    @media(max-width:820px){.hero{grid-template-columns:1fr;gap:30px;padding-top:42px}.hero-preview{min-height:0}.steps,.trust{grid-template-columns:1fr}.section-head{display:block}.section-head p{margin-top:16px}.footer{display:block}.footer div+div{margin-top:10px}}
    @media(prefers-reduced-motion:no-preference){.hero-preview{animation:arrive .65s cubic-bezier(.22,.8,.28,1) both}@keyframes arrive{from{opacity:0;transform:translateY(18px)}to{opacity:1;transform:translateY(0)}}}
    :focus-visible{outline:3px solid rgba(61,101,245,.4);outline-offset:3px}
  </style>
</head>
<body>
  <header class="shell nav"><div class="brand"><span class="brand-mark">V</span> V Browser</div><a href="#install">安装说明</a></header>
  <main>
    <section class="shell hero">
      <div>
        <div class="eyebrow"><span class="pulse"></span> Chrome Web Store 已上线 · 用户授权 · 随时断开</div>
        <h1>让 V 进入你的 Chrome，一起把事情做完。</h1>
        <p class="lead">安装扩展、选择授权范围，然后把浏览器任务交给 V。你保留当前登录状态，也始终看得见 V 正在操作什么。</p>
        <div class="actions"><a class="primary" href="${CHROME_WEB_STORE_URL}" target="_blank" rel="noopener noreferrer">从 Chrome 商店安装</a><a class="secondary" href="#install">查看安装步骤</a></div>
        <div class="fine">Extension ${version} · ${size} · Chrome 125+</div>
      </div>
      <div class="hero-preview"><img src="${escapeHtml(previewImagePath)}" alt="V Browser 扩展授权界面，显示连接状态、浏览器授权范围和断开按钮"></div>
    </section>
    <section class="section" id="install"><div class="shell"><div class="section-head"><h2>三步连接</h2><p>V Browser 已通过 Chrome Web Store 审核。通过商店一键安装后，向 V 获取一次性配对码即可开始。</p></div><div class="steps">
      <article class="step"><b>01 / INSTALL</b><h3>从 Chrome 商店安装</h3><p>打开 <a href="${CHROME_WEB_STORE_URL}" target="_blank" rel="noopener noreferrer">V Browser 商店页面</a>，点击“添加至 Chrome”。</p></article>
      <article class="step"><b>02 / PAIR</b><h3>输入一次配对码</h3><p>打开 V Browser，粘贴 V 提供的配对码。设备凭据只保存在这个 Chrome Profile 中。</p></article>
      <article class="step"><b>03 / AUTHORIZE</b><h3>选择授权范围</h3><p>授权整个普通浏览器或指定 Tab。需要停止时，点击扩展里的“断开并撤销授权”。</p></article>
    </div></div></section>
    <section class="section"><div class="shell"><div class="section-head"><h2>控制权一直在你手里</h2><p>V Browser 只通过出站加密连接工作。Chrome 内部页、扩展页与隐身窗口不在可控制范围内。</p></div><div class="trust">
      <article class="trust-card"><h3>看得见，也撤得掉</h3><p>你决定授权整个普通浏览器，还是只授权选定的 Tab；任务过程中可以随时断开。</p></article>
      <article class="trust-card"><h3>需要手动安装？</h3><p>团队调试时仍可使用固定版本的备用安装包。${manualDownloadControl}</p><code>SHA-256 ${checksum}</code></article>
    </div></div></section>
  </main>
  <footer class="shell footer"><div>V Browser ${version} · A Versa experiment</div><div><a href="${escapeHtml(privacyPath)}">隐私政策</a> · <a href="https://makaron.app">联系 Versa</a></div></footer>
</body>
</html>`;
}
