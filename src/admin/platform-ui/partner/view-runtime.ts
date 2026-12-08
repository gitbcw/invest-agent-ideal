

export const RUNTIME_JS = `
const loadRuntime=async()=>{
  const data=await json('/api/platform/partner/runtime-health');
  finishUpdated(data);
  const items=data.items||[];
  const byType={};items.forEach((it)=>{byType[it.type]=it;});
  const find=(t)=>byType[t]||{};
  // 顶部汇总卡：wechat_reachability count / push_delivery count(失败) / market_data count。
  const summary='<div class="stats">'+
    statCard(find('wechat_reachability').count??'-','微信可触达')+
    statCard(find('push_delivery').count??'-','推送失败')+
    statCard(find('market_data').count??'-','行情数据异常')+
  '</div>';
  document.getElementById('runtimeSummary').innerHTML=summary;
  document.getElementById('partner-runtime').innerHTML=listMetrics(data)+'<p class="note">这里只展示运行与触达状态摘要，不包含消息正文、账号标识或管理操作。</p>';
};`;
