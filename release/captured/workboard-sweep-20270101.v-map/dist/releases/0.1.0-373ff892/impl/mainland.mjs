// The phone supplies WGS84. Decide locally, BEFORE applying any GCJ-02 shift.
// Approximate service boundary, not a survey. Mainland China, including Hainan,
// with holes for HK/Macao. Source: @rapideditor/country-coder 6.0.0,
// src/data/borders.json, "Mainland China" coordinates[0]. Each ring is encoded
// as an E5 polyline in [lat, lng] order. No runtime package or geocoding call.
/*
## ISC License

Copyright (c) 2026, country-coder contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
*/
import { decodeLine } from "./amap.mjs";

const rings = [
  "yt|bI{xt}VgkXvotAofBfpjCkvt@~_tBwsI`qrBnpM|boAsfCllbBxoa@rezDxrEvsgBxfjBdm}C`}[x[{yHiyqA~}Qegp@fhi@ldSrvUmf^xft@jiUvsr@~hjBnh|Fbg}DrkCi|o@jri@ruS~oX`e`@dsKfm_BphoA~yyCwxQltaAwLdgg@iph@fdmB|`|DftbCbjI_mD|my@pau@b}q@_jCvdSrtw@dtl@kzHljn@_rgAwpg@}zt@tmHenk@aoIemk@rlBagy@rem@iknAipYc`Wyvn@}ry@li@ozl@s{DiiMdHgxUl`FasLp{@__r@rrj@cye@pnS}tfAxiWgfBhoJqwi@|uIntFnrXsyk@l`HycAtQ_nKloIkePfvs@i}ZpbCwdJffm@xzBojAjePvcHr_EvtFz`Q}nEzqDayAjyj@zqC~oR_oEpiNen@bk[ibPdjRf}AhnNkpGbdDud@v{KxtP|_H{lHhd}A~~j@fbvBwcPjePhvBj`d@l`i@hbI{nCdkgBbzI|zMnrDta`@f{`Azj}@t~OreDlzPspEbrRpgSzsm@ftmBviMln_C_cKz|e@~fIdue@vwThcEr`iBju|C{dY~~zDadg@zn_AoiC`{rAbqTfxj@zzzB`{dAjpfB}}kBldX`|CdqCbkZtr\\|jg@xwb@xnoBhsiBvupBluZhbcAl}@lbd@xtb@riuAw[p}uA~zHzr^wg@|nwFukIpxMrlHj|e@niIhvHjkM`g}A``_CljuIyuDtx_Be|g@}c@zePzbsBycfA`djFgiNjn}Beyt@r~s@if`@~qyDofAb}cB~yUbk`Dacl@h{eM`yMf}zCgwb@vlCiecAdayAqtoChdgA{}Dlne@uaq@amLnlDhjjAspR~ax@gxdAf_xBgvo@r|qBgjUpmlJe}V|fqC}{x@l~m@ubn@aiJia{@mv}@ypRrpEof_@`rRw}r@qgb@ot@bdKqx[egCa~r@zhe@zFlnN}r{@zyt@wfUoRyur@nx\\msIlkk@ud[loGnrI~jy@y}h@djh@jcJll}Am|UfeZ}_AfpX}tSbqi@{tW}e@uwm@bfyB{hX}nUcmb@roaA}fKy_[y~h@jjLn}Ezd~@lnK|hA}fGj|d@kq@vjoAbmWjuYdxx@}mBtkn@rxgAb`Ln}|BpeaAdwi@vzkBaiQhqg@izOppk@ra]tsAte}@p_a@~pv@uiZjzg@bzCx~|Cyif@r_jDbg|Hzw`D~k_@ssfAx{j@vzLcda@~owCn{|@xr{HddYdrh@fos@cw}ArslAirBxaWjKj~_CircAlcWzrIv|CivNj|]k`AlG~`^|nWt|p@ljUahi@nrLztg@k_@d`Ut~j@roRv|gAylRlcDrsPdab@eAkw@`qo@z~|Bp_oHz_Atbi@bf]fsD~cPbu|@xzWp|HdsAtzl@e{E`z]vtEzlPk}Kz`w@jtUhcm@nd_B|`l@z`Ul_d@wiEdfhAnwOlkHjs@bki@otiAdvTf~h@rvdAxxA|n[wbOjfr@|gMhoFxnVghNepBpn^zto@v~bAqvErrQxePfsv@bdv@tlZlaA_tMfwIgrB~fPqpCjbX`~MzyAdbt@z{Izc@pwC`~PvxDwmIljNnr@p|DczJrlj@at\\uiBapJrkWglA{qCbsOxvPn`Gxxb@kdS|lIbt@`}N}kb@}oWahd@jac@exaAl~Fc}b@nrg@ePrlCikSbnW{pCjmGypNhhe@snBjrJmsOjjRlaVtqVceIbiDqxUncU_iRbbGfaKbtIabDfvO`xl@ziBrdOqwD~xz@l~h@osK`XsaoBncMc`s@dvl@q|HmnEmat@~vb@kke@vy]aeTlgm@zpClpGjkN~_g@qpj@~bRvXoyAwec@_jHgea@r}k@snr@{oA_bMfuNirVfwXia|A_Feuq@kjJwbSf{Fwx{@vzRj_OncZpuE|ucAegk@ldP`iG~bc@cgQpeG}at@~qKm}Ax`Jkcb@fxWej{@fiCrzIb}[`uNb{Kn{p@|`Jnb@r`C{`Nbft@{wFboMj`RfkRixJh{kA_hpAdp[flAxe_Acq~@l__@bte@lwIrpYd~QnrElEfmShkG`bDcyXd}b@iak@rqGvg]tkcAtvOawMdta@mdEf|`@qkd@~gRc`Jrw@_bFdpg@lyNvib@mn[bkSviYvad@clLnl@kjU_bWuqWsc@irVzzq@kq_@jvl@k_x@l`Jud`Adby@sst@hqYm~`A`fXmiw@vjVcgg@nmc@qjPlG_oUsvM{bH{hJbnDek@i|L}xKyyKesf@ccA`vGgoYmuLepM~_UqjgA_}ByqTzyU{e@xkL{_PvmRtzCnlGkgi@rgIg{[lq]{he@rpe@wqaAn`Im`h@vjr@_p_@nzZa{b@ozZukd@c`Dox\\nyQgcg@vjg@kaLvxXtzCvj]cgp@nGi{[j}]shl@qpSgcg@peJgpXxaPd\\~_f@doNvfJkot@gbHueGdyCu`a@vuIacAkfYubOtXcnDrd\\ywDtsH_dRdnXmzJp}J{xLhxHdrDhxFeeUc|D_gJcvPnhFm}Le\\gyN}cR~ae@moGbdLsre@yvIqiPchX_bHyaAw~a@nrKqvAdgQ}_v@t}SeoNyXgnwAt~Esu]k}ZumR`cMq}z@smMjd@xf@ooWy_Uktx@uhKqjOfjSguf@nu_@gzG`ulAzsSp{KotItjKolP{oAanBbwEikEiiCikE_tOxnHevScsBceQ}xOy}AytLuihBwezAsvMyof@`kHqt`Af|^}wwActHwqTxuPy{`BsdP_gJhlLgcg@`dLkdDnvPihM`pO_lO`A_cf@lpG}pCmm`@mzmAb~QybHql@ikSsgc@g_z@_~LePspB`wMslM{|ByxSi~p@geUobi@g}XsuEk}_@ozr@_eB_`v@ov_AwfzBs~QpjOgdf@kspA|eZeoVzpEuov@lrHm}A_jAaeTnzD{wFo}JciGns@m|S_]m`R{gMwnh@c_Um~Dld@k`R}aL{}f@fce@euq@fwMrtWrbPqnBsdOaz]p}hAuap@~lh@z}f@tvO{pN{oc@mq]teXe`h@bdQgsDnmLikSsaFojZh|[qhi@{kO{_MltDwmIgrk@quEopJyiKv{H{aZ~}`@}lP_~GikSzaq@gjp@jz`@xtAdwsAinc@ezF_iRcyUor@ttSifr@fmiCgiFhcm@qfGdlq@jkH~yU~sHheMivIhvNjoKmjKviFpuFtxJdrR{dFly\\msR~hKr_NocInuP~zm@bhYzjJrfQedIjvIijCzlPpqKglAn{IhvIl|P{pCvng@~uj@}jK|lPrq]|zKnyDlkHnp`@}i@xaJkwLxkDvwEyFrpEk_BbwDroIdkJngDr`Nvy@pO~c@d{@hm@pm@ftAsrB|vb@|MdaTp{EkOoeM{nAqrLzxQ{wFhtBvmIriFucAlVceIllEsnH`pEplFpaGlKxzBs{CnkGbuCfsVvqSrsKhiRbnQiyVseHe|MwyIc~Lur@nAgxB_rHoFqiChPslCoRem@yI{Fs[MoLhu@_q@~WcaAsK}dB{sCxGqwDoxBggHu_Awv@wfDk_I~Kad@qa@aVhH}WoLqf@nA}cAstEwbXajBc`aAvgHwiH}bH}{q@k`DmfDfxHceBvtZtsi@vc^wX`~CkgUbyH{nE`{EjgAhfRy|Kp|JjyNjyIm`D}bAkkH`pVisGfsFdzGndBanKltBdyA|fTzsFbmCc}`@lcGztAjfEghh@s}FckO`pHmib@vpb@g|Bo}FpzSniOicCpbVtc[x|^wtLvjMdPbzP`~P`~k@xjUb`AcsBhdAncFrcK{ma@qeFed[r{PkwhAknBy~T~kPoyC|zZp|Hj{UuaHxfG{hK_fFuaN`fImkH`nIpcLvuQqnBxfBwfFsfEihClnHonMi~JsfQyfAu_N`~NceI|^m`RifKs{Zsg]cp\\m`S}xn@r`i@gtEiQg{J|f[duBhuIuwMtxXz_H`wJwvL{lOihp@dqCi}JfeHhiAbi@evAq_Cu{Jh}He~EbEoaJgfGk}Dc~Cp|Cvc@k}LglGy_@waJzhSyx`@cL{zEk}DopLn|ChnAegIi_GojEs`Uz~OmzRupEenY~}\\gc_@`zHm]{cEa`UxvLc~F}cE`tAiyG_wd@e~MkyEikNfiVsnReQ{qFaeJkf@dfBm}LksEs`InmDafP~kEafBwiEs|C||B}cRygH`cAckb@su]mhFjdDyoAueGolN}{Fyt@a`IpzMyiIo{Dw~E`uWidq@vqVckLvqFsjZskI}e@o}IkwRocGdgCk~GqaEo_F_}PmxXueGzsIahT~aIe\\hmUisPa|Ka`ImhFh`B_nSubO~nl@kul@vwFkoIjHukAxjAki@fn@qgAyc@}Yt`@qd@wqAmsBlGarBcgh@kdDsnMc}M}eGgt]fuNpvAx_MkjRwrK_vU{`RahTbhF}pCsaBslHtxA_rMauNmoG{`FghNu_B}pBciK`uEsjUjpF~C_mN}jGce@i~AevElxAauEwhEogBloAggC_yLceOp}@{bHouEg}IjxAyiIehW}cRprUklOyhDm}BtyRq~LlpFmzJrdQi`Btt@g{[xbZ{`\\gwAuqDSqmQmoHee@zb@kce@`_TihMv}@eoN{tGg{[}gFi`Bf`D{bHyb@ueGjwJivHiiDggCtoA}{FroCdObuG{fMol@aqD~nA{uCrfC`oAlkI||JxhRfwFjbI|e@zt@zmKuiD|{FheXrrDjw@riDrpQg`B|eCxlA~t@_}PfxUslHdwEtzCfiF}pChxWoRjaDvsBjlFs}@kvBukEc}DcoBl|DiaL`c@k~SrrFky@du@cyGmaDo}BnsD{mKpnEe\\r|D``I|vFefBjbCw|NbkOumRdl@erF_sF}bHbpNswK`_LuH`QmdDq{HywDqtBg}IbjF}pC~eEd\\bZkvHyaDszCjgA{jSsmIwcYh~@}fJzzJgrF~GkdDbyHg`DlPk_Bm\\wQ|EiR{`@ia@{]cwH`vAwkDrfKqlGt~hTjyQzl|Y{j~Tkca_A_zph@}j_Af}x@qmUyh_@{XmwLmzDs~L`kOywg@qgyBifyCwdw@oxlB_ufD|me@{m^c|u@sjZ{ruA{|aAw`eBovgXoiiNuspCbpsFs{kHu{bBslpXgflEoq~F_qHe}fEuxs@_zRiaJmdEgbVikMw_Cq_DxpFcuIolI_bDefCg~|@cfyAwxlAeqcDyfDacJ}rHsyl@udk@qrm@oqe@yrw@mhz@cpMkb[cxy@`pf@o}s@`_S}dVzbI}nzBvgCs|QlrDki@hpAozQgpEu{I~Vu}Ae}d@}xSkyZxm]act@nwSomB_zmD_bEy_CmsSkid@ebQe{L}sPsGwxJk}JobEi_[npMuaVmaMihJbl@upVkr]akDsqRauB{yL}gAqgDasCouM{~Cg`R_{ByrFyrE_h@_qK`iF}qA}`Agi_@npLpfEdgAu{^`yRd|DjqP{o@poTobb@xgIm}CegLcgJjoQwxH}eKgrL_pStxImsBt}^qqIgbGguOehj@imBsceAofHkMgrD_dTwvSrhEolPwxRebNluAakb@y`Uy`Mrx@_lKjjRohx@ycBwuU}{Hs`C`aDkwLyuBueAapHg|_Chtd@oa\\`d]m`[oafBybXedf@cvQzcBqg@_|QepTegSzpNcmWrqe@addDflFueW_{T_b^idWj{Dwer@wxRcjJ_ii@_sv@{kMsoFalVavMm|LcrNk_IayPnaHagScdf@soa@msEiuF~lMurw@s}d@{zoB{d_@ks[ci{@uvm@glq@o}r@blh@yd`@ksUegh@kaOq}Jflq@pryA|ncJzio@~{QbhFxqaCckIbe|BhkH|d_@s`AzbZybh@z{Hi}d@flq@sxg@}xd@ed{@tb~@swr@}{[aaDbim@l_Gbme@kon@jniAaec@rxa@c_X```@goB|aSniQp|HmyIhrVf|E|qVmui@`viAviAvsmDsks@noy@ab`@pfGwmj@_|TspHtdl@ca]|tA{mDvcMq{UcxMq{Yr}Nigd@toYsu`@t{h@cym@zkDetiAf_j@}~t@|jm@wf]szTeruDrpwD",
  "yypfCakdtTxa@cO_BirEb|Qu{Cz_EvjJygE~qCs`FmEc|@`t@klDrxA_qCyv@gf@tNkGcQlBk^kV_N^um@tj@qnB",
  "qeefCgqzyTnfA`epBeqGphPsqEhjB{th@{`I{~Mk|^jWipCws@eQa_@}`@{Me}@kfAka@mPip@oZsZpPgg@iDog@bg@qs@q`@u\\wc@a~@wRkgAfMi}@_bA}Q{u@}s@`EynAf^ecAkOyoCtUs~Al|@}j@adBslC?gwe@~~nA{`I"
].map(decodeLine);

function contains(ring, { lat, lng }) {
  let inside = false;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1], b = ring[i];
    if ((a.lat > lat) !== (b.lat > lat) &&
        lng < a.lng + (lat - a.lat) * (b.lng - a.lng) / (b.lat - a.lat)) inside = !inside;
  }
  return inside;
}

export function inMainland(point) {
  return point.lat >= 13 && point.lat <= 54 && point.lng >= 73 && point.lng <= 135 &&
    contains(rings[0], point) && !rings.slice(1).some((hole) => contains(hole, point));
}
