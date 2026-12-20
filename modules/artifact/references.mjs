// Read-only reference catalog. Pinned Typst-team project manifests/examples,
// MIT-0; the executable layouts are independent, self-contained Cluster styles.
// Never fetch or execute upstream packages from the browser.
import {REFERENCE_NODES,REFERENCE_COMMANDS} from './registry.mjs';
import {artifactError} from './markdown.mjs';
const rev='f9eaec673858c77faa31ba1c659fceb42e400849',repo='https://github.com/typst/templates';
const rows=[
 ['charged-ieee','0.1.4','ref-ieee','Engineering and CS paper','f5465833adbbbab9a4a6c7c3911f222e645d2392','Use a dense two-column paper layout, with title, abstract, keywords, numbered sections, compact figures/tables and a bibliography.','Abstract / Introduction / Method / Results / Discussion / References'],
 ['unequivocal-ams','0.1.2','ref-ams','Mathematical paper','0c10c8e680d9ece71c8130ccd31accb8938322d5','Use a readable one-column layout, consistent theorem and proof blocks, numbered equations and a mathematical font.','Abstract / Definitions / Theorem / Proof / Examples / References'],
 ['appreciated-letter','0.2.0','ref-letter','Professional correspondence','bce5d0e5155d4fd107cf9165f84ccc6619e5cdc7','Use a single-column professional letter layout, sender, recipient, date, subject, body and signature; preserve whitespace.','Sender / Recipient / Date / Subject / Salutation / Body / Signature'],
 ['wonderous-book','0.1.2','ref-book','Book and long-form notes','89ad19869d3cb8dcc42477773c511987720f2fc0','Use a book-sized page, a clear chapter hierarchy, generous reading rhythm, running headers and page numbering.','Title / Author / Contents / Chapter / Subsections / Appendix'],
 ['dashing-dept-news','0.1.1','ref-news','Editorial newsletter','e781bb44a8f6a5b04131e625ad46b074bdf351d3','Use a modern two-column editorial layout, strong headlines, short sections, pull quotes and well-spaced highlights.','Edition / Cover story / Secondary stories / Pull quote / Contact'],
];
const examples={
 'charged-ieee':'= Efficient document processing\n== Abstract\nSummarize the question, method, and key finding.\n== Introduction\nExplain the problem.\n== Method\nPresent a reproducible method.\n== Results\n#table(columns: 2, [Metric], [Value], [Latency], [12 ms])\n== Discussion\nState limitations.\n== References\nList the sources actually used.',
 'unequivocal-ams':'= Mathematical notes\n== Definition\nDescribe the mathematical object.\n== Theorem\n#strong[Statement.] For $x > 0$, $x^2 > 0$.\n== Proof\nExplain the argument step by step.\n== Example\n$ integral_0^1 x dif x = 1/2 $',
 'appreciated-letter':'#align(right)[Sender Name\nOrganization]\n#v(12pt)\nRecipient Name\nOrganization\n#align(right)[Date]\n= Subject: Project update\nDear recipient,\n\nWrite the purpose, context and requested action.\n\nBest regards,\n\nSender Name',
 'wonderous-book':'= Chapter One\nOpening passage.\n\n== A section\nBuild the narrative with readable paragraphs and consistent headings.\n#pagebreak()\n= Chapter Two\nContinue the story or lesson.',
 'dashing-dept-news':'= Monthly bulletin\n#text(weight: "bold")[Edition 01]\n== Lead story\nWrite a compact introduction.\n#block(fill: rgb("#e9f3f3"), inset: 8pt)[A key quotation or finding.]\n== Updates\n- First update\n- Second update\n== Contact\nAdd the relevant information.'
};
export const referenceCatalog=Object.freeze(rows.map(([id,version,style,title,exampleSha,prompt,example])=>Object.freeze({
 id,version,style,title,author:'Typst GmbH',license:'MIT-0',repository:repo,revision:rev,
 example:{url:repo+'/blob/'+rev+'/'+id+'/template/main.typ',git_blob_sha:exampleSha,structure:example,source:examples[id],format:'typst',kind:'Cluster self-contained adaptation'},
 prompt:prompt+' Generate self-contained Typst or Markdown. Do not import the upstream package, copy sample content, or fetch external assets.'
})));
async function execute(command,params,{guard}){
 guard();if(command.action==='list')return {references:referenceCatalog.map(({prompt,...r})=>r)};
 const item=referenceCatalog.find(x=>x.id===params['reference-id']);if(!item)throw artifactError('PDF_REFERENCE_NOT_FOUND');
 return {reference:item,content:item.prompt};
}
export const referenceArtifactPlugin=Object.freeze({nodes:REFERENCE_NODES,commands:REFERENCE_COMMANDS,execute});
