export const V_BROWSER_CDP_FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>V Browser CDP Capability Fixture</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 24px; color: #17171a; }
    main { display: grid; gap: 16px; max-width: 720px; }
    label { display: grid; gap: 6px; }
    input, textarea, select, button, a { font: inherit; padding: 8px; }
    #drag-source, #drop-target, #hover-target { border: 1px solid #777; padding: 16px; }
    #drop-target { min-height: 40px; }
    #spacer { height: 1200px; background: linear-gradient(#fff, #eee); }
    canvas { width: 320px; height: 180px; border: 1px solid #aaa; }
  </style>
</head>
<body>
  <main>
    <h1>V Browser CDP Capability Fixture</h1>
    <output id="state" data-clicks="0" data-hovered="false" data-dropped="false">ready</output>
    <label>Text <input id="text-input" value=""></label>
    <label>Notes <textarea id="notes"></textarea></label>
    <label>Choice
      <select id="choice"><option value="alpha">Alpha</option><option value="beta">Beta</option></select>
    </label>
    <button id="click-button" type="button">Click fixture button</button>
    <button id="dialog-button" type="button">Open fixture dialog</button>
    <button id="audio-button" type="button">Create WebAudio context</button>
    <div id="hover-target" tabindex="0">Hover target</div>
    <div id="drag-source" draggable="true">Drag source</div>
    <div id="drop-target">Drop target</div>
    <label>Upload <input id="file-input" type="file"></label>
    <a id="download-link" download="v-browser-fixture.txt" href="./cdp-fixture-download">Download fixture</a>
    <canvas id="render-canvas" width="640" height="360"></canvas>
    <iframe id="child-frame" title="Fixture child frame" srcdoc="<!doctype html><p id='frame-text'>child-ready</p>"></iframe>
    <div id="spacer"></div>
    <button id="scroll-target" type="button">Scroll target</button>
  </main>
  <script>
    const state = document.querySelector('#state');
    document.querySelector('#click-button').addEventListener('click', () => {
      state.dataset.clicks = String(Number(state.dataset.clicks) + 1);
      state.textContent = 'clicked';
      console.log('v-browser-fixture-clicked');
    });
    document.querySelector('#text-input').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') state.dataset.key = 'Enter';
    });
    document.querySelector('#dialog-button').addEventListener('click', () => {
      state.dataset.dialog = confirm('V Browser fixture dialog') ? 'accepted' : 'dismissed';
    });
    document.querySelector('#audio-button').addEventListener('click', async () => {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      window.fixtureAudioContext = AudioContextClass ? new AudioContextClass() : null;
      state.dataset.audio = window.fixtureAudioContext ? 'created' : 'unavailable';
    });
    document.querySelector('#hover-target').addEventListener('mouseenter', () => {
      state.dataset.hovered = 'true';
    });
    document.querySelector('#drop-target').addEventListener('dragover', (event) => event.preventDefault());
    document.querySelector('#drop-target').addEventListener('drop', (event) => {
      event.preventDefault();
      state.dataset.dropped = 'true';
    });
    document.querySelector('#file-input').addEventListener('change', (event) => {
      state.dataset.upload = event.target.files?.[0]?.name || 'none';
    });
    const context = document.querySelector('#render-canvas').getContext('2d');
    context.fillStyle = '#7c5cff';
    context.fillRect(0, 0, 640, 360);
    context.fillStyle = '#fff';
    context.font = '32px system-ui';
    context.fillText('V Browser CDP', 170, 190);
    window.fixtureWorker = new Worker(URL.createObjectURL(new Blob(['postMessage({ ready: true })'], { type: 'text/javascript' })));
    window.fixtureWorker.addEventListener('message', () => { state.dataset.worker = 'ready'; });
    navigator.gpu?.requestAdapter().then((adapter) => { state.dataset.webgpu = adapter ? 'available' : 'no-adapter'; });
    console.info('v-browser-fixture-ready');
  </script>
</body>
</html>`;
