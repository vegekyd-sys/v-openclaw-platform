import{n as e}from"./rolldown-runtime-DkW27tQK.js";import{or as t,ri as n}from"./control-ui-foundation-iYWvUq0d.js";import{Br as r,Fn as i,Gr as a,Jr as o,Oa as s,On as c,Sr as l,Ta as u,Vr as d,_n as f,fl as p,gn as m,hn as h,in as g,ka as _,ul as v,vr as y,yr as b,zr as ee}from"./control-ui-core-Gxvqyys5.js";import{G as x,K as S,Q as C,Y as w,ot as T}from"./lit-runtime-BuEdzDPc.js";import{En as E,Hn as te,Qt as D,Xn as O,Zn as ne,Zt as re,_ as k,fn as A,g as ie}from"./control-ui-core-gjbjBt82.js";import{$t as j,Bt as ae,Kt as oe,Qt as M,Vt as se,Xt as ce,cn as N,rn as P}from"./control-ui-core-CdoBGPoe.js";import{Hr as le,Vr as ue}from"./control-ui-boot-shared-iuRPsdnI.js";import{n as de,t as fe}from"./workboard-board-glyph-H3QTbqTf.js";import{h as F}from"./control-ui-boot-new-DN-CYt89.js";import{_ as I,a as L,b as R,c as z,d as B,f as V,g as pe,h as me,i as he,l as ge,m as _e,n as ve,o as ye,p as be,r as xe,s as Se,t as Ce,u as we,v as H,x as Te,y as Ee}from"./view-card-BvH_meu0.js";import{d as De,i as Oe,l as ke,m as Ae,p as je,u as Me}from"./mutations-C6ETBPB6.js";import{c as Ne,h as Pe,o as Fe,p as Ie,s as Le,t as U,u as W}from"./workboard-DS9iU6S7.js";import{n as Re,t as ze}from"./agent-scope-control-BG_nFAel.js";function Be(e){let t=e.lastDispatchSummary;if(!t)return S;let n=Object.values(t).reduce((e,t)=>e+t,0)===0?`workboard.dispatchSummaryEmpty`:`workboard.dispatchSummary`;return w`
    <div class="callout">
      ${N(n,{started:String(t.started),failures:String(t.failures),promoted:String(t.promoted),blocked:String(t.blocked),reclaimed:String(t.reclaimed),orchestrated:String(t.orchestrated)})}
    </div>
  `}function Ve(e){if(!e.listing?.nextCursor)return null;let t=new Set(e.cards.map(e=>e.status));return e.statuses.findLast(e=>t.has(e))??e.statuses[0]??null}function G(e,t){let n=g(e.host),r=n.listing;if(!r?.nextCursor)return S;let i=n.listingLoadingMore;return w`
    <div class="workboard-listing-more workboard-listing-more--${t}" role="status">
      <span
        >${N(`workboard.listingProgress`,{loaded:n.cards.length.toLocaleString(),total:Math.max(r.total,n.cards.length).toLocaleString()})}</span
      >
      <button
        class="btn btn--sm"
        type="button"
        ?disabled=${i||!e.client}
        @click=${()=>void ke({host:e.host,client:e.client,requestUpdate:e.onRequestUpdate})}
      >
        ${N(i?`workboard.listingLoadingMore`:`workboard.listingLoadMore`)}
      </button>
    </div>
  `}function K(e,t,n){let r=[[`running`,N(`workboard.healthRunning`),t.running],[`blocked`,N(`workboard.healthBlocked`),t.blocked],[`stale`,N(`workboard.healthStale`),t.stale],[`readyUnassigned`,N(`workboard.healthReadyUnassigned`),t.readyUnassigned],[`missingProof`,N(`workboard.healthMissingProof`),t.missingProof],[`failedAttempts`,N(`workboard.healthFailedAttempts`),t.failedAttempts]];return w`
    <div class="workboard-health" aria-label=${N(`workboard.healthLabel`)}>
      ${r.map(([t,r,i])=>w`
          <button
            class="workboard-health__item workboard-health__item--${t} ${e.activeHealthHighlight===t?`workboard-health__item--active`:``} ${i===0?`workboard-health__item--empty`:``}"
            type="button"
            aria-pressed=${e.activeHealthHighlight===t}
            aria-label=${`${i} ${r}`}
            @click=${()=>{e.activeHealthHighlight=e.activeHealthHighlight===t?null:t,n?.()}}
          >
            <strong>${i}</strong>${r}
          </button>
        `)}
    </div>
  `}function He(e){return e.lastRefreshAt?w`<span
      class="workboard-refresh-status ${e.lastRefreshError?`workboard-refresh-status--error`:``}"
      title=${e.lastRefreshError?N(`workboard.refreshError`):``}
    >
      ${N(`workboard.lastRefreshed`,{time:_e(e.lastRefreshAt)})}
    </span>`:e.lastRefreshError?w`<span class="workboard-refresh-status workboard-refresh-status--error">
        ${N(`workboard.refreshError`)}
      </span>`:S}function Ue(e){let t=g(e.host);if(e.pluginEnabled===null)return e.pluginEnablementError?w`
        <section class="workboard">
          <div class="callout danger" role="alert">${e.pluginEnablementError}</div>
          ${e.onReloadConfig?w`<button class="btn" type="button" @click=${e.onReloadConfig}>
                ${N(`lazyView.retry`)}
              </button>`:S}
        </section>
      `:se();if(!e.pluginEnabled)return w`
      <section class="workboard">
        <div class="callout">
          ${N(`workboard.disabledHelpStart`)}
          <code>${N(`workboard.enableConfigKey`)}</code>${N(`workboard.disabledHelpEnd`)}
        </div>
      </section>
    `;let r=I(e.agentsList,t.cards);t.agentFilter=Te(r,t.agentFilter);let i=ee(t.boards,t.cards),a=t.boardFilter,s=n=>n.filter(e=>t.showArchived||!e.metadata?.archivedAt).filter(e=>o(e,a)).filter(t=>R(t,e.agentsList,e.scopeAgentId)).filter(n=>Ee(n,e.agentsList,t.agentFilter)).filter(e=>pe(e,{query:t.query,priority:t.priorityFilter})),c=n=>s(Ie({cards:t.cards,preset:n,tasksByCardId:t.tasksByCardId,sessions:e.sessions,defaultAgentId:e.agentsList?.defaultId})),l=c(t.viewPreset),u=Pe({cards:l,tasksByCardId:t.tasksByCardId,sessions:e.sessions}),d=t.error??t.lifecycleTaskRefreshError,p=V(e),m=new Map;for(let e of t.statuses)m.set(e,[]);for(let e of l)m.get(e.status)?.push(e);let h=t.emptyColumnMode===`hide`||t.viewPreset!==`all`?t.statuses.filter(e=>(m.get(e)?.length??0)>0):t.statuses,_=Ve(t),v=t.viewPreset!==`all`||t.query.trim()!==``||t.priorityFilter!==`all`||t.agentFilter!==`all`||a!==`__all__`||!t.showArchived&&t.cards.some(e=>e.metadata?.archivedAt),y=q.map(e=>{let t=c(e.value).length;return{value:e.value,label:N(e.labelKey),description:e.value===`all`?void 0:N(`workboard.viewPresetCount`,{count:String(t)}),disabled:e.value!==`all`&&t===0}}),b=[{value:`all`,label:N(`workboard.allPriorities`)},...n.map(e=>({value:e,label:be(e)}))],x=Y.map(([e,t])=>({value:e,label:N(t)})),C=r.map(t=>({value:t.id,label:t.label,description:t.description,agent:t.id===`all`||t.id==="default"?void 0:e.agentsList?.agents.find(e=>e.id===t.id)??{id:t.id},icon:t.id===`all`?M.users:t.id==="default"?M.bot:void 0})),T=t.draftOpen||!!xe(t);return w`
    <section class="workboard">
      <div class="workboard-main" ?inert=${T} aria-hidden=${T?`true`:S}>
        <div class="workboard-toolbar">
          <div class="workboard-toolbar__filters">
            <input
              class="input"
              type="search"
              title=${N(`workboard.searchPlaceholder`)}
              placeholder=${N(`workboard.searchPlaceholder`)}
              .value=${t.query}
              @input=${n=>{t.query=n.currentTarget.value,e.onRequestUpdate?.()}}
            />
            ${B({value:t.viewPreset,options:y,label:N(`workboard.viewPreset`),onChange:e=>{t.viewPreset=e},requestUpdate:e.onRequestUpdate,className:`workboard-select--toolbar`,showLabel:!1})}
            ${B({value:t.priorityFilter,options:b,label:N(`workboard.allPriorities`),onChange:e=>{t.priorityFilter=e},requestUpdate:e.onRequestUpdate,className:`workboard-select--toolbar`,showLabel:!1})}
            ${i.length>=3?B({value:a,options:i,label:N(`workboard.boardFilter`),onChange:n=>{t.boardFilter=n,e.onBoardFilterChange?.(n)},requestUpdate:e.onRequestUpdate,className:`workboard-select--toolbar workboard-select--toolbar-board`,showLabel:!1}):S}
            ${e.showAgentFilter===!1?S:w`
                  <openclaw-agent-select
                    class="workboard-agent-select workboard-agent-select--toolbar"
                    .options=${C}
                    .value=${t.agentFilter}
                    .accessibleLabel=${N(`workboard.agentFilter`)}
                    .onSelect=${n=>{let i=r.find(e=>e.id===n);i&&(t.agentFilter=i.id,e.onRequestUpdate?.())}}
                  ></openclaw-agent-select>
                `}
            <button
              class="btn workboard-archive-toggle ${t.showArchived?`active`:``}"
              type="button"
              aria-pressed=${t.showArchived}
              @click=${()=>{t.showArchived=!t.showArchived,e.onRequestUpdate?.()}}
            >
              ${t.showArchived?M.eye:M.eyeOff}
              ${t.showArchived?N(`workboard.hideArchivedShort`):N(`workboard.showArchivedShort`)}
            </button>
            <div class="workboard-layout-controls">
              <div class="workboard-layout-toggle" role="group" aria-label=${N(`workboard.layout`)}>
                ${J.map(([n,r,i])=>w`
                    <openclaw-tooltip .content=${N(r)}>
                      <button
                        class="btn btn--icon ${t.layout===n?`active`:``}"
                        type="button"
                        aria-label=${N(r)}
                        aria-pressed=${t.layout===n}
                        @click=${()=>{t.layout=n,e.onRequestUpdate?.()}}
                      >
                        ${i}
                      </button>
                    </openclaw-tooltip>
                  `)}
              </div>
              ${He(t)}
            </div>
            ${B({value:t.emptyColumnMode,options:x,label:N(`workboard.emptyColumns`),onChange:e=>{t.emptyColumnMode=e,t.expandedEmptyStatuses.clear()},requestUpdate:e.onRequestUpdate,className:`workboard-select--toolbar workboard-select--empty-columns`,showLabel:!1})}
          </div>
          <div class="workboard-toolbar__actions">
            <button
              class="btn"
              type="button"
              ?disabled=${t.loading||t.dispatching||f(t)}
              @click=${()=>De({host:e.host,client:e.client,requestUpdate:e.onRequestUpdate,source:`manual`,refreshDiagnostics:e.canWrite!==!1})}
            >
              ${t.loading?N(`common.refreshing`):N(`common.refresh`)}
            </button>
            ${p?w`
                  <button
                    class="btn"
                    type="button"
                    ?disabled=${t.dispatching||f(t)}
                    @click=${()=>Oe({host:e.host,client:e.client,requestUpdate:e.onRequestUpdate})}
                  >
                    ${M.zap} ${N(`workboard.dispatch`)}
                  </button>
                `:S}
            ${p?w`
                  <button
                    class="btn primary"
                    type="button"
                    aria-haspopup="dialog"
                    aria-expanded=${t.draftOpen?`true`:`false`}
                    aria-controls=${ge}
                    ?disabled=${t.dispatching}
                    @click=${()=>{Se(t,e),e.onRequestUpdate?.()}}
                  >
                    ${M.plus} ${N(`workboard.newCard`)}
                  </button>
                `:S}
          </div>
        </div>
        ${K(t,u,e.onRequestUpdate)}
        ${d?w`<div class="callout danger">${d}</div>`:S}
        ${Be(t)}
        ${_&&!h.includes(_)?G(e,`board`):S}
        ${l.length===0&&v||h.length===0?w`
              <div class="workboard-empty-state" role="status">
                <strong>${N(`workboard.emptyFilteredTitle`)}</strong>
                <span>${N(`workboard.emptyFilteredHint`)}</span>
              </div>
            `:w`
              <div
                class="workboard-board workboard-board--page workboard-board--${t.layout} ${h.length===1?`workboard-board--single-column`:``}"
              >
                ${h.map(t=>ve(e,t,m.get(t)??[],{footer:t===_?G(e,`column`):void 0}))}
              </div>
            `}
      </div>
      ${z(e)} ${L(e)}
    </section>
  `}var q,J,Y;function X(){return(X=e((()=>{x(),F(),j(),ae(),oe(),ce(),P(),U(),H(),r(),he(),ye(),Ce(),me(),we(),q=[{value:`all`,labelKey:`workboard.viewAll`},{value:`default_agent`,labelKey:`workboard.viewDefaultAgent`},{value:`ready`,labelKey:`workboard.viewReady`},{value:`running`,labelKey:`workboard.viewRunning`},{value:`blocked`,labelKey:`workboard.viewBlocked`},{value:`review`,labelKey:`workboard.viewReview`},{value:`stale`,labelKey:`workboard.viewStale`},{value:`missing_proof`,labelKey:`workboard.viewMissingProof`},{value:`recently_done`,labelKey:`workboard.viewRecentlyDone`}],J=[[`compact`,`workboard.layoutCompact`,M.layoutCompact],[`comfortable`,`workboard.layoutComfortable`,M.layoutComfortable]],Y=[[`show`,`workboard.showEmptyColumns`],[`collapse`,`workboard.collapseEmptyColumns`],[`hide`,`workboard.hideEmptyColumns`]]})))()}function Z(e,t){let n=n=>{let r=e.cards.find(e=>e.id===n);return!!(r&&t(r))};e.detailCardId&&!n(e.detailCardId)&&(e.detailCardId=null,e.detailCommentBody=``),e.editingCardId&&!n(e.editingCardId)&&i(e)}var Q;function $(){return($=e((()=>{le(),x(),C(),A(),te(),k(),re(),ze(),j(),fe(),P(),u(),d(),c(),U(),p(),b(),H(),r(),X(),Q=class extends v{constructor(...e){super(...e),this.requestPageUpdate=()=>this.context?.workboard.notify(),this.canonicalizedLocation=``,this.redirectedMissingBoardId=``,this.subscriptions=new y(this).watch(()=>this.context?.agents,(e,t)=>e.subscribe(t)).effect(()=>this.context?.agentSelection,e=>{let t=()=>this.syncWorkboardAgentScope();return t(),e.subscribe(t)}).effect(()=>this.context?.runtimeConfig,e=>{let t=()=>{this.requestUpdate(),this.ensureInitialData()};return t(),e.subscribe(t)}).watch(()=>this.context?.sessions,(e,t)=>e.subscribe(t)).effect(()=>this.context?.workboard,e=>{this.syncWorkboardAgentScope();let t=e.subscribe(()=>{this.syncWorkboardBoardRoute(),this.requestUpdate()});return()=>{t(),m(e),h(e)}}).effect(()=>this.context?.gateway,e=>{let t=t=>{this.context?.gateway===e&&(t.phase===`connected`&&t.client?this.ensureInitialData():this.context?.workboard&&(m(this.context.workboard),h(this.context.workboard)),this.requestUpdate())};return t(e.snapshot),e.subscribe(t)}).effect(()=>this.context?.gateway,e=>e.subscribeEvents(t=>{let n=this.context?.workboard;n&&this.context?.gateway===e&&e.snapshot.phase===`connected`&&t.event===`plugin.workboard.changed`&&Ne(n,t.payload)})),this.handleVisibilityChange=()=>{document.visibilityState===`visible`&&this.context?.workboard&&W(this.context.workboard)}}connectedCallback(){super.connectedCallback(),this.ensureInitialData(),this.syncWorkboardBoardFilter(),this.syncCanonicalLocation(),this.syncWorkboardBoardRoute(),this.syncWorkboardRuntime(),document.addEventListener(`visibilitychange`,this.handleVisibilityChange)}updated(e){e.has(`routeData`)&&(this.syncWorkboardBoardFilter(),this.syncCanonicalLocation(),this.syncWorkboardBoardRoute()),this.syncWorkboardRuntime(),this.context?.workboard&&W(this.context.workboard)}disconnectedCallback(){document.removeEventListener(`visibilitychange`,this.handleVisibilityChange),this.subscriptions.clear(),super.disconnectedCallback()}ensureInitialData(){let e=this.context,t=e?.gateway.snapshot;!e||t?.phase!==`connected`||!t.client||(!e.runtimeConfig.state.configSnapshot&&!e.runtimeConfig.state.configLoading&&e.runtimeConfig.ensureLoaded(),!e.agents.state.agentsList&&!e.agents.state.agentsLoading&&e.agents.ensureList(),!e.sessions.state.result&&!e.sessions.state.loading&&e.sessions.refresh())}pluginEnabled(){let e=this.context?.runtimeConfig.state.configSnapshot;return e?l(e):null}syncWorkboardRuntime(){let e=this.context,t=e?.gateway.snapshot,n=this.pluginEnabled();if(!e||t?.phase!==`connected`||!t.client||n!==!0){e&&(m(e.workboard),h(e.workboard));return}let r=e.workboard.state,i=D(t),a=Le({host:e.workboard,client:t.client,requestUpdate:this.requestPageUpdate}),o=!1;if(r.loaded&&!je(r)){let e=Ae(r).boardId;o=this.rescopedBoardId!==e,this.rescopedBoardId=e}else this.rescopedBoardId=void 0;Me({host:e.workboard,client:t.client,requestUpdate:this.requestPageUpdate,force:a||o,refreshDiagnostics:i.canWrite}),r.dispatching||Fe({host:e.workboard,client:t.client,requestUpdate:this.requestPageUpdate})}reloadConfig(){let e=this.context;e&&e.runtimeConfig.refresh({discardPendingChanges:!0})}syncWorkboardAgentScope(){let e=this.context;if(!e)return;let t=e.agentSelection.state.scopeId;if(this.observedAgentScopeId!==t){this.observedAgentScopeId=t;let n=e.workboard.state,r=e.agents.state.agentsList;n.agentFilter=`all`,Z(n,e=>R(e,r,t)),e.workboard.notify()}}syncWorkboardBoardFilter(){let e=this.context,t=this.routeData?.boardFilter;if(!e||!t||e.workboard.state.boardFilter===t)return;let n=e.workboard.state;Z(n,e=>o(e,t)),n.boardFilter=t,e.workboard.notify()}syncCanonicalLocation(){let e=this.routeData?.canonicalLocation,t=this.context;if(!e){this.canonicalizedLocation=``;return}if(!t)return;let n=`${e.pathname}${e.search}${e.hash}`;this.canonicalizedLocation!==n&&(this.canonicalizedLocation=n,t.replace(`workboard`,e))}setWorkboardBoardFilter(e){let t=this.context;t&&t.replace(`workboard`,{pathname:e===`__all__`?O(`workboard`,t.basePath):ne(e,t.basePath),search:this.routeData?.search??``})}syncWorkboardBoardRoute(){let e=this.context,t=this.routeData?.boardFilter;if(!e||!t||t===`__all__`||!e.workboard.boardsReady){this.redirectedMissingBoardId=``;return}if(e.workboard.state.boards.some(e=>e.id===t)){this.redirectedMissingBoardId=``;return}this.redirectedMissingBoardId!==t&&(this.redirectedMissingBoardId=t,e.replace(`workboard`,{pathname:O(`workboard`,e.basePath),search:this.routeData?.search??``}))}selectedBoard(){let e=this.context,t=this.routeData?.boardFilter;if(!e||!t||t===`__all__`)return null;let n=e.workboard.state.boards.find(e=>e.id===t);return n||e.workboard.boardsReady?n??null:{id:t,total:0,active:0,archived:0,byStatus:{}}}render(){let e=this.context;if(!e)return S;let t=e.gateway.snapshot,n=e.runtimeConfig.state,r=D(t),i=this.pluginEnabled(),o=this.selectedBoard();return w`
      <section class="content-header content-header--page">
        <div>
          <div class="page-title workboard-page-title">
            ${o?de(o,`workboard-board-glyph--header`):S}
            <span
              >${o?a(o):E(`workboard`)}</span
            >
            ${o?.automationJobId?w`<a
                  class="chip workboard-automation-chip"
                  href=${O(`cron`,e.basePath)}
                  title=${N(`workboard.automationAttachedTitle`)}
                  aria-label=${N(`workboard.automationAttachedTitle`)}
                >
                  ${M.calendarClock}<span>${N(`workboard.automationAttached`)}</span>
                </a>`:S}
          </div>
          ${o?w`<div class="page-subtitle">${E(`workboard`)}</div>`:S}
        </div>
        ${Re({agents:e.agents.state.agentsList?.agents??[],selection:e.agentSelection})}
      </section>
      ${Ue({host:e.workboard,client:t.client,connected:t.phase===`connected`,canWrite:r.canWrite,canGrant:r.canGrantApprovals,canModelOverride:r.canAdmin,pluginEnabled:i,pluginEnablementError:!n.configSnapshot&&!n.configLoading?n.lastError:null,agentsList:e.agents.state.agentsList,defaultAgentId:t.assistantAgentId,sessions:e.sessions.state.result?.sessions??[],scopeAgentId:e.agentSelection.state.scopeId,showAgentFilter:e.agentSelection.state.scopeId===null,onOpenSession:t=>{let n=s(e,t);e.navigate(n,{..._({context:e,face:n,sessionKey:t,preferenceDerivedFace:!0}).options,hash:``})},onReloadConfig:()=>this.reloadConfig(),onBoardFilterChange:e=>this.setWorkboardBoardFilter(e),onRequestUpdate:this.requestPageUpdate})}
    `}},t([ue({context:ie,subscribe:!0})],Q.prototype,`context`,void 0),t([T({attribute:!1})],Q.prototype,`routeData`,void 0),customElements.get(`openclaw-workboard-page`)||customElements.define(`openclaw-workboard-page`,Q)})))()}$();