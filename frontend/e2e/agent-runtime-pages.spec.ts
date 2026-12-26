import { expect, test, type Page, type Route } from '@playwright/test';
import { installAuthenticatedSession } from './helpers/auth';
import { hasDesignReference, renderDesignReference } from './helpers/designReference';
import { makeTrackRecordFixture } from '../src/pages/trackRecord.fixtures';
const todayUtc = new Date(); todayUtc.setUTCHours(0,0,0,0); const endUtc = new Date(todayUtc.getTime() - 86400000);
const bars=Array.from({length:365},(_,i)=>{const date=new Date(endUtc.getTime()-(364-i)*86400000);return {time:date.toISOString().slice(0,10),open:90+i*.06,high:92+i*.06,low:88+i*.06,close:91+i*.06,volume:30000000+i*5000};}).filter(row=>![0,6].includes(new Date(row.time+'T12:00:00Z').getUTCDay()));
const last=bars.at(-1)!;const previous=bars.at(-2)!;
const json=(route:Route,value:unknown)=>route.fulfill({contentType:'application/json',body:JSON.stringify(value)});
function trackFixture(){const data=makeTrackRecordFixture();data.metadata={...data.metadata,frequency:'trading_day',min_sample_size:30,prediction_types_per_symbol:2,collection_start_et:'08:45',collection_deadline_et:'09:20',calendar_version:'calendar-v1',scorer_version:'scorer-v1'};const group=data.groups[0];data.daily_series=[{date:'2026-09-21',n:1,hits:0,baseline_hits:1,hit_rate:0,baseline_hit_rate:1},{date:'2026-09-22',n:2,hits:1,baseline_hits:2,hit_rate:.5,baseline_hit_rate:1},{date:'2026-09-23',n:3,hits:1,baseline_hits:2,hit_rate:1/3,baseline_hit_rate:2/3},{date:'2026-09-25',n:4,hits:1,baseline_hits:3,hit_rate:.25,baseline_hit_rate:.75}].map(row=>({...row,actual_model:group.actual_model,prompt_version:group.prompt_version,strategy_version:group.strategy_version,scorer_version:group.scorer_version}));return data;}
async function setup(page:Page,dark:boolean,authenticated:boolean){
 await page.addInitScript(({dark})=>{localStorage.clear();localStorage.setItem('finsight-theme',dark?'dark':'light');localStorage.setItem('finsight-color-convention','cn');sessionStorage.setItem('finsight-welcome-gate-passed','1');},{dark});
 if(authenticated)await installAuthenticatedSession(page);else await page.route('**/src/api/supabaseClient.ts*',route=>route.fulfill({contentType:'application/javascript',body:'const client={auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}};export const getSupabaseClient=()=>client;export const isSupabaseAuthConfigured=()=>true;'}));
 await page.route(/https:\/\/(web\.ifzq\.gtimg\.cn|datacenter\.eastmoney\.com)\/.*/,route=>route.abort());
 await page.route('**/api/**',route=>{const url=new URL(route.request().url());const routePath=url.pathname;if(!routePath.startsWith('/api/'))return route.fallback();
  if(routePath==='/api/capabilities')return json(route,{features:{retrieval:{mode:'hybrid'}}});
  if(routePath==='/api/auth/providers')return json(route,{github:false,email:true,status:'ok'});
  if(routePath==='/api/benchmarks/us20-v1/track-record')return json(route,trackFixture());
  if(routePath.startsWith('/api/stock/kline/')){const days=({'1mo':31,'3mo':93,'6mo':186,'1y':366} as Record<string,number>)[url.searchParams.get('period')||'1y']||366;const selected=bars.filter(row=>new Date(last.time).getTime()-new Date(row.time).getTime()<=days*86400000);return json(route,{ticker:'AAPL',data:{status:'ok',data:selected,kline_data:selected,provider:'twelve_data',source:'twelve_data',as_of:last.time,quality:'trusted'}});}
  if(routePath.startsWith('/api/stock/price/'))return json(route,{ticker:'AAPL',data:{status:'ok',data:{price:last.close,change:last.close-previous.close,change_percent:(last.close/previous.close-1)*100,currency:'USD',data_kind:'daily_close',source_timestamp:last.time,market_session:'regular_close'},provider:'twelve_data',as_of:last.time,quality:'trusted'}});
  if(routePath==='/api/watchlist')return json(route,{items:[{ticker:'AAPL',note:'Apple',added_at:'2026-10-01'},{ticker:'MSFT',note:'Microsoft',added_at:'2026-10-01'},{ticker:'NVDA',note:'NVIDIA',added_at:'2026-10-01'}]});
  if(routePath.startsWith('/api/stock/company/'))return json(route,{ticker:'AAPL',status:'ok',name:'Apple Inc.',name_zh:null,exchange:'NMS',market_cap:100000000000,pe_ratio:25,dividend_yield:.01,currency:'USD',source:'yfinance',as_of:last.time});
  if(routePath==='/api/dashboard')return json(route,{success:true,state:{active_asset:{symbol:'AAPL',display_name:'Apple',type:'equity'},capabilities:{market_chart:true},watchlist:[],layout_prefs:{hidden_widgets:[],order:[]},news_mode:{mode:'market'}},data:{snapshot:{index_level:last.close,currency:'USD',financial_currency:'USD',eps:3.2},valuation:{market_cap:100000000000,market_cap_currency:'USD',currency:'USD',trailing_pe:25,price_to_book:4,dividend_yield:.01,beta:1.2,week52_low:80,week52_high:120},charts:{market_chart:bars},news:{market:[{title:'测试新闻：公司发布季度经营更新',url:'https://example.com/filing',source:'sec',ts:'2026-11-05T12:00:00Z',ranking_reason:'公司原始披露，经营信息待进一步核验'}],impact:[]},peers:{subject_symbol:'AAPL',peers:[{symbol:'AAPL',name:'Apple',trailing_pe:25,revenue_growth:.08,market_cap:100000000000,currency:'USD'},{symbol:'MSFT',name:'Microsoft',trailing_pe:28,revenue_growth:.1,market_cap:110000000000,currency:'USD'}]},meta:{market_chart:{provider:'twelve_data',as_of:last.time,status:'ok'},valuation:{provider:'fmp',as_of:'2026-11-06',status:'ok'},financials:{provider:'sec',as_of:'2026-11-05',status:'ok'},peers:{provider:'fmp',as_of:'2026-11-06',status:'ok'},news_market:{provider:'sec',as_of:'2026-11-05',status:'ok'}}}});
  if(routePath==='/api/reports/index')return json(route,{items:[{report_id:'design-fixture-report',session_id:'public:e2e-user:default',ticker:'AAPL',title:'测试分析：收入与现金流核验',summary:'这是一条用于版式验证的测试分析。真实页面仅显示当前账号已保存的研究，来源和财期分别核对。',generated_at:'2026-11-05T12:00:00Z'}],count:1});
  if(routePath==='/api/monitor/comments/stream')return route.fulfill({status:503,body:'{}'});
  if(routePath==='/api/models')return json(route,{models:[],default_model_id:null});
  return json(route,{items:[],messages:[],count:0,data:{},profile:{}});
 });
 await page.route('**/health',route=>json(route,{status:'healthy'}));
}
async function capture(page:Page,name:string){if((page.viewportSize()?.width||1440)<1024&&await page.getByTestId('sidebar').count()){await expect(page.getByTestId('sidebar')).toBeHidden();await expect(page.getByTestId('mobile-sidebar-toggle')).toBeVisible();}await page.screenshot({path:test.info().outputPath(name+'.png'),fullPage:false,animations:'disabled'});}
for(const dark of [false,true]){
  test(`design Welcome ${dark ? 'dark' : 'light'}`, async ({ page, browser }) => {
    await page.setViewportSize({ width: 1440, height: 960 });
    await setup(page, dark, false);
    await page.goto('/welcome');
    await expect(page.getByRole('heading', { name: '用 AI 读懂一家公司' })).toBeVisible();
    if (!dark) await page.getByRole('button', { name: '切换主题' }).click();
    const theme = dark ? 'dark' : 'light';
    await expect(page.locator('html')).toHaveCSS('color-scheme', theme);
    const preview = page.getByRole('figure', { name: '英伟达行情和财报核验示例' });
    await expect(preview).toContainText('示例数据');
    await expect(preview.getByRole('heading', { name: 'NVDA · NVIDIA' })).toBeVisible();
    await expect(preview.locator('svg')).toBeVisible();
    await page.getByRole('button', { name: '邮箱验证码登录', exact: true }).click();
    await expect(page.getByRole('button', { name: '发送验证码', exact: true })).toBeVisible();
    await capture(page, `welcome-${theme}-1440`);
    if (hasDesignReference('Welcome')) {
      const reference = await browser.newPage({ viewport: { width: 1440, height: 960 } });
      await renderDesignReference(reference, 'Welcome', dark);
      await capture(reference, `reference-welcome-${theme}-1440`);
      await reference.close();
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(preview.locator('svg')).toBeVisible();
    await capture(page, `welcome-${theme}-390`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
 test(`design Dashboard ${dark?'dark':'light'}`,async({page,browser})=>{await page.setViewportSize({width:1440,height:960});await setup(page,dark,true);await page.goto('/dashboard/AAPL');await expect(page.getByRole('heading',{name:'股价走势',exact:true})).toBeVisible();await expect(page.getByRole('region',{name:'股价走势'}).locator('canvas,svg').first()).toBeVisible();await expect(page.getByText('Twelve Data',{exact:false}).first()).toBeVisible();await expect(page.getByRole('heading',{name:'最近研究'})).toBeVisible();await expect(page.getByRole('heading',{name:'自选列表',exact:true})).toBeVisible();await capture(page,`dashboard-${dark?'dark':'light'}-1440`);if(hasDesignReference('Dashboard')){const reference=await browser.newPage({viewport:{width:1440,height:960}});await renderDesignReference(reference,'Dashboard',dark);await capture(reference,`reference-dashboard-${dark?'dark':'light'}-1440`);await reference.close();}await page.setViewportSize({width:390,height:844});await capture(page,`dashboard-${dark?'dark':'light'}-390`);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);});
 test(`design TrackRecord ${dark?'dark':'light'}`,async({page,browser})=>{await page.setViewportSize({width:1440,height:960});await setup(page,dark,false);await page.goto('/track-record');await expect(page.getByRole('heading',{name:'预测战绩',exact:true})).toBeVisible();await expect(page.locator('.track-record-header').getByText(/每个交易日给 20 只美股/)).toBeVisible();await expect(page.getByTestId('prediction-baseline-delta')).toContainText('低 50.0');await expect(page.locator('summary').filter({hasText:'统计口径'})).toBeVisible();await capture(page,`track-record-${dark?'dark':'light'}-1440`);if(hasDesignReference('TrackRecord')){const reference=await browser.newPage({viewport:{width:1440,height:960}});await renderDesignReference(reference,'TrackRecord',dark);await capture(reference,`reference-track-record-${dark?'dark':'light'}-1440`);await reference.close();}await page.setViewportSize({width:390,height:844});await capture(page,`track-record-${dark?'dark':'light'}-390`);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);});
}
