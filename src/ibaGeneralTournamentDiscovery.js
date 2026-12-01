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
const clean=value=>String(value||"").replace(/\\s+/g," ").trim();
function classifyEvent(name, playType) {
  const value=(name+" "+playType).toLowerCase();
  if(/hard luck/.test(value)) return "Hard Luck";
  if(/consolation/.test(value)) return "Consolation";
  if(/mvp/.test(value)) return "MVP";
  if(/scotch|doubles/.test(value)) return "Scotch Doubles";
  if(/round robin/.test(value)) return "Round Robin";
  if(/qualifier/.test(value)) return "Qualifier";
  if(/singles/.test(value)) return "Singles";
  if(/championship/.test(value) && /team/.test(value)) return "Team Championship";
  return "Other";
}
export function parseIbaGeneralTournamentCatalog(html="") {
  const root=parse(html), anchors=descendants(root,n=>n.tag==="a"&&/\\/Event\\/Details(?:\\?|\\/)/i.test(n.attrs.href||""));
  const events=[],seen=new Set();
  for(const anchor of anchors){
    const href=anchor.attrs.href||"", id=href.match(/[?&]id=([^&#]+)/i)?.[1] || href.match(/\\/Event\\/Details\\/([^/?#]+)/i)?.[1];
    if(!id||seen.has(id))continue;
    const card=ancestors(anchor).find(n=>/card|event|item/i.test(n.attrs.class||"")&&text(n).length>25)||ancestors(anchor).find(n=>text(n).length>25&&text(n).length<2400);
    if(!card)continue;
    const cardText=text(card), headings=descendants(card,n=>/^h[1-6]$/.test(n.tag)).map(text).map(clean).filter(Boolean);
    const eventName=clean(headings[0]||text(anchor)), programName=clean(headings[1]||"");
    const playType=cardText.match(/Eight Ball\\s+(Team|Singles|Scotch Doubles)/i)?.[0]||"";
    const date=cardText.match(/(?:January|February|March|April|May|June|July|August|September|October|November|December)\\s+[^$]{0,65}?(?:20\\d{2})/i)?.[0]||"";
    const entries=cardText.match(/([\\d,]+)\\s+Entries/i)?.[1]||"";
    const state=/\\b(?:Pending|Active|In Progress|Scheduled)\\b/i.test(cardText)?"active":"completed";
    const eventType=classifyEvent(eventName,playType);
    const format=/Scotch/i.test(playType)?"Scotch Doubles":/Singles/i.test(playType)?"Singles":/Team/i.test(playType)?"Team":"Other";
    events.push({eventId:decodeURIComponent(id),eventName,programName,eventType,playType:clean(playType),format,date:clean(date),entries:entries.replace(/,/g,""),state,programYear:Number(programName.match(/20\\d{2}/)?.[0])||null,supportedTeamChampionship:state==="completed"&&eventType==="Team Championship"&&/^(?:Open|Advanced|Master|Masters)\\s+Championship$/i.test(eventName),sourceUrl:new URL(href,"https://www.ibapool.com").toString()});
    seen.add(id);
  }
  return events;
}
