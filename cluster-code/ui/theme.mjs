import { $, UI, icon, esc } from './components.mjs';
export function createAppearance({
  store,
  L,
  t,
  language
}) {
  const colors = ['#141414', '#f6f6f6', '#d7dcdf', '#d6e6eb', '#dce6d3', '#e9e1f0', '#f7f3e7', '#f0dcde', '#170e20'];
  const defaults = [35, 22, 50, 5, 40],
    pref = store.get('appearance4', {
      color: colors[0],
      star: false,
      params: defaults
    });
  const rgb = h => h.slice(1).match(/../g).map(n => parseInt(n, 16));
  const hex = v => '#' + v.map(n => Math.round(n).toString(16).padStart(2, '0')).join('');
  function apply() {
    const [h, l, s, step, g] = pref.params,
      r = document.documentElement,
      star = pref.star;
    const light = star ? l > 56 : rgb(pref.color).reduce((v, n, i) => v + n * [.299, .587, .114][i], 0) > 145;
    const fg = light ? '#161616' : '#fafafa',
      bg = star ? 'hsl(' + h + ' ' + s + '% ' + l + '%)' : pref.color;
    const tone = n => 'color-mix(in srgb,' + fg + ' ' + n + '%,' + bg + ')';
    const unit = star ? step : 6;
    for (const [k, v] of Object.entries({
      bg,
      text: fg,
      panel: tone(unit),
      raised: tone(unit * 2.5),
      line: tone(Math.max(23, unit * 4)),
      muted: tone(67),
      accent: star ? 'hsl(' + h + ' 85% ' + (light ? 28 : 76) + '%)' : fg,
      glow: 'hsl(' + h + ' 90% 65% / ' + g / 100 + ')',
      'accent-rgb': light ? '20,20,20' : '240,240,240'
    })) r.style.setProperty('--' + k, v);
    r.style.colorScheme = light ? 'light' : 'dark';
    r.lang = language();
    document.body.classList.toggle('star', star);
    store.set('appearance4', pref);
    store.set('lang', language());
    sky();
  }
  let frame;
  function sky() {
    cancelAnimationFrame(frame);
    let c = $('#sky');
    if (!c) return;
    c.width = c.clientWidth;
    c.height = c.clientHeight;
    if (!pref.star) return;
    const ctx = c.getContext('2d'),
      points = Array.from({
        length: 100
      }, () => [Math.random(), Math.random(), Math.random() * 6]);
    function loop(time) {
      if (!c.isConnected) return;
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.fillStyle = getComputedStyle(document.body).color;
      for (let [u, v, p] of points) {
        let x = u * c.width,
          y = v * c.height;
        ctx.globalAlpha = pref.params[4] / 100 * (.65 + .35 * Math.sin(p + time / 900));
        ctx.fillRect(x, y, 1.5, 1.5);
        if (p > 5.6) {
          ctx.fillRect(x - 3, y, 7, 1);
          ctx.fillRect(x, y - 3, 1, 7);
        }
      }
      if (!matchMedia('(prefers-reduced-motion:reduce)').matches) frame = requestAnimationFrame(loop);
    }
    loop(0);
  }
  window.addEventListener('resize', sky);
  function appearance(style = false, custom = false) {
    const tabs = '<div class="switch grow">' + [8, 9].map((i, n) => '<button class="' + (n === Number(style) ? 'active' : '') + '" data-act="' + (n ? 'styles' : 'palette') + '">' + L(i) + '</button>').join('') + '</div>';
    const cards = (style ? [colors[0], '#42270e'] : colors).map((c, i) => '<button data-act="' + (style ? 'style' : 'color') + ':' + i + '"><span class="preview" style="background:' + c + ';color:' + ([0, 8].includes(i) || style ? 'white' : '#191919') + '"><b>' + ((style ? pref.star === !!i : !pref.star && pref.color === c) ? '✓' : style && i ? '✦' : '') + '</b><i></i></span>' + L((style ? 10 : 26) + i) + '</button>').join('');
    UI.modal(UI.title(tabs) + (custom ? '<div id="sv"><i></i></div><input id="hue" type="range" min="0" max="360"><div class="row rgb">' + ['R', 'G', 'B'].map(v => v + '<input aria-label="' + v + '" type="number" min="0" max="255">').join('') + '</div>' + UI.choice(L(18), 'palette') + UI.choice(t('save'), 'saveColor') : '<div class="grid">' + cards + '</div>' + (style ? UI.choice(L(12), 'tune') : UI.choice(L(8), 'custom'))));
    if (custom) picker();
    if (style) {
      let b = $('[data-act="style:1"]'),
        hold;
      b.onpointerdown = () => hold = setTimeout(() => tune(), 520);
      b.onpointerup = b.onpointercancel = b.onpointerleave = () => clearTimeout(hold);
      b.oncontextmenu = e => {
        e.preventDefault();
        tune();
      };
    }
  }
  let chosen;
  function picker() {
    const sv = $('#sv'),
      hue = $('#hue'),
      inputs = [...document.querySelectorAll('.rgb input')];
    let h = 0,
      s = 0,
      v = 0;
    function paint() {
      hue.value = h;
      sv.style.background = 'linear-gradient(0deg,black,transparent),linear-gradient(90deg,white,hsl(' + h + ' 100% 50%))';
      sv.firstChild.style.cssText = 'left:' + s * 100 + '%;top:' + (1 - v) * 100 + '%';
    }
    function read(a) {
      chosen = hex(a);
      let [r, g, b] = a;
      v = Math.max(...a);
      let d = v - Math.min(...a);
      s = v ? d / v : 0;
      h = d ? ((v === r ? (g - b) / d : v === g ? 2 + (b - r) / d : 4 + (r - g) / d) * 60 + 360) % 360 : h;
      v /= 255;
      paint();
    }
    function update() {
      let a = [5, 3, 1].map(n => {
        let k = (n + h / 60) % 6;
        return Math.round(255 * v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1))));
      });
      chosen = hex(a);
      inputs.forEach((el, i) => el.value = a[i]);
      paint();
    }
    read(rgb(pref.color));
    update();
    inputs.forEach(el => el.oninput = () => read(inputs.map(e => Math.max(0, Math.min(255, +e.value)))));
    hue.oninput = () => {
      h = +hue.value;
      update();
    };
    function move(e) {
      const b = sv.getBoundingClientRect();
      s = Math.max(0, Math.min(1, (e.clientX - b.left) / b.width));
      v = 1 - Math.max(0, Math.min(1, (e.clientY - b.top) / b.height));
      update();
    }
    sv.onpointerdown = e => {
      sv.setPointerCapture(e.pointerId);
      move(e);
    };
    sv.onpointermove = e => {
      if (sv.hasPointerCapture(e.pointerId)) move(e);
    };
  }
  let params;
  function tune(reset = false) {
    params = [...(reset ? defaults : pref.params)];
    UI.modal(UI.title(L(11) + ' · ' + L(12), UI.btn('reset', t('reset'), 'resetStyle')) + '<div id="demo"></div><div class="grid duo">' + params.map((x, i) => '<label style="' + (!i ? 'grid-column:1/-1' : '') + '">' + L(13 + i) + ' <output></output><input type="range" min="' + (i === 3 ? 1 : 0) + '" max="' + [360, 100, 100, 12, 100][i] + '" value="' + x + '"></label>').join('') + '</div><div class="row">' + UI.choice(t('cancel'), 'styles') + UI.choice(t('save'), 'saveStyle') + '</div>');
    const sliders = [...document.querySelectorAll('#settingsDialog input')];
    function preview() {
      let [h, l, s, d, g] = params;
      const color = i => 'hsl(' + h + ' ' + s + '% ' + Math.min(100, Math.max(0, l + i * d)) + '%)';
      $('#demo').style.cssText = 'background:' + color(0) + ';color:' + (l > 56 ? 'black' : 'white') + ';box-shadow:inset 0 0 25px hsl(' + h + ' 100% 65% / ' + g / 100 + ')';
      $('#demo').innerHTML = '<b>✦　Agent</b><div>' + t('pending') + '　·　' + t('working') + '</div><div style="background:' + color(1) + ';padding:5px;border-radius:7px">Main Agent　●</div><div class="row" style="margin-top:10px">' + [-3, -2, -1, 0, 1, 2].map(i => '<i class="grow" style="height:20px;border-radius:4px;background:' + color(i) + '"></i>').join('') + '</div>';
      sliders.forEach((e, i) => {
        e.previousElementSibling.value = params[i] + (i ? '%' : '°');
      });
    }
    sliders.forEach((e, i) => e.oninput = () => {
      params[i] = +e.value;
      preview();
    });
    preview();
  }
  return {
    apply,
    sky,
    appearance,
    tune,
    actions: {
      color: i => {
        pref.color = colors[i];
        pref.star = false;
        apply();
        appearance();
      },
      style: i => {
        pref.star = !!+i;
        apply();
        appearance(true);
      },
      saveStyle: () => {
        pref.star = true;
        pref.params = params;
        apply();
        appearance(true);
      },
      saveColor: () => {
        pref.star = false;
        pref.color = chosen;
        apply();
        appearance();
      }
    }
  };
}
