import{n as e}from"./rolldown-runtime-DkW27tQK.js";import{G as t,K as n,Y as r}from"./lit-runtime-BuEdzDPc.js";import{cn as i,rn as a}from"./control-ui-core-CdoBGPoe.js";import{n as o,t as s}from"./workboard-widget-D5TLkEu3.js";var c,l;function u(){return(u=e((()=>{t(),a(),o(),c=class extends s{async handleStatusChange(e){let t=this.readStringProp(`cardId`),n=t?this.findCard(t):null,r=e.currentTarget.value;!n||!this.statuses.includes(r)||await this.moveCard(n,r)}render(){let e=this.readStringProp(`cardId`);if(!e)return r`<p class="workboard-widget__state" role="alert">
        ${i(`workboard.widget.cardIdRequired`)}
      </p>`;if(this.loading&&!this.loaded)return r`<p class="workboard-widget__state">${i(`workboard.widget.loading`)}</p>`;if(this.error)return r`<div class="workboard-widget__state" role="alert">
        <span>${this.error}</span>
        <button class="btn btn--sm" type="button" @click=${()=>this.retryLoad()}>
          ${i(`common.retry`)}
        </button>
      </div>`;let t=this.findCard(e);if(t===void 0)return r`<p class="workboard-widget__state">${i(`workboard.widget.loading`)}</p>`;if(!t)return r`<p class="workboard-widget__state">${i(`workboard.widget.cardMissing`)}</p>`;let a=this.statuses.includes(t.status)?this.statuses:[t.status,...this.statuses],o=t.priority.charAt(0).toUpperCase()+t.priority.slice(1);return r`
      <article class="workboard-widget-card" data-test-id="workboard-card-widget">
        <div class="workboard-widget-card__heading">
          <strong>${t.title}</strong>
          <span class=${`workboard-widget__status workboard-widget__status--${t.status}`}>
            ${i(`workboard.status.${t.status}`)}
          </span>
        </div>
        <dl class="workboard-widget-card__meta">
          <div>
            <dt>${i(`workboard.fieldPriority`)}</dt>
            <dd>${o}</dd>
          </div>
          <div>
            <dt>${i(`workboard.fieldAgent`)}</dt>
            <dd>${t.agentId??i(`workboard.widget.unassigned`)}</dd>
          </div>
        </dl>
        ${a.length>1?r`
              <label class="workboard-widget-card__move">
                <span>${i(`workboard.fieldStatus`)}</span>
                <select
                  aria-label=${`${i(`workboard.fieldStatus`)}: ${t.title}`}
                  .value=${t.status}
                  ?disabled=${!this.canMutate}
                  @change=${e=>void this.handleStatusChange(e)}
                >
                  ${a.map(e=>r`
                      <option value=${e} ?selected=${e===t.status}>
                        ${i(`workboard.status.${e}`)}
                      </option>
                    `)}
                </select>
              </label>
            `:n}
      </article>
    `}},customElements.get(`openclaw-workboard-card-widget`)||customElements.define(`openclaw-workboard-card-widget`,c),l=({widget:e,sessionKey:t,active:n,canMutate:i,requestUpdate:a})=>r`
  <openclaw-workboard-card-widget
    .widget=${e}
    .sessionKey=${t}
    .active=${n}
    .canMutate=${i}
    .hostRequestUpdate=${a}
  ></openclaw-workboard-card-widget>
`})))()}u();export{l as renderWorkboardCardWidget};