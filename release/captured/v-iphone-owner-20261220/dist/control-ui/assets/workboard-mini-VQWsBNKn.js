import{n as e}from"./rolldown-runtime-DkW27tQK.js";import{ai as t,si as n}from"./control-ui-foundation-iYWvUq0d.js";import{Yr as r,qr as i}from"./control-ui-core-Gxvqyys5.js";import{G as a,Y as o}from"./lit-runtime-BuEdzDPc.js";import{Hn as s,Xn as c}from"./control-ui-core-gjbjBt82.js";import{cn as l,rn as u}from"./control-ui-core-CdoBGPoe.js";import{n as d,t as f}from"./workboard-widget-D5TLkEu3.js";var p,m;function h(){return(h=e((()=>{a(),s(),u(),i(),n(),d(),p=class extends f{statusCount(e,t,n){return this.partialStatuses.has(t)?this.boards.filter(e=>!n||e.id===n).reduce((e,n)=>e+(n.byStatus[t]??0),0):e.filter(e=>e.status===t).length}render(){if(this.loading&&!this.loaded)return o`<p class="workboard-widget__state">${l(`workboard.widget.loading`)}</p>`;if(this.error)return o`<div class="workboard-widget__state" role="alert">
        <span>${this.error}</span>
        <button class="btn btn--sm" type="button" @click=${()=>this.retryLoad()}>
          ${l(`common.retry`)}
        </button>
      </div>`;let e=this.readStringProp(`boardId`),n=Math.min(10,this.readPositiveIntegerProp(`limit`,5)),i=e?this.cards.filter(t=>r(t)===e):this.cards,a=i.filter(e=>e.status===`ready`||e.status===`running`).toSorted((e,t)=>Number(t.status===`running`)-Number(e.status===`running`)||e.position-t.position||e.title.localeCompare(t.title)).slice(0,n),s=c(`workboard`,this.context?.basePath??``),u=e?`${s}?board=${encodeURIComponent(e)}`:s;return o`
      <section class="workboard-widget-mini" data-test-id="workboard-mini-widget">
        <header>
          <strong>${e??l(`workboard.allBoards`)}</strong>
          <a href=${u}>${l(`workboard.widget.openBoard`)}</a>
        </header>
        <div class="workboard-widget-mini__counts" aria-label=${l(`workboard.widget.statusCounts`)}>
          ${t.map(t=>o`
              <span title=${l(`workboard.status.${t}`)}>
                <b>${this.statusCount(i,t,e)}</b>
                ${l(`workboard.status.${t}`)}
              </span>
            `)}
        </div>
        <div class="workboard-widget-mini__cards">
          ${a.length>0?a.map(e=>o`
                  <div class="workboard-widget-mini__card">
                    <span
                      class=${`workboard-widget__status workboard-widget__status--${e.status}`}
                    >
                      ${l(`workboard.status.${e.status}`)}
                    </span>
                    <strong>${e.title}</strong>
                  </div>
                `):o`<p class="workboard-widget__state">${l(`workboard.widget.noActiveCards`)}</p>`}
        </div>
      </section>
    `}},customElements.get(`openclaw-workboard-mini-widget`)||customElements.define(`openclaw-workboard-mini-widget`,p),m=({widget:e,sessionKey:t,active:n,requestUpdate:r})=>o`
  <openclaw-workboard-mini-widget
    .widget=${e}
    .sessionKey=${t}
    .active=${n}
    .hostRequestUpdate=${r}
  ></openclaw-workboard-mini-widget>
`})))()}h();export{m as renderWorkboardMiniWidget};