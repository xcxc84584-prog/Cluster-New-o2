import { $, esc, icon, UI } from './components.mjs';
export function createBindings({
  bt,
  t,
  toast
}) {
  let bindings = [],
    bindTab = 0,
    bindType = 'API Key';
  function binding() {
    let dlg = $('#settingsDialog');
    UI.modal('<div class="row"><div class="switch grow"><button class="' + (!bindTab ? 'active' : '') + '" id="bindNew" aria-pressed="' + !bindTab + '">' + bt(1) + '</button><button class="' + (bindTab ? 'active' : '') + '" id="bindList" aria-pressed="' + !!bindTab + '">' + bt(2) + '</button></div><button class="iconbtn" id="bindClose" aria-label="×">' + icon('close') + '</button></div><div class="setting"><div class="row bindtypes">' + ['API Key', 'MCP', 'CLI'].map((v, i) => '<button class="' + (bindType === v ? 'chosen' : '') + '" data-btype="' + v + '" aria-pressed="' + (bindType === v) + '">' + icon(['key', 'link', 'terminal'][i]) + v + '</button>').join('') + '</div></div>' + (bindTab ? '<div class="setting">' + (bindings.filter(b => b.type === bindType).map(b => '<div class="row bindingrow">' + icon(bindType === 'API Key' ? 'key' : bindType === 'MCP' ? 'link' : 'terminal') + '<span class="grow ellipsis">' + esc(b.name) + '</span><button data-remove="' + b.id + '">' + bt(7) + '</button></div>').join('') || '<div class="small">' + bt(6) + '</div>') + '</div>' : '<div class="setting"><label>' + bt(3) + '</label><input id="bindName" type="text" autocomplete="off"></div><div class="setting"><label>' + bt(4) + '</label><input id="bindValue" type="text" readonly value="' + {
      'API Key': '•••• ••••',
      'MCP': 'https://example.invalid/mcp',
      'CLI': 'example --help'
    }[bindType] + '"></div><button class="bindadd" id="bindAdd">' + bt(5) + '</button>') + '<p class="small">' + bt(8) + '</p>');
    $('#bindClose').onclick = () => UI.close();
    $('#bindNew').onclick = () => {
      bindTab = 0;
      binding();
    };
    $('#bindList').onclick = () => {
      bindTab = 1;
      binding();
    };
    dlg.querySelectorAll('[data-btype]').forEach(b => b.onclick = () => {
      bindType = b.dataset.btype;
      binding();
    });
    dlg.querySelectorAll('[data-remove]').forEach(b => b.onclick = () => {
      bindings = bindings.filter(x => x.id !== Number(b.dataset.remove));
      binding();
    });
    if ($('#bindAdd')) $('#bindAdd').onclick = () => {
      let name = $('#bindName').value.trim();
      if (!name) {
        $('#bindName').focus();
        return;
      }
      bindings.push({
        id: Date.now(),
        name,
        type: bindType
      });
      bindTab = 1;
      binding();
    };
  }
  return binding;
}
