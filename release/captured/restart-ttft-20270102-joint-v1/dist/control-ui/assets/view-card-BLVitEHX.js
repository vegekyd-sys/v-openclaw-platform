const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./workboard-card-dashboard-ZqZuuiMl.js","./rolldown-runtime-DkW27tQK.js","./control-ui-foundation-iYWvUq0d.js","./control-ui-core-Gxvqyys5.js","./lit-runtime-BuEdzDPc.js","./control-ui-core-gjbjBt82.js","./control-ui-core-CdoBGPoe.js","./gateway-runtime-BOyxRBJi.js","./control-ui-core-CscVRZ8l.css","./control-ui-boot-chat-B8eDe4Qx.js","./control-ui-boot-shared-iuRPsdnI.js","./control-ui-boot-shared-DfG2zHxG.js","./control-ui-boot-shared-CK5kCcbQ.js","./control-ui-boot-shared-gfE6fZcA.js","./markdown-runtime-BKRyYwFu.js","./control-ui-boot-shared-CL7e8vB2.js","./control-ui-boot-shared-VfuwipMj.js","./control-ui-boot-shared-C4SFp4hW.css","./control-ui-boot-chat-B9tRgbYX.js","./config-runtime-Dk-2vEes.js"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-DkW27tQK.js";import{Br as t,ri as n,zr as r}from"./control-ui-foundation-iYWvUq0d.js";import{Cn as i,Dn as a,Fn as o,Gs as s,Ks as c,On as l,Tc as u,ds as d,fs as f,g as p,h as m,in as h,jn as g,kn as _,l as v,m as y,vc as b,w as x,zn as S}from"./control-ui-core-Gxvqyys5.js";import{G as C,K as w,Y as T}from"./lit-runtime-BuEdzDPc.js";import{Ft as ee,It as te}from"./control-ui-core-gjbjBt82.js";import{$t as E,Qt as D,cn as O,rn as k}from"./control-ui-core-CdoBGPoe.js";import{n as ne,t as re}from"./workboard-board-glyph-H3QTbqTf.js";import{n as ie,t as ae}from"./select-picker-ChEW5jc_.js";import{n as oe,o as se,r as ce,s as le,t as ue}from"./mutations-C6ETBPB6.js";import{_ as de,g as fe,i as pe,r as me,t as A,v as he}from"./workboard-DS9iU6S7.js";function ge(){return(ge=e((()=>{})))()}function j(e,t){return e?.name??e?.identity?.name??e?.id??t}function _e(e,t){return e.agentId?.trim()||t?.defaultId||``}function ve(e,t){let n=_e(e,t);return n?t?.agents.find(e=>e.id===n):void 0}function ye(e,t){let n=e.agentId?.trim()||O(`workboard.defaultAgent`);return j(ve(e,t),n)}function be(e,t,n){if(n===`all`)return!0;let r=e.agentId?.trim();return n==="default"?!r:r===n}function xe(e,t,n){if(!n)return!0;let r=e.agentId?.trim();return r===n||!r&&t?.defaultId===n}function M(e){return typeof e==`string`?e.trim():``}function Se(e){let t=new Set,n=M(e?.defaultId),r=[];for(let i of e?.agents??[]){let e=M(i.id);!e||t.has(e)||(t.add(e),r.push({id:e,label:j(i,e),isDefault:!!(n&&e===n)}))}return r}function Ce(e){return e.find(e=>e.isDefault)?.label??O(`workboard.defaultAgent`)}function we(e,t){let n=Se(e),r=new Set(n.map(e=>e.id)),i=[...new Set(t.map(e=>M(e.agentId)).filter(e=>e&&!r.has(e)))].toSorted((e,t)=>e.localeCompare(t)),a=[{id:`all`,label:O(`workboard.allAgents`)},{id:`default`,label:O(`workboard.agentFilterUnassigned`,{agent:Ce(n)}),description:O(`workboard.agentFilterUnassignedHelp`)}];for(let e of n)a.push({id:e.id,label:e.isDefault?O(`workboard.agentFilterConfiguredDefault`,{agent:e.label}):e.label,...e.isDefault?{description:O(`workboard.agentFilterConfiguredDefaultHelp`)}:{}});for(let e of i)a.push({id:e,label:O(`workboard.agentCurrentUnconfigured`,{agent:e})});return a}function Te(e,t){let n=Se(e?{...e,agents:c(e.agents)}:null),r=M(t),i=e?.agents.some(e=>e.id===r&&e.kind===`system`),a=!r||n.some(e=>e.id===r)||i;return[{id:``,label:O(`workboard.agentFilterUnassigned`,{agent:Ce(n)})},...n.map(e=>({id:e.id,label:e.isDefault?O(`workboard.agentFilterConfiguredDefault`,{agent:e.label}):e.label})),...a?[]:[{id:r,label:O(`workboard.agentCurrentUnconfigured`,{agent:r})}]]}function Ee(e,t){return e.some(e=>e.id===t)?t:`all`}function N(){return(N=e((()=>{k(),s()})))()}function De(e){return e?y(e,{month:`short`,day:`numeric`},``):``}function Oe(e){return new Intl.DateTimeFormat(void 0,{hour:`numeric`,minute:`2-digit`}).format(new Date(e))}function P(e){return e?m(e,{month:`short`,day:`numeric`,hour:`numeric`,minute:`2-digit`},``):``}function ke(e){return e?p(Math.max(0,Date.now()-e))??`0ms`:``}function F(e){return e.canWrite!==!1&&i(h(e.host))}function Ae(e){return e.kind===`moved`&&e.toStatus?O(`workboard.eventMovedTo`,{status:L(e.toStatus)}):O(Ve[e.kind])}function je(e,t){if(t.priority!==`all`&&e.priority!==t.priority)return!1;let n=t.query.trim().toLowerCase();return!n||[e.title,e.notes,e.agentId,e.sessionKey,e.execution?.engine,e.execution?.mode,e.execution?.model,e.execution?.sessionKey,e.metadata?.templateId,e.metadata?.automation?.tenant,e.metadata?.automation?.idempotencyKey,e.metadata?.automation?.workspace?.kind,e.metadata?.automation?.workspace?.path,e.metadata?.automation?.workspace?.branch,...e.metadata?.automation?.skills??[],...e.metadata?.automation?.createdCardIds??[],...(e.metadata?.comments??[]).map(e=>e.body),...(e.metadata?.links??[]).flatMap(e=>[e.title,e.url,e.targetCardId]),...(e.metadata?.proof??[]).flatMap(e=>[e.label,e.command,e.url,e.note]),...(e.metadata?.artifacts??[]).flatMap(e=>[e.label,e.url,e.path,e.mimeType]),...(e.metadata?.attachments??[]).flatMap(e=>[e.fileName,e.mimeType,e.note]),...(e.metadata?.workerLogs??[]).map(e=>e.message),e.metadata?.workerProtocol?.state,e.metadata?.workerProtocol?.detail,e.metadata?.claim?.ownerId,...(e.metadata?.diagnostics??[]).flatMap(e=>[e.kind,e.severity,e.title,e.detail]),...(e.metadata?.notifications??[]).map(e=>e.message),...e.labels].filter(e=>typeof e==`string`).some(e=>e.toLowerCase().includes(n))}function Me(e){if(e.archived||e.kind===`global`)return!1;let t=[e.key,e.label,e.displayName].filter(e=>typeof e==`string`).join(`:`).toLowerCase();return!/(^|:)heartbeat(:|$)/.test(t)}function Ne(e,t,n){if(!n)return null;let r=ve(t,e.agentsList),i=r?.agentRuntime?.id?.trim();if(!i)return null;let a=i.toLowerCase();return a===`openclaw`||a===`pi`?null:O(`workboard.engineDisabledRuntime`,{agent:j(r,t.agentId??O(`workboard.defaultAgent`)),runtime:i})}function Pe(e){let[t,n,r]=He[e.state];return{label:O(t),detail:n===void 0?void 0:O(n),tone:r}}function I(e){return e.status===`queued`||e.status===`running`?e.progressSummary??e.title??e.taskId:e.terminalSummary??e.error??e.progressSummary??e.title??e.taskId}function Fe(e,t){switch(e.status){case`queued`:case`running`:return t.state===`running`;case`completed`:return t.state===`succeeded`;case`failed`:case`cancelled`:case`timed_out`:return t.state===`failed`}throw Error(`Unknown workboard task status.`)}function Ie(e,t,n){return!!(e.taskId&&!t&&!n.has(e.taskId))}function Le(e,t,n){return z(t)||e.status===`running`&&Ie(e,t,n)}function Re(e){let t=e.sessionKey??e.execution?.sessionKey,n=e.runId??e.execution?.runId;return e.status===`running`&&!!(t&&n)}function ze(e,t,n){let r=e.tasksByCardId.get(n.id),i=de(n,t),a=z(r)||Ie(n,r,e.missingTaskIds),o=n.sessionKey??n.execution?.sessionKey;return!a&&!Re(n)&&(!o||!i)}function Be(e){return e.blockedParents.length===0?null:O(`workboard.dependenciesBlockedTitle`,{parents:e.blockedParents.map(e=>{if(e.missing)return O(`workboard.dependencyMissing`,{parent:e.title});let t=e.status?L(e.status):O(`workboard.unknownStatus`);return`${e.title} (${t})`}).join(`, `)})}var Ve,He,L,R,z;function B(){return(B=e((()=>{k(),x(),A(),N(),Ve={created:`workboard.eventCreated`,edited:`workboard.eventEdited`,moved:`workboard.eventMoved`,linked:`workboard.eventLinked`,specified:`workboard.eventSpecified`,decomposed:`workboard.eventDecomposed`,claimed:`workboard.eventClaimed`,heartbeat:`workboard.eventHeartbeat`,execution_updated:`workboard.eventExecutionUpdated`,attempt_started:`workboard.eventAttemptStarted`,attempt_updated:`workboard.eventAttemptUpdated`,comment_added:`workboard.eventCommentAdded`,link_added:`workboard.eventLinkAdded`,proof_added:`workboard.eventProofAdded`,artifact_added:`workboard.eventArtifactAdded`,attachment_added:`workboard.eventAttachmentAdded`,diagnostic:`workboard.eventDiagnostic`,notification:`workboard.eventNotification`,dispatch:`workboard.eventDispatch`,orchestration:`workboard.eventOrchestration`,protocol_violation:`workboard.eventProtocolViolation`,archived:`workboard.eventArchived`,unarchived:`workboard.eventUnarchived`,stale:`workboard.eventStale`},He={queued:[`sessionsView.statusQueued`,void 0,`idle`],running:[`workboard.lifecycleRunning`,`workboard.lifecycleRunningDetail`,`live`],succeeded:[`workboard.lifecycleDone`,`workboard.lifecycleDoneDetail`,`done`],failed:[`workboard.lifecycleNeedsReview`,`workboard.lifecycleNeedsReviewDetail`,`blocked`],stale:[`workboard.lifecycleStale`,`workboard.lifecycleStaleDetail`,`blocked`],idle:[`workboard.lifecycleLinked`,`workboard.lifecycleIdleDetail`,`idle`],missing:[`workboard.lifecycleMissing`,`workboard.lifecycleMissingDetail`,`blocked`],unlinked:[`workboard.lifecycleUnlinked`,`workboard.lifecycleUnlinkedDetail`,`idle`]},L=e=>O(`workboard.status.${e}`),R=e=>e.charAt(0).toUpperCase()+e.slice(1),z=e=>e?.status===`queued`||e?.status===`running`})))()}function V(e){let t=ie({value:e.value,options:e.options,label:e.label,className:`workboard-select ${e.className??``}`,disabled:e.disabled,renderLeading:e=>e.boardId?ne({id:e.boardId,name:e.label,icon:e.icon,color:e.color}):w,onChange:t=>{e.onChange(t),e.requestUpdate?.()}});return e.showLabel===!1?t:T`
    <div class="workboard-field">
      <span>${e.label}</span>
      ${t}
    </div>
  `}function H(){return(H=e((()=>{C(),ae(),re()})))()}function Ue(e,t,n,r){if(n.classList.contains(`workboard-draft__title`))e.draftTitle=n.value;else if(n.classList.contains(`workboard-draft__notes`))e.draftNotes=n.value;else if(n.classList.contains(`workboard-draft__labels`))e.draftLabels=n.value;else if(n.classList.contains(`workboard-comments__input`))e.draftCommentBody=n.value;else return;let i=t.querySelector(`.workboard-draft__submit`);i&&(i.disabled=r||!e.draftTitle.trim());let a=t.querySelector(`.workboard-comments__submit`);a&&(a.disabled=r||!e.draftCommentBody.trim())}function U(e,t,n,r){return{id:e,draftKey:t,labels:n,priority:r}}function We(e,t){o(e);let n=t.scopeAgentId?.trim(),r=t.agentsList?.defaultId?.trim()??t.defaultAgentId?.trim(),i=n?n===r?``:n:e.agentFilter===`all`||e.agentFilter==="default"?``:e.agentFilter;i&&(t.agentsList?Te(t.agentsList,``).some(e=>e.id===i):n)&&(e.draftAgentId=i),e.draftOpen=!0}function Ge(e,t){e.draftOpen=!0,e.editingCardId=t.id,e.editingCardBase=t,e.draftTitle=t.title,e.draftNotes=t.notes??``,e.draftStatus=t.status,e.draftPriority=t.priority,e.draftLabels=t.labels.join(`, `),e.draftAgentId=t.agentId??``,e.draftSessionKey=S(t)??``,e.draftTemplateId=t.metadata?.templateId??``,e.draftCommentBody=``}function Ke(e,t){let n=G.find(e=>e.id===t);n&&(e.draftTemplateId=n.id,e.draftTitle=O(`workboard.templateDraft.${n.draftKey}Title`),e.draftNotes=O(`workboard.templateDraft.${n.draftKey}Notes`),e.draftLabels=n.labels,e.draftPriority=n.priority)}function qe(e){let t=h(e.host),r=Te(e.agentsList,t.draftAgentId),i=e.sessions.filter(Me),a=t.statuses.map(e=>({value:e,label:L(e)})),s=n.map(e=>({value:e,label:R(e)})),c=r.map(t=>({value:t.id,label:t.label,agent:t.id?e.agentsList?.agents.find(e=>e.id===t.id)??{id:t.id}:void 0,icon:t.id?void 0:D.bot})),l=[{value:``,label:O(`workboard.noLinkedSession`)},...i.map(e=>({value:e.key,label:e.displayName??e.label??e.key}))];if(t.draftSessionKey&&!l.some(e=>e.value===t.draftSessionKey)&&l.push({value:t.draftSessionKey,label:t.draftSessionKey}),!t.draftOpen)return w;let u=!!t.editingCardId,d=(t.editingCardId?t.cards.find(e=>e.id===t.editingCardId)??null:null)?.metadata?.comments??[],f=u&&t.busyCardIds.has(t.editingCardId??``),p=!F(e)||t.loading||t.dispatching||f,m=t.draftSaving,g=()=>!m&&(o(t),!0);return T`
    <openclaw-modal-dialog
      label=${O(u?`workboard.editCard`:`workboard.newCard`)}
      description=${O(u?`workboard.editCardHelp`:`workboard.newCardHelp`)}
      style="--openclaw-modal-width: min(1120px, calc(100vw - 56px)); --openclaw-modal-max-height: calc(100dvh - 56px);"
      @modal-cancel=${t=>{if(!g()){t.preventDefault();return}e.onRequestUpdate?.()}}
    >
      <form
        id=${W}
        class="workboard-draft"
        aria-busy=${p?`true`:`false`}
        @input=${e=>{let n=e.target;(n instanceof HTMLInputElement||n instanceof HTMLTextAreaElement)&&Ue(t,e.currentTarget,n,p)}}
        @submit=${t=>{t.preventDefault(),!p&&le({host:e.host,client:e.client,requestUpdate:e.onRequestUpdate})}}
      >
        <div class="workboard-modal__header">
          <div>
            <h2 id=${Je}>
              ${O(u?`workboard.editCard`:`workboard.newCard`)}
            </h2>
            <p id=${Ye}>
              ${O(u?`workboard.editCardHelp`:`workboard.newCardHelp`)}
            </p>
          </div>
          <openclaw-tooltip .content=${O(`common.cancel`)}>
            <button
              class="btn btn--icon workboard-card__icon"
              type="button"
              aria-label=${O(`common.cancel`)}
              ?disabled=${m}
              @click=${()=>{g()&&e.onRequestUpdate?.()}}
            >
              ${D.x}
            </button>
          </openclaw-tooltip>
        </div>
        <div class="workboard-draft__body">
          ${u?w:T`
                <div class="workboard-template-strip" aria-label=${O(`workboard.templatesLabel`)}>
                  ${G.map(n=>T`
                      <button
                        class="btn btn--xs ${t.draftTemplateId===n.id?`workboard-template-strip__button--active`:``}"
                        type="button"
                        ?disabled=${p}
                        @click=${()=>{Ke(t,n.id),e.onRequestUpdate?.()}}
                      >
                        ${O(`workboard.template.${n.id}`)}
                      </button>
                    `)}
                </div>
              `}
          <div class="workboard-draft__main">
            <label class="workboard-field">
              <span>${O(`workboard.fieldTitle`)}</span>
              <input
                class="input workboard-draft__title"
                autofocus
                placeholder=${O(`workboard.titlePlaceholder`)}
                ?disabled=${p}
                .value=${t.draftTitle}
              />
            </label>
            <label class="workboard-field">
              <span>${O(`workboard.fieldNotes`)}</span>
              <textarea
                class="input workboard-draft__notes"
                placeholder=${O(`workboard.notesPlaceholder`)}
                ?disabled=${p}
                .value=${t.draftNotes}
              ></textarea>
            </label>
          </div>
          <div class="workboard-draft__meta">
            ${V({value:t.draftStatus,options:a,label:O(`workboard.fieldStatus`),onChange:e=>{t.draftStatus=e},requestUpdate:e.onRequestUpdate,disabled:p})}
            ${V({value:t.draftPriority,options:s,label:O(`workboard.fieldPriority`),onChange:e=>{t.draftPriority=e},requestUpdate:e.onRequestUpdate,disabled:p})}
            <div class="workboard-field">
              <span>${O(`workboard.fieldAgent`)}</span>
              <openclaw-agent-select
                class="workboard-agent-select"
                .options=${c}
                .value=${t.draftAgentId}
                .accessibleLabel=${O(`workboard.fieldAgent`)}
                .disabled=${p}
                .onSelect=${n=>{t.draftAgentId=n,e.onRequestUpdate?.()}}
              ></openclaw-agent-select>
            </div>
            ${V({value:t.draftSessionKey,options:l,label:O(`workboard.fieldSession`),onChange:e=>{t.draftSessionKey=e},requestUpdate:e.onRequestUpdate,disabled:p})}
            <label class="workboard-field workboard-field--wide">
              <span>${O(`workboard.fieldLabels`)}</span>
              <input
                class="input workboard-draft__labels"
                placeholder=${O(`workboard.labelsPlaceholder`)}
                ?disabled=${p}
                .value=${t.draftLabels}
              />
            </label>
          </div>
          ${u?T`
                <section
                  class="workboard-field workboard-field--wide"
                  aria-labelledby="workboard-card-comments-title"
                >
                  <span id="workboard-card-comments-title">
                    ${O(`workboard.badgeComments`,{count:String(d.length)})}
                  </span>
                  ${d.length?T`
                        <ol>
                          ${d.map(e=>T`<li>${e.body}</li>`)}
                        </ol>
                      `:w}
                  <textarea
                    class="input workboard-comments__input"
                    aria-labelledby="workboard-card-comments-title"
                    maxlength="2000"
                    ?disabled=${p}
                    .value=${t.draftCommentBody}
                  ></textarea>
                  <div class="workboard-modal__actions">
                    <button
                      class="btn workboard-comments__submit"
                      type="button"
                      ?disabled=${p||!t.draftCommentBody.trim()}
                      @click=${()=>{ue({host:e.host,client:e.client,requestUpdate:e.onRequestUpdate})}}
                    >
                      ${D.plus} ${O(`common.create`)}
                    </button>
                  </div>
                </section>
              `:w}
        </div>
        <div class="workboard-modal__actions">
          <button
            class="btn primary workboard-draft__submit"
            ?disabled=${p||!t.draftTitle.trim()}
          >
            ${O(u?`common.save`:`common.create`)}
          </button>
          <button
            class="btn"
            type="button"
            ?disabled=${m}
            @click=${()=>{g()&&e.onRequestUpdate?.()}}
          >
            ${O(`common.cancel`)}
          </button>
        </div>
      </form>
    </openclaw-modal-dialog>
  `}var Je,Ye,W,G;function K(){return(K=e((()=>{C(),E(),k(),l(),A(),N(),B(),H(),Je=`workboard-card-modal-title`,Ye=`workboard-card-modal-description`,W=`workboard-card-modal`,G=[U(`bugfix`,`bugfix`,`fix, test`,`high`),U(`docs`,`docs`,`docs`,`normal`),U(`release`,`release`,`release`,`urgent`),U(`pr_review`,`prReview`,`review`,`normal`),U(`plugin`,`plugin`,`plugin`,`normal`)]})))()}function Xe(e,t,n){let r=h(e.host);!_(t)||n===t.status||r.busyCardIds.has(t.id)||r.dispatching||!F(e)||!e.connected||!e.client||se({host:e.host,client:e.client,cardId:t.id,status:n,position:g(r.cards,t,n),requestUpdate:e.onRequestUpdate})}function Ze(e,t,n,r={}){let i=h(e.host),a=i.statuses.includes(t.status)?i.statuses:[t.status,...i.statuses];return!_(t)||a.length<2?w:T`
    <label
      class="workboard-card__move ${r.wide?`workboard-card__move--wide`:``}"
      title=${O(`workboard.fieldStatus`)}
    >
      <span class="workboard-card__move-icon" aria-hidden="true">${D.cornerDownRight}</span>
      <select
        class="workboard-card__move-select"
        aria-keyshortcuts="ArrowLeft ArrowRight"
        aria-label=${`${O(`workboard.fieldStatus`)}: ${t.title}`}
        .value=${t.status}
        ?disabled=${n||!e.connected||!e.client}
        @change=${n=>{Xe(e,t,n.currentTarget.value)}}
        @keydown=${n=>{if(n.key!==`ArrowLeft`&&n.key!==`ArrowRight`)return;if(i.busyCardIds.has(t.id)||i.dispatching||!e.connected||!e.client){n.preventDefault();return}let r=n.key===`ArrowRight`?1:-1,o=a[a.indexOf(t.status)+r];o&&(n.preventDefault(),Xe(e,t,o))}}
      >
        ${a.map(e=>T`<option value=${e} ?selected=${e===t.status}>
            ${L(e)}
          </option>`)}
      </select>
    </label>
  `}function q(e){return T`
    <span class="workboard-card__action-slot">
      ${e===w?T`<span class="workboard-card__action-placeholder" aria-hidden="true"></span>`:e}
    </span>
  `}function Qe(e,t){let n=h(e.host),r=n.tasksByCardId.get(t.id),i=de(t,e.sessions),a=n.busyCardIds.has(t.id)||n.dispatching,o=Le(t,r,n.missingTaskIds),s=F(e);return{state:n,task:r,busy:a,activeTask:o,live:o||Re(t)||i?.hasActiveRun===!0||i?.hasActiveRun!==!1&&i?.status===`running`,linkedSessionKey:t.sessionKey??t.execution?.sessionKey,writable:s,showStartControls:s&&ze(n,e.sessions,t),archived:!!t.metadata?.archivedAt}}function J(e){let t=T`
    <button
      class=${e.iconOnly?`btn btn--icon workboard-card__icon ${e.className??``}`:`btn ${e.className??``}`}
      type="button"
      aria-label=${e.label}
      aria-haspopup=${e.ariaHaspopup??w}
      ?disabled=${e.disabled}
      @click=${e.onClick}
    >
      ${e.icon}${e.iconOnly?w:T`<span>${e.label}</span>`}
    </button>
  `;return e.iconOnly?T`<openclaw-tooltip .content=${e.label}>${t}</openclaw-tooltip>`:t}function $e(e,t,n={}){let r=h(e.host);return J({label:O(`workboard.editCard`),icon:D.edit,iconOnly:n.iconOnly,ariaHaspopup:`dialog`,disabled:r.dispatching,onClick:()=>{Ge(r,t),e.onRequestUpdate?.()}})}function et(e,t,n,r,i={}){return J({label:O(r?`workboard.unarchiveCard`:`workboard.archiveCard`),icon:r?D.archiveRestore:D.archive,iconOnly:i.iconOnly,disabled:n,onClick:()=>{oe({host:e.host,client:e.client,cardId:t.id,archived:!r,requestUpdate:e.onRequestUpdate})}})}function tt(e,t,n={}){return t?J({label:O(`workboard.openSession`),icon:D.messageSquare,iconOnly:n.iconOnly,onClick:()=>e.onOpenSession(t)}):w}function nt(e,t,n,r={}){return J({label:O(`workboard.stopSession`),icon:D.stop,iconOnly:r.iconOnly,disabled:n||!e.connected,onClick:()=>{pe({host:e.host,client:e.client,card:t,requestUpdate:e.onRequestUpdate})}})}function rt(e,t,n,r={}){return J({label:O(`workboard.deleteCard`),icon:D.trash,iconOnly:r.iconOnly,className:`workboard-card__delete`,disabled:n,onClick:()=>{ce({host:e.host,client:e.client,cardId:t.id,requestUpdate:e.onRequestUpdate})}})}function it(e){return T`
    <span class="workboard-engine-mark workboard-engine-mark--${e}" aria-hidden="true">
      ${e===`codex`?`OpenAI`:`Claude`}
    </span>
  `}function Y(e,t,n,r,i={}){let a=h(e.host),o=a.busyCardIds.has(t.id)||a.dispatching,s=Ne(e,t,n),c=O(n===`codex`?`workboard.engineOpenAI`:`workboard.engineClaude`),l=o||!e.connected||!!s||!!t.metadata?.archivedAt,u=s||(n?O(r===`autonomous`?`workboard.runEngine`:`workboard.openEngine`,{engine:c}):O(`workboard.runDefaultAgent`)),d=T`
    <button
      class="btn btn--xs workboard-card__start workboard-card__start--${r} ${i.iconOnly?`workboard-card__start--icon`:``} ${n?``:`workboard-card__start--default`}"
      type="button"
      aria-label=${u}
      ?disabled=${l}
      @click=${async()=>{let i=await me({host:e.host,client:e.client,card:t,...n?{engine:n}:{},mode:r,requestUpdate:e.onRequestUpdate});i&&e.onOpenSession(i)}}
    >
      ${n?T`${it(n)}${i.iconOnly?w:T`<span
                >${O(r===`autonomous`?`workboard.run`:`workboard.open`)}</span
              >`}`:T`${r===`autonomous`?D.play:D.penLine}${i.iconOnly?w:T`<span>${O(`workboard.start`)}</span>`}`}
    </button>
  `;return i.iconOnly?T`<openclaw-tooltip .content=${u}>${d}</openclaw-tooltip>`:d}function at(e,t){let n=e.canModelOverride!==!1;return T`
    <div class="workboard-card__execution-controls">
      ${Y(e,t,null,`autonomous`)}
      ${n?T`${Y(e,t,`codex`,`autonomous`)}
          ${Y(e,t,`claude`,`autonomous`)}`:w}
      ${Y(e,t,`codex`,`manual`)}
      ${Y(e,t,`claude`,`manual`)}
    </div>
  `}function ot(){return(ot=e((()=>{C(),E(),k(),l(),A(),K(),B()})))()}function st(){return ee(`openclaw-workboard-card-dashboard`,()=>r(()=>import(`./workboard-card-dashboard-ZqZuuiMl.js`),__vite__mapDeps([0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19]),import.meta.url))}function X(e,t){e.detailCardId=t.id,e.detailCommentBody=``}function ct(e){e.detailCardId=null,e.detailCommentBody=``}function lt(e){if(!e.detailCardId||e.draftOpen)return null;let t=e.cards.find(t=>t.id===e.detailCardId)??null;return!t||t.metadata?.archivedAt&&!e.showArchived?null:t}function ut(e){return e.parents.length===0?w:T`
    <section class="workboard-detail__section">
      <h3>${O(`workboard.dependencies`)}</h3>
      <ul class="workboard-detail__list workboard-detail__dependencies">
        ${e.parents.map(e=>T`
            <li class=${e.done?`is-done`:`is-blocked`}>
              ${e.done?T`<span class="workboard-detail__dependency-spacer"></span>`:D.alertTriangle}
              <span>${e.title}</span>
              <span>
                ${e.missing?O(`workboard.dependencyStatusMissing`):e.status?L(e.status):O(`workboard.unknownStatus`)}
              </span>
            </li>
          `)}
      </ul>
    </section>
  `}function Z(e,t){if(typeof t!=`string`&&typeof t!=`number`)return w;let n=String(t).trim();return n?T`
    <div class="workboard-detail__row">
      <span>${e}</span>
      <strong>${n}</strong>
    </div>
  `:w}function dt(e,t){let n=t.map(e=>e.trim()).filter(Boolean).slice(-6);return n.length===0?w:T`
    <section class="workboard-detail__section">
      <h3>${e}</h3>
      <ol class="workboard-detail__list">
        ${n.map(e=>T`<li>${e}</li>`)}
      </ol>
    </section>
  `}function ft(...e){return e.filter(Boolean).join(` - `)}function Q(e,...t){return e.map(e=>ft(...t.map(t=>e[t])))}function pt(e){let t=h(e.host),n=lt(t);if(!n)return w;let{task:r,busy:i,activeTask:o,live:s,linkedSessionKey:c,writable:l,showStartControls:f,archived:p}=Qe(e,n);c&&st().catch(()=>void 0);let m=he(n,e.sessions,r),g=Pe(m),_=r?Fe(r,m):!1,v=n.metadata?.comments??[],y=n.metadata?.attempts??[],b=n.metadata?.links??[],x=n.metadata?.proof??[],S=n.metadata?.artifacts??[],C=n.metadata?.attachments??[],ee=n.metadata?.diagnostics??[],te=n.metadata?.workerLogs??[],E=n.metadata?.workerProtocol,k=n.metadata?.automation,ne=(n.events??[]).slice(-6).toReversed(),re=a(n,t.cards,t.linkedCards),ie=[[O(`workboard.fieldLabels`),n.labels],[O(`workboard.badgeAttempts`,{count:String(y.length)}),y.map(e=>ft(e.status,e.model,e.sessionKey,d(e.error)))],[O(`workboard.badgeLinks`,{count:String(b.length)}),Q(b,`type`,`title`,`targetCardId`,`url`)],[O(`workboard.detailProof`),Q(x,`status`,`label`,`command`,`url`,`note`)],[O(`workboard.badgeArtifacts`,{count:String(S.length)}),Q(S,`label`,`url`,`path`,`mimeType`)],[O(`workboard.badgeAttachments`,{count:String(C.length)}),Q(C,`fileName`,`mimeType`,`note`)],[O(`workboard.detailDiagnostics`),ee.map(e=>`${e.severity}: ${e.title}`)],[O(`workboard.detailWorkerLogs`),te.map(e=>`${e.level}: ${d(e.message)}`)],[O(`workboard.detailWorkerProtocol`),E?[E.state,d(E.detail),E.updatedAt?O(`workboard.detailUpdatedValue`,{time:P(E.updatedAt)}):``]:[]],[O(`workboard.detailAutomation`),k?[k.tenant?O(`workboard.detailAutomationTenant`,{tenant:k.tenant}):``,k.boardId?O(`workboard.detailAutomationBoard`,{board:k.boardId}):``,k.skills?.length?O(`workboard.detailAutomationSkills`,{skills:k.skills.join(`, `)}):``,k.workspace?O(`workboard.detailAutomationWorkspace`,{workspace:[k.workspace.kind,k.workspace.path,k.workspace.branch].filter(Boolean).join(` `)}):``,k.dispatchCount?O(`workboard.badgeDispatches`,{count:String(k.dispatchCount)}):``,k.lastDispatchAt?O(`workboard.detailUpdatedValue`,{time:P(k.lastDispatchAt)}):``,k.summary?O(`workboard.detailAutomationSummary`,{summary:k.summary}):``]:[]],[O(`workboard.eventsLabel`),ne.map(e=>`${Ae(e)} ${P(e.at)}`)]];return T`
    <openclaw-modal-dialog
      class="drawer"
      label=${n.title}
      description=${r&&_?I(r):m.session?.displayName??g.detail}
      style="--openclaw-modal-width: min(460px, 100vw); --openclaw-modal-max-height: 100dvh;"
      @modal-cancel=${()=>{ct(t),e.onRequestUpdate?.()}}
    >
      <aside id=${$} class="workboard-detail-drawer">
        <div class="workboard-detail">
          <header class="workboard-detail__header">
            <div>
              <span class="workboard-card__priority">${R(n.priority)}</span>
              <h2 id=${mt}>
                <span class="sr-only">${O(`workboard.detailTitle`)}: </span>${n.title}
              </h2>
            </div>
            <openclaw-tooltip .content=${O(`common.cancel`)}>
              <button
                class="btn btn--icon workboard-card__icon"
                type="button"
                aria-label=${O(`common.cancel`)}
                @click=${()=>{ct(t),e.onRequestUpdate?.()}}
              >
                ${D.x}
              </button>
            </openclaw-tooltip>
          </header>

          <section class="workboard-detail__section">
            <div class="workboard-card__lifecycle">
              <span class="workboard-lifecycle workboard-lifecycle--${g.tone}">
                ${g.label}
              </span>
              <span id=${ht} class="workboard-card__lifecycle-detail">
                ${r&&_?I(r):m.session?.displayName??g.detail}
              </span>
            </div>
            <div class="workboard-detail__grid">
              ${Z(O(`workboard.fieldStatus`),L(n.status))}
              ${Z(O(`workboard.fieldAgent`),n.agentId??O(`workboard.defaultAgent`))}
              ${Z(O(`workboard.detailTask`),r?.taskId??n.taskId)}
              ${Z(O(`workboard.fieldSession`),c)}
              ${Z(O(`workboard.detailRun`),n.runId??n.execution?.runId)}
              ${Z(O(`workboard.detailUpdated`),P(n.updatedAt))}
            </div>
          </section>

          ${n.notes?T`
                <section class="workboard-detail__section">
                  <h3>${O(`workboard.fieldNotes`)}</h3>
                  <p>${n.notes}</p>
                </section>
              `:w}
          ${c?T`
                <openclaw-workboard-card-dashboard
                  .session=${{sessionKey:c,agentId:u(c)?.agentId??n.agentId}}
                  .client=${e.client}
                  .connected=${e.connected}
                  .canMutate=${e.canWrite!==!1}
                  .canGrant=${e.canGrant===!0}
                ></openclaw-workboard-card-dashboard>
              `:w}
          ${ut(re)}
          ${ie.map(([e,t])=>dt(e,t))}

          <section class="workboard-detail__section">
            <h3>${O(`workboard.detailOperatorNotes`)}</h3>
            ${v.length?T`
                  <ol class="workboard-detail__list">
                    ${v.slice(-6).map(e=>T`<li>${e.body}</li>`)}
                  </ol>
                `:T`<p>${O(`workboard.detailNoNotes`)}</p>`}
            ${l?T`
                  <textarea
                    class="input workboard-detail__note"
                    maxlength="2000"
                    placeholder=${O(`workboard.detailNotePlaceholder`)}
                    .value=${t.detailCommentBody}
                    @input=${n=>{t.detailCommentBody=n.currentTarget.value,e.onRequestUpdate?.()}}
                  ></textarea>
                  <button
                    class="btn"
                    type="button"
                    ?disabled=${i||!t.detailCommentBody.trim()}
                    @click=${()=>ue({host:e.host,client:e.client,cardId:n.id,body:t.detailCommentBody,requestUpdate:e.onRequestUpdate})}
                  >
                    ${D.plus} ${O(`workboard.detailAddNote`)}
                  </button>
                `:w}
          </section>

          <div class="workboard-detail__actions">
            ${l&&!p?$e(e,n):w}
            ${l?et(e,n,i,p):w}
            ${l&&!p?Ze(e,n,i,{wide:!0}):w}
            ${l&&(c?s:o)?nt(e,n,i):w}
            ${tt(e,c)}
            ${l?rt(e,n,i):w}
            ${f?at(e,n):w}
          </div>
        </div>
      </aside>
    </openclaw-modal-dialog>
  `}var $,mt,ht;function gt(){return(gt=e((()=>{C(),te(),E(),k(),f(),b(),A(),ot(),B(),t(),$=`workboard-card-detail-drawer`,mt=`workboard-card-detail-title`,ht=`workboard-card-detail-description`})))()}function _t(e){let t=(e.events??[]).toReversed().slice(0,4);return t.length===0?w:T`
    <ol class="workboard-events" aria-label=${O(`workboard.eventsLabel`)}>
      ${t.map(e=>T`
          <li>
            <span>${Ae(e)}</span>
            <time>${De(e.at)}</time>
          </li>
        `)}
    </ol>
  `}function vt(e,t){return T`<span>${O(e,{count:String(t)})}</span>`}function yt(e,t){let n=e.metadata,r=[],i=n?.diagnostics?.toSorted((e,t)=>t.lastSeenAt-e.lastSeenAt)[0],a=e.status===`blocked`?n?.notifications?.at(-1)?.message??n?.workerProtocol?.detail??i?.detail:void 0;if(n?.templateId&&r.push(T`<span>${O(`workboard.template.${n.templateId}`)}</span>`),(t??e.taskId)&&r.push(T`<span>${O(`workboard.badgeTaskLinked`)}</span>`),n?.attempts?.length&&r.push(vt(`workboard.badgeAttempts`,n.attempts.length)),n?.failureCount&&r.push(T`
      <span class="workboard-card__badge--warning">
        ${D.alertTriangle}${O(`workboard.badgeFailures`,{count:String(n.failureCount)})}
      </span>
    `),n?.comments?.length&&r.push(vt(`workboard.badgeComments`,n.comments.length)),n?.proof?.length&&r.push(vt(`workboard.badgeProof`,n.proof.length)),n?.claim){r.push(T`<span>${O(`workboard.badgeClaimed`,{owner:n.claim.ownerId})}</span>`);let e=ke(n.claim.lastHeartbeatAt);e&&r.push(T`<span>${O(`workboard.badgeHeartbeat`,{age:e})}</span>`)}return i&&r.push(T`<span
        class="workboard-card__badge--warning"
        title=${d(i.detail)}
      >
        ${D.alertTriangle}${v(i.title.trim(),64)}
      </span>`),a&&r.push(T`<span
        class="workboard-card__badge--warning"
        title=${d(a)}
      >
        ${D.alertTriangle}${v(d(a),64)}
      </span>`),n?.stale&&r.push(T`<span class="workboard-card__badge--warning"
        >${D.alertTriangle}${O(`workboard.badgeStale`)}</span
      >`),r.length?T` <div class="workboard-card__badges">${r}</div> `:w}function bt(e){return e.target instanceof Element&&!!e.target.closest(`button, a, input, select, textarea`)}function xt(e,t){let n=ye(t,e.agentsList),r=t.agentId?O(`workboard.agentLinked`,{agent:n}):O(`workboard.agentDefaultLinked`,{agent:n});return T`<span class="workboard-agent-chip" title=${r}>${n}</span>`}function St(e){if(e.parents.length===0)return w;let t=e.blockedParents.length,n=Be(e)??O(`workboard.dependenciesReadyTitle`,{count:String(e.parents.length)});return T`
    <div class="workboard-dependencies" title=${n}>
      ${t>0?T`
            <span class="workboard-dependency workboard-dependency--blocked">
              ${D.alertTriangle}${O(`workboard.dependenciesBlocked`,{count:String(t)})}
            </span>
          `:T`
            <span class="workboard-dependency workboard-dependency--ready">
              ${O(`workboard.dependenciesReady`,{count:String(e.parents.length)})}
            </span>
          `}
    </div>
  `}function Ct(e,t,n){let r=he(e,t.sessions,n),i=Pe(r),a=r.state===`stale`,o=n?Fe(n,r):!1,s=n&&o?O(`workboard.taskStatus.${n.status}`):null;return T`
    <div class="workboard-card__lifecycle">
      <span class="workboard-lifecycle workboard-lifecycle--${i.tone}">
        ${s??(a||!e.execution?i.label:`${e.execution.engine?`${e.execution.engine} `:``}${e.execution.mode}`)}
      </span>
      <span class="workboard-card__lifecycle-detail">
        ${n&&o?I(n):a?i.detail:r.session?.displayName??r.session?.label??i.detail}
      </span>
    </div>
  `}function wt(e,t,n){let{state:r,task:i,busy:o,activeTask:s,live:c,linkedSessionKey:l,writable:u,showStartControls:d,archived:f}=Qe(e,t),p=n===`widget`,m=r.activeHealthHighlight?fe(t,r.activeHealthHighlight,e.sessions,i):!1,h=a(t,r.cards,r.linkedCards),g=!p&&d?Y(e,t,null,`autonomous`,{iconOnly:!0}):w,_=!p&&u&&!f?$e(e,t,{iconOnly:!0}):w,v=!p&&u?et(e,t,o,f,{iconOnly:!0}):w,y=p?w:T`
        <openclaw-tooltip .content=${O(`workboard.viewDetails`)}>
          <button
            class="btn btn--icon workboard-card__icon"
            aria-label=${O(`workboard.viewDetails`)}
            aria-haspopup="dialog"
            aria-expanded=${r.detailCardId===t.id?`true`:`false`}
            aria-controls=${$}
            @click=${()=>{X(r,t),e.onRequestUpdate?.()}}
          >
            ${D.panelRightOpen}
          </button>
        </openclaw-tooltip>
      `,b=p?w:tt(e,l,{iconOnly:!0}),x=!p&&u&&(l?c:s)?nt(e,t,o,{iconOnly:!0}):w,S=!f&&(u||p)?Ze(e,t,o||!u,{wide:p}):w,C=!p&&u?rt(e,t,o,{iconOnly:!0}):w;return T`
    <article
      class="workboard-card priority-${t.priority} ${o?`workboard-card--busy`:``} ${f?`workboard-card--archived`:``}
      ${r.draggedCardId===t.id?`workboard-card--dragging`:``} ${m?`workboard-card--health-highlight workboard-card--health-highlight-${r.activeHealthHighlight}`:``} ${p?`workboard-card--widget`:`workboard-card--openable`}"
      role=${p?w:`button`}
      tabindex=${p?w:`0`}
      title=${p?w:O(`workboard.viewDetails`)}
      aria-haspopup=${p?w:`dialog`}
      aria-expanded=${p?w:r.detailCardId===t.id?`true`:`false`}
      aria-controls=${p?w:$}
      draggable=${u&&!f&&!r.dispatching?`true`:`false`}
      @click=${n=>{!p&&!bt(n)&&(X(r,t),e.onRequestUpdate?.())}}
      @keydown=${n=>{p||bt(n)||n.key!==`Enter`&&n.key!==` `||(X(r,t),e.onRequestUpdate?.(),n.preventDefault())}}
      @dragstart=${n=>{if(!u||f||r.dispatching){n.preventDefault();return}r.draggedCardId=t.id,n.dataTransfer?.setData(`text/plain`,t.id),n.dataTransfer?.setDragImage(n.currentTarget,16,16),e.onRequestUpdate?.()}}
      @dragend=${()=>{r.draggedCardId=null,e.onRequestUpdate?.()}}
    >
      <div class="workboard-card__top">
        <div
          class="workboard-card__updated"
          title=${O(`workboard.detailUpdatedValue`,{time:P(t.updatedAt)})}
          aria-label=${O(`workboard.detailUpdatedValue`,{time:P(t.updatedAt)})}
        >
          <span class="workboard-card__updated-icon" aria-hidden="true">${D.clock}</span>
          <span>${P(t.updatedAt)}</span>
        </div>
        <div class="workboard-card__quick-actions">
          ${q(g)} ${q(_)}
          ${q(v)}
        </div>
      </div>
      <div class="workboard-card__chips">
        <span class="workboard-card__priority">${R(t.priority)}</span>
        ${xt(e,t)}
        ${f?T`<span class="workboard-card__archived">${O(`workboard.archived`)}</span>`:w}
        ${c?T`<span class="workboard-live">${O(`workboard.live`)}</span>`:w}
      </div>
      <h3>${t.title}</h3>
      ${t.notes?T`<p>${t.notes}</p>`:w} ${Ct(t,e,i)}
      ${St(h)}
      ${t.labels.length?T`<div class="workboard-labels">
            ${t.labels.map(e=>T`<span>${e}</span>`)}
          </div>`:w}
      ${yt(t,i)}
      <div class="workboard-card__meta">
        <span>${l??O(`workboard.noLinkedSession`)}</span>
      </div>
      ${_t(t)}
      ${p?T`<div class="workboard-card__actions workboard-card__actions--widget">
            ${S}
          </div>`:T`<div class="workboard-card__actions">
            ${q(y)}
            <div class="workboard-card__actions-primary">
              ${q(b)} ${q(x)}
              ${q(S)}
            </div>
            ${q(C)}
          </div>`}
    </article>
  `}function Tt(e,t,n,r={}){let i=h(e.host),a=F(e),o=r.surface??`page`,s=o===`page`,c=L(t),l=i.emptyColumnMode===`collapse`&&n.length===0&&!i.expandedEmptyStatuses.has(t),u=s&&(i.collapsedStatuses.has(t)||l);return T`
    <section
      class="workboard-column workboard-column--${t} ${i.draggedCardId?`workboard-column--drop`:``} ${u?`workboard-column--collapsed`:``}"
      aria-label=${`${c}, ${n.length}`}
      @dragover=${e=>{a&&i.draggedCardId&&e.preventDefault()}}
      @drop=${n=>{if(n.preventDefault(),!a)return;let r=n.dataTransfer?.getData(`text/plain`)||i.draggedCardId,o=i.cards.find(e=>e.id===r);!o||!_(o)||se({host:e.host,client:e.client,cardId:o.id,status:t,position:g(i.cards,o,t),requestUpdate:e.onRequestUpdate})}}
    >
      ${u?T`
            <button
              class="workboard-column__rail"
              type="button"
              aria-label=${O(`workboard.expandColumn`,{column:c})}
              aria-expanded="false"
              @click=${()=>{i.collapsedStatuses.delete(t),n.length===0&&i.expandedEmptyStatuses.add(t),e.onRequestUpdate?.()}}
            >
              <span class="workboard-column__rail-title">${c}</span>
              <span class="workboard-column__count">${n.length}</span>
              <span class="workboard-column__rail-icon" aria-hidden="true">
                <span
                  class="workboard-column__direction-icon workboard-column__direction-icon--expand-horizontal"
                  >${D.panelRightClose}</span
                >
                <span
                  class="workboard-column__direction-icon workboard-column__direction-icon--expand-vertical"
                  >${D.panelBottomOpen}</span
                >
              </span>
            </button>
          `:T`
            <div class="workboard-column__header">
              <h2>${c}</h2>
              ${s?T`
                    <div class="workboard-column__header-actions">
                      <span class="workboard-column__count">${n.length}</span>
                      <openclaw-tooltip
                        .content=${O(`workboard.collapseColumn`,{column:c})}
                      >
                        <button
                          class="btn btn--icon workboard-column__collapse"
                          type="button"
                          aria-label=${O(`workboard.collapseColumn`,{column:c})}
                          aria-expanded="true"
                          @click=${()=>{i.collapsedStatuses.add(t),i.expandedEmptyStatuses.delete(t),e.onRequestUpdate?.()}}
                        >
                          <span class="workboard-column__collapse-icon" aria-hidden="true">
                            <span
                              class="workboard-column__direction-icon workboard-column__direction-icon--collapse-horizontal"
                              >${D.panelRightOpen}</span
                            >
                            <span
                              class="workboard-column__direction-icon workboard-column__direction-icon--collapse-vertical"
                              >${D.panelBottomClose}</span
                            >
                          </span>
                        </button>
                      </openclaw-tooltip>
                    </div>
                  `:T`<span class="workboard-column__count">${n.length}</span>`}
            </div>
            <div class="workboard-column__cards">
              ${n.length?n.map(t=>wt(e,t,o)):T`<div class="workboard-empty">${O(`workboard.emptyColumn`)}</div>`}
              ${r.footer??w}
            </div>
          `}
    </section>
  `}function Et(){return(Et=e((()=>{C(),E(),k(),f(),x(),l(),A(),N(),ot(),gt(),B()})))()}export{ge as S,we as _,pt as a,xe as b,qe as c,V as d,F as f,je as g,B as h,gt as i,W as l,Oe as m,Tt as n,K as o,R as p,lt as r,We as s,Et as t,H as u,N as v,Ee as x,be as y};