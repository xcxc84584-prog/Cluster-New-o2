const phases={
 PDF_REPAIR:['修復嘗試','Repair attempt','Tentative de réparation','修復試行','Intento de reparación','मरम्मत का प्रयास'],
 TYPST_LOADING:['載入排版引擎','Loading typesetter','Chargement du moteur','組版エンジン読込','Cargando motor','टाइपसेटर लोड हो रहा है'],
 TYPST_INIT:['初始化','Initializing','Initialisation','初期化','Inicializando','आरंभ'],
 TYPST_COMPILE:['編譯 PDF','Compiling PDF','Compilation PDF','PDF コンパイル','Compilando PDF','PDF संकलन'],
 VISUAL_CHECK:['排版視覺檢查','Visual layout check','Contrôle visuel','視覚レイアウト検査','Revisión visual','दृश्य लेआउट जाँच'],
 INSPECTING:['驗證頁面','Checking pages','Vérification des pages','ページ検証','Verificando páginas','पृष्ठ जाँच'],
 SLICING:['切片','Slicing','Découpage','分割','División','खंड बनाना'],
 REASSEMBLING:['重組','Reassembling','Réassemblage','再構成','Reconstrucción','पुनर्संयोजन'],
 TRANSFERRING:['已保存','Persisted','Enregistré','保存済み','Guardado','सहेजा गया'],
 VERIFYING:['驗證','Verifying','Vérification','検証','Verificación','सत्यापन'],
 WAIT_CHUNK:['等待切片','Waiting for chunks','En attente de blocs','待機中','Esperando bloques','खंड की प्रतीक्षा'],
 PAUSED:['已暫停','Paused','En pause','一時停止','Pausado','रुका'],
 COMMITTING:['提交中','Committing','Validation en cours','確定中','Confirmando','प्रतिबद्ध किया जा रहा है'],
 COMMITTED:['已提交','Committed','Validé','確定','Confirmado','प्रतिबद्ध']
};
export function paintActivity(node,row,lang){
 if(!node||!row.phase||!Object.hasOwn(phases,row.phase))return;
 const label=phases[row.phase][['zh','en','fr','ja','es','hi'].indexOf(lang)]||phases[row.phase][1];
 let detail=node.querySelector('.phase');
 if(!detail){detail=document.createElement('small');detail.className='phase';node.querySelector('div').append(detail)}
 const pdf=(row.phase.startsWith('PDF_')||row.phase.startsWith('TYPST_'))||['INSPECTING','VISUAL_CHECK'].includes(row.phase);
 detail.textContent=(pdf?'PDF · ':'STREAM · ')+label;
 if(row.phase==='PDF_REPAIR'&&row.total>0){detail.append(' · '+row.done+' / '+row.total);return}
 if(row.total>0&&Number.isSafeInteger(row.done)&&row.done>=0&&row.done<=row.total){
  const bar=document.createElement('progress');bar.max=row.total;bar.value=row.done;bar.setAttribute('aria-label',label);
  detail.append(' · '+Math.floor(100*row.done/row.total)+'% · '+row.done.toLocaleString()+' / '+row.total.toLocaleString()+(pdf?'':' B'),bar);
 }
}
