const VOID_TAGS = new Set(["area","base","br","col","embed","hr","img","input","link","meta","param","source","track","wbr"]);
function decode(value="") {
  return String(value).replace(/&nbsp;|&#160;/gi," ").replace(/&amp;/gi,"&").replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/&lt;/gi,"<").replace(/&gt;/gi,">").replace(/&#(\\d+);/g,(_,n)=>String.fromCodePoint(Number(n)));
}
function parse(html="") {
  const root={tag:"#root",attrs:{},children:[],parent:null}, stack=[root];
  const tokens=String(html).replace(/<script\\b[\\s\\S]*?<\\/script\\s*>/gi,"").replace(/<style\\b[\\s\\S]*?<\\/style\\s*>/gi,"").match(/<!--[\\s\\S]*?-->|<![^>]*>|<\\/?[a-zA-Z][^>]*>|[^<]+|</g)||[];
  for(const token of tokens){
    if(token.startsWith("<!--")||/^<!/.test(token)) continue;
    if(token.startsWith("</")){const tag=token.match(/^<\\/\\s*([\\w:-]+)/)?.[1]?.toLowerCase();if(tag)for(let i=stack.length-1;i>0;i--)if(stack[i].tag===tag){stack.length=i;break;}continue;}
    if(token.startsWith("<")){const tag=token.match(/^<\\s*([\\w:-]+)/)?.[1]?.toLowerCase();if(!tag)continue;const attrs={},tail=token.slice(token.indexOf(tag)+tag.length,token.lastIndexOf(">")),re=/([^\\s=/>]+)(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+)))?/g;let m;while((m=re.exec(tail)))attrs[m[1].toLowerCase()]=decode(m[2]??m[3]??m[4]??"");const node={tag,attrs,children:[],parent:stack.at(-1)};node.parent.children.push(node);if(!VOID_TAGS.has(tag)&&! /\\/\\s*>$/.test(token))stack.push(node);continue;}
    stack.at(-1).children.push(decode(token));
  }return root;
}
function descendants(node,predicate,out=[]){for(const child of node.children||[]){if(typeof child==="string")continue;if(predicate(child))out.push(child);descendants(child,predicate,out);}return out;}
function text(node){return(node.children||[]).map(child=>typeof child==="string"?child:text(child)).join(" ").replace(/\\s+/g," ").trim();}
function ancestors(node){const out=[];for(let n=node.parent;n;n=n.parent)out.push(n);return out;}
function cleanTitle(value){return String(value||"").replace(/\\s+/g," ").trim();}
const TEAM_CHAMPIONSHIP=/^(?:open|advanced|masters?)\\s+(?:team\\s+)?championship$/i;
const EXCLUDED=/(?:hard luck|consolation|round robin|singles|scotch|doubles)/i;

/** Parse IBA's public Events catalogue into only the supported team championship events. */
export function parseIbaTeamChampionshipCatalog(html="") {
  const root=parse(html), anchors=descendants(root,n=>n.tag==="a"&&/\\/Event\\/Details\\?/i.test(n.attrs.href||""));
  const events=[],seen=new Set();
  for(const anchor of anchors){
    const href=anchor.attrs.href||"",id=href.match(/[?&]id=([^&#]+)/i)?.[1];if(!id||seen.has(id))continue;
    const containers=ancestors(anchor);
    const card=containers.find(n=>/card|event|item/i.test(n.attrs.class||"")&&text(n).length>25)||containers.find(n=>text(n).length>25&&text(n).length<1800);
    if(!card)continue;
    const cardText=text(card),headings=descendants(card,n=>/^h[1-6]$/.test(n.tag)).map(text).map(cleanTitle).filter(Boolean);
    const eventName=cleanTitle(headings[0]||text(anchor));
    const programName=cleanTitle(headings[1]||"");
    if(!TEAM_CHAMPIONSHIP.test(eventName)||EXCLUDED.test(eventName))continue;
    if(!/eight ball team/i.test(cardText))continue;
    const state=/\\bPending\\b/i.test(cardText)?"active":/\\bComplete(?:d)?\\b/i.test(cardText)?"completed":"unknown";
    const date=cardText.match(/(?:January|February|March|April|May|June|July|August|September|October|November|December)\\s+[^$]{0,45}?(?:20\\d{2})/i)?.[0]||"";
    const entries=cardText.match(/([\\d,]+)\\s+Entries/i)?.[1]||"";
    const format=eventName.match(/^(Open|Advanced|Masters?)/i)?.[1]||"";
    events.push({eventId:decodeURIComponent(id),eventName,programName,format:format.toLowerCase().startsWith("master")?"Masters":format[0].toUpperCase()+format.slice(1).toLowerCase(),date:cleanTitle(date),entries:entries.replace(/,/g,""),state,sourceUrl:new URL(href,"https://www.ibapool.com").toString()});
    seen.add(id);
  }
  return events;
}
