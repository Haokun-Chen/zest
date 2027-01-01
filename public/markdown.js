import MarkdownIt from './markdown-it.min.js'

// Model output is untrusted. Only the separate, verified citations are clickable.
// Image alt text is useful, but a chat reply must never trigger a network request.
const parser = new MarkdownIt({html:false, linkify:false, breaks:true, maxNesting:20})
parser.renderer.rules.image=(tokens,i)=>parser.utils.escapeHtml(tokens[i].content)
parser.renderer.rules.link_open=parser.renderer.rules.link_close=()=>''
parser.renderer.rules.table_open=()=>'<div class="chatTable" tabindex="0"><table>'
parser.renderer.rules.table_close=()=>'</table></div>'

export function markdown(text){
  return parser.render(text)
}
