

export const QUALITY_JS = `
const loadQuality=async()=>{
  const data=await json('/api/platform/partner/quality');
  finishUpdated(data);
  const items=data.items||[];
  // 顶部汇总卡：按 type 取 count（口径不变，仅做汇总卡化）。
  const byType={};items.forEach((it)=>{byType[it.type]=it;});
  const find=(t)=>byType[t]||{};
  const summary='<div class="stats">'+
    statCard(find('conversation_success').count??'-','成功对话')+
    statCard(find('conversation_error').count??'-','错误')+
    statCard(find('conversation_timeout').count??'-','超时')+
    statCard(find('repeat_confirmation').count??'-','重复确认')+
  '</div>';
  document.getElementById('qualitySummary').innerHTML=summary;
  document.getElementById('partner-quality').innerHTML=listMetrics(data)+'<p class="note">指标按近 7 日聚合；数据缺失会标记为部分可用，不会以 0 代替。</p>';
};`;
