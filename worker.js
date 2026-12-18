const BUILD_ID = "provider-resilience-v6-separate-controls";
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

// ===== Risk settings (tune these after testing) =====
const TAKE_PROFIT_PCT = 50;     // sell everything when profit reaches +50%
const STOP_LOSS_PCT = 20;       // sell when loss reaches -20%
const TRAIL_START_PCT = 25;     // trailing stop starts after the peak was +25%
const TRAIL_DROP_PCT = 12;      // sell if price falls 12% from its peak (after trailing started)
const SLIPPAGE_PCT = 3;         // simulated slippage on each side (buy and sell)
const NO_PRICE_WRITEOFF_MS = 6 * 60 * 60 * 1000; // no price for 6h => write position off (rug/delisted)
const MIN_SELL_RETURN = 0.8;    // a $5 sell quote must return at least 80% (honeypot / heavy tax check)
// ----- smarter entry filters (a filter is skipped when its data is missing) -----
const MIN_AGE_MIN = 30;         // do not buy pairs younger than 30 minutes (re-checked later, not discarded)
const MAX_H1_PUMP_PCT = 150;    // do not chase: skip if already +150% in the last hour
const MAX_H24_PUMP_PCT = 600;   // skip if already +600% in 24h
const MIN_H1_PCT = -30;         // do not catch a falling knife: skip if -30% in the last hour
const MIN_H1_BUY_SELL = 1.0;    // in the last hour buys must be >= sells x this (needs >= 20 trades)
const MIN_LIQ_TO_MCAP = 0.03;   // liquidity must be >= 3% of market cap (thin pools are easy to dump)
const MAX_HOLD_MS = 6 * 60 * 60 * 1000; // time-stop: close dead positions after 6 hours
// Paper-bot entry profile (the demo bot only; manual scans and the real bot keep the strict rules).
// "balanced": still blocks active mint/freeze authority, honeypots, token-control warnings, risky extensions
// and failed sell simulations, but accepts smaller pools, higher holder concentration and unlocked LP.
// "strict": the original, very conservative rules.
const PAPER_PROFILE = "balanced"; // "balanced" | "strict"

// Dashboard served directly by the Worker (fixed index.html). Kept here so no separate asset upload is needed.
// Other static files (for example /bot-wallet.js) are still served from the assets binding.
const DASHBOARD_HTML = "<!DOCTYPE html>\n<html lang=\"ckb\" dir=\"rtl\">\n<head>\n<meta charset=\"UTF-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\n<meta name=\"theme-color\" content=\"#07061a\">\n<title>Solana Smart Bot</title>\n<link rel=\"preconnect\" href=\"https://fonts.googleapis.com\">\n<link href=\"https://fonts.googleapis.com/css2?family=Noto+Sans+Arabic:wght@400;600;800&display=swap\" rel=\"stylesheet\">\n<style>\n:root{--bg:#010014;--line:#4a2ba8;--text:#f4f2ff;--muted:#b3afe0;\n--violet:#8b5cf6;--green:#22c55e;--blue:#3b82f6;--red:#f43f5e;--amber:#fbbf24;color-scheme:dark}\n*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}\nhtml{background:var(--bg)}\nbody{font-family:\"Noto Sans Arabic\",system-ui,-apple-system,\"Segoe UI\",Tahoma,sans-serif;color:var(--text);line-height:1.5;\nbackground:radial-gradient(ellipse 130% 22% at 50% 0,#1d055a,transparent),radial-gradient(ellipse 70% 20% at 100% 8%,rgba(40,70,200,.25),transparent),var(--bg);\nmin-height:100vh;padding:max(10px,env(safe-area-inset-top)) 10px calc(96px + env(safe-area-inset-bottom))}\n.wrap{max-width:720px;margin:0 auto;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}\n.full{grid-column:1/-1}\n.box{background:linear-gradient(180deg,#0a0c34,#040b26);border:1.5px solid var(--line);border-radius:16px;padding:12px;min-width:0;box-shadow:0 0 14px rgba(88,40,200,.45),inset 0 0 22px rgba(70,30,190,.35)}\n.box.half{padding:10px;background:linear-gradient(180deg,#21196a,#06122e);border:1px solid #46349f;box-shadow:0 0 10px rgba(70,50,200,.3)}\nbdi{unicode-bidi:isolate}\nh2{font-size:14.5px;font-weight:800;margin-bottom:9px;display:flex;align-items:center;gap:6px}\n.ic{width:19px;height:19px;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}\n.note{color:var(--muted);font-size:12px}\nbutton{font:inherit;cursor:pointer;color:#fff;border:0}\nbutton:disabled{opacity:.45;cursor:not-allowed}\n:focus-visible{outline:3px solid #c4b5fd;outline-offset:2px}\nheader.box{background:none;border:0;box-shadow:none;padding:2px 2px 0;display:flex;align-items:center;gap:8px;direction:ltr}\n.sol{width:50px;flex:none}\n.title{flex:1;text-align:center;min-width:0}\n.title h1{font-size:clamp(15px,4.8vw,27px);font-weight:900;letter-spacing:.2px;line-height:1.15;white-space:nowrap;direction:ltr}\n.title h1 b{color:#8a35f6}\n.title p{font-size:13px;color:#fff;direction:rtl;margin-top:3px;font-weight:600}\n.shield{width:64px;flex:none;text-align:center;font-size:10px;color:#cfd2ff;line-height:1.3}\n.shield svg{display:block;width:36px;height:36px;margin:0 auto 3px;fill:none;stroke:#0ccd62;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}\n.search{display:flex;align-items:center;gap:8px;height:48px;border:1.5px solid #3b2299;border-radius:14px;padding:0 12px;background:#020a1e;margin-bottom:8px}\n.search .ic{color:#cfd2ff;width:24px;height:24px}\n.search input{flex:1;min-width:0;background:none;border:0;outline:0;color:var(--text);font:inherit;font-size:15px;direction:ltr;text-align:right}\n.search input::placeholder{color:#9894c8;direction:rtl}\n.btns{display:grid;grid-template-columns:.85fr 1.15fr;gap:8px}\n.btn{min-height:48px;border-radius:12px;font-weight:800;font-size:12.5px;padding:6px 8px;display:flex;align-items:center;justify-content:center;gap:7px;line-height:1.3;font-family:inherit}\n.btn .ic{width:18px;height:18px}\n.btn.blue{background:linear-gradient(90deg,#1260e2,#1a6cf0);box-shadow:0 0 14px rgba(20,100,235,.55)}\n.btn.green{background:linear-gradient(90deg,#02b862,#03cc72);color:#fff;box-shadow:0 0 14px rgba(3,200,110,.4)}\n.btn.red{background:linear-gradient(90deg,#e02844,#ec3450);box-shadow:0 0 14px rgba(236,52,80,.45)}\n#discover{order:-1;font-size:10.5px;white-space:nowrap;padding:4px 6px;gap:5px;background:linear-gradient(90deg,#157a3e,#1d9a4c);border:1.5px solid #34d27a;box-shadow:0 0 14px rgba(34,200,100,.35)}\n.btn.sm{min-height:46px;font-size:12.5px;padding:4px 6px;flex-direction:row}\n#status{font-size:12px;color:var(--amber)}\n#status:not(:empty){margin-top:8px}\n#found{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}\n#found button{background:rgba(139,92,246,.22);border:1px solid var(--line);border-radius:10px;padding:8px 10px;font-size:12px;min-height:36px}\n.tok{display:flex;align-items:center;gap:12px;direction:ltr}\n.avw{position:relative;flex:none}\n.av{width:70px;height:70px;border-radius:50%;border:3px solid #7a2ad0;background:#1a1260;display:grid;place-items:center;font-size:30px;overflow:hidden;box-shadow:0 0 16px rgba(139,92,246,.7)}\n.av img{width:100%;height:100%;object-fit:cover}\n.badge{position:absolute;right:-3px;bottom:-1px;width:26px;height:26px;border-radius:50%;background:#120c4a;border:2px solid #8b5cf6;display:grid;place-items:center}\n.badge svg{width:14px}\n.tm{flex:1;min-width:0;direction:ltr;text-align:left}\n.tm h3{font-size:24px;font-weight:800;overflow-wrap:anywhere;line-height:1.15}\n.symrow{display:flex;align-items:center;gap:4px;color:var(--muted);font-size:16px;margin-top:1px}\n.symrow button{width:30px;height:30px;background:none;color:#a78bfa;display:grid;place-items:center;border-radius:8px}\n.symrow .ic{width:17px;height:17px}\n.pill{display:inline-flex;align-items:center;gap:5px;margin-top:4px;padding:3px 13px;border-radius:99px;font-size:12.5px;font-weight:800;border:1px solid;direction:rtl}\n.pill.none{background:rgba(139,92,246,.18);color:#c4b5fd;border-color:rgba(139,92,246,.5)}\n.pill.ok{background:#067a1c;color:#fff;border-color:#1fbf4a}\n.pill.no{background:rgba(244,63,94,.2);color:#fb7185;border-color:rgba(244,63,94,.6)}\n.chg{flex:none;min-width:92px;text-align:center;padding:9px 8px;border-radius:12px;background:#04503a;border:1px solid #0f6b55;color:#1ee07a;font-weight:800;font-size:19px;direction:ltr;align-self:flex-start}\n.chg small{display:block;font-size:12.5px;font-weight:600;color:var(--muted)}\n.chg.neg{background:rgba(244,63,94,.14);border-color:rgba(244,63,94,.5);color:#fb7185}\n.stats{display:grid;grid-template-columns:repeat(4,1fr);margin-top:12px;padding-top:12px;border-top:1px solid rgba(124,92,255,.3)}\n.stats div{text-align:center;padding:0 2px;border-inline-start:1px solid rgba(124,92,255,.3)}\n.stats div:first-child{border:0}\n.stats .ic{display:block;margin:0 auto 3px;width:22px;height:22px}\n.stats span{display:block;font-size:11px;color:var(--muted)}\n.stats b{display:block;font-size:14.5px;margin-top:1px;direction:ltr;overflow-wrap:anywhere}\n.stats b.bad{color:#fb7185}\ndetails{margin-top:10px;border:1px solid rgba(124,92,255,.3);border-radius:10px;padding:8px 10px;font-size:12px;background:rgba(6,7,28,.55)}\nsummary{cursor:pointer;color:#cbbfff;font-weight:700;min-height:24px}\ndetails p{margin-top:6px;color:var(--muted);overflow-wrap:anywhere;font-size:11.5px}\ndetails h4{margin-top:10px;font-size:12px;color:#fff}\n.chk{list-style:none;font-size:12px}\n.chk li{display:flex;gap:6px;align-items:flex-start;margin-bottom:8px;line-height:1.4}\n.chk em{flex:none;width:17px;height:17px;border-radius:50%;display:grid;place-items:center;font-size:10px;font-style:normal;font-weight:900;margin-top:1px}\n.chk .y em{background:rgba(34,197,94,.22);border:1.5px solid var(--green);color:#4ade80}\n.chk .n em{background:rgba(244,63,94,.2);border:1.5px solid var(--red);color:#fb7185}\n.chk li>span{min-width:0;overflow-wrap:anywhere;text-align:start}\n.chk.key{font-size:10.8px}\n.risk{margin-top:8px;text-align:center;padding:8px 4px;border-radius:99px;font-size:13px;font-weight:800;border:1px solid}\n.risk.ok{background:#044b30;color:#d9ffe8;border-color:#0b6b45}\n.risk.warn{background:rgba(251,191,36,.14);color:#fbbf24;border-color:rgba(251,191,36,.55)}\n.risk.no{background:rgba(244,63,94,.16);color:#fb7185;border-color:rgba(244,63,94,.55)}\n.hint{color:var(--muted);font-size:12px;line-height:1.7}\n.spark{display:block;width:100%;height:66px}\n.pl{font-size:11.5px;color:var(--muted);margin-top:6px}\n.price{font-size:15px;font-weight:900;color:#34d399;direction:ltr;text-align:center;overflow-wrap:anywhere;margin-top:1px}\n.price.neg{color:#fb7185}\n.chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px;direction:ltr}\n.chip{font-size:10.5px;padding:2px 7px;border-radius:99px;border:1px solid;font-weight:700}\n.don{display:flex;align-items:center;gap:8px;direction:ltr;flex-wrap:nowrap}\n.ring{position:relative;width:70px;height:70px;flex:none;border-radius:50%;background:#2b2766}\n.ring div{position:absolute;inset:11px;border-radius:50%;background:#0b0c35;display:grid;place-items:center;font-weight:800;font-size:10.5px}\n.lg{flex:1;min-width:0;font-size:11px;direction:ltr}\n.lg p{display:flex;gap:5px;align-items:center;margin:0 0 4px;color:var(--text);white-space:nowrap}\n.lg i{width:9px;height:9px;border-radius:50%;flex:none}\n.lg b{margin-inline-start:auto}\n.okline{display:flex;gap:6px;align-items:center;font-size:12px;color:#e4e0ff;line-height:1.4}\n.okline .ic{width:15px;height:15px;margin-top:0}\n.okline.ok .ic{color:#4ade80}.okline.warn .ic{color:#fbbf24}.okline.no .ic{color:#fb7185}\n.meter{height:24px;border-radius:8px;background:#0a5a22;overflow:hidden;margin:9px 0}\n.meter div{height:100%;display:grid;place-items:center;font-size:12.5px;font-weight:800;min-width:46px;background:#04bc1c;color:#03170c}\n.meter div.warn{background:linear-gradient(90deg,#d97706,#fbbf24)}\n.meter div.no{background:linear-gradient(90deg,#e11d48,#f0436f);color:#fff}\n.sellst{font-size:12.5px;color:var(--muted)}\n.tiny{font-size:10px;color:var(--muted);margin-top:6px;line-height:1.4}\n.botcard .bot{display:grid;grid-template-columns:minmax(0,1fr) 128px;gap:10px;align-items:center}\n.bot h2{margin-bottom:10px;font-size:15px}\n.btns2{display:grid;grid-template-columns:1fr 1fr;gap:8px}\n.bs{border:1px solid var(--line);border-radius:12px;padding:9px;font-size:12px;background:#0c0933}\n.bs h3{font-size:13px;display:flex;gap:6px;align-items:center;margin-bottom:7px;color:#fff;font-weight:800}\n.bs h3 .ic{color:#fbbf24;width:17px;height:17px}\n.bs p{display:flex;justify-content:space-between;gap:6px;margin-bottom:4px;font-size:12px}\n.bs b{direction:ltr;font-size:13px}\n.good{color:#4ade80}.bad{color:#fb7185}\n.extra{margin-top:9px;font-size:11px;color:var(--muted);line-height:1.6}\n.trade{border:1px solid rgba(124,92,255,.3);border-radius:10px;padding:8px;margin-top:7px;font-size:11.5px;direction:ltr;overflow-wrap:anywhere}\n.trade div{display:flex;justify-content:space-between;gap:8px}\n.wallet{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px}\n.wallet button{height:38px;padding:0 12px;border-radius:10px;font-size:12px;font-weight:800;background:#252058;border:1px solid var(--line)}\n.live{border-color:rgba(244,63,94,.55);box-shadow:0 0 18px rgba(244,63,94,.18)}\n.live select{height:42px;border-radius:10px;border:1px solid var(--line);background:#0b0a26;color:var(--text);font:inherit;padding:0 10px}\n.live .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0}\n.live label.chk2{display:flex;gap:8px;align-items:flex-start;font-size:12px;color:#fecdd3;margin:8px 0}\n.live label.chk2 input{width:20px;height:20px;flex:none;margin-top:2px;accent-color:#f43f5e}\n#liveOut{font-size:12px;line-height:1.7;overflow-wrap:anywhere;margin-top:6px}\n#liveOut a{color:#93c5fd}\n.foot{display:flex;gap:10px;align-items:center;font-size:12px;line-height:1.6;color:#e4e0ff;padding:10px 12px;background:#180361;border-color:#3d12b8}\n.foot i{flex:none;width:34px;height:34px;border-radius:50%;background:rgba(244,63,94,.22);border:1px solid rgba(244,63,94,.5);display:grid;place-items:center}\n.foot i svg{width:18px;height:18px;fill:#f43f5e}\n.foot b{color:#fff}\n\n.botcard{order:1;background:linear-gradient(180deg,#2e0788,#17055a)}\n.box:has(#mint){background:linear-gradient(180deg,#160753,#0a0835)}\n.box:has(.tok){background:#030d27;box-shadow:0 0 12px rgba(70,50,200,.35),inset 0 0 18px 2px #1a1060}\n.foot{order:2}\n.live{order:3}\nbody:not([data-tab=\"bot\"]) .extra,body:not([data-tab=\"bot\"]) #trades{display:none}\nbody[data-tab=\"hist\"] .botcard,body[data-tab=\"set\"] .botcard{display:none}\n\n.stg{padding:16px!important}\n.stg-h{display:flex;align-items:center;gap:12px;margin-bottom:4px}\n.stg-h>.ic{width:44px;height:44px;padding:10px;border-radius:14px;background:linear-gradient(135deg,#6d3df0,#1260e2);color:#fff;flex:none}\n.stg-h h2{margin:0!important}.stg-h small{color:#a9a8d6;font-size:13px}\n.stg-t{margin:18px 4px 8px;font-size:13px;font-weight:800;color:#a9a8d6;letter-spacing:.3px}\n.stg-g{border-radius:16px;background:rgba(8,6,40,.6);border:1px solid rgba(255,255,255,.1);padding:2px 12px}\n.stg .setrow{gap:12px}\n.stg .ti{flex:none;width:40px;height:40px;border-radius:12px;display:grid;place-items:center}\n.stg .ti .ic{width:20px;height:20px}\n.stg .ti.b{background:rgba(18,96,226,.2);color:#60a5fa}.stg .ti.o{background:rgba(245,158,11,.18);color:#fbbf24}.stg .ti.r{background:rgba(224,40,68,.18);color:#fb7185}.stg .ti.g{background:rgba(4,184,99,.18);color:#4ade80}\n.stg .tx{flex:1;min-width:0}.stg .tx b{display:block;font-size:14.5px}.stg .tx small{display:block;color:#a9a8d6;font-size:12px;margin-top:2px;line-height:1.5}\n.stg .mini.dng{background:rgba(224,40,68,.16);border:1px solid rgba(251,113,133,.5);color:#fda4af;font-weight:800}\n.wcard{border-radius:16px;padding:14px;background:linear-gradient(135deg,rgba(109,61,240,.28),rgba(18,96,226,.14));border:1px solid rgba(139,92,246,.45)}\n.wtop{display:flex;gap:9px;align-items:flex-start}.wd{flex:none;width:10px;height:10px;margin-top:7px;border-radius:50%;background:#fb7185}.wd.on{background:#4ade80;box-shadow:0 0 0 4px rgba(74,222,128,.2)}\n.wbig{margin:8px 0 2px;font-size:30px;font-weight:900;direction:ltr;text-align:center;font-variant-numeric:tabular-nums}\n.wcon{width:100%;min-height:50px;margin-top:10px;border-radius:14px;font:inherit;font-weight:800;font-size:16px;color:#fff;background:linear-gradient(90deg,#1260e2,#7c5cff);box-shadow:0 0 16px rgba(80,90,240,.45)}\n.wsep{display:flex;align-items:center;gap:10px;margin:14px 0 10px;color:#a9a8d6;font-size:12px}.wsep::before,.wsep::after{content:\"\";flex:1;height:1px;background:rgba(255,255,255,.14)}\n.chips{display:flex;flex-wrap:wrap;gap:8px}.chips span{padding:8px 13px;border-radius:999px;background:rgba(8,6,40,.6);border:1px solid rgba(255,255,255,.12);font-size:13.5px}.chips b{margin-inline-start:4px}\n\n.hsum{display:flex;gap:8px;flex-wrap:wrap;margin:6px 0 10px}.hsum span{padding:6px 12px;border-radius:999px;background:rgba(8,6,40,.6);border:1px solid rgba(255,255,255,.12);font-size:13px}.hsum b{margin-inline-start:4px}.hsum .g{color:#4ade80}.hsum .r{color:#fb7185}\n.hl li{padding:0!important;border:0!important;margin-bottom:8px}\n.hl li button{padding:11px 12px;border-radius:14px;background:rgba(8,6,40,.6);border:1px solid rgba(255,255,255,.1);gap:10px!important;justify-content:flex-start!important}\n.hl li.ok button{border-inline-start:3px solid #22c55e}.hl li.no button{border-inline-start:3px solid #f43f5e}\n.hl .av{flex:none;width:42px;height:42px;border-radius:13px;display:grid;place-items:center;font-style:normal;font-weight:900;font-size:17px;color:#fff;background:linear-gradient(135deg,#6d3df0,#1260e2)}\n.hl li.no .av{background:linear-gradient(135deg,#e02844,#7c1d6f)}\n.hl .nm{flex:1;min-width:0}.hl .nm b{display:block;font-size:15px}\n.hl .hempty{padding:24px 12px!important;text-align:center;line-height:1.9;border:1px dashed rgba(255,255,255,.18)!important;border-radius:14px;background:none!important}\n\n.mk2{grid-template-columns:1fr 1fr!important;gap:10px!important;margin-top:12px!important}\n.mk2>div{min-width:0;display:flex;flex-direction:column;justify-content:center;padding:14px 8px;border-radius:18px;text-align:center;background:linear-gradient(180deg,rgba(255,255,255,.07),rgba(255,255,255,.02));border:1px solid rgba(255,255,255,.12)}\n.mk2 .pl{font-size:15px!important;color:#a9a8d6;font-weight:800;margin:0 0 4px!important;letter-spacing:.3px}\n.mk2 .price{font-size:22px!important;font-weight:900!important;line-height:1.15;letter-spacing:.3px;white-space:nowrap;font-variant-numeric:tabular-nums;margin-top:0!important}\n.mk2 .pc{background:linear-gradient(180deg,rgba(4,184,99,.2),rgba(4,184,99,.05));border-color:rgba(74,222,128,.45);box-shadow:0 0 18px rgba(4,184,99,.18)}\n.mk2 .pc:has(.price.neg){background:linear-gradient(180deg,rgba(224,40,68,.22),rgba(224,40,68,.05));border-color:rgba(251,113,133,.5);box-shadow:0 0 18px rgba(224,40,68,.2)}\n.mk2 .mc .price{font-size:30px!important;color:#fff}\n\nbody:not([data-tab=bot]) .lvx{display:none!important}\n\n.tcard{display:grid;grid-template-columns:auto 1fr auto;gap:11px;align-items:center;padding:11px 12px;margin-top:8px;border-radius:15px;background:rgba(8,6,40,.6);border:1px solid rgba(255,255,255,.1);border-inline-start:3px solid #fbbf24}\n.tcard.cl{border-inline-start-color:#64748b}\n.tcard .tav{width:42px;height:42px;border-radius:13px;display:grid;place-items:center;font-style:normal;font-weight:900;font-size:17px;color:#fff}\n.tcard .tav.up{background:linear-gradient(135deg,#059669,#10b981)}.tcard .tav.dn{background:linear-gradient(135deg,#be123c,#f43f5e)}\n.tcard .tmid{min-width:0}.tcard .tmid b{display:block;font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n.tcard .tmid small{display:block;margin-top:3px;font-size:12.5px;color:#a9a8d6}\n.tcard .tb{padding:2px 8px;border-radius:99px;font-weight:800;font-size:11.5px;margin-inline-end:4px}\n.tcard .tb.o{background:rgba(251,191,36,.18);color:#fbbf24}.tcard .tb.c{background:rgba(100,116,139,.25);color:#cbd5e1}\n.tcard .tr{text-align:left;font-weight:900;font-size:17px;direction:ltr}.tcard .tr small{display:block;font-size:12.5px;font-weight:800;opacity:.9}\ndetails.logd{margin:8px 0;border-radius:14px;background:rgba(8,6,40,.55);border:1px solid rgba(255,255,255,.1);padding:2px 12px}\ndetails.logd>summary{min-height:44px;display:flex;align-items:center;font-weight:800;font-size:14px;color:#c4b5fd;cursor:pointer}\ndetails.logd>*:not(summary){max-height:240px;overflow:auto;font-size:11.5px}\n\n.an{margin-top:10px;border-radius:16px;background:rgba(8,6,40,.6);border:1px solid rgba(255,255,255,.1);padding:2px 12px}\n.an>summary{min-height:48px;display:flex;align-items:center;font-weight:800;font-size:15px;color:#c4b5fd}\n.an .ah{margin:10px 0 4px;font-weight:800;font-size:14px}\n.an table{width:100%;border-collapse:collapse;direction:ltr;font-size:13px;margin-bottom:6px}\n.an th{color:#a9a8d6;font-weight:700;text-align:right;padding:3px 4px}.an td{padding:5px 4px;border-top:1px solid rgba(255,255,255,.08);text-align:right;font-variant-numeric:tabular-nums}\n.an td:first-child,.an th:first-child{text-align:left}\n.an .w{color:#4ade80}.an .l{color:#fb7185}\n.an .tip{margin:8px 0 10px;padding:9px 11px;border-radius:12px;background:rgba(245,158,11,.12);border:1px solid rgba(251,191,36,.4);color:#fde68a;font-size:13px;line-height:1.7}\n/* ---- tabs + bottom bar ---- */\nbody:not([data-tab=\"scan\"]) [data-t=\"scan\"],\nbody:not([data-tab=\"bot\"]) [data-t=\"bot\"],\nbody:not([data-tab=\"hist\"]) [data-t=\"hist\"],\nbody:not([data-tab=\"set\"]) [data-t=\"set\"]{display:none}\n.hl{list-style:none}\n.hl li{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:11px 0;border-bottom:1px solid rgba(124,92,255,.25)}\n.hl li:last-child{border:0}\n.hl button{flex:1;min-width:0;background:none;text-align:start;display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:14px;font-weight:700}\n.hl small{display:block;color:var(--muted);font-weight:400;font-size:11px;direction:ltr;text-align:start}\n.hl .st{flex:none;font-size:11.5px;padding:2px 10px;border-radius:99px;border:1px solid;font-weight:800}\n.hl .st.ok{background:rgba(34,197,94,.2);color:#4ade80;border-color:rgba(34,197,94,.55)}\n.hl .st.no{background:rgba(244,63,94,.18);color:#fb7185;border-color:rgba(244,63,94,.55)}\n.setrow{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:12px 0;border-bottom:1px solid rgba(124,92,255,.25);font-size:13.5px}\n.setrow:last-child{border:0}\n.sw{position:relative;width:48px;height:28px;flex:none;border-radius:99px;background:#2a2766;padding:0}\n.sw::after{content:\"\";position:absolute;top:3px;inset-inline-start:3px;width:22px;height:22px;border-radius:50%;background:#fff;transition:inset-inline-start .15s}\n.sw[aria-pressed=\"true\"]{background:var(--green)}\n.sw[aria-pressed=\"true\"]::after{inset-inline-start:23px}\n.mini{height:38px;padding:0 14px;border-radius:10px;font-size:12.5px;font-weight:800;background:#252058;border:1px solid var(--line)}\nnav.bar{position:fixed;inset:auto 0 0;z-index:30;padding:8px 10px calc(10px + env(safe-area-inset-bottom));background:rgba(1,0,20,.94);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px)}\nnav.bar>div{max-width:720px;margin:0 auto;display:grid;grid-template-columns:repeat(4,1fr);gap:6px;padding:6px;border:1px solid var(--line);border-radius:20px;background:rgba(12,10,48,.95);box-shadow:0 0 18px rgba(124,77,255,.3)}\nnav.bar button{background:none;color:var(--muted);display:flex;flex-direction:column;align-items:center;gap:3px;padding:8px 0;border-radius:14px;font-size:12px;font-weight:700}\nnav.bar .ic{width:24px;height:24px}\nnav.bar button[aria-selected=\"true\"]{background:#2b1fa3;color:#fff}\n/* compact, same density as the reference */\nbody{padding-left:6px;padding-right:6px}\n.wrap{zoom:.74;gap:9px}\n.box{padding:10px;border-radius:14px}\n.box.half{padding:9px}\nh2{font-size:16px;margin-bottom:7px;gap:7px}\n.ic{width:22px;height:22px}\n.sol{width:51px}\n.title h1{font-size:27px}\n.title p{font-size:17px;margin-top:2px}\n.shield{width:90px;font-size:13px}\n.shield svg{width:48px;height:48px}\n.search{height:43px;margin-bottom:8px;border-radius:12px}\n.search .ic{width:28px;height:28px}\n.search input{font-size:15px}\n.btn{min-height:40px;font-size:15px;border-radius:10px;padding:4px 8px}\n#discover{font-size:13px;gap:6px}\n.btn .ic{width:22px;height:22px}\n.av{width:92px;height:92px}\n.badge{width:34px;height:34px}\n.badge svg{width:19px}\n.tm h3{font-size:26px}\n.symrow{font-size:20px}\n.symrow .ic{width:22px;height:22px}\n.pill{font-size:15px;padding:3px 16px}\n.chg{font-size:21px;min-width:120px;padding:8px}\n.chg small{font-size:15px}\n.stats{margin-top:10px;padding-top:9px}\n.stats span{font-size:14px}\n.stats b{font-size:18px}\n.stats .ic{width:28px;height:28px}\n.chk.key{font-size:13.5px}\n.chk li{margin-bottom:6px}\n.chk .y em{background:#22c55e;border:0;color:#fff;width:20px;height:20px;font-size:12px}\n.risk{font-size:15px;padding:6px 4px}\n.price{font-size:19px}\n.pl{font-size:13px;margin-top:3px}\n.spark{height:70px}\n.ring{width:82px;height:82px}\n.ring div{inset:13px;font-size:13px}\n.lg{font-size:14px}\n.lg p{margin-bottom:3px}\n.okline{font-size:14px}\n.meter{height:21px;margin:7px 0}\n.meter div{font-size:14px}\n.sellst{font-size:15px}\n.botcard .bot{grid-template-columns:minmax(0,1fr) 178px;gap:10px}\n.bot h2{font-size:16px;margin-bottom:8px}\n.btn.sm{min-height:42px;font-size:15px}\n.bs{padding:8px;font-size:14px}\n.bs h3{font-size:15px;margin-bottom:4px}\n.bs p{font-size:14px;margin-bottom:2px}\n.bs b{font-size:15px}\n.foot{font-size:13.5px;padding:7px 10px;line-height:1.5}\n.foot i{width:32px;height:32px}\n.foot i svg{width:17px;height:17px}\n.title h1{font-size:25px}\n.av{width:84px;height:84px}\n.stats{margin-top:8px;padding-top:7px}\n.stats span{font-size:13px}\n.stats b{font-size:16px}\n.stats .ic{width:24px;height:24px}\n.spark{height:58px}\n#spark{background:linear-gradient(180deg,#0c4a3a,#0a2b2c);border-radius:8px;overflow:hidden}\n.pl{margin-top:2px}\n.price{font-size:18px}\n.ring{width:74px;height:74px}\n.ring div{inset:12px;font-size:12px}\n.lg{font-size:13px;line-height:1.2}\n.lg p{margin-bottom:2px}\n.chk li{margin-bottom:4px}\n.bs h3{font-size:14px}\n.bs p{font-size:13px;margin-bottom:1px}\n.bs b{font-size:14px}\n.btn.sm{min-height:38px}\n.foot{font-size:12.5px}\n.note,.hint,.extra,#liveOut,.trade,details,summary,.wallet,.wallet button{font-size:15px}\n.hl button{font-size:18px}\n.hl small,.hl .st{font-size:14px}\n.setrow{font-size:18px}\n.mini{height:46px;font-size:16px}\n.live .hint,.live .note{font-size:14px}\nnav.bar,.hl,.setrow{zoom:1}\n\n/* ---- exchange-style market card + server login ---- */\n.ld{display:inline-block;width:9px;height:9px;border-radius:50%;background:#22c55e;box-shadow:0 0 8px #22c55e;animation:ldp 1.2s infinite}\n@keyframes ldp{50%{opacity:.25}}\n.tfs{display:flex;gap:6px;margin-bottom:8px;direction:ltr}\n.tfs button{flex:1;min-width:0;height:42px;border-radius:9px;background:#14124a;border:1px solid var(--line);font-size:16px;font-weight:800;color:var(--muted)}\n.tfs button[aria-pressed=\"true\"]{background:#2b1fa3;color:#fff;border-color:#7c5cff}\n#chart{touch-action:pan-y;user-select:none;-webkit-user-select:none;direction:ltr;background:#050a22;border-radius:10px;border:1px solid rgba(124,92,255,.25);overflow:hidden;min-height:120px}\n#chart svg{display:block;width:100%;height:auto}\n.mk2{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px}\n.srv input{width:100%;height:46px;border-radius:10px;border:1px solid var(--line);background:#0b0a26;color:var(--text);padding:0 10px;font:inherit;font-size:16px;margin-top:8px;direction:ltr}\n.srv .btn{width:100%;margin-top:8px}\n.price{transition:color .2s,text-shadow .3s}\n.price.flu{color:#86efac;text-shadow:0 0 12px #22c55e}\n.price.fld{color:#fda4af;text-shadow:0 0 12px #f43f5e}\n#chartMarks{margin-top:10px;direction:rtl}\n.mk-h{font-size:15px;color:var(--muted);margin:2px 0 6px;font-weight:700}\n.mk-r{display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid rgba(124,92,255,.22);font-size:15px}\n.mk-b{width:30px;height:30px;border-radius:8px;display:grid;place-items:center;font-weight:900;font-size:16px;flex:none}\n.mk-b.b{background:#a3e635;color:#0b1a02}.mk-b.s{background:#f472b6;color:#fff}\n.mk-t{margin-inline-start:auto;font-size:14px;color:#e4e0ff;direction:ltr;text-align:end}\n\n/* iPhone Safari: float the tab bar above the address pill */\n@supports (-webkit-touch-callout:none){@media not all and (display-mode:standalone){\nnav.bar{-webkit-backdrop-filter:none!important;backdrop-filter:none!important;background:linear-gradient(to top,rgba(1,0,20,.96) 55%,rgba(1,0,20,0))!important;padding:14px 10px calc(84px + env(safe-area-inset-bottom))!important;pointer-events:none}\nnav.bar>div{pointer-events:auto}\nbody{padding-bottom:calc(190px + env(safe-area-inset-bottom))!important}\n.wl-toast{bottom:calc(210px + env(safe-area-inset-bottom))!important}\n}}\n</style>\n</head>\n<body data-tab=\"scan\">\n<main class=\"wrap\">\n  <header class=\"box full\">\n    <svg class=\"sol\" viewBox=\"0 0 52 40\" aria-hidden=\"true\"><defs><linearGradient id=\"g\" x1=\"0\" y1=\"1\" x2=\"1\" y2=\"0\"><stop offset=\"0\" stop-color=\"#9945ff\"/><stop offset=\"1\" stop-color=\"#14f195\"/></linearGradient></defs><path d=\"M10 2h40l-8 9H2z\" fill=\"url(#g)\"/><path d=\"M10 15h40l-8 9H2z\" fill=\"url(#g)\"/><path d=\"M2 28h40l8 9H10z\" fill=\"url(#g)\"/></svg>\n    <div class=\"title\"><h1>SOLANA <b>SMART BOT</b></h1><p>🚀 پشکنینی زیرەکی کۆینی سولانا</p><div id=\"liveClock\" dir=\"ltr\" aria-live=\"off\"></div></div>\n    <div class=\"shield\"><svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z\"/><path d=\"M8.5 12l2.5 2.5 4.5-5\"/></svg>ئامان و پاراستن</div>\n  </header>\n\n  <section class=\"box full\" data-t=\"scan\">\n    <label class=\"search\"><svg class=\"ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><circle cx=\"11\" cy=\"11\" r=\"7\"/><path d=\"M20 20l-3.5-3.5\"/></svg><input id=\"mint\" placeholder=\"ناوی کۆین یان ئادرس بنووسە...\" autocomplete=\"off\" autocapitalize=\"off\" spellcheck=\"false\" aria-label=\"ناوی کۆین یان ئادرس\"></label>\n    <div class=\"btns\">\n      <button id=\"scan\" class=\"btn blue\"><svg class=\"ic\" viewBox=\"0 0 24 24\" fill=\"currentColor\" stroke=\"none\" aria-hidden=\"true\"><path d=\"M13 2L4 14h6l-1 8 9-12h-6z\"/></svg>پشکنینی کۆین</button>\n      <button id=\"discover\" class=\"btn green\"><svg class=\"ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M20 11a8 8 0 0 0-14-4.5L4 9\"/><path d=\"M4 4v5h5\"/><path d=\"M4 13a8 8 0 0 0 14 4.5L20 15\"/><path d=\"M20 20v-5h-5\"/></svg>دۆزینەوەی خۆکاری کۆینە نوێیەکان</button>\n    </div>\n    <p id=\"status\" role=\"status\"></p>\n    <div id=\"found\"></div>\n  </section>\n\n  <section class=\"box full\" data-t=\"scan\">\n    <div class=\"tok\">\n      <div class=\"avw\"><div class=\"av\" id=\"av\">◎</div><span class=\"badge\"><svg viewBox=\"0 0 52 40\" aria-hidden=\"true\"><path d=\"M10 2h40l-8 9H2z\" fill=\"url(#g)\"/><path d=\"M10 15h40l-8 9H2z\" fill=\"url(#g)\"/><path d=\"M2 28h40l8 9H10z\" fill=\"url(#g)\"/></svg></span></div>\n      <div class=\"tm\">\n        <h3 id=\"name\">ناوی کۆین</h3>\n        <div class=\"symrow\"><span id=\"sym\">$TOKEN</span><button id=\"copyMint\" type=\"button\" aria-label=\"لەبەرگرتنەوەی ناونیشانی Mint\"><svg class=\"ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><rect x=\"9\" y=\"9\" width=\"11\" height=\"11\" rx=\"2\"/><path d=\"M5 15V6a2 2 0 0 1 2-2h9\"/></svg></button></div>\n        <span class=\"pill none\" id=\"pill\">چاوەڕێی پشکنین</span>\n      </div>\n      <div class=\"chg\" id=\"chg\">—<small>24h</small></div>\n    </div>\n    <div class=\"stats\">\n      <div><svg class=\"ic\" viewBox=\"0 0 24 24\" style=\"color:#60a5fa\" aria-hidden=\"true\"><circle cx=\"9\" cy=\"8\" r=\"3.5\"/><path d=\"M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6\"/><path d=\"M16 4.8a3.5 3.5 0 0 1 0 6.4\"/><path d=\"M18 14.3c2.2.7 3.5 2.6 3.5 5.7\"/></svg><span>خاوەنەکان</span><b id=\"sHold\">—</b></div>\n      <div><svg class=\"ic\" viewBox=\"0 0 24 24\" style=\"color:#a78bfa\" aria-hidden=\"true\"><path d=\"M4 8h15\"/><path d=\"M15 4l4 4-4 4\"/><path d=\"M20 16H5\"/><path d=\"M9 12l-4 4 4 4\"/></svg><span>کڕین / فرۆشتن</span><b id=\"sBs\">—</b></div>\n      <div><svg class=\"ic\" viewBox=\"0 0 24 24\" style=\"color:#38bdf8\" aria-hidden=\"true\"><path d=\"M5 20V12\"/><path d=\"M12 20V5\"/><path d=\"M19 20v-9\"/></svg><span>حجم 24h</span><b id=\"sVol\">—</b></div>\n      <div><svg class=\"ic\" viewBox=\"0 0 24 24\" style=\"color:#7dd3fc\" aria-hidden=\"true\"><path d=\"M6 3h12l4 6-10 12L2 9z\"/><path d=\"M2 9h20\"/></svg><span>لیکویدیتی</span><b id=\"sLiq\">—</b></div>\n    </div>\n    \n  </section>\n\n  <section class=\"box full\" data-t=\"scan\" id=\"mktBox\"><h2><svg class=\"ic\" viewBox=\"0 0 24 24\" style=\"color:#2dd4a0\" aria-hidden=\"true\"><path d=\"M3 17l6-6 4 4 8-8\"/><path d=\"M15 7h6v6\"/></svg>دۆخی بازاڕ <span class=\"ld\" id=\"liveDot\" title=\"LIVE\"></span><span id=\"mktClock\" dir=\"ltr\" style=\"margin-inline-start:auto;font-size:15px;font-weight:800;color:#c4b5fd;font-variant-numeric:tabular-nums\"></span></h2>\n    <div class=\"tfs\" id=\"tfs\" role=\"group\" aria-label=\"ماوەی چارت\"><button type=\"button\" data-tf=\"1m\" aria-pressed=\"false\">1m</button><button type=\"button\" data-tf=\"5m\" aria-pressed=\"true\">5m</button><button type=\"button\" data-tf=\"15m\" aria-pressed=\"false\">15m</button><button type=\"button\" data-tf=\"1h\" aria-pressed=\"false\">1h</button><button type=\"button\" data-tf=\"4h\" aria-pressed=\"false\">4h</button><button type=\"button\" data-tf=\"1d\" aria-pressed=\"false\">1D</button></div>\n    <div id=\"chart\"><p class=\"hint\" style=\"padding:14px\">چارتی شەمع دوای پشکنین دەردەکەوێت.</p></div>\n    <div id=\"chartMarks\"></div>\n        <div class=\"mk2\"><div class=\"pc\"><div class=\"pl\">نرخی ئێستا</div><div class=\"price\" id=\"price\">—</div></div><div class=\"mc\"><div class=\"pl\">Market Cap</div><div class=\"price\" id=\"mcap\" style=\"color:#fff\">—</div></div></div>\n  </section>\n\n  <section class=\"box half\" data-t=\"scan\"><h2><svg class=\"ic\" viewBox=\"0 0 24 24\" style=\"color:#fbbf24\" aria-hidden=\"true\"><circle cx=\"12\" cy=\"9\" r=\"6\"/><path d=\"M8.5 14.5L7 21l5-3 5 3-1.5-6.5\"/></svg>پشکنینی سەلامەتی</h2>\n    <ul class=\"chk key\" id=\"checks\"><li class=\"hint\">Mint Authority و Freeze Authority و RugCheck لێرە دەردەکەون.</li></ul>\n    <div id=\"riskPill\"></div>\n  </section>\n\n  <section class=\"box half\" data-t=\"scan\"><h2><svg class=\"ic\" viewBox=\"0 0 24 24\" style=\"color:#fbbf24\" aria-hidden=\"true\"><path d=\"M12 4l9 16H3z\"/><path d=\"M12 10v4\"/><path d=\"M12 17.5v.01\"/></svg>توانای فرۆشتن</h2>\n    <div id=\"sellBox\" class=\"hint\">توانای فرۆشتن دوای پشکنین.</div>\n  </section>\n\n  <section class=\"box full\" data-t=\"scan\"><h2><svg class=\"ic\" viewBox=\"0 0 24 24\" style=\"color:#60a5fa\" aria-hidden=\"true\"><circle cx=\"9\" cy=\"8\" r=\"3.5\"/><path d=\"M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6\"/><path d=\"M16 4.8a3.5 3.5 0 0 1 0 6.4\"/><path d=\"M18 14.3c2.2.7 3.5 2.6 3.5 5.7\"/></svg>دابەشبوونی خاوەنەکان</h2>\n    <div id=\"holdBox\" class=\"hint\">دابەشبوونی خاوەنەکان دوای پشکنین.</div>\n  </section>\n\n    <section class=\"box full\" data-t=\"scan\" style=\"order:3\"><details style=\"margin-top:0\"><summary>زانیاری سەرجەمی کۆین و هەموو پشکنینەکان</summary><div id=\"info\"><p>دوای پشکنین دەردەکەوێت.</p></div></details></section>\n\n  <section class=\"box full botcard\">\n    <div class=\"bot\">\n      <div class=\"ctl\">\n        <h2><svg class=\"ic\" viewBox=\"0 0 24 24\" style=\"color:#a78bfa;width:23px;height:23px\" aria-hidden=\"true\"><rect x=\"4\" y=\"8\" width=\"16\" height=\"12\" rx=\"3\"/><path d=\"M12 4v4\"/><circle cx=\"12\" cy=\"3.5\" r=\"1\"/><circle cx=\"9\" cy=\"14\" r=\"1.2\"/><circle cx=\"15\" cy=\"14\" r=\"1.2\"/><path d=\"M2 13v3\"/><path d=\"M22 13v3\"/></svg>ڕۆبۆتی ئۆتۆماتیکی</h2>\n        <div class=\"btns2\">\n          <button id=\"botStop\" class=\"btn red sm\"><svg class=\"ic\" viewBox=\"0 0 24 24\" fill=\"currentColor\" stroke=\"none\" aria-hidden=\"true\"><path d=\"M7 5h4v14H7zM13 5h4v14h-4z\"/></svg>ڕاوەستاندن</button>\n          <button id=\"botStart\" class=\"btn green sm\"><svg class=\"ic\" viewBox=\"0 0 24 24\" fill=\"currentColor\" stroke=\"none\" aria-hidden=\"true\"><path d=\"M7 4.5v15l12-7.5z\"/></svg>دەستپێکردنەوە</button>\n        </div>\n      </div>\n      <div class=\"bs\"><h3><svg class=\"ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M8 21h8\"/><path d=\"M12 17v4\"/><path d=\"M7 4h10v5a5 5 0 0 1-10 0z\"/><path d=\"M17 5h3v2a3 3 0 0 1-3 3\"/><path d=\"M7 5H4v2a3 3 0 0 0 3 3\"/></svg>ئاماری بۆت</h3>\n        <p><span>قازانج:</span><b class=\"good\" id=\"pProfit\">$0.00</b></p>\n        <p><span>زیان:</span><b class=\"bad\" id=\"pLoss\">$0.00</b></p>\n        <p><span>کڕینەکان:</span><b id=\"pTotal\">0</b></p></div>\n    </div>\n    <p class=\"extra\">باڵانسی خەیاڵی: <b id=\"pBal\">$100.00</b> · کراوە / داخراو: <b id=\"pCount\">0 / 0</b> · ڕێژەی بردن: <b id=\"pWin\">0%</b><br>کاتێک بۆتەکە چالاکە، هەر کۆینێک بپشکنیت و هەموو پشکنینەکان تێپەڕێنێت، بە $5ـی خەیاڵی دەیکڕێت. فرۆشتنی خۆکار: +٥٠٪ / −٢٠٪ / Trailing Stop.</p>\n    <div id=\"trades\"></div>\n  </section>\n\n  <section class=\"box full srv\" data-t=\"bot\" id=\"srvBox\"><h2><svg class=\"ic\" viewBox=\"0 0 24 24\" style=\"color:#4ade80\" aria-hidden=\"true\"><rect x=\"3\" y=\"4\" width=\"18\" height=\"6\" rx=\"2\"/><rect x=\"3\" y=\"14\" width=\"18\" height=\"6\" rx=\"2\"/><path d=\"M7 7h.01M7 17h.01\"/></svg>بۆتی سێرڤەر (بەردەوام)</h2>\n    <p class=\"hint\" id=\"srvHint\">بۆ ئەوەی بۆت دوای ڕیفرێش و دەرچوون لە سایت بەردەوام کار بکات، بە وشەی نهێنی خاوەنەکە بچۆ ژوورەوە. دوای ئەوە دوگمەکانی ڕاگرتن و دەستپێکردن بۆتی سێرڤەر کۆنترۆڵ دەکەن.</p>\n    <div id=\"srvLogin\"><input id=\"srvPw\" type=\"password\" placeholder=\"وشەی نهێنی\" autocomplete=\"current-password\"><input id=\"srvCode\" inputmode=\"numeric\" maxlength=\"12\" placeholder=\"کۆدی Authenticator\" autocomplete=\"one-time-code\" hidden><button id=\"srvBtn\" class=\"btn blue\" type=\"button\">چوونەژوورەوە</button></div>\n    <div id=\"srvOn\" hidden><p id=\"srvInfo\" class=\"note\"></p><button id=\"srvOut\" class=\"mini\" type=\"button\" style=\"margin-top:8px\">دەرچوون</button></div>\n    <p id=\"srvMsg\" class=\"note\" role=\"status\" style=\"margin-top:6px\"></p>\n  </section>\n\n  <section class=\"box full live\" data-t=\"bot\"><h2><svg class=\"ic\" viewBox=\"0 0 24 24\" style=\"color:#fb7185\" aria-hidden=\"true\"><path d=\"M12 4l9 16H3z\"/><path d=\"M12 10v4\"/><path d=\"M12 17.5v.01\"/></svg>کڕین و فرۆشتنی ڕاستەقینە (Mainnet)</h2>\n    <p class=\"hint\">پارەی ڕاستەقینە بەکاردێت. پێویستە Phantom ببەستیتەوە (لە بەشی ڕێکخستن)؛ هەر مامەڵەیەک تۆ خۆت لە Phantom واژۆی دەکەیت و ئەم ماڵپەڕە هیچ کلیلێکت نابینێت. کڕین تەنها بۆ ئەو کۆینانەیە کە هەموو پشکنینەکان تێدەپەڕێنن.</p>\n    <div id=\"mnChk\" class=\"ck\"></div>\n    <div class=\"row\"><span class=\"note\">بڕی کڕین:</span>\n      <select id=\"liveAmt\" aria-label=\"بڕی کڕین\"><option value=\"0.01\">0.01 SOL</option><option value=\"0.05\" selected>0.05 SOL</option><option value=\"0.1\">0.1 SOL</option><option value=\"0.25\">0.25 SOL</option></select>\n      <span class=\"note\">Slippage: 3٪</span></div>\n    <label class=\"chk2\"><input type=\"checkbox\" id=\"liveRisk\"><span>دەزانم پشکنینەکان گەرەنتی نین و دەکرێت هەموو ئەو پارەیە لەدەست بدەم کە دەیکڕم.</span></label>\n    <div class=\"btns\" style=\"grid-template-columns:1fr 1fr\"><button id=\"liveBuy\" class=\"btn green\" disabled>کڕینی ڕاستەقینە</button><button id=\"liveSell\" class=\"btn red\" disabled>فرۆشتنی هەموو</button></div>\n    <div id=\"liveOut\" role=\"status\"></div>\n  </section>\n\n  <section class=\"box full\" data-t=\"hist\">\n    <h2><svg class=\"ic\" viewBox=\"0 0 24 24\" style=\"color:#a78bfa\" aria-hidden=\"true\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 7v5l3 2\"/></svg>مێژووی پشکنینەکان</h2>\n    <div class=\"hsum\" id=\"histSum\"></div>\n    <ul class=\"hl\" id=\"histList\"></ul>\n  </section>\n\n  <section class=\"box full stg\" data-t=\"set\">\n    <div class=\"stg-h\"><svg class=\"ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M4 7h10M18 7h2M4 17h2M10 17h10\"/><circle cx=\"16\" cy=\"7\" r=\"2\"/><circle cx=\"8\" cy=\"17\" r=\"2\"/></svg><div><h2>ڕێکخستن</h2><small>کۆنترۆڵی بەرنامە، هەژمار و وۆڵێت</small></div></div>\n\n    <div class=\"stg-t\">گشتی</div>\n    <div class=\"stg-g\">\n      <div class=\"setrow\"><i class=\"ti b\"><svg class=\"ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M12 8v4l3 2\"/><circle cx=\"12\" cy=\"12\" r=\"9\"/></svg></i><span class=\"tx\"><b>پاشەکەوتکردنی مێژوو</b><small>پشکنینەکانت لەسەر ئەم ئامێرە دەمێننەوە</small></span><button class=\"sw\" id=\"swHist\" aria-pressed=\"true\" aria-label=\"پاشەکەوتکردنی مێژوو\"></button></div>\n      <div class=\"setrow\"><i class=\"ti o\"><svg class=\"ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13\"/></svg></i><span class=\"tx\"><b>سڕینەوەی مێژووی پشکنین</b><small>هەموو تۆمارەکانی مێژوو دەسڕێتەوە</small></span><button class=\"mini dng\" id=\"clearHist\">سڕینەوە</button></div>\n      <div class=\"setrow\"><i class=\"ti r\"><svg class=\"ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M4 12a8 8 0 1 0 3-6.2M4 4v4h4\"/></svg></i><span class=\"tx\"><b>ڕێسێتی بۆتی خەیاڵی</b><small>باڵانس دەگەڕێتەوە بۆ $100 و مامەڵەکان دەسڕێنەوە</small></span><button class=\"mini dng\" id=\"paperReset\">ڕێسێت</button></div>\n    </div>\n\n    <div class=\"stg-t\">هەژمار و سێرڤەر</div>\n    <div class=\"stg-g\">\n      <div class=\"setrow\"><i class=\"ti g\" id=\"sessDot\"><svg class=\"ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><rect x=\"3\" y=\"4\" width=\"18\" height=\"6\" rx=\"2\"/><rect x=\"3\" y=\"14\" width=\"18\" height=\"6\" rx=\"2\"/></svg></i><span class=\"tx\"><b>دۆخی سێشن</b><small id=\"sessTxt\">—</small></span><button class=\"mini\" id=\"sessBtn\">—</button></div>\n    </div>\n\n    <div class=\"stg-t\">وۆڵێتی Phantom</div>\n    <div class=\"wcard\">\n      <div class=\"wtop\"><span class=\"wd\" id=\"wDot\"></span><span id=\"wInfo\" class=\"note\">Phantom نەبەستراوە. ئەگەر دوگمەکە ئەپەکە نەکردەوە، لینکی ئەم لاپەڕەیە لە براوزەری ناو Phantom (🌐) بکەرەوە.</span></div>\n      <div id=\"wBal\" class=\"wbig\"></div><div id=\"wHint\" class=\"note\" style=\"text-align:center\"></div>\n      <button id=\"wBtn\" class=\"wcon\">بەستنەوەی Phantom</button>\n      <div class=\"wsep\"><span>یان تەنها ببینە</span></div>\n      <div style=\"display:flex;gap:6px;direction:ltr\"><input id=\"wAddr\" placeholder=\"Public address ...\" autocomplete=\"off\" autocapitalize=\"off\" spellcheck=\"false\" style=\"flex:1;min-width:0;height:44px;border-radius:12px;border:1px solid var(--line);background:#0b0a26;color:var(--text);padding:0 12px;font:inherit;font-size:12px\"><button id=\"wView\" style=\"height:44px;padding:0 14px;border-radius:12px;background:#252058;border:1px solid var(--line);font-size:13px;font-weight:800\">باڵانس</button></div>\n      <p class=\"note\" style=\"margin-top:8px\">بۆ تەنها بینینی باڵانس ناونیشانی گشتی (Public Address) دابنێ؛ پێویست بە بەستنەوە نییە. هەرگیز Seed Phrase مەنووسە.</p>\n    </div>\n\n    <div class=\"stg-t\">یاساکانی بۆتی خەیاڵی</div>\n    <div class=\"chips\"><span>کڕین <b>$5</b></span><span>قازانج <b class=\"good\">+٥٠٪</b></span><span>زیان <b class=\"bad\">−٢٠٪</b></span><span><b>Trailing Stop</b></span></div>\n\n    <div class=\"stg-t\">ئاسایش</div>\n    <div class=\"stg-g\">\n      <div class=\"setrow\"><i class=\"ti g\"><svg class=\"ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z\"/><path d=\"M9 12l2 2 4-4\"/></svg></i><span class=\"tx\"><b>کلیلەکانت هەرگیز نایەن</b><small>هەموو مامەڵەیەک لە Phantom واژۆ دەکرێت؛ ئەم ماڵپەڕە Seed Phrase نابینێت</small></span></div>\n    </div>\n  </section>\n</main>\n\n<nav class=\"bar\" aria-label=\"بەشەکان\"><div role=\"tablist\">\n  <button role=\"tab\" data-go=\"scan\" aria-selected=\"true\"><svg class=\"ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><circle cx=\"11\" cy=\"11\" r=\"7\"/><path d=\"M20 20l-3.5-3.5\"/></svg>پشکنین</button>\n  <button role=\"tab\" data-go=\"bot\" aria-selected=\"false\"><svg class=\"ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><rect x=\"4\" y=\"8\" width=\"16\" height=\"12\" rx=\"3\"/><path d=\"M12 4v4\"/><circle cx=\"9\" cy=\"14\" r=\"1.2\"/><circle cx=\"15\" cy=\"14\" r=\"1.2\"/></svg>بۆت</button>\n  <button role=\"tab\" data-go=\"hist\" aria-selected=\"false\"><svg class=\"ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 7v5l3 2\"/></svg>مێژوو</button>\n  <button role=\"tab\" data-go=\"set\" aria-selected=\"false\"><svg class=\"ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M4 7h10M18 7h2M4 17h2M10 17h10\"/><circle cx=\"16\" cy=\"7\" r=\"2\"/><circle cx=\"8\" cy=\"17\" r=\"2\"/></svg>ڕێکخستن</button>\n</div></nav>\n\n<script>\n/* compatibility for older iPhones/Safari (iOS 14-15) */\nif(typeof AbortSignal!==\"undefined\"&&!AbortSignal.timeout){AbortSignal.timeout=function(ms){var c=new AbortController();setTimeout(function(){c.abort()},ms);return c.signal}}\nwindow.addEventListener(\"error\",function(e){var s=document.getElementById(\"status\");if(s)s.textContent=\"هەڵە: \"+(e.message||\"نەزانراو\")});\nwindow.addEventListener(\"unhandledrejection\",function(e){var s=document.getElementById(\"status\");if(s)s.textContent=\"هەڵە: \"+((e.reason&&e.reason.message)||e.reason||\"نەزانراو\")});\nconst RPCS=[\"https://solana-rpc.publicnode.com\",\"https://solana.drpc.org\"];\nconst RISKY={6:\"دۆخی بنەڕەتی هەژمار\",9:\"نەگواستراوە\",12:\"دەسەڵاتی هەمیشەیی\",14:\"Transfer Hook\",26:\"توانای وەستاندن\"};\nconst $=id=>document.getElementById(id);\nconst esc=s=>String(s??\"\").replace(/[&<>\"']/g,c=>({\"&\":\"&amp;\",\"<\":\"&lt;\",\">\":\"&gt;\",'\"':\"&quot;\",\"'\":\"&#39;\"}[c]));\nconst ltr=s=>`<bdi dir=\"ltr\">${s}</bdi>`;\nconst usd=v=>Number(v)>0?\"$\"+Number(v).toLocaleString(\"en-US\",{maximumFractionDigits:Number(v)<1?9:0}):\"—\";\nconst usd2=v=>Number.isFinite(Number(v))?\"$\"+Number(v).toLocaleString(\"en-US\",{minimumFractionDigits:2,maximumFractionDigits:2}):\"—\";\nconst fmtPrice=v=>!(v>0)?\"—\":\"$\"+(v>=1?v.toLocaleString(\"en-US\",{maximumFractionDigits:4}):v>=0.01?v.toFixed(6):v.toFixed(9));\nconst pct=v=>Number.isFinite(v)?v.toFixed(2)+\"%\":\"—\";\nconst CHECK_SVG='<svg class=\"ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M5 12.5l4.5 4.5L19 7\"/></svg>';\nlet last=null,foundNote=\"\";\nlet TOKEN=\"\";try{TOKEN=localStorage.getItem(\"ssb_token\")||\"\"}catch(e){}\nlet MFA=\"\",livePx={},restoring=false;\n\n/* ---- tabs ---- */\nfunction goTab(t){\n  document.body.dataset.tab=t;try{localStorage.setItem(\"ssb_tab\",t)}catch(e){}\n  document.querySelectorAll(\"nav.bar button\").forEach(b=>b.setAttribute(\"aria-selected\",b.dataset.go===t));\n  if(t===\"hist\")renderHist();\n  window.scrollTo(0,0);\n}\ndocument.querySelectorAll(\"nav.bar button\").forEach(b=>b.onclick=()=>goTab(b.dataset.go));\n\n/* ---- scan history (stored in this browser only) ---- */\nlet H={on:true,items:[]};\ntry{const s=JSON.parse(localStorage.getItem(\"ssb_hist\")||\"null\");if(s&&Array.isArray(s.items))H=s}catch(e){}\nconst saveH=()=>{try{localStorage.setItem(\"ssb_hist\",JSON.stringify(H))}catch(e){}};\nfunction pushHist(it){\n  if(!H.on)return;\n  H.items=[it,...H.items.filter(x=>x.mint!==it.mint)].slice(0,30);\n  saveH();\n}\nfunction renderHist(){\n  const el=$(\"histList\"),sm=$(\"histSum\");\n  if(sm){const ok=H.items.filter(x=>x.ok).length;sm.innerHTML=H.items.length?`<span>کۆی گشتی <b>${H.items.length}</b></span><span class=\"g\">سەلامەت <b>${ok}</b></span><span class=\"r\">مەترسیدار <b>${H.items.length-ok}</b></span>`:\"\"}\n  if(!H.items.length){el.innerHTML='<li class=\"hint hempty\"><b>هێشتا هیچ پشکنینێک نییە</b><br>لە بەشی «پشکنین» ناوی کۆین یان ناونیشانەکەی بنووسە.</li>';return}\n  el.innerHTML=H.items.map((x,i)=>`<li class=\"${x.ok?\"ok\":\"no\"}\"><button data-i=\"${i}\"><i class=\"av\">${esc(String(x.symbol||x.name||\"?\").replace(/^\\$/,\"\")[0]||\"?\")}</i><span class=\"nm\"><b>${esc(x.name)} <bdi dir=\"ltr\">${esc(x.symbol?\"$\"+x.symbol:\"\")}</bdi></b><small>${esc(x.mint.slice(0,6))}…${esc(x.mint.slice(-4))} · ${esc(x.time)}</small></span><span class=\"st ${x.ok?\"ok\":\"no\"}\">${x.ok?\"سەلامەت\":\"مەترسیدار\"}</span></button></li>`).join(\"\");\n}\n$(\"histList\").onclick=e=>{\n  const b=e.target.closest(\"button[data-i]\");if(!b)return;\n  const it=H.items[b.dataset.i];if(!it)return;\n  $(\"mint\").value=it.mint;goTab(\"scan\");scan();\n};\n$(\"swHist\").onclick=()=>{H.on=!H.on;$(\"swHist\").setAttribute(\"aria-pressed\",H.on);saveH()};\n$(\"clearHist\").onclick=()=>{if(confirm(\"هەموو مێژووی پشکنین دەسڕدرێتەوە؟\")){H.items=[];saveH();renderHist()}};\n$(\"swHist\").setAttribute(\"aria-pressed\",H.on);\n\nasync function getJSON(url,opt={}){\n  const r=await fetch(url,{...opt,signal:AbortSignal.timeout(12000)});\n  if(!r.ok)throw new Error(\"HTTP \"+r.status);\n  return r.json();\n}\nasync function rpc(method,params){\n  let err;\n  for(const u of RPCS){\n    try{\n      const j=await getJSON(u,{method:\"POST\",headers:{\"Content-Type\":\"application/json\"},body:JSON.stringify({jsonrpc:\"2.0\",id:1,method,params})});\n      if(j.error)throw new Error(j.error.message);\n      return j.result;\n    }catch(e){err=e}\n  }\n  throw err;\n}\nfunction readMint(b64){\n  const b=Uint8Array.from(atob(b64),c=>c.charCodeAt(0));\n  const u32=i=>(b[i]|b[i+1]<<8|b[i+2]<<16|b[i+3]<<24)>>>0;\n  const o={mint:u32(0)===1,freeze:u32(46)===1,ext:[],decimals:b[44]};\n  for(let p=166;p+4<=b.length;){const t=b[p]|b[p+1]<<8,l=b[p+2]|b[p+3]<<8;if(!t&&!l)break;o.ext.push(t);p+=4+l}\n  return o;\n}\nfunction status(t){$(\"status\").textContent=t}\n\n/* the box accepts a Mint address or a coin name (name search uses DexScreener) */\nasync function resolveInput(){\n  foundNote=\"\";\n  const raw=$(\"mint\").value.trim();\n  if(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(raw))return raw;\n  if(raw.length<2){status(\"ناوی کۆین یان ناونیشانی Mint بنووسە.\");return null}\n  status(\"بە ناو دەگەڕێت…\");\n  const d=await getJSON(\"https://api.dexscreener.com/latest/dex/search?q=\"+encodeURIComponent(raw));\n  const pair=(d.pairs||[]).filter(p=>p.chainId===\"solana\"&&p.baseToken?.address).sort((a,b)=>(b.liquidity?.usd||0)-(a.liquidity?.usd||0))[0];\n  if(!pair){status(\"هیچ کۆینێکی Solana بەم ناوە نەدۆزرایەوە.\");return null}\n  $(\"mint\").value=pair.baseToken.address;\n  foundNote=\"دۆزرایەوە: \"+pair.baseToken.name+\" ($\"+pair.baseToken.symbol+\") — دڵنیابە ئەمە ئەو کۆینەیە کە دەتەوێت.\";\n  return pair.baseToken.address;\n}\n\n/* price trend: rebuilt from DexScreener's 24h / 6h / 1h / 5m price changes */\nfunction sparkSvg(price,pc){\n  const pts=[pc.h24,pc.h6,pc.h1,pc.m5].map(Number).filter(v=>Number.isFinite(v)&&v>-99.9);\n  if(!(price>0)||!pts.length)return null;\n  const vals=pts.map(v=>price/(1+v/100));vals.push(price);\n  const W=160,H=66,pad=7,mn=Math.min(...vals),mx=Math.max(...vals),rg=mx-mn||1;\n  const xy=vals.map((v,i)=>[(i*W/(vals.length-1)).toFixed(1),(H-pad-(v-mn)/rg*(H-2*pad)).toFixed(1)]);\n  const line=xy.map(p=>p.join(\",\")).join(\" \"),col=vals[vals.length-1]>=vals[0]?\"#2dd4a0\":\"#fb7185\";\n  return `<svg class=\"spark\" viewBox=\"0 0 ${W} ${H}\" preserveAspectRatio=\"none\" role=\"img\" aria-label=\"هێڵکاری نرخ\"><defs><linearGradient id=\"sg\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"${col}\" stop-opacity=\".38\"/><stop offset=\"1\" stop-color=\"${col}\" stop-opacity=\"0\"/></linearGradient></defs><polygon points=\"0,${H} ${line} ${W},${H}\" fill=\"url(#sg)\"/><polyline points=\"${line}\" fill=\"none\" stroke=\"${col}\" stroke-width=\"2.2\" stroke-linejoin=\"round\" stroke-linecap=\"round\" vector-effect=\"non-scaling-stroke\"/></svg>`;\n}\n\nasync function scan(){\n  $(\"scan\").disabled=true;\n  try{\n    const mint=await resolveInput();\n    if(!mint)return;\n    status(\"پشکنین دەکرێت…\");\n    const [dex,rug,acc,largest,supply]=await Promise.allSettled([\n      getJSON(\"https://api.dexscreener.com/latest/dex/tokens/\"+mint),\n      getJSON(\"https://api.rugcheck.xyz/v1/tokens/\"+mint+\"/report\"),\n      rpc(\"getAccountInfo\",[mint,{encoding:\"base64\"}]),\n      rpc(\"getTokenLargestAccounts\",[mint]),\n      rpc(\"getTokenSupply\",[mint])\n    ]);\n    const m=(dex.value?.pairs||[]).filter(p=>p.chainId===\"solana\").sort((a,b)=>(b.liquidity?.usd||0)-(a.liquidity?.usd||0))[0];\n    const r=rug.value;\n    const info=acc.value?.value?.data?.[0]?readMint(acc.value.value.data[0]):null;\n    const total=Number(supply.value?.value?.amount);\n    let hs=(largest.value?.value||[]).slice(0,10).map(x=>({a:x.address,p:Number(x.amount)/total*100})).filter(x=>Number.isFinite(x.p));\n    if(!hs.length&&Array.isArray(r?.topHolders))hs=r.topHolders.slice(0,10).map(x=>({a:x.address,p:Number(x.pct)}));\n    const top1=hs.length?Math.max(...hs.map(x=>x.p)):NaN;\n    const top10=hs.reduce((s,x)=>s+x.p,0);\n    const liq=Number(m?.liquidity?.usd||0),vol=Number(m?.volume?.h24||0);\n    const buys=Number(m?.txns?.h24?.buys||0),sells=Number(m?.txns?.h24?.sells||0);\n    const score=Number(r?.score);\n    const risky=(info?.ext||[]).filter(t=>RISKY[t]);\n    const price=Number(m?.priceUsd||0);\n    const checks=[\n      [!!m&&price>0,\"بازاڕی Solana دۆزرایەوە\",\"هیچ بازاڕێکی Solana یان نرخێک نەدۆزرایەوە\"],\n      [liq>=10000,\"لیکوییدیتی \"+ltr(usd(liq)),\"لیکوییدیتی کەمترە لە \"+ltr(\"$10,000\")+\" (\"+ltr(usd(liq))+\")\"],\n      [vol>=1000,\"قەبارەی 24h \"+ltr(usd(vol)),\"قەبارەی 24h کەمترە لە \"+ltr(\"$1,000\")],\n      [sells>0,\"فرۆشتن تۆمار کراوە (\"+sells+\")\",\"هیچ فرۆشتنێک لە 24h دا نییە\"],\n      [!!info&&!info.mint,ltr(\"Mint Authority: Disabled\"),info?\"Mint Authority چالاکە؛ دەتوانرێت کۆینی زیاتر دروست بکرێت\":\"دۆخی Mint نەخوێندرایەوە\"],\n      [!!info&&!info.freeze,ltr(\"Freeze Authority: Disabled\"),info?\"Freeze Authority چالاکە؛ دەتوانرێت کۆینەکەت بەستێنرێت\":\"دۆخی Freeze نەخوێندرایەوە\"],\n      [top1<=30,\"گەورەترین خاوەن \"+ltr(pct(top1)),hs.length?\"گەورەترین خاوەن \"+ltr(pct(top1))+\" ی هەیە (زیاتر لە ٣٠٪)\":\"داتای خاوەنەکان نییە\"],\n      [hs.length>0&&top10<=50,\"١٠ خاوەنی گەورە \"+ltr(pct(top10)),hs.length?\"١٠ خاوەنی گەورە \"+ltr(pct(top10))+\" یان هەیە (زیاتر لە ٥٠٪)\":\"داتای خاوەنەکان نییە\"],\n      [Number.isFinite(score)&&score<=2500,ltr(\"RugCheck Score: \"+score+\" / 10000\"),Number.isFinite(score)?ltr(\"RugCheck Score: \"+score+\" / 10000\")+\" (بەرزە)\":\"RugCheck وەڵامی نەدایەوە\"],\n      [!risky.length,\"هیچ Extension ـێکی مەترسیدار نییە\",\"Extension ـی مەترسیدار: \"+risky.map(t=>RISKY[t]).join(\"، \")]\n    ];\n    const failed=checks.filter(c=>!c[0]).length,ok=failed===0;\n\n    /* token card */\n    $(\"av\").innerHTML=m?.info?.imageUrl?`<img alt=\"\" referrerpolicy=\"no-referrer\" src=\"${esc(m.info.imageUrl)}\">`:\"◎\";\n    $(\"name\").textContent=m?.baseToken?.name||\"کۆینی نەناسراو\";\n    $(\"sym\").textContent=\"$\"+(m?.baseToken?.symbol||\"---\");\n    $(\"pill\").className=\"pill \"+(ok?\"ok\":\"no\");\n    $(\"pill\").textContent=ok?\"✓ سەلامەتی باش\":\"✕ مەترسی بەرز — مەکڕە (\"+failed+\"/\"+checks.length+\")\";\n    const ch=Number(m?.priceChange?.h24);\n    $(\"chg\").className=\"chg\"+(ch<0?\" neg\":\"\");\n    $(\"chg\").innerHTML=Number.isFinite(ch)?(ch>=0?\"↑ +\":\"↓ \")+ch.toFixed(2)+\"%<small>24h</small>\":\"—<small>24h</small>\";\n    const holders=Number(r?.totalHolders);\n    $(\"sHold\").textContent=Number.isFinite(holders)&&holders>0?holders.toLocaleString(\"en-US\"):(hs.length?hs.length+\" / 20\":\"—\");\n    $(\"sBs\").textContent=buys+\" / \"+sells;\n    $(\"sVol\").textContent=usd2(vol);\n    $(\"sLiq\").textContent=usd2(liq);$(\"sLiq\").className=liq<10000?\"bad\":\"\";\n\n    /* all details + every check */\n    const pc=m?.priceChange||{};\n    const row=([y,a,b])=>`<li class=\"${y?\"y\":\"n\"}\"><em>${y?\"✓\":\"✕\"}</em><span>${y?a:b}</span></li>`;\n    $(\"info\").innerHTML=[\n      [\"Mint\",esc(mint)],[\"Decimals\",info?info.decimals:\"—\"],[\"Supply\",esc(supply.value?.value?.uiAmountString||\"—\")],\n      [\"RugCheck\",Number.isFinite(score)?score:\"—\"],[\"DEX\",esc(m?.dexId||\"—\")],\n      [\"گۆڕانی نرخ\",[[\"5m\",pc.m5],[\"1h\",pc.h1],[\"6h\",pc.h6],[\"24h\",pc.h24]].filter(x=>Number.isFinite(Number(x[1]))).map(([l,v])=>l+\" \"+(Number(v)>0?\"+\":\"\")+Number(v).toFixed(1)+\"%\").join(\" · \")||\"—\"],\n      [\"تەمەنی Pair\",m?.pairCreatedAt?new Date(m.pairCreatedAt).toLocaleString(\"en-GB\"):\"—\"]\n    ].map(([k,v])=>`<p><b>${k}:</b> ${ltr(v)}</p>`).join(\"\")+`<h4>هەموو پشکنینەکان</h4><ul class=\"chk\" style=\"margin-top:8px\">${checks.map(row).join(\"\")}</ul><p>هەندێک لە هەژمارە گەورەکانی خاوەنەکان دەکرێت هی Pool ی لیکوییدیتی بن، نەک کەسێک.</p>`;\n\n    /* safety card: the three key checks + risk pill */\n    const KEY=[4,5,8];\n    $(\"checks\").innerHTML=KEY.map(i=>row(checks[i])).join(\"\");\n    const rk=failed===0?[\"ok\",\"خەتەری زۆر کەم\"]:failed<=2?[\"warn\",\"خەتەری مام‌ناوەند\"]:[\"no\",\"خەتەری بەرز\"];\n    $(\"riskPill\").innerHTML=`<div class=\"risk ${rk[0]}\">${rk[1]}</div>`;\n\n    /* market card */\n    initChart(m,pc,price,mint);\n    $(\"price\").className=\"price\"+(ch<0?\" neg\":\"\");\n    $(\"price\").textContent=fmtPrice(price)+(Number.isFinite(ch)?(ch>=0?\" ▲\":\" ▼\"):\"\");\n    const mcN=Number(m?.marketCap||0),fdN=Number(m?.fdv||0),mv=mcN>0?mcN:fdN;\n    const compact=v=>v>=1e9?(v/1e9).toFixed(2)+\"B\":v>=1e6?(v/1e6).toFixed(2)+\"M\":v>=1e3?(v/1e3).toFixed(1)+\"K\":v.toFixed(0);\n    $(\"mcap\").textContent=mv>0?\"$\"+compact(mv)+(mcN>0?\"\":\" (FDV)\"):\"—\";\n\n    /* holders card */\n    if(hs.length){\n      const cols=[\"#8b5cf6\",\"#3b82f6\",\"#f59e0b\",\"#22c55e\",\"#94a3b8\"];\n      const top5=hs.slice().sort((a,b)=>b.p-a.p).slice(0,5);\n      let acc2=0;const stops=top5.map((x,i)=>{const s=Math.min(100,acc2);acc2+=x.p;return cols[i]+\" \"+s+\"% \"+Math.min(100,acc2)+\"%\"});\n      stops.push(\"#2b2766 \"+Math.min(100,acc2)+\"% 100%\");\n      $(\"holdBox\").innerHTML=`<div class=\"don\"><div class=\"ring\" style=\"background:conic-gradient(${stops.join(\",\")})\"><div>${pct(top5[0].p)}</div></div><div class=\"lg\">${top5.map((x,i)=>`<p><i style=\"background:${cols[i]}\"></i>Top ${i+1}<b>${pct(x.p)}</b></p>`).join(\"\")}</div></div>`;\n    }else $(\"holdBox\").textContent=\"داتای خاوەنەکان بەردەست نییە.\";\n\n    /* sell-ability card: simple score from market data (not a guarantee) */\n    const sellChecks=[sells>0,liq>=10000,!!info&&!info.freeze,!risky.length,sells<=buys*3];\n    const sc=Math.round(sellChecks.filter(Boolean).length/sellChecks.length*100);\n    const lv=sc>=100?[\"ok\",\"فرۆشتن بە ئاسانی دەکرێت\",\"باش\"]:sc>=60?[\"warn\",\"فرۆشتن دەکرێت، بەڵام ئاگاداربە\",\"مام‌ناوەند\"]:[\"no\",\"فرۆشتن مەترسیدارە\",\"مەترسیدار\"];\n    const stc=lv[0]===\"ok\"?\"good\":lv[0]===\"warn\"?\"\":\"bad\";\n    $(\"sellBox\").innerHTML=`<div class=\"okline ${lv[0]}\">${CHECK_SVG}<span>${lv[1]}</span></div><div class=\"meter\"><div class=\"${lv[0]===\"ok\"?\"\":lv[0]}\" style=\"width:${Math.max(sc,14)}%\">${ltr(sc+\"%\")}</div></div><div class=\"sellst\">سەلامەتی فرۆشتن: <b class=\"${stc}\" ${lv[0]===\"warn\"?'style=\"color:#fbbf24\"':\"\"}>${lv[2]}</b></div><div class=\"tiny\">هەڵسەنگاندنێکی ئەندازەییە لە داتای بازاڕ؛ گەرەنتی نییە.</div>`;\n\n    last={ok,mint,price,decimals:info?info.decimals:null,name:m?.baseToken?.name||\"?\",symbol:m?.baseToken?.symbol||\"\"};updateLive();\n    try{localStorage.setItem(\"ssb_last\",mint)}catch(e){}pushHist({mint,name:last.name,symbol:last.symbol,ok,time:new Date().toLocaleString(\"en-GB\",{day:\"2-digit\",month:\"2-digit\",hour:\"2-digit\",minute:\"2-digit\"})});\n    if(autoOn&&ok&&!TOKEN&&!restoring)paperBuyNow();\n    status(\"پشکنین تەواو بوو.\"+(foundNote?\" \"+foundNote:\"\"));\n  }catch(e){status(\"پشکنین شکستی هێنا: \"+e.message+\". دووبارە هەوڵ بدە.\")}\n  finally{$(\"scan\").disabled=false}\n}\n\n/* ---- safe-only discovery ----\n   quickCheck uses exactly the same 10 safety checks as scan(); discover() lists only coins that pass all of them. */\nconst safeCache=new Map();\nasync function quickCheck(mint){\n  const [dex,rug,acc,largest,supply]=await Promise.allSettled([\n    getJSON(\"https://api.dexscreener.com/latest/dex/tokens/\"+mint),\n    getJSON(\"https://api.rugcheck.xyz/v1/tokens/\"+mint+\"/report\"),\n    rpc(\"getAccountInfo\",[mint,{encoding:\"base64\"}]),\n    rpc(\"getTokenLargestAccounts\",[mint]),\n    rpc(\"getTokenSupply\",[mint])\n  ]);\n  const m=(dex.value?.pairs||[]).filter(p=>p.chainId===\"solana\"&&p.baseToken?.address===mint).sort((a,b)=>(b.liquidity?.usd||0)-(a.liquidity?.usd||0))[0];\n  if(!m)return {ok:false,why:\"no-market\",at:Date.now()};\n  const r=rug.value;\n  const info=acc.value?.value?.data?.[0]?readMint(acc.value.value.data[0]):null;\n  const total=Number(supply.value?.value?.amount);\n  let hs=(largest.value?.value||[]).slice(0,10).map(x=>({p:Number(x.amount)/total*100})).filter(x=>Number.isFinite(x.p));\n  if(!hs.length&&Array.isArray(r?.topHolders))hs=r.topHolders.slice(0,10).map(x=>({p:Number(x.pct)}));\n  const top1=hs.length?Math.max(...hs.map(x=>x.p)):NaN;\n  const top10=hs.reduce((s,x)=>s+x.p,0);\n  const liq=Number(m.liquidity?.usd||0),vol=Number(m.volume?.h24||0),sells=Number(m.txns?.h24?.sells||0);\n  const score=Number(r?.score);\n  const risky=(info?.ext||[]).filter(t=>RISKY[t]);\n  const price=Number(m.priceUsd||0);\n  const ok=price>0&&liq>=10000&&vol>=1000&&sells>0&&!!info&&!info.mint&&!info.freeze&&\n    top1<=30&&hs.length>0&&top10<=50&&Number.isFinite(score)&&score<=2500&&!risky.length;\n  return {ok,at:Date.now(),name:m.baseToken?.name||\"\",symbol:m.baseToken?.symbol||\"\",liq,price};\n}\nfunction renderFound(addrs){\n  const box=$(\"found\");box.replaceChildren();\n  addrs.forEach(a=>{\n    const c=safeCache.get(a);if(!c||!c.ok)return;\n    const b=document.createElement(\"button\");\n    b.textContent=(c.symbol?\"$\"+c.symbol:a.slice(0,6)+\"…\")+\" · \"+usd(c.liq);\n    b.onclick=()=>{$(\"mint\").value=a;scan()};\n    box.appendChild(b);\n  });\n}\nasync function discover(){\n  $(\"discover\").disabled=true;status(\"کۆینە نوێیەکان دەدۆزرێنەوە…\");$(\"found\").replaceChildren();\n  try{\n    const list=(await getJSON(\"https://api.dexscreener.com/token-profiles/latest/v1\")).filter(t=>t.chainId===\"solana\"&&t.tokenAddress);\n    const addrs=[...new Set(list.map(t=>t.tokenAddress))].slice(0,30);\n    const fresh=a=>{const c=safeCache.get(a);return c&&(c.ok||Date.now()-c.at<30*60*1000)};\n    const todo=addrs.filter(a=>!fresh(a)).slice(0,8);\n    renderFound(addrs);\n    let idx=0,done=0;\n    const worker=async()=>{\n      while(idx<todo.length){\n        const a=todo[idx++];\n        try{safeCache.set(a,await quickCheck(a))}catch(e){safeCache.set(a,{ok:false,why:\"error\",at:Date.now()-25*60*1000})}\n        done++;status(\"پشکنینی ئاسایش… \"+done+\"/\"+todo.length);renderFound(addrs);\n      }\n    };\n    await Promise.all([worker(),worker()]);\n    const safeN=addrs.filter(a=>safeCache.get(a)?.ok).length;\n    const waiting=addrs.filter(a=>!fresh(a)).length;\n    status(safeN\n      ?\"تەنها کۆینە سەلامەتەکان نیشان دراون (\"+safeN+\"). یەکێک هەڵبژێرە بۆ پشکنینی وردتر.\"+(waiting?\" \"+waiting+\" ماون؛ دووبارە دابگرە بۆ پشکنینی زیاتر.\":\"\")\n      :\"هیچ کۆینێکی سەلامەت نەدۆزرایەوە.\"+(waiting?\" \"+waiting+\" ماون بۆ پشکنین؛ دووبارە دوگمەکە دابگرە.\":\" کۆینە نوێیەکان زۆربەیان مەترسیدارن؛ دواتر دووبارە هەوڵ بدە.\"));\n  }catch(e){status(\"دۆزینەوە شکستی هێنا: \"+e.message)}\n  finally{$(\"discover\").disabled=false}\n}\n$(\"copyMint\").onclick=async()=>{\n  const v=(last&&last.mint)||$(\"mint\").value.trim();\n  if(!v){status(\"هیچ ناونیشانێک نییە بۆ لەبەرگرتنەوە.\");return}\n  try{await navigator.clipboard.writeText(v);status(\"ناونیشانی Mint لەبەرگیرایەوە.\")}catch(e){status(\"لەبەرگرتنەوە سەرکەوتوو نەبوو.\")}\n};\n\n/* paper trading: stored in this browser only */\nlet P={balance:100,trades:[]};\ntry{const s=JSON.parse(localStorage.getItem(\"ssb_paper\")||\"null\");if(s&&Array.isArray(s.trades))P=s}catch(e){}\nconst saveP=()=>{if(TOKEN)return;try{localStorage.setItem(\"ssb_paper\",JSON.stringify(P))}catch(e){}};\nfunction renderP(){\n  const closed=P.trades.filter(t=>t.sold),open=P.trades.filter(t=>!t.sold);\n  const profit=closed.reduce((a,t)=>a+Math.max(0,t.saleValue-t.amount),0),loss=closed.reduce((a,t)=>a+Math.max(0,t.amount-t.saleValue),0);\n  const wins=closed.filter(t=>t.saleValue>t.amount).length;\n  $(\"pProfit\").textContent=\"+$\"+profit.toFixed(2);$(\"pLoss\").textContent=\"$\"+loss.toFixed(2);\n  $(\"pTotal\").textContent=P.trades.length;\n  $(\"pBal\").textContent=\"$\"+P.balance.toFixed(2);$(\"pCount\").textContent=open.length+\" / \"+closed.length;\n  $(\"pWin\").textContent=(closed.length?(wins/closed.length*100).toFixed(0):0)+\"%\";\n  try{if(CH.candles.length)drawChart()}catch(e){}\n  $(\"trades\").innerHTML=P.trades.slice().reverse().slice(0,10).map(t=>{\n    const v=t.sold?t.saleValue:t.tokens*(t.cur||t.buy),pnl=v-t.amount;\n    const pc=t.amount?pnl/t.amount*100:0,up=pnl>=0,ini=esc(String(t.symbol||t.name||\"?\").replace(/^\\$/,\"\")[0]||\"?\");\n    const tm=t.sAt||t.bAt?new Date(t.sAt||t.bAt).toLocaleString(\"en-GB\",{day:\"2-digit\",month:\"short\",hour:\"2-digit\",minute:\"2-digit\",hour12:false}):\"\";\n    return `<div class=\"tcard ${t.sold?\"cl\":\"op\"}\"><i class=\"tav ${up?\"up\":\"dn\"}\">${ini}</i><div class=\"tmid\"><b>${esc(t.name)} <bdi dir=\"ltr\">${esc(t.symbol?\"$\"+t.symbol:\"\")}</bdi></b><small><span class=\"tb ${t.sold?\"c\":\"o\"}\">${t.sold?\"داخراو\":\"کراوە\"}</span> <bdi dir=\"ltr\">$${t.amount.toFixed(2)} → $${v.toFixed(2)}${tm?\" · \"+tm:\"\"}</bdi></small></div><div class=\"tr ${up?\"good\":\"bad\"}\"><bdi dir=\"ltr\">${up?\"+\":\"-\"}$${Math.abs(pnl).toFixed(2)}</bdi><small><bdi dir=\"ltr\">${up?\"+\":\"\"}${pc.toFixed(1)}%</bdi></small></div></div>`}).join(\"\")\n}\nlet autoOn=false;try{autoOn=localStorage.getItem(\"ssb_auto\")===\"1\"}catch(e){}\nfunction paperBuyNow(){\n  if(!last||!last.ok||!(last.price>0))return;\n  if(P.balance<5){status(\"باڵانسی خەیاڵی بەس نییە.\");return}\n  if(P.trades.some(t=>!t.sold&&t.mint===last.mint)){status(\"ئەم کۆینە پێشتر کڕدراوە و هێشتا نەفرۆشراوە.\");return}\n  P.balance=+(P.balance-5).toFixed(2);\n  P.trades.push({mint:last.mint,name:last.name,symbol:last.symbol,amount:5,buy:last.price,cur:last.price,tokens:5/last.price,sold:false,bAt:Date.now()});\n  saveP();renderP();status(\"کڕینی خەیاڵی ($5) ئەنجام درا؛ هیچ پارەی ڕاستەقینە نەچووە.\");\n}\nfunction paintAuto(){$(\"botStart\").style.opacity=autoOn?.55:1;$(\"botStop\").style.opacity=autoOn?1:.55}\nasync function setAuto(v){\n  if(TOKEN){\n    try{\n      const j=await api(\"/api/automation\",{method:\"POST\",body:JSON.stringify({enabled:v,paused:false})});\n      applyServerState(j.state);\n      status(v?\"بۆتی سێرڤەر چالاک بوو؛ دوای دەرچوون لە سایتیش کار دەکات.\":\"بۆتی سێرڤەر ڕاوەستا.\");\n    }catch(e){status(\"گۆڕینی بۆت سەرکەوتوو نەبوو: \"+e.message)}\n    return;\n  }\n  autoOn=v;try{localStorage.setItem(\"ssb_auto\",v?\"1\":\"0\")}catch(e){}\n  paintAuto();\n  status(v?\"بۆت چالاک بوو (تەنها لەم براوزەرەدا؛ بۆ کارکردنی بەردەوام لە بەشی بۆت بچۆ ژوورەوە).\":\"بۆت ڕاوەستا.\");\n}\n$(\"botStart\").onclick=()=>setAuto(true);$(\"botStop\").onclick=()=>setAuto(false);\n/* reset the paper bot: mode \"history\" = delete closed trades only, mode \"all\" = delete everything and balance back to $100.\n   Works for the server bot (logged in, /api/reset-paper) and for the local browser-only paper bot. */\nasync function paperServerReset(mode){\n  const say=t=>{const m=$(\"paperMsg\");if(m)m.textContent=t;else status(t)};\n  const ask=mode===\"all\"\n    ?\"هەموو کرێنەکان و مێژووی پشکنین دەسڕدرێنەوە و باڵانس دەگەڕێتەوە $100. دڵنیایت؟\"\n    :\"هەموو کرێنە داخراوەکان دەسڕدرێنەوە (کرێنە کراوەکان دەمێننەوە). دڵنیایت؟\";\n  if(!confirm(ask))return;\n  if(!TOKEN){\n    if(mode===\"all\")P={balance:100,trades:[]};else P.trades=P.trades.filter(t=>!t.sold);\n    saveP();renderP();say(\"✅ تەواو بوو.\");return;\n  }\n  say(\"چاوەڕێ بکە…\");\n  try{\n    const j=await api(\"/api/reset-paper\",{method:\"POST\",body:JSON.stringify({mode:mode})});\n    applyServerState(j.state);\n    say(\"✅ تەواو بوو\"+(typeof j.removed===\"number\"?\" — \"+j.removed+\" کرێن سڕایەوە\":\"\")+\".\");\n  }catch(e){say(\"❌ \"+e.message)}\n}\n$(\"paperReset\").onclick=()=>paperServerReset(\"all\");\nasync function refreshPaper(){if(TOKEN)return;\n  const open=P.trades.filter(t=>!t.sold);if(!open.length)return;\n  try{\n    const d=await getJSON(\"https://api.dexscreener.com/latest/dex/tokens/\"+[...new Set(open.map(t=>t.mint))].slice(0,30).join(\",\"));\n    const best=new Map();\n    for(const p of d.pairs||[]){if(p.chainId!==\"solana\")continue;const k=p.baseToken?.address;if(k&&(!best.has(k)||(p.liquidity?.usd||0)>(best.get(k).liquidity?.usd||0)))best.set(k,p)}\n    for(const t of open){const pr=Number(best.get(t.mint)?.priceUsd||0);if(!(pr>0))continue;t.cur=pr;\n      if(pr>=t.buy*1.50||pr<=t.buy*0.80){t.sAt=Date.now();t.sellP=pr;t.sold=true;t.saleValue=+(t.tokens*pr).toFixed(2);P.balance=+(P.balance+t.saleValue).toFixed(2)}}\n    saveP();renderP();\n  }catch(e){}\n}\n\n/* Phantom: read-only (address + SOL balance) */\nlet wKey=null;\nconst phantom=()=>{const p=window.phantom?.solana||window.solana;return p?.isPhantom?p:null};\nasync function showBal(k){\n  const key=k||wKey;\n  $(\"wInfo\").innerHTML=ltr(esc(key.slice(0,4)+\"…\"+key.slice(-4)));\n  $(\"wBal\").textContent=\"⏳ …\";$(\"wHint\").textContent=\"\";\n  try{\n    const r=await rpc(\"getBalance\",[key,{commitment:\"confirmed\"}]);\n    if(!k&&key!==wKey)return;\n    const sol=r.value/1e9;\n    $(\"wBal\").textContent=sol.toFixed(4)+\" SOL\";\n    $(\"wHint\").textContent=sol===0?\"باڵانسی SOL سفرە؛ بۆ کڕین و کرێی مامەڵە پێویستت بە SOL هەیە.\":(sol<0.02?\"باڵانسەکەت زۆر کەمە؛ کرێی مامەڵە پێویستی بە SOL هەیە.\":\"\");\n  }catch(e){\n    $(\"wBal\").textContent=\"—\";\n    $(\"wHint\").innerHTML=\"❌ باڵانس نەخوێندرایەوە: \"+esc(e.message||e)+\" · <a href='#' id='wRetry' style='color:#93c5fd'>دووبارە هەوڵ بدە</a>\";\n    const rt=$(\"wRetry\");if(rt)rt.onclick=ev=>{ev.preventDefault();showBal()};\n  }\n}\nfunction setW(k){\n  wKey=k||null;updateLive();\n  $(\"wBtn\").textContent=wKey?\"دابڕان\":\"بەستنەوەی Phantom\";\n  if(wKey)showBal();else{$(\"wInfo\").textContent=\"Phantom نەبەستراوە\";$(\"wBal\").textContent=\"\";$(\"wHint\").textContent=\"\"}\n}\n$(\"wBtn\").onclick=async()=>{\n  const p=phantom();\n  if(!p){\n    const enc=encodeURIComponent(location.href),ref=encodeURIComponent(location.origin);\n    const link1=\"https://phantom.app/ul/browse/\"+enc+\"?ref=\"+ref;\n    const link2=\"phantom://browse/\"+enc+\"?ref=\"+ref;\n    $(\"wInfo\").innerHTML=\"❌ Phantom لەم براوزەرەدا نەدۆزرایەوە. یەکێک لەم دوو لینکە دابگرە:<br><a style='color:#93c5fd;font-size:15px' href='\"+link2+\"'>① کردنەوە لە Phantom (ڕاستەوخۆ)</a><br><a style='color:#93c5fd;font-size:15px' href='\"+link1+\"'>② کردنەوە لە Phantom (لینکی فەرمی)</a>\";\n    return;\n  }\n  $(\"wInfo\").textContent=\"⏳ داوای بەستنەوە لە Phantom دەکرێت…\";\n  try{\n    if(wKey){await p.disconnect();setW(null)}\n    else{const r=await p.connect();setW(r.publicKey.toString())}\n  }catch(e){\n    $(\"wInfo\").textContent=\"❌ بەستنەوە سەرکەوتوو نەبوو: \"+(e&&e.message?e.message:String(e))+(e&&e.code?\" (کۆد \"+e.code+\")\":\"\");\n  }\n};\n(()=>{const p=phantom();if(!p)return;p.on?.(\"accountChanged\",k=>setW(k?k.toString():null));p.connect({onlyIfTrusted:true}).then(r=>setW(r.publicKey.toString())).catch(()=>{})})();\n\n\n/* ---- real trading via Jupiter + Phantom (user signs every transaction) ---- */\nconst WSOL=\"So11111111111111111111111111111111111111112\";\nconst JUP=\"https://lite-api.jup.ag/swap/v1\";\nconst B58=\"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz\";\nfunction b58(bytes){let n=0n;for(const x of bytes)n=n*256n+BigInt(x);let o=\"\";while(n>0n){o=B58[Number(n%58n)]+o;n/=58n}for(const x of bytes){if(x)break;o=\"1\"+o}return o||\"1\"}\nfunction b64bytes(b){return Uint8Array.from(atob(b),c=>c.charCodeAt(0))}\nfunction liveMsg(h){$(\"liveOut\").innerHTML=h}\nfunction updateLive(){\n  $(\"liveBuy\").disabled=!(wKey&&last&&last.ok);\n  $(\"liveSell\").disabled=!(wKey&&last&&last.mint);\n  if(!wKey)liveMsg(\"سەرەتا Phantom ببەستەوە (بەشی ڕێکخستن).\");\n  else if(!last)liveMsg(\"سەرەتا کۆینێک پشکنین بکە.\");\n  else if(!last.ok)liveMsg(\"ئەم کۆینە پشکنینەکانی تێنەپەڕاندووە؛ کڕین ناچالاکە. فرۆشتن ڕێگەپێدراوە ئەگەر هەتە.\");\n  else liveMsg(\"\");\n  try{window.__mnChk&&window.__mnChk()}catch(e){}\n}\nasync function jup(path,opt){\n  const r=await fetch(JUP+path,{...opt,signal:AbortSignal.timeout(15000)});\n  const j=await r.json().catch(()=>({}));\n  if(!r.ok||j.error)throw new Error(j.error||j.message||(\"Jupiter HTTP \"+r.status));\n  return j;\n}\nasync function getQuote(inMint,outMint,amount){\n  const q=await jup(\"/quote?inputMint=\"+inMint+\"&outputMint=\"+outMint+\"&amount=\"+amount+\"&slippageBps=300&restrictIntermediateTokens=true\");\n  if(!q||!q.outAmount||!q.otherAmountThreshold)throw new Error(\"Jupiter کۆتا نرخی نەدا\");\n  return q;\n}\nasync function execSwap(quote){\n  const p=phantom();if(!p||!wKey)throw new Error(\"Phantom نەبەستراوە\");\n  const sw=await jup(\"/swap\",{method:\"POST\",headers:{\"Content-Type\":\"application/json\"},body:JSON.stringify({\n    quoteResponse:quote,userPublicKey:wKey,dynamicComputeUnitLimit:true,\n    prioritizationFeeLamports:{priorityLevelWithMaxLamports:{maxLamports:1000000,priorityLevel:\"high\"}}})});\n  if(!sw.swapTransaction)throw new Error(\"مامەڵە دروست نەکرا\");\n  const res=await p.request({method:\"signAndSendTransaction\",params:{message:b58(b64bytes(sw.swapTransaction))}});\n  const sig=res?.signature||res;\n  if(!sig||typeof sig!==\"string\")throw new Error(\"واژۆ وەرنەگیرا\");\n  return sig;\n}\nfunction sigLink(sig){return `<br>✅ ناردرا: <a href=\"https://solscan.io/tx/${encodeURIComponent(sig)}\" target=\"_blank\" rel=\"noopener noreferrer\">${ltr(esc(sig.slice(0,12))+\"…\")}</a><br>باڵانس دوای چەند چرکەیەک نوێ دەبێتەوە.`}\nasync function liveBuy(){\n  if(!(wKey&&last&&last.ok))return;\n  if(!$(\"liveRisk\").checked){liveMsg(\"<span class='bad'>سەرەتا خانەی ئاگادارییەکە دیاری بکە.</span>\");return}\n  $(\"liveBuy\").disabled=true;liveMsg(\"نرخ لە Jupiter وەردەگیرێت…\");\n  try{\n    const sol=Number($(\"liveAmt\").value),lamports=Math.round(sol*1e9);\n    const q=await getQuote(WSOL,last.mint,lamports);\n    const impact=Math.abs(Number(q.priceImpactPct||0))*100,dec=last.decimals??6;\n    const out=Number(q.outAmount)/10**dec,min=Number(q.otherAmountThreshold)/10**dec;\n    if(impact>5){liveMsg(\"<span class='bad'>کاریگەری نرخ زۆر بەرزە (\"+impact.toFixed(1)+\"٪)؛ کڕین ڕاگیرا.</span>\");return}\n    const okc=confirm(\"کڕینی ڕاستەقینە\\n\\nدەیدەیت: \"+sol+\" SOL\\nدەست دەکەوێت: نزیکەی \"+out.toLocaleString(\"en-US\",{maximumFractionDigits:2})+\" \"+last.symbol+\"\\nکەمترین: \"+min.toLocaleString(\"en-US\",{maximumFractionDigits:2})+\"\\nکاریگەری نرخ: \"+impact.toFixed(2)+\"٪\\n\\nدەتەوێت بەردەوام بیت؟\");\n    if(!okc){liveMsg(\"هەڵوەشێنرایەوە.\");return}\n    liveMsg(\"لە Phantom واژۆ بکە…\");\n    const sig=await execSwap(q);addMark(\"B\",last.mint,last.price);liveMsg(\"کڕین ئەنجام درا.\"+sigLink(sig));showBal();\n  }catch(e){liveMsg(\"<span class='bad'>سەرکەوتوو نەبوو: \"+esc(e.message||e)+\"</span>\")}\n  finally{updateLive()}\n}\nasync function liveSell(){\n  if(!(wKey&&last&&last.mint))return;\n  $(\"liveSell\").disabled=true;liveMsg(\"باڵانسی کۆین دەخوێندرێتەوە…\");\n  try{\n    const r=await rpc(\"getTokenAccountsByOwner\",[wKey,{mint:last.mint},{encoding:\"jsonParsed\"}]);\n    let raw=0n,dec=last.decimals??6;\n    for(const a of r.value||[]){const t=a.account.data.parsed.info.tokenAmount;raw+=BigInt(t.amount);dec=t.decimals}\n    if(raw<=0n){liveMsg(\"ئەم کۆینەت لە وۆڵێتەکەتدا نییە.\");return}\n    const q=await getQuote(last.mint,WSOL,raw.toString());\n    const impact=Math.abs(Number(q.priceImpactPct||0))*100;\n    const okc=confirm(\"فرۆشتنی ڕاستەقینە\\n\\nدەیفرۆشیت: \"+(Number(raw)/10**dec).toLocaleString(\"en-US\",{maximumFractionDigits:2})+\" \"+last.symbol+\"\\nدەست دەکەوێت: نزیکەی \"+(Number(q.outAmount)/1e9).toFixed(5)+\" SOL\\nکەمترین: \"+(Number(q.otherAmountThreshold)/1e9).toFixed(5)+\" SOL\\nکاریگەری نرخ: \"+impact.toFixed(2)+\"٪\\n\\nدەتەوێت بەردەوام بیت؟\");\n    if(!okc){liveMsg(\"هەڵوەشێنرایەوە.\");return}\n    liveMsg(\"لە Phantom واژۆ بکە…\");\n    const sig=await execSwap(q);addMark(\"S\",last.mint,last.price);liveMsg(\"فرۆشتن ئەنجام درا.\"+sigLink(sig));showBal();\n  }catch(e){liveMsg(\"<span class='bad'>سەرکەوتوو نەبوو: \"+esc(e.message||e)+\"</span>\")}\n  finally{updateLive()}\n}\n$(\"liveBuy\").onclick=liveBuy;$(\"liveSell\").onclick=liveSell;\n$(\"wView\").onclick=()=>{\n  const a=$(\"wAddr\").value.trim();\n  if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)){$(\"wBal\").textContent=\"—\";$(\"wHint\").textContent=\"ناونیشانەکە دروست نییە.\";return}\n  showBal(a);\n};\n$(\"scan\").onclick=scan;$(\"discover\").onclick=discover;\n$(\"mint\").addEventListener(\"keydown\",e=>{if(e.key===\"Enter\")scan()});\n\n/* ===== exchange-style candlestick chart (own SVG, no library) ===== */\nconst TFS={\"1m\":[\"minute\",1,60],\"5m\":[\"minute\",5,300],\"15m\":[\"minute\",15,900],\"1h\":[\"hour\",1,3600],\"4h\":[\"hour\",4,14400],\"1d\":[\"day\",1,86400]};\nlet CH={tf:\"5m\",pool:null,mint:null,candles:[],at:0,busy:false,n:60,off:0};\nfunction axisNum(v){const d=v>=1?4:Math.min(12,Math.max(4,2-Math.floor(Math.log10(v||1))));return v.toFixed(d)}\nfunction compactN(v){return v>=1e9?(v/1e9).toFixed(2)+\"B\":v>=1e6?(v/1e6).toFixed(2)+\"M\":v>=1e3?(v/1e3).toFixed(1)+\"K\":v.toFixed(0)}\n/* ===== buy / sell markers on the chart: paper-bot trades + manual Phantom trades =====\n   B (green, under the candle) = buy, S (pink, above the candle) = sell, dashed \"Entry\" line = open position. */\nlet MARKS=[];try{MARKS=JSON.parse(localStorage.getItem(\"ssb_marks\")||\"[]\");if(!Array.isArray(MARKS))MARKS=[]}catch(e){MARKS=[]}\nfunction addMark(side,mint,price){\n  MARKS.push({side:side,mint:mint,t:Math.floor(Date.now()/1000),price:Number(price)||0});\n  MARKS=MARKS.slice(-200);\n  try{localStorage.setItem(\"ssb_marks\",JSON.stringify(MARKS))}catch(e){}\n  try{if(CH.candles.length)drawChart()}catch(e){}\n}\nfunction tradeMarks(){\n  const out=[];if(!CH.mint)return out;\n  for(const t of P.trades){\n    if(t.mint!==CH.mint)continue;\n    if(t.bAt>0&&t.buy>0)out.push({side:\"B\",t:t.bAt/1000,price:t.buy,src:\"بۆتی خەیاڵی\"});\n    if(t.sold&&t.sAt>0){\n      const sp=t.sellP>0?t.sellP:(t.tokens>0&&t.saleValue>0?t.saleValue/t.tokens:t.buy);\n      out.push({side:\"S\",t:t.sAt/1000,price:sp,src:\"بۆتی خەیاڵی\",pnl:t.buy>0?(sp/t.buy-1)*100:NaN});\n    }\n  }\n  for(const m of MARKS)if(m.mint===CH.mint)out.push({side:m.side,t:m.t,price:m.price,src:\"Phantom\"});\n  return out.sort((a,b)=>a.t-b.t);\n}\nfunction chartMarkersSvg(c,step,y,plotW,T,priceH,lo,hi){\n  let out=\"\";const sec=TFS[CH.tf][2],f=v=>v.toFixed(1),used=new Map();\n  const open=P.trades.find(t=>t.mint===CH.mint&&!t.sold&&t.buy>0);\n  if(open&&open.buy>lo&&open.buy<hi){\n    const ey=y(open.buy);\n    out+=`<line x1=\"0\" x2=\"${plotW}\" y1=\"${f(ey)}\" y2=\"${f(ey)}\" stroke=\"#a3e635\" stroke-dasharray=\"5 4\" stroke-width=\".9\" stroke-opacity=\".9\"/><rect x=\"2\" y=\"${f(ey-7)}\" width=\"30\" height=\"13\" rx=\"3\" fill=\"#a3e635\"/><text x=\"17\" y=\"${f(ey+3)}\" text-anchor=\"middle\" font-size=\"8.5\" font-weight=\"800\" fill=\"#0b1a02\">Entry</text>`;\n  }\n  for(const m of tradeMarks()){\n    const i=c.findIndex(k=>m.t>=k.t&&m.t<k.t+sec);\n    if(i<0)continue;\n    const k=c[i],x=i*step+step/2,buy=m.side===\"B\",key=i+m.side,n=used.get(key)||0;used.set(key,n+1);\n    const col=buy?\"#a3e635\":\"#f472b6\",tc=buy?\"#0b1a02\":\"#fff\";\n    if(buy){\n      const ty=y(k.l)+3+n*18;\n      out+=`<g><path d=\"M${f(x)} ${f(ty)}l-3.2 5h6.4z\" fill=\"${col}\"/><rect x=\"${f(x-6.5)}\" y=\"${f(ty+5)}\" width=\"13\" height=\"13\" rx=\"3.5\" fill=\"${col}\" stroke=\"#050a22\" stroke-width=\".8\"/><text x=\"${f(x)}\" y=\"${f(ty+14.8)}\" text-anchor=\"middle\" font-size=\"9.5\" font-weight=\"900\" fill=\"${tc}\">B</text></g>`;\n    }else{\n      const ty=y(k.h)-3-n*18;\n      out+=`<g><path d=\"M${f(x)} ${f(ty)}l-3.2 -5h6.4z\" fill=\"${col}\"/><rect x=\"${f(x-6.5)}\" y=\"${f(ty-18)}\" width=\"13\" height=\"13\" rx=\"3.5\" fill=\"${col}\" stroke=\"#050a22\" stroke-width=\".8\"/><text x=\"${f(x)}\" y=\"${f(ty-8.2)}\" text-anchor=\"middle\" font-size=\"9.5\" font-weight=\"900\" fill=\"${tc}\">S</text></g>`;\n    }\n  }\n  return out;\n}\nfunction renderMarksList(){\n  const el=$(\"chartMarks\");if(!el)return;\n  const ms=tradeMarks().slice(-8).reverse();\n  if(!ms.length){el.innerHTML=\"\";return}\n  const fmtT=t=>new Date(t*1000).toLocaleString(\"en-GB\",{day:\"2-digit\",month:\"2-digit\",hour:\"2-digit\",minute:\"2-digit\"});\n  el.innerHTML='<div class=\"mk-h\">کڕین و فرۆشتنەکانت لەسەر ئەم کۆینە</div>'+ms.map(m=>`<div class=\"mk-r\"><span class=\"mk-b ${m.side===\"B\"?\"b\":\"s\"}\">${m.side}</span><span>${m.side===\"B\"?\"کڕین\":\"فرۆشتن\"} · ${esc(m.src)}</span><span class=\"mk-t\">${fmtT(m.t)} · ${fmtPrice(m.price)}${Number.isFinite(m.pnl)?` · <b class=\"${m.pnl>=0?\"good\":\"bad\"}\">${m.pnl>=0?\"+\":\"\"}${m.pnl.toFixed(1)}%</b>`:\"\"}</span></div>`).join(\"\");\n}\nfunction drawChart(){\n  const el=$(\"chart\"),all=CH.candles;\n  if(!all.length){el.innerHTML='<p class=\"hint\" style=\"padding:14px\">داتای چارت بەردەست نییە.</p>';return}\n  const nn=Math.max(8,Math.min(CH.n,all.length));CH.n=nn;CH.off=Math.max(0,Math.min(CH.off,all.length-nn));const c=all.slice(all.length-CH.off-nn,all.length-CH.off),n=c.length,W=360,H=215,R=62,T=8,volH=36,axisH=16,priceH=H-T-volH-axisH-6,plotW=W-R,step=plotW/n,bw=Math.max(1.2,step*.66);\n  let lo=Math.min(...c.map(x=>x.l)),hi=Math.max(...c.map(x=>x.h));\n  const padv=(hi-lo)*.06||hi*.02||1e-12;lo-=padv;hi+=padv;\n  const y=p=>T+(hi-p)/(hi-lo)*priceH,vmax=Math.max(...c.map(x=>x.v))||1,f=v=>v.toFixed(1);\n  let g=\"\",s=\"\",tl=\"\";\n  for(let i=0;i<=4;i++){const p=hi-(hi-lo)*i/4,yy=T+priceH*i/4;\n    g+=`<line x1=\"0\" x2=\"${plotW}\" y1=\"${f(yy)}\" y2=\"${f(yy)}\" stroke=\"#fff\" stroke-opacity=\".07\"/><text x=\"${W-2}\" y=\"${f(yy+3)}\" text-anchor=\"end\" font-size=\"9\" fill=\"#9894c8\">${axisNum(p)}</text>`}\n  c.forEach((k,i)=>{\n    const x=i*step+step/2,col=k.c>=k.o?\"#22c55e\":\"#f43f5e\",yo=y(k.o),yc=y(k.c),vh=k.v/vmax*volH;\n    s+=`<line x1=\"${f(x)}\" x2=\"${f(x)}\" y1=\"${f(y(k.h))}\" y2=\"${f(y(k.l))}\" stroke=\"${col}\" stroke-width=\"1\"/><rect x=\"${f(x-bw/2)}\" y=\"${f(Math.min(yo,yc))}\" width=\"${f(bw)}\" height=\"${f(Math.max(1,Math.abs(yo-yc)))}\" fill=\"${col}\"/><rect x=\"${f(x-bw/2)}\" y=\"${f(H-axisH-vh)}\" width=\"${f(bw)}\" height=\"${f(Math.max(.5,vh))}\" fill=\"${col}\" fill-opacity=\".45\"/>`});\n  const lp=c[n-1].c,ly=y(lp),lc=lp>=c[n-1].o?\"#22c55e\":\"#f43f5e\";\n  s+=`<line x1=\"0\" x2=\"${plotW}\" y1=\"${f(ly)}\" y2=\"${f(ly)}\" stroke=\"${lc}\" stroke-dasharray=\"3 3\" stroke-width=\".8\"/><rect x=\"${plotW+1}\" y=\"${f(ly-7)}\" width=\"${R-2}\" height=\"14\" rx=\"3\" fill=\"${lc}\"/><text x=\"${W-3}\" y=\"${f(ly+3.2)}\" text-anchor=\"end\" font-size=\"9\" font-weight=\"700\" fill=\"#fff\">${axisNum(lp)}</text>`;\n  [0,Math.floor((n-1)/2),n-1].forEach((i,j)=>{\n    const d=new Date(c[i].t*1000),lab=CH.tf===\"1d\"?(d.getMonth()+1)+\"/\"+d.getDate():String(d.getHours()).padStart(2,\"0\")+\":\"+String(d.getMinutes()).padStart(2,\"0\");\n    tl+=`<text x=\"${f(i*step+step/2)}\" y=\"${H-3}\" text-anchor=\"${j===0?\"start\":j===2?\"end\":\"middle\"}\" font-size=\"9\" fill=\"#9894c8\">${lab}</text>`});\n  const mk=chartMarkersSvg(c,step,y,plotW,T,priceH,lo,hi);\n  el.innerHTML=`<svg viewBox=\"0 0 ${W} ${H}\" role=\"img\" aria-label=\"چارتی نرخ\">${g}${s}${tl}${mk}</svg>`;\n  renderMarksList();\n}\nasync function loadCandles(){\n  if(!CH.pool||CH.busy)return;\n  const pool=CH.pool,tf=CH.tf,fr=TFS[tf];CH.busy=true;\n  try{\n    const j=await getJSON(\"https://api.geckoterminal.com/api/v2/networks/solana/pools/\"+encodeURIComponent(pool)+\"/ohlcv/\"+fr[0]+\"?aggregate=\"+fr[1]+\"&limit=300&currency=usd\",{headers:{Accept:\"application/json;version=20230302\"}});\n    const list=j?.data?.attributes?.ohlcv_list;\n    if(!Array.isArray(list))throw new Error(\"no data\");\n    if(pool!==CH.pool||tf!==CH.tf)return;\n    CH.candles=list.map(r=>({t:+r[0],o:+r[1],h:+r[2],l:+r[3],c:+r[4],v:+r[5]})).filter(k=>[k.t,k.o,k.h,k.l,k.c].every(Number.isFinite)).sort((a,b)=>a.t-b.t);\n    CH.at=Date.now();drawChart();\n  }catch(e){\n    CH.at=Date.now()-15000;\n    if(!CH.candles.length)$(\"chart\").innerHTML='<p class=\"hint\" style=\"padding:14px\">چارت نەهات ('+esc(e.message)+')؛ دووبارە هەوڵ دەدرێتەوە.</p>';\n  }finally{CH.busy=false}\n}\nfunction initChart(m,pc,price,mint){\n  CH.mint=mint;renderMarksList();CH.pool=m?.pairAddress||null;CH.candles=[];CH.at=0;CH.n=60;CH.off=0;\n  if(!CH.pool){$(\"chart\").innerHTML=sparkSvg(price,pc)||'<p class=\"hint\" style=\"padding:14px\">داتای چارت بەردەست نییە.</p>';return}\n  $(\"chart\").innerHTML='<p class=\"hint\" style=\"padding:14px\">چارت بار دەکرێت…</p>';\n  loadCandles();\n}\n$(\"tfs\").onclick=e=>{\n  const b=e.target.closest(\"button[data-tf]\");if(!b||b.dataset.tf===CH.tf)return;\n  CH.tf=b.dataset.tf;CH.candles=[];CH.n=60;CH.off=0;\n  document.querySelectorAll(\"#tfs button\").forEach(x=>x.setAttribute(\"aria-pressed\",x===b));\n  if(CH.pool){$(\"chart\").innerHTML='<p class=\"hint\" style=\"padding:14px\">چارت بار دەکرێت…</p>';loadCandles()}\n};\n\n/* chart gestures: drag = pan left/right, two fingers / wheel = zoom, double tap = reset */\n(()=>{\n  const el=$(\"chart\"),ps=new Map();let pinch0=1,n0=60,acc=0,moved=false,lastTap=0;\n  const clampN=()=>{CH.n=Math.max(8,Math.min(CH.n,Math.max(8,CH.candles.length)))};\n  const dist=()=>{const [a,b]=[...ps.values()];return Math.hypot(a.x-b.x,a.y-b.y)||1};\n  el.addEventListener(\"pointerdown\",e=>{\n    ps.set(e.pointerId,{x:e.clientX,y:e.clientY});try{el.setPointerCapture(e.pointerId)}catch(_){}\n    if(ps.size===2){pinch0=dist();n0=CH.n}\n    acc=0;if(ps.size===1)moved=false;\n  });\n  el.addEventListener(\"pointermove\",e=>{\n    const p=ps.get(e.pointerId);if(!p||!CH.candles.length)return;\n    const dx=e.clientX-p.x;p.x=e.clientX;p.y=e.clientY;\n    if(Math.abs(dx)>1)moved=true;\n    if(ps.size>=2){moved=true;CH.n=Math.round(n0*pinch0/dist());clampN()}\n    else{\n      const w=el.getBoundingClientRect().width*(298/360);\n      acc+=dx/(w/Math.max(CH.n,1));const k=Math.trunc(acc);if(k){acc-=k;CH.off+=k}\n    }\n    drawChart();\n  });\n  const up=e=>{\n    const had=ps.delete(e.pointerId);\n    if(had&&ps.size===0&&!moved){const now=Date.now();if(now-lastTap<320){CH.n=60;CH.off=0;drawChart();lastTap=0}else lastTap=now}\n    acc=0;if(ps.size===1)moved=true;\n  };\n  el.addEventListener(\"pointerup\",up);el.addEventListener(\"pointercancel\",up);\n  el.addEventListener(\"wheel\",e=>{if(!CH.candles.length)return;e.preventDefault();CH.n=Math.round(CH.n*(e.deltaY>0?1.15:.87));clampN();drawChart()},{passive:false});\n})();\n\n/* ===== live refresh: price, stats and the last candle update every 3 seconds ===== */\nlet ltBusy=false;\nasync function liveTick(){\n  if(ltBusy||document.hidden||document.body.dataset.tab!==\"scan\"||!last||!last.mint)return;\n  const mint=last.mint;ltBusy=true;\n  try{\n    const d=await getJSON(\"https://api.dexscreener.com/latest/dex/tokens/\"+mint);\n    const m=(d.pairs||[]).filter(p=>p.chainId===\"solana\"&&p.baseToken?.address===mint).sort((a,b)=>(b.liquidity?.usd||0)-(a.liquidity?.usd||0))[0];\n    const price=Number(m?.priceUsd||0);\n    if(!(price>0)||!last||last.mint!==mint)return;\n    const ch=Number(m.priceChange?.h24);ch24=ch;\n    if(Date.now()-fastAt>4000)applyPrice(mint,price);\n    $(\"chg\").className=\"chg\"+(ch<0?\" neg\":\"\");\n    $(\"chg\").innerHTML=Number.isFinite(ch)?(ch>=0?\"↑ +\":\"↓ \")+ch.toFixed(2)+\"%<small>24h</small>\":\"—<small>24h</small>\";\n    $(\"sBs\").textContent=Number(m.txns?.h24?.buys||0)+\" / \"+Number(m.txns?.h24?.sells||0);\n    $(\"sVol\").textContent=usd2(Number(m.volume?.h24||0));\n    const liq=Number(m.liquidity?.usd||0);$(\"sLiq\").textContent=usd2(liq);$(\"sLiq\").className=liq<10000?\"bad\":\"\";\n    const mcN=Number(m.marketCap||0),mv=mcN>0?mcN:Number(m.fdv||0);\n    if(mv>0)$(\"mcap\").textContent=\"$\"+compactN(mv)+(mcN>0?\"\":\" (FDV)\");\n    if(CH.pool&&Date.now()-CH.at>30000)loadCandles();\n  }catch(e){}\n  finally{ltBusy=false}\n}\n\nlet fastAt=0,jupBackoff=0,fastBusy=false,ch24=NaN;\nfunction applyPrice(mint,price){\n  if(!last||last.mint!==mint||!(price>0))return;\n  const prev=last.price;last.price=price;\n  const el=$(\"price\");el.className=\"price\"+(ch24<0?\" neg\":\"\");\n  el.textContent=fmtPrice(price)+(Number.isFinite(ch24)?(ch24>=0?\" ▲\":\" ▼\"):\"\");\n  if(prev&&price!==prev){el.classList.add(price>prev?\"flu\":\"fld\");setTimeout(()=>el.classList.remove(\"flu\",\"fld\"),450)}\n  const cs=CH.candles;\n  if(cs.length&&CH.mint===mint){\n    const st=TFS[CH.tf][2],k=cs[cs.length-1],b=Math.floor(Date.now()/1000/st)*st;\n    if(b>k.t){if(CH.off>0)CH.off++;cs.push({t:b,o:k.c,h:Math.max(k.c,price),l:Math.min(k.c,price),c:price,v:0})}\n    else{k.c=price;if(price>k.h)k.h=price;if(price<k.l)k.l=price}\n    drawChart();\n  }\n}\n/* fastest source: Jupiter price (~every 1.2s); DexScreener (every 2.5s) is the fallback and supplies the stats */\nasync function fastTick(){\n  if(fastBusy||document.hidden||document.body.dataset.tab!==\"scan\"||!last||!last.mint||Date.now()<jupBackoff)return;\n  const mint=last.mint;fastBusy=true;\n  try{\n    const r=await fetch(\"https://lite-api.jup.ag/price/v3?ids=\"+encodeURIComponent(mint),{signal:AbortSignal.timeout(4000),cache:\"no-store\"});\n    if(r.status===429){jupBackoff=Date.now()+20000;return}\n    if(!r.ok){jupBackoff=Date.now()+10000;return}\n    const pr=Number((await r.json())?.[mint]?.usdPrice||0);\n    if(pr>0){fastAt=Date.now();applyPrice(mint,pr)}\n  }catch(e){jupBackoff=Date.now()+5000}\n  finally{fastBusy=false}\n}\n\n/* ===== server bot: keeps running after refresh / leaving the site ===== */\nasync function post(path,body){\n  const r=await fetch(path,{method:\"POST\",headers:{\"Content-Type\":\"application/json\"},body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});\n  const j=await r.json().catch(()=>({}));\n  if(!r.ok)throw new Error(j.error||(\"HTTP \"+r.status));\n  return j;\n}\nasync function api(path,opt={}){\n  const r=await fetch(path,{...opt,headers:{\"Content-Type\":\"application/json\",Authorization:\"Bearer \"+TOKEN,...(opt.headers||{})},signal:AbortSignal.timeout(12000)});\n  const j=await r.json().catch(()=>({}));\n  if(r.status===401){setToken(\"\");throw new Error(\"سێشنەکە بەسەرچوو؛ دووبارە بچۆ ژوورەوە\")}\n  if(!r.ok)throw new Error(j.error||(\"HTTP \"+r.status));\n  return j;\n}\nfunction paintSrv(){\n  $(\"srvLogin\").hidden=!!TOKEN;$(\"srvOn\").hidden=!TOKEN;$(\"srvCode\").hidden=!MFA;$(\"srvPw\").hidden=!!MFA;\n  $(\"srvBtn\").textContent=MFA?\"پشتڕاستکردنەوە\":\"چوونەژوورەوە\";\n}\nfunction setToken(t){\n  TOKEN=t||\"\";\n  try{t?localStorage.setItem(\"ssb_token\",t):localStorage.removeItem(\"ssb_token\")}catch(e){}\n  if(!TOKEN){\n    try{const s=JSON.parse(localStorage.getItem(\"ssb_paper\")||\"null\");P=s&&Array.isArray(s.trades)?s:{balance:100,trades:[]}}catch(e){P={balance:100,trades:[]}}\n    try{autoOn=localStorage.getItem(\"ssb_auto\")===\"1\"}catch(e){autoOn=false}\n    paintAuto();renderP();\n  }\n  paintSrv();\n}\nfunction applyServerState(s){\n  if(!s)return;\n  P={balance:Number(s.balance)||0,trades:(s.trades||[]).map(t=>({mint:t.mint,name:t.name,symbol:t.symbol,amount:Number(t.amount)||5,buy:Number(t.buyPrice),cur:livePx[t.mint]||Number(t.currentPrice)||Number(t.buyPrice),tokens:Number(t.tokens),sold:!!t.sold,saleValue:Number(t.saleValue),bAt:Date.parse(t.boughtAt)||0,sAt:Date.parse(t.soldAt)||0,sellP:Number(t.sellPrice)||0}))};\n  autoOn=!!s.autoEnabled&&!s.paused;paintAuto();\n  const when=s.lastRunAt?new Date(s.lastRunAt).toLocaleString(\"en-GB\",{day:\"2-digit\",month:\"short\",year:\"numeric\",hour:\"2-digit\",minute:\"2-digit\",second:\"2-digit\",hour12:false}):\"—\";\n  $(\"srvInfo\").textContent=\"✅ بەستراوە بە سێرڤەر · بۆت: \"+(autoOn?\"چالاک\":\"ڕاوەستاو\")+\" · دوایین خولی سێرڤەر: \"+when;\n  renderP();\n}\nlet syncBusy=false;\nasync function syncServer(){\n  if(!TOKEN||syncBusy||document.hidden)return;\n  syncBusy=true;\n  try{\n    const s=await api(\"/api/state\");\n    try{Object.assign(livePx,(await api(\"/api/market-prices\",{method:\"POST\",body:\"{}\"})).prices||{})}catch(e){}\n    applyServerState(s);\n  }catch(e){$(\"srvMsg\").textContent=e.message}\n  finally{syncBusy=false}\n}\n$(\"srvBtn\").onclick=async()=>{\n  const b=$(\"srvBtn\");b.disabled=true;$(\"srvMsg\").textContent=\"\";\n  try{\n    let j;\n    if(MFA)j=await post(\"/api/login/totp\",{challengeId:MFA,code:$(\"srvCode\").value.trim()});\n    else{\n      j=await post(\"/api/login\",{password:$(\"srvPw\").value});\n      if(j.mfaRequired){MFA=j.challengeId;paintSrv();$(\"srvMsg\").textContent=\"کۆدی Google Authenticator بنووسە.\";return}\n    }\n    MFA=\"\";$(\"srvPw\").value=\"\";$(\"srvCode\").value=\"\";\n    setToken(j.token);$(\"srvMsg\").textContent=\"\";syncServer();\n  }catch(e){$(\"srvMsg\").textContent=\"❌ \"+e.message;if(MFA&&/بەسەرچوو|تەواو بوون/.test(e.message)){MFA=\"\";paintSrv()}}\n  finally{b.disabled=false}\n};\n$(\"srvOut\").onclick=async()=>{try{await api(\"/api/logout\",{method:\"POST\",body:\"{}\"})}catch(e){}setToken(\"\");$(\"srvMsg\").textContent=\"دەرچوویت.\";MFA=\"\"};\nfunction srvInit(){paintSrv();if(TOKEN)syncServer();setInterval(syncServer,6000)}\nupdateLive();renderP();renderHist();paintAuto();refreshPaper();setInterval(refreshPaper,5000);setInterval(liveTick,2500);setInterval(fastTick,1200);srvInit();\n/* restore the last tab and the last scanned coin after a refresh (no auto paper-buy) */\ntry{const t=localStorage.getItem(\"ssb_tab\");if(t&&t!==\"scan\"&&document.querySelector('nav.bar button[data-go=\"'+t+'\"]'))goTab(t);const m=localStorage.getItem(\"ssb_last\");if(m&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m)){$(\"mint\").value=m;restoring=true;scan().finally(()=>{restoring=false})}}catch(e){}\n</script>\n\n<script>\n/* ===== REAL BOT CARD =====\n   Turns the \"ڕۆبۆتی ئۆتۆماتیکی\" card into the real bot card (real wallet balance / profit / loss,\n   start + stop control the real bot). The paper-bot stats now live in their OWN card below it,\n   so they stay visible. Runs after the main script. */\n(function () {\n  var card = document.querySelector(\".botcard\");\n  if (!card || window.__liveCard) return;\n  window.__liveCard = 1;\n\n  var bs = card.querySelector(\".bs\");\n  var extra = card.querySelector(\".extra\");\n  var trades = document.getElementById(\"trades\");\n\n  var h2 = card.querySelector(\"h2\");\n  if (h2 && h2.lastChild && h2.lastChild.nodeType === 3) h2.lastChild.nodeValue = \"ڕۆبۆتی ڕاستەقینە\";\n\n  var nb = document.createElement(\"div\");\n  nb.className = \"bs\";\n  nb.innerHTML =\n    '<h3>🏆 ئاماری بۆتی ڕاستەقینە</h3>' +\n    '<p><span>باڵانس:</span><b id=\"lvBal\">—</b></p>' +\n    '<p><span>قازانج:</span><b class=\"good\" id=\"lvProfit\">—</b></p>' +\n    '<p><span>زیان:</span><b class=\"bad\" id=\"lvLoss\">—</b></p>' +\n    '<p><span>مامەڵە:</span><b id=\"lvCnt\">—</b></p>';\n  if (bs) {\n    bs.parentNode.insertBefore(nb, bs);\n    // Paper stats: separate, always-visible card (bot tab) instead of hidden.\n    var paper = document.createElement(\"section\");\n    paper.className = \"box full\";\n    paper.setAttribute(\"data-t\", \"bot\");\n    paper.style.order = \"2\";\n    var ph = document.createElement(\"h2\");\n    ph.textContent = \"🧪 بۆتی خەیاڵی (Paper)\";\n    paper.appendChild(ph);\n    paper.appendChild(bs);\n    if (extra) paper.appendChild(extra);\n    // Always-visible controls for the paper trades (history clean-up / full reset).\n    var pb = document.createElement(\"div\");\n    pb.className = \"btns2\";\n    pb.style.marginTop = \"10px\";\n    pb.innerHTML =\n      '<button type=\"button\" class=\"btn red sm\" id=\"paperClear\">🗑️ سڕینەوەی کرێنە داخراوەکان</button>' +\n      '<button type=\"button\" class=\"btn sm\" id=\"paperResetAll\" style=\"background:#252058;border:1px solid var(--line)\">♻️ ڕیسێتی تەواو ($100)</button>' +\n      '<p class=\"note\" id=\"paperMsg\" role=\"status\" style=\"grid-column:1/-1\"></p>';\n    paper.appendChild(pb);\n    pb.querySelector(\"#paperClear\").addEventListener(\"click\", function () { window.paperServerReset(\"history\"); });\n    pb.querySelector(\"#paperResetAll\").addEventListener(\"click\", function () { window.paperServerReset(\"all\"); });\n    if (trades) paper.appendChild(trades);\n    card.parentNode.insertBefore(paper, card.nextSibling);\n  }\n\n  var msg = document.createElement(\"p\");\n  msg.className = \"note\";\n  msg.style.cssText = \"margin-top:8px;font-size:15px\";\n  card.appendChild(msg);\n\n  // Replace the buttons with clones so the old paper-bot click handlers are gone.\n  function fresh(id) {\n    var o = document.getElementById(id);\n    if (!o) return null;\n    var n = o.cloneNode(true);\n    o.parentNode.replaceChild(n, o);\n    return n;\n  }\n  var start = fresh(\"botStart\");\n  var stop = fresh(\"botStop\");\n\n  function tok() { try { return localStorage.getItem(\"ssb_token\") || \"\"; } catch (e) { return \"\"; } }\n  function call(path, method, body) {\n    return fetch(path, {\n      method: method,\n      headers: { \"Content-Type\": \"application/json\", \"Authorization\": \"Bearer \" + tok() },\n      body: body ? JSON.stringify(body) : undefined,\n      cache: \"no-store\"\n    }).then(function (r) {\n      return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, data: j }; });\n    });\n  }\n  function f4(n) { return (Math.round(n * 10000) / 10000).toFixed(4); }\n  function put(id, t) { var e = document.getElementById(id); if (e) e.textContent = t; }\n\n  function refresh() {\n    if (!tok()) {\n      msg.textContent = \"بۆ بینینی ئاماری ڕاستەقینە لە بەشی «بۆت» بچۆ ژوورەوە.\";\n      try { window.__lvChk && window.__lvChk(null); } catch (e) {}\n      return Promise.resolve();\n    }\n    return call(\"/live/status\", \"GET\").then(function (r) {\n      var s = r.data;\n      if (r.status === 401) { msg.textContent = \"سێشنەکە بەسەرچووە؛ لە بەشی «بۆت» دووبارە بچۆ ژوورەوە.\"; return; }\n      if (!s || s.error) { msg.textContent = \"هەڵە: \" + ((s && s.error) || r.status); return; }\n      var profit = 0, loss = 0, n = 0;\n      (s.positions || []).forEach(function (p) {\n        n++;\n        if (p.sold && p.receivedSol != null) {\n          var d = p.receivedSol - p.spentSol;\n          if (d > 0) profit += d; else loss -= d;\n        }\n      });\n      put(\"lvBal\", s.sol == null ? \"—\" : f4(s.sol) + \" SOL\");\n      put(\"lvProfit\", \"+\" + f4(profit) + \" SOL\");\n      put(\"lvLoss\", f4(loss) + \" SOL\");\n      put(\"lvCnt\", n + \" (دوایین ١٠)\");\n      if (start) start.style.opacity = s.armed ? 0.55 : 1;\n      if (stop) stop.style.opacity = s.armed ? 1 : 0.55;\n      var w = [];\n      if (!s.masterOn) w.push(\"LIVE_TRADING لە Cloudflare off ـە\");\n      if (s.halted) w.push(\"وەستێنراوە: \" + s.haltReason);\n      if (s.sol != null && s.sol < Number(s.buySol) + 0.02) w.push(\"باڵانس کەمە\");\n      msg.textContent = (s.armed ? \"✅ بۆتی ڕاستەقینە چالاکە\" : \"⛔ بۆتی ڕاستەقینە ڕاوەستاوە\");\n      try { window.__lvChk && window.__lvChk(s); } catch (e) {}\n    }).catch(function (e) { msg.textContent = \"هەڵە: \" + e.message; });\n  }\n\n  if (start) start.addEventListener(\"click\", function () {\n    if (!tok()) { msg.textContent = \"سەرەتا لە بەشی «بۆت» بچۆ ژوورەوە.\"; return; }\n    if (!confirm(\"بۆتی ڕاستەقینە دەست پێدەکات و بە پارەی ڕاستەقینە دەکڕێت. دڵنیایت؟\")) return;\n    call(\"/live/settings\", \"POST\", { enabled: true }).then(function (r) {\n      if (!r.data.ok) { msg.textContent = \"هەڵە: \" + (r.data.error || r.status); return; }\n      return call(\"/api/automation\", \"POST\", { enabled: true, paused: false }).then(refresh);\n    });\n  });\n  if (stop) stop.addEventListener(\"click\", function () {\n    if (!tok()) { msg.textContent = \"سەرەتا لە بەشی «بۆت» بچۆ ژوورەوە.\"; return; }\n    call(\"/live/settings\", \"POST\", { enabled: false }).then(function (r) {\n      if (!r.data.ok) { msg.textContent = \"هەڵە: \" + (r.data.error || r.status); return; }\n      return call(\"/api/automation\", \"POST\", { enabled: false }).then(refresh);\n    });\n  });\n\n  refresh();\n  setInterval(refresh, 6000);\n})();\n</script>\n<script>\n/* ===== Professional bot tab: real / paper separation, readiness checklists, visible buttons ===== */\n(function () {\n  if (window.__botPro) return; window.__botPro = 1;\n  var css = document.createElement(\"style\");\n  css.textContent =\n    \".seg{order:0;display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:5px;border-radius:16px;background:#0b0a26;border:1px solid var(--line);margin-bottom:2px}\" +\n    \".seg button{min-height:46px;border-radius:12px;font:inherit;font-weight:800;font-size:15px;color:#a9a8d6;background:transparent;border:0;display:flex;align-items:center;justify-content:center;gap:6px}\" +\n    \".seg button[aria-pressed=true].r{background:linear-gradient(90deg,#e02844,#ec3450);color:#fff;box-shadow:0 0 14px rgba(236,52,80,.4)}\" +\n    \".seg button[aria-pressed=true].p{background:linear-gradient(90deg,#6d3df0,#8b5cf6);color:#fff;box-shadow:0 0 14px rgba(139,92,246,.45)}\" +\n    \"body[data-tab=bot][data-sub=paper] .sub-real{display:none!important}\" +\n    \"body[data-sub=real] .sub-paper{display:none!important}\" +\n    \".ck{display:grid;gap:6px;margin:10px 0}\" +\n    \".ck .it{display:flex;gap:10px;align-items:flex-start;padding:9px 11px;border-radius:12px;background:rgba(8,6,40,.65);border:1px solid var(--line);font-size:13.5px;line-height:1.5}\" +\n    \".ck .it i{flex:none;width:22px;height:22px;border-radius:50%;display:grid;place-items:center;font-style:normal;font-weight:900;font-size:13px}\" +\n    \".ck .it.ok i{background:#04b863;color:#fff}.ck .it.no i{background:#e02844;color:#fff}.ck .it.wt i{background:#f59e0b;color:#1a1200}\" +\n    \".ck .it small{display:block;color:#a9a8d6;font-size:12px;margin-top:2px}\" +\n    \".ck .it .go{margin-inline-start:auto;flex:none;min-height:34px;padding:0 12px;border-radius:9px;background:#1260e2;color:#fff;font:inherit;font-weight:800;font-size:13px;border:0}\" +\n    \".live .btn:disabled{opacity:1;filter:none;background:#14133a;border:1.5px dashed #7a79c9;color:#d4d3ff;box-shadow:none}\" +\n    \".live .btn:disabled::before{content:'🔒';font-size:14px}\";\n  document.head.appendChild(css);\n\n  var card = document.querySelector(\".botcard\");\n  var srv = document.getElementById(\"srvBox\");\n  var live = document.querySelector(\".box.live\");\n  var papers = Array.prototype.filter.call(document.querySelectorAll('section.box[data-t=\"bot\"]'), function (x) {\n    return x.querySelector(\"#pBal\") || x.querySelector(\"#paperClear\");\n  });\n  [card, srv, live].forEach(function (x) { if (x) x.classList.add(\"sub-real\"); });\n  papers.forEach(function (x) { x.classList.add(\"sub-paper\"); });\n\n  var seg = document.createElement(\"div\");\n  seg.className = \"seg\"; seg.setAttribute(\"data-t\", \"bot\");\n  seg.innerHTML = '<button type=\"button\" class=\"r\" data-sub=\"real\">🔴 ڕاستەقینە</button><button type=\"button\" class=\"p\" data-sub=\"paper\">🧪 خەیاڵی</button>';\n  var host = (srv || card).parentNode;\n  host.insertBefore(seg, srv || card);\n  function setSub(v) {\n    document.body.dataset.sub = v;\n    try { localStorage.setItem(\"ssb_sub\", v); } catch (e) {}\n    Array.prototype.forEach.call(seg.querySelectorAll(\"button\"), function (b) { b.setAttribute(\"aria-pressed\", b.dataset.sub === v); });\n  }\n  seg.addEventListener(\"click\", function (e) { var b = e.target.closest(\"button\"); if (b) setSub(b.dataset.sub); });\n  var sv = \"real\"; try { sv = localStorage.getItem(\"ssb_sub\") || \"real\"; } catch (e) {}\n  setSub(sv === \"paper\" ? \"paper\" : \"real\");\n\n  function row(st, t, sub, btn) {\n    return '<div class=\"it ' + st + '\"><i>' + (st === \"ok\" ? \"✓\" : st === \"no\" ? \"✕\" : \"!\") + '</i><div>' + t + (sub ? \"<small>\" + sub + \"</small>\" : \"\") + \"</div>\" + (btn || \"\") + \"</div>\";\n  }\n\n  /* --- real bot (server wallet) checklist --- */\n  var lv = document.createElement(\"div\");\n  lv.className = \"ck\"; lv.id = \"lvChk\";\n  var anchor = card && card.querySelector(\".bot\");\n  if (anchor) anchor.parentNode.insertBefore(lv, anchor.nextSibling);\n  window.__lvChk = function (s) {\n    var tk = \"\"; try { tk = localStorage.getItem(\"ssb_token\") || \"\"; } catch (e) {}\n    if (!s) { lv.innerHTML = row(\"no\", \"چوونەژوورەوە\", \"لە بەشی «بۆتی سێرڤەر» وشەی نهێنی بنووسە.\"); return; }\n    var need = Number(s.buySol || 0) + 0.02, h = \"\";\n    h += row(\"ok\", \"پەیوەندی بە سێرڤەرەوە\", \"\");\n    h += row(s.masterOn ? \"ok\" : \"no\", \"کلیلی سەرەکی (LIVE_TRADING)\",\n      s.masterOn ? \"چالاکە\" : \"لە Cloudflare کوژاوەتەوە. لە Settings ← Variables ببینە و بیکە بە true (تەنها تۆ دەتوانیت).\");\n    h += row(s.sol != null && s.sol >= need ? \"ok\" : \"no\", \"باڵانسی بۆت\",\n      (s.sol == null ? \"—\" : Number(s.sol).toFixed(4)) + \" SOL · لانیکەم پێویستە \" + need.toFixed(3) + \" SOL\" +\n      (s.sol != null && s.sol < need ? \"<br>SOL بنێرە بۆ وۆڵێتی بۆت.\" : \"\"));\n    if (s.halted) h += row(\"no\", \"بۆت وەستێنراوە\", String(s.haltReason || \"\"));\n    h += row(s.armed ? \"ok\" : \"wt\", \"دۆخی بۆت\", s.armed ? \"کارا\" : \"ڕاوەستاوە؛ دوای ئەوەی خاڵەکانی سەرەوە سەوز بوون، «دەستپێکردنەوە» بگرە.\");\n    lv.innerHTML = h;\n  };\n  window.__lvChk(null);\n\n  /* --- Mainnet (Phantom) checklist --- */\n  window.__mnChk = function () {\n    var box = document.getElementById(\"mnChk\"); if (!box) return;\n    var wallet = !!document.querySelector(\"#wBtn\") && /دابڕان/.test((document.getElementById(\"wBtn\") || {}).textContent || \"\");\n    var risk = document.getElementById(\"liveRisk\");\n    var buyOn = !(document.getElementById(\"liveBuy\") || {}).disabled;\n    var h = \"\";\n    h += row(wallet ? \"ok\" : \"no\", \"Phantom\", wallet ? \"بەستراوەتەوە\" : \"نەبەستراوە\",\n      wallet ? \"\" : '<button type=\"button\" class=\"go\" id=\"mnConn\">ببەستەوە</button>');\n    h += row(buyOn || (typeof last !== \"undefined\" && last && last.ok) ? \"ok\" : \"wt\", \"کۆینی سەلامەت\",\n      \"لە بەشی «پشکنین» کۆینێک پشکنین بکە؛ کڕین تەنها بۆ کۆینی تێپەڕیو چالاکە.\");\n    h += row(risk && risk.checked ? \"ok\" : \"wt\", \"ئاگاداری مەترسی\", \"خانەی خوارەوە دیاری بکە.\");\n    box.innerHTML = h;\n    var c = document.getElementById(\"mnConn\");\n    if (c) c.onclick = function () { var b = document.getElementById(\"wBtn\"); if (b) b.click(); };\n  };\n  var rk = document.getElementById(\"liveRisk\");\n  if (rk) rk.addEventListener(\"change\", function () { window.__mnChk(); });\n  window.__mnChk();\n  setInterval(function () { if (document.body.dataset.tab === \"bot\") window.__mnChk(); }, 2500);\n})();\n</script>\n<script>\n/* ===== Pro dashboard layer for the real bot card ===== */\n(function () {\n  if (window.__botPro2) return; window.__botPro2 = 1;\n  var card = document.querySelector(\".botcard\"); if (!card) return;\n  var css = document.createElement(\"style\");\n  css.textContent =\n    \".botcard{padding:16px!important;background:radial-gradient(120% 90% at 100% 0,#3a12a8 0,#1a0663 45%,#0e0442 100%)!important;border:1px solid rgba(139,92,246,.45)!important}\" +\n    \".botcard>.bot{display:none!important}\" +\n    \".pro-top{display:flex;align-items:center;justify-content:space-between;gap:10px}\" +\n    \".pro-top h2{margin:0!important}\" +\n    \".pill{display:inline-flex;align-items:center;gap:7px;padding:7px 13px;border-radius:999px;font-weight:800;font-size:14px;border:1px solid transparent;white-space:nowrap}\" +\n    \".pill::before{content:'';width:9px;height:9px;border-radius:50%;background:currentColor}\" +\n    \".pill.on{color:#4ade80;background:rgba(4,184,99,.14);border-color:rgba(74,222,128,.45)}.pill.on::before{animation:pls 1.4s infinite}\" +\n    \".pill.off{color:#fb7185;background:rgba(224,40,68,.14);border-color:rgba(251,113,133,.45)}\" +\n    \".pill.wait{color:#fbbf24;background:rgba(245,158,11,.14);border-color:rgba(251,191,36,.45)}\" +\n    \"@keyframes pls{0%{box-shadow:0 0 0 0 currentColor}100%{box-shadow:0 0 0 9px transparent}}\" +\n    \".hero{margin-top:14px;padding:16px;border-radius:18px;background:linear-gradient(135deg,rgba(255,255,255,.09),rgba(255,255,255,.03));border:1px solid rgba(255,255,255,.12)}\" +\n    \".hero .lb{font-size:13px;color:#b9b8e8;display:flex;justify-content:space-between}\" +\n    \".hero .big{font-size:34px;font-weight:900;letter-spacing:.2px;direction:ltr;text-align:right;margin:4px 0 8px;font-variant-numeric:tabular-nums;color:#fff}\" +\n    \".hero .big small{font-size:15px;color:#a9a8d6;font-weight:700;margin-inline-start:6px}\" +\n    \".bar{height:8px;border-radius:99px;background:rgba(255,255,255,.1);overflow:hidden}.bar i{display:block;height:100%;width:0;border-radius:99px;background:linear-gradient(90deg,#e02844,#f59e0b,#04b863);transition:width .5s}\" +\n    \".hero .nd{font-size:12.5px;color:#a9a8d6;margin-top:7px}\" +\n    \".sg{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:10px}\" +\n    \".sg div{padding:11px 8px;border-radius:14px;background:rgba(8,6,40,.6);border:1px solid rgba(255,255,255,.09);text-align:center}\" +\n    \".sg span{display:block;font-size:12px;color:#a9a8d6;margin-bottom:3px}.sg b{font-size:16px;direction:ltr;display:block;font-variant-numeric:tabular-nums}\" +\n    \".acts{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px}\" +\n    \".acts .btn{min-height:56px!important;font-size:16px!important;border-radius:14px!important}\" +\n    \".sec-h{display:flex;justify-content:space-between;align-items:center;margin:16px 2px 6px;font-weight:800;font-size:15px}.sec-h em{font-style:normal;font-size:12.5px;color:#a9a8d6;font-weight:700}\" +\n    \".pos{display:grid;gap:7px}.pos .p{display:grid;grid-template-columns:auto 1fr auto;gap:10px;align-items:center;padding:10px 12px;border-radius:14px;background:rgba(8,6,40,.6);border:1px solid rgba(255,255,255,.09)}\" +\n    \".pos .ic2{width:38px;height:38px;border-radius:12px;display:grid;place-items:center;font-weight:900;background:linear-gradient(135deg,#6d3df0,#1260e2);color:#fff}\" +\n    \".pos .m b{display:block;font-size:14.5px}.pos .m small{color:#a9a8d6;font-size:12px;direction:ltr;display:block;text-align:right}\" +\n    \".pos .r{text-align:left;direction:ltr;font-weight:900;font-size:15px}.pos .r small{display:block;font-size:11.5px;font-weight:700;color:#a9a8d6}\" +\n    \".pos .up{color:#4ade80}.pos .dn{color:#fb7185}.pos .op{color:#fbbf24}.pos .empty{padding:16px;text-align:center;color:#a9a8d6;font-size:13.5px;border:1px dashed rgba(255,255,255,.18);border-radius:14px}\" +\n    \".botcard>.note{display:none}\" +\n    /* paper card */\n    \".sub-paper .bs{display:grid!important;grid-template-columns:repeat(3,1fr);gap:8px;border:0!important;background:none!important;padding:0!important}\" +\n    \".sub-paper .bs h3{grid-column:1/-1;margin:0 0 2px!important}\" +\n    \".sub-paper .bs p{display:block!important;margin:0!important;padding:11px 6px;border-radius:14px;background:rgba(8,6,40,.6);border:1px solid rgba(255,255,255,.09);text-align:center}\" +\n    \".sub-paper .bs p span{display:block;font-size:12px;color:#a9a8d6;margin-bottom:3px}.sub-paper .bs p b{font-size:17px;direction:ltr;display:block}\" +\n    /* mainnet card */\n    \".live{background:linear-gradient(180deg,rgba(60,8,30,.85),rgba(20,4,40,.95))!important}\" +\n    \".live>h2::after{content:'MAINNET';margin-inline-start:auto;font-size:11px;letter-spacing:1.5px;padding:3px 8px;border-radius:7px;background:#e02844;color:#fff;font-weight:900}\" +\n    \".live>h2{display:flex;align-items:center;gap:8px}\" +\n    \".live .btns .btn{min-height:56px!important;font-size:16px!important;border-radius:14px!important}\";\n  document.head.appendChild(css);\n\n  var start = document.getElementById(\"botStart\"), stop = document.getElementById(\"botStop\");\n  var h2 = card.querySelector(\"h2\");\n  var top = document.createElement(\"div\"); top.className = \"pro-top\";\n  var pill = document.createElement(\"span\"); pill.className = \"pill wait\"; pill.id = \"lvPill\"; pill.textContent = \"...\";\n  card.insertBefore(top, card.firstChild);\n  top.appendChild(h2); top.appendChild(pill);\n\n  var hero = document.createElement(\"div\"); hero.className = \"hero\";\n  hero.innerHTML = '<div class=\"lb\"><span>باڵانسی بۆت</span><span id=\"lvTime\" dir=\"ltr\" style=\"unicode-bidi:isolate\">—</span></div>' +\n    '<div class=\"big\"><span id=\"lvBal\">—</span></div><div class=\"bar\"><i id=\"lvBar\"></i></div><div class=\"nd\" id=\"lvNeed\"></div>';\n  var sg = document.createElement(\"div\"); sg.className = \"sg\";\n  sg.innerHTML = '<div><span>قازانج</span><b class=\"good\" id=\"lvProfit\">—</b></div><div><span>زیان</span><b class=\"bad\" id=\"lvLoss\">—</b></div><div><span>مامەڵە</span><b id=\"lvCnt\">—</b></div>';\n  var acts = document.createElement(\"div\"); acts.className = \"acts\";\n  if (start) acts.appendChild(start); if (stop) acts.appendChild(stop);\n  top.after(hero); hero.after(sg); sg.after(acts);\n\n  var lv = document.getElementById(\"lvChk\");\n  var hd = document.createElement(\"div\"); hd.className = \"sec-h\"; hd.innerHTML = \"<span>ئامادەیی بۆت</span><em id='lvScore'></em>\";\n  acts.after(hd); if (lv) hd.after(lv);\n  var ph = document.createElement(\"div\"); ph.className = \"sec-h\"; ph.innerHTML = \"<span>دوایین مامەڵەکان</span><em>١٠ دوایین</em>\";\n  var pos = document.createElement(\"div\"); pos.className = \"pos\"; pos.id = \"lvPos\";\n  (lv || hd).after(ph); ph.after(pos);\n  [hd, lv, ph, pos].forEach(function (x) { if (x) x.classList.add(\"lvx\"); });\n  pos.innerHTML = '<div class=\"empty\">هیچ مامەڵەیەک نییە.</div>';\n\n  function f4(n) { return (Math.round(n * 10000) / 10000).toFixed(4); }\n  function esc(x) { return String(x == null ? \"\" : x).replace(/[&<>\"']/g, function (c) { return { \"&\": \"&amp;\", \"<\": \"&lt;\", \">\": \"&gt;\", '\"': \"&quot;\", \"'\": \"&#39;\" }[c]; }); }\n  var old = window.__lvChk;\n  window.__lvChk = function (s) {\n    if (old) old(s);\n    var items = lv ? lv.querySelectorAll(\".it\") : [], ok = lv ? lv.querySelectorAll(\".it.ok\").length : 0;\n    document.getElementById(\"lvScore\").innerHTML = items.length ? '<bdi dir=\"ltr\">' + ok + \" / \" + items.length + \"</bdi>\" : \"\";\n    if (!s) { pill.className = \"pill off\"; pill.textContent = \"چوونەژوورەوە پێویستە\"; return; }\n    pill.className = \"pill \" + (s.armed ? \"on\" : (s.halted ? \"off\" : \"off\"));\n    pill.textContent = s.armed ? \"چالاک\" : (s.halted ? \"وەستێنراو\" : \"ڕاوەستاوە\");\n    var need = Number(s.buySol || 0) + 0.02, bal = Number(s.sol || 0);\n    document.getElementById(\"lvBal\").innerHTML = (s.sol == null ? \"—\" : f4(bal)) + \"<small>SOL</small>\";\n    document.getElementById(\"lvBar\").style.width = Math.max(0, Math.min(100, need ? bal / need * 100 : 0)) + \"%\";\n    document.getElementById(\"lvNeed\").textContent = bal >= need ? \"باڵانس بەشە بۆ کڕین ✓\" : \"پێویستە لانیکەم \" + need.toFixed(3) + \" SOL بۆ کڕین (\" + Number(s.buySol || 0) + \" + کرێ)\";\n    document.getElementById(\"lvTime\").textContent = new Date().toLocaleString(\"en-GB\",{day:\"2-digit\",month:\"short\",hour:\"2-digit\",minute:\"2-digit\",second:\"2-digit\",hour12:false});\n    var P = (s.positions || []).slice().reverse().slice(0, 10), h = \"\";\n    P.forEach(function (p) {\n      var nm = p.symbol || p.name || ((p.mint || \"?\").slice(0, 4) + \"…\"), sp = Number(p.spentSol), rc = Number(p.receivedSol);\n      var sold = !!p.sold && p.receivedSol != null, pc = sold && sp ? (rc - sp) / sp * 100 : null;\n      h += '<div class=\"p\"><div class=\"ic2\">' + esc(String(nm)[0] || \"?\") + '</div><div class=\"m\"><b>' + esc(nm) + '</b><small>' + (isFinite(sp) ? f4(sp) + \" SOL\" : \"\") + (sold ? \" → \" + f4(rc) : \"\") + '</small></div>' +\n        '<div class=\"r ' + (sold ? (pc >= 0 ? \"up\" : \"dn\") : \"op\") + '\">' + (sold ? (pc >= 0 ? \"+\" : \"\") + pc.toFixed(1) + \"%\" : \"کراوە\") + '<small>' + (sold ? (rc - sp >= 0 ? \"+\" : \"\") + f4(rc - sp) : \"چاوەڕێی فرۆشتن\") + '</small></div></div>';\n    });\n    pos.innerHTML = h || '<div class=\"empty\">هیچ مامەڵەیەک نییە.</div>';\n  };\n  window.__lvChk(null);\n})();\n</script>\n<script>\n/* settings: live session + wallet status */\n(function(){\n  var $=function(i){return document.getElementById(i)};\n  function tok(){try{return localStorage.getItem(\"ssb_token\")||\"\"}catch(e){return \"\"}}\n  function paint(){\n    var on=!!tok();\n    if($(\"sessTxt\"))$(\"sessTxt\").textContent=on?\"چوویتە ژوورەوە · بۆتی سێرڤەر کۆنترۆڵ دەکرێت\":\"نەچوویتە ژوورەوە\";\n    if($(\"sessBtn\"))$(\"sessBtn\").textContent=on?\"دەرچوون\":\"چوونەژوورەوە\";\n    var d=$(\"wBtn\"),w=$(\"wDot\");if(w&&d)w.className=\"wd\"+(/دابڕان/.test(d.textContent)?\" on\":\"\");\n  }\n  var b=$(\"sessBtn\");\n  if(b)b.onclick=function(){\n    if(tok()){var o=$(\"srvOut\");if(o)o.click();setTimeout(paint,400)}\n    else{if(typeof goTab===\"function\")goTab(\"bot\");setTimeout(function(){var f=$(\"srvPw\");if(f)f.focus()},300)}\n  };\n  paint();setInterval(function(){if(document.body.dataset.tab===\"set\")paint()},1500);\n})();\n</script>\n<script>\n/* live full clock: no Intl calls (slow on iPhone), aligned to the real second boundary */\n(function(){\n  var el=document.getElementById(\"liveClock\");if(!el)return;\n  el.style.cssText=\"margin-top:4px;height:20px;line-height:20px;font-size:13px;font-weight:800;color:#c4b5fd;letter-spacing:.3px;font-variant-numeric:tabular-nums;text-align:center;contain:layout style paint;white-space:nowrap\";\n  var D=[\"Sun\",\"Mon\",\"Tue\",\"Wed\",\"Thu\",\"Fri\",\"Sat\"],M=[\"Jan\",\"Feb\",\"Mar\",\"Apr\",\"May\",\"Jun\",\"Jul\",\"Aug\",\"Sep\",\"Oct\",\"Nov\",\"Dec\"];\n  function z(n){return n<10?\"0\"+n:\"\"+n}\n  var node=document.createTextNode(\"\");el.appendChild(node);\n  var lastSec=-1;\n  var mk=document.getElementById(\"mktClock\"),mkNode=null;\n  if(mk){mkNode=document.createTextNode(\"\");mk.appendChild(mkNode)}\n  function tick(){\n    var d=new Date(),sec=Math.floor(d.getTime()/1000);\n    if(sec===lastSec)return;lastSec=sec;\n    if(mkNode)mkNode.nodeValue=z(d.getHours())+\":\"+z(d.getMinutes())+\":\"+z(d.getSeconds());\n    node.nodeValue=\"\\uD83D\\uDD52 \"+D[d.getDay()]+\", \"+z(d.getDate())+\" \"+M[d.getMonth()]+\" \"+d.getFullYear()+\" \\u00B7 \"+z(d.getHours())+\":\"+z(d.getMinutes())+\":\"+z(d.getSeconds());\n  }\n  function loop(){tick();setTimeout(loop,1000-(Date.now()%1000)+3)}\n  loop();\n  function raf(){tick();requestAnimationFrame(raf)}\n  try{requestAnimationFrame(raf)}catch(e){}\n  [\"visibilitychange\",\"focus\",\"pageshow\",\"resume\"].forEach(function(ev){window.addEventListener(ev,tick);document.addEventListener(ev,tick)});\n})();\n</script>\n<script>\n/* collapse the raw server log (added by another script) into a tidy expandable row */\n(function(){\n  function wrap(){\n    var els=document.querySelectorAll(\"pre,p,div,span,code\");\n    for(var i=0;i<els.length;i++){\n      var e=els[i];\n      if(e.dataset.logd||e.children.length)continue;\n      if(!/^\\s*last run:/.test(e.textContent||\"\"))continue;\n      e.dataset.logd=\"1\";\n      var d=document.createElement(\"details\");d.className=\"logd\";\n      var sm=document.createElement(\"summary\");sm.textContent=\"\\uD83D\\uDCCB تۆماری سێرڤەر (وردەکاری)\";\n      e.parentNode.insertBefore(d,e);d.appendChild(sm);d.appendChild(e);\n    }\n  }\n  var t=0;\n  new MutationObserver(function(){clearTimeout(t);t=setTimeout(wrap,300)}).observe(document.body,{childList:true,subtree:true});\n  wrap();\n})();\n</script>\n<script>\n/* analysis of the server paper bot: which entry conditions win / lose */\n(function(){\n  var host=document.getElementById(\"paperClear\");host=host&&host.closest(\".btns2\");\n  if(!host)return;\n  var d=document.createElement(\"details\");d.className=\"an\";\n  d.innerHTML='<summary>\\uD83D\\uDCCA شیکاری بۆت (کام مەرجەکان دەبەنەوە؟)</summary><div id=\"anBody\" class=\"note\">بکەرەوە بۆ بارکردن...</div>';\n  host.after(d);\n  function esc(x){return String(x).replace(/[&<>]/g,function(c){return{\"&\":\"&amp;\",\"<\":\"&lt;\",\">\":\"&gt;\"}[c]})}\n  function load(){\n    var b=document.getElementById(\"anBody\");\n    var tk=\"\";try{tk=localStorage.getItem(\"ssb_token\")||\"\"}catch(e){}\n    if(!tk){b.textContent=\"بۆ بینینی شیکاری، لە بەشی «بۆتی سێرڤەر» بچۆ ژوورەوە.\";return}\n    b.textContent=\"چاوەڕێ بکە...\";\n    fetch(\"/api/analysis\",{headers:{Authorization:\"Bearer \"+tk}}).then(function(r){return r.json()}).then(function(j){\n      if(!j.ok){b.textContent=\"شیکاری بەردەست نییە.\";return}\n      var h=\"<p class='note'>\"+j.closed+\" مامەڵەی داخراو شیکار کرا\"+(j.closed<20?\" · <b>ژمارە کەمە، ئەنجامەکان هێشتا دڵنیا نین (باشترە ٢٠+ بێت)</b>\":\"\")+\"</p>\",tips=[];\n      Object.keys(j.features).forEach(function(k){\n        var f=j.features[k];if(!f.rows.length)return;\n        h+=\"<div class='ah'>\"+esc(f.title)+\"</div><table><tr><th>Range</th><th>N</th><th>Win%</th><th>Avg $</th><th>PnL $</th></tr>\";\n        f.rows.forEach(function(r){\n          h+=\"<tr><td>\"+esc(r.label)+\"</td><td>\"+r.n+\"</td><td>\"+r.winRatePct+\"%</td><td class='\"+(r.avg>=0?\"w\":\"l\")+\"'>\"+(r.avg>=0?\"+\":\"\")+r.avg+\"</td><td class='\"+(r.pnl>=0?\"w\":\"l\")+\"'>\"+(r.pnl>=0?\"+\":\"\")+r.pnl+\"</td></tr>\";\n          if(r.n>=3&&r.avg<0&&r.winRatePct<=34)tips.push(\"⚠️ \"+f.title+\" \"+r.label+\": \"+r.n+\" مامەڵە، تەنها \"+r.winRatePct+\"%ـیان بردەوە (ناوەند \"+r.avg+\"$)\");\n        });\n        h+=\"</table>\";\n      });\n      if(tips.length)h=\"<div class='tip'><b>مەرجی زەرەرمەند:</b><br>\"+tips.map(esc).join(\"<br>\")+\"</div>\"+h;\n      else if(j.closed>=1)h=\"<div class='tip'>تا ئێستا هیچ مەرجێک بە ڕوونی زەرەرمەند نەبووە (کەمتر لە ٣ مامەڵە لە هەر بەشێک).</div>\"+h;\n      b.innerHTML=h;\n    }).catch(function(){b.textContent=\"هەڵە لە بارکردن.\"});\n  }\n  d.addEventListener(\"toggle\",function(){if(d.open)load()});\n})();\n</script>\n<script>\n/* Solana Smart Bot — professional non-custodial wallet (send / receive / assets / activity)\n   Self-contained: injects its own \"والێت\" tab. Keys never touch this page: every transfer is signed inside Phantom. */\n(() => {\n\"use strict\";\nif (window.__SSBW) return;\nwindow.__SSBW = 1;\n\n/* ------------------------------------------------------------------ constants */\nconst RPCS = [\"https://solana-rpc.publicnode.com\", \"https://api.mainnet-beta.solana.com\", \"https://solana.drpc.org\"];\nconst SOL = \"So11111111111111111111111111111111111111112\";\nconst SYS = \"11111111111111111111111111111111\";\nconst TOKEN_PROG = \"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA\";\nconst TOKEN22 = \"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb\";\nconst ATA_PROG = \"ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL\";\nconst CB_PROG = \"ComputeBudget111111111111111111111111111111\";\nconst RENT_MIN_SYS = 890880n; // rent-exempt minimum for a 0-byte system account\nconst BASE_FEE = 5000n;\nconst $ = (s, r = document) => r.querySelector(s);\nconst esc = s => String(s ?? \"\").replace(/[&<>\"']/g, c => ({ \"&\": \"&amp;\", \"<\": \"&lt;\", \">\": \"&gt;\", '\"': \"&quot;\", \"'\": \"&#39;\" }[c]));\nconst ltr = s => `<bdi dir=\"ltr\">${s}</bdi>`;\n\n/* ------------------------------------------------------------------ byte helpers */\nconst A58 = \"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz\";\nconst enc58 = b => { let n = 0n; for (const x of b) n = n * 256n + BigInt(x); let o = \"\"; while (n > 0n) { o = A58[Number(n % 58n)] + o; n /= 58n; } for (const x of b) { if (x) break; o = \"1\" + o; } return o || \"1\"; };\nconst dec58 = s => { let n = 0n; for (const ch of s) { const i = A58.indexOf(ch); if (i < 0) throw new Error(\"bad base58\"); n = n * 58n + BigInt(i); } const out = []; while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; } for (const ch of s) { if (ch !== \"1\") break; out.unshift(0); } return Uint8Array.from(out); };\nconst isAddr = s => { try { return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s) && dec58(s).length === 32; } catch (e) { return false; } };\nconst cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };\nconst u64 = v => { const b = new Uint8Array(8); let n = BigInt(v); for (let i = 0; i < 8; i++) { b[i] = Number(n & 255n); n >>= 8n; } return b; };\nconst u32 = v => Uint8Array.of(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255);\nconst cu16 = n => { const o = []; for (;;) { const e = n & 0x7f; n >>= 7; if (n) o.push(e | 0x80); else { o.push(e); break; } } return Uint8Array.from(o); };\nconst sha256 = async b => new Uint8Array(await crypto.subtle.digest(\"SHA-256\", b));\n\n/* ------------------------------------------------------------------ ed25519 on-curve test + PDA / ATA derivation */\nconst P = (1n << 255n) - 19n;\nconst mod = a => { a %= P; return a < 0n ? a + P : a; };\nconst pw = (b, e) => { let r = 1n; b = mod(b); while (e > 0n) { if (e & 1n) r = r * b % P; b = b * b % P; e >>= 1n; } return r; };\nconst inv = a => pw(a, P - 2n);\nconst D = mod(-121665n * inv(121666n));\nfunction onCurve(b) {\n  let y = 0n;\n  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? b[i] & 127 : b[i]);\n  if (y >= P) return false;\n  const y2 = y * y % P, u = mod(y2 - 1n), v = mod(D * y2 + 1n), x2 = u * inv(v) % P;\n  return x2 === 0n || pw(x2, (P - 1n) / 2n) === 1n;\n}\nasync function findPda(seeds, program) {\n  const prog = dec58(program), tail = new TextEncoder().encode(\"ProgramDerivedAddress\");\n  for (let bump = 255; bump >= 0; bump--) {\n    const h = await sha256(cat(...seeds, Uint8Array.of(bump), prog, tail));\n    if (!onCurve(h)) return { addr: enc58(h), bump };\n  }\n  throw new Error(\"no PDA\");\n}\nconst deriveAta = async (owner, mint, tokenProg) => (await findPda([dec58(owner), dec58(tokenProg), dec58(mint)], ATA_PROG)).addr;\n\n/* ------------------------------------------------------------------ transaction builder (legacy message) */\nfunction buildMessage(payer, blockhash, ixs) {\n  const metas = new Map();\n  const add = (pk, s, w) => { const m = metas.get(pk) || { s: false, w: false }; m.s = m.s || !!s; m.w = m.w || !!w; metas.set(pk, m); };\n  add(payer, true, true);\n  for (const ix of ixs) { for (const k of ix.keys) add(k.pk, k.s, k.w); add(ix.prog, false, false); }\n  const all = [...metas.entries()];\n  const grp = (s, w) => all.filter(([, m]) => m.s === s && m.w === w).map(([pk]) => pk);\n  const ws = grp(true, true), rs = grp(true, false), wn = grp(false, true), rn = grp(false, false);\n  ws.splice(ws.indexOf(payer), 1); ws.unshift(payer);\n  const keys = [...ws, ...rs, ...wn, ...rn];\n  const parts = [Uint8Array.of(ws.length + rs.length, rs.length, rn.length), cu16(keys.length), ...keys.map(dec58), dec58(blockhash), cu16(ixs.length)];\n  for (const ix of ixs) parts.push(Uint8Array.of(keys.indexOf(ix.prog)), cu16(ix.keys.length), Uint8Array.from(ix.keys.map(k => keys.indexOf(k.pk))), cu16(ix.data.length), ix.data);\n  return cat(...parts);\n}\nconst serializeTx = msg => cat(cu16(1), new Uint8Array(64), msg);\nconst ixTransfer = (from, to, lamports) => ({ prog: SYS, keys: [{ pk: from, s: 1, w: 1 }, { pk: to, s: 0, w: 1 }], data: cat(u32(2), u64(lamports)) });\nconst ixTransferChecked = (src, mint, dst, owner, amount, dec, prog) => ({ prog, keys: [{ pk: src, s: 0, w: 1 }, { pk: mint, s: 0, w: 0 }, { pk: dst, s: 0, w: 1 }, { pk: owner, s: 1, w: 0 }], data: cat(Uint8Array.of(12), u64(amount), Uint8Array.of(dec)) });\nconst ixCreateAta = (payer, ata, owner, mint, prog) => ({ prog: ATA_PROG, keys: [{ pk: payer, s: 1, w: 1 }, { pk: ata, s: 0, w: 1 }, { pk: owner, s: 0, w: 0 }, { pk: mint, s: 0, w: 0 }, { pk: SYS, s: 0, w: 0 }, { pk: prog, s: 0, w: 0 }], data: Uint8Array.of(1) });\nconst ixCuLimit = n => ({ prog: CB_PROG, keys: [], data: cat(Uint8Array.of(2), u32(n)) });\nconst ixCuPrice = n => ({ prog: CB_PROG, keys: [], data: cat(Uint8Array.of(3), u64(n)) });\n\n/* ------------------------------------------------------------------ QR code (byte mode, ECC L, versions 1-10) */\nfunction qrMatrix(text) {\n  const bytes = [...new TextEncoder().encode(text)];\n  const ECC = [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18], BLK = [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4];\n  const raw = v => { let r = (16 * v + 128) * v + 64; if (v >= 2) { const n = Math.floor(v / 7) + 2; r -= (25 * n - 10) * n - 55; if (v >= 7) r -= 36; } return r; };\n  let ver = 1;\n  for (;; ver++) {\n    if (ver > 10) throw new Error(\"QR too long\");\n    const cap = Math.floor(raw(ver) / 8) - ECC[ver] * BLK[ver];\n    if (4 + (ver < 10 ? 8 : 16) + 8 * bytes.length <= cap * 8) break;\n  }\n  const dataCw = Math.floor(raw(ver) / 8) - ECC[ver] * BLK[ver];\n  const bits = [], put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };\n  put(4, 4); put(bytes.length, ver < 10 ? 8 : 16); bytes.forEach(b => put(b, 8));\n  put(0, Math.min(4, dataCw * 8 - bits.length)); while (bits.length % 8) bits.push(0);\n  for (let pad = 0xEC; bits.length < dataCw * 8; pad ^= 0xEC ^ 0x11) put(pad, 8);\n  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(\"\"), 2));\n  const mul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11D); z ^= ((y >>> i) & 1) * x; } return z; };\n  const divisor = deg => { const r = new Array(deg - 1).fill(0); r.push(1); let root = 1; for (let i = 0; i < deg; i++) { for (let j = 0; j < r.length; j++) { r[j] = mul(r[j], root); if (j + 1 < r.length) r[j] ^= r[j + 1]; } root = mul(root, 2); } return r; };\n  const remainder = (d, dv) => { const r = new Array(dv.length).fill(0); for (const b of d) { const f = b ^ r.shift(); r.push(0); dv.forEach((c, i) => { r[i] ^= mul(c, f); }); } return r; };\n  const nb = BLK[ver], el = ECC[ver], rawCw = Math.floor(raw(ver) / 8), nShort = nb - rawCw % nb, shortLen = Math.floor(rawCw / nb), dv = divisor(el);\n  const blocks = []; let k = 0;\n  for (let i = 0; i < nb; i++) { const dat = data.slice(k, k + shortLen - el + (i < nShort ? 0 : 1)); k += dat.length; const ecc = remainder(dat, dv); if (i < nShort) dat.push(0); blocks.push(dat.concat(ecc)); }\n  const cw = [];\n  for (let i = 0; i < blocks[0].length; i++) blocks.forEach((b, j) => { if (i !== shortLen - el || j >= nShort) cw.push(b[i]); });\n  const size = ver * 4 + 17, m = Array.from({ length: size }, () => new Array(size).fill(false)), fn = Array.from({ length: size }, () => new Array(size).fill(false));\n  const setF = (x, y, d) => { m[y][x] = d; fn[y][x] = true; };\n  for (let i = 0; i < size; i++) { setF(6, i, i % 2 === 0); setF(i, 6, i % 2 === 0); }\n  const finder = (x, y) => { for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)), xx = x + dx, yy = y + dy; if (xx >= 0 && xx < size && yy >= 0 && yy < size) setF(xx, yy, d !== 2 && d !== 4); } };\n  finder(3, 3); finder(size - 4, 3); finder(3, size - 4);\n  const na = ver === 1 ? 0 : Math.floor(ver / 7) + 2, step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (na * 2 - 2)) * 2, ap = ver === 1 ? [] : [6];\n  for (let pos = size - 7; ap.length < na && ver > 1; pos -= step) ap.splice(1, 0, pos);\n  for (let i = 0; i < na; i++) for (let j = 0; j < na; j++) if (!((i === 0 && j === 0) || (i === 0 && j === na - 1) || (i === na - 1 && j === 0))) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) setF(ap[i] + dx, ap[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);\n  const bit = (x, i) => ((x >>> i) & 1) !== 0;\n  const fmt = mask => {\n    const d = (1 << 3) | mask; let r = d; for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);\n    const b = ((d << 10) | r) ^ 0x5412;\n    for (let i = 0; i <= 5; i++) setF(8, i, bit(b, i)); setF(8, 7, bit(b, 6)); setF(8, 8, bit(b, 7)); setF(7, 8, bit(b, 8)); for (let i = 9; i < 15; i++) setF(14 - i, 8, bit(b, i));\n    for (let i = 0; i < 8; i++) setF(size - 1 - i, 8, bit(b, i)); for (let i = 8; i < 15; i++) setF(8, size - 15 + i, bit(b, i)); setF(8, size - 8, true);\n  };\n  fmt(0);\n  if (ver >= 7) { let r = ver; for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1F25); const b = (ver << 12) | r; for (let i = 0; i < 18; i++) { const c = bit(b, i), a = size - 11 + i % 3, bb = Math.floor(i / 3); setF(a, bb, c); setF(bb, a, c); } }\n  let idx = 0;\n  for (let right = size - 1; right >= 1; right -= 2) { if (right === 6) right = 5; for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) { const x = right - j, up = ((right + 1) & 2) === 0, y = up ? size - 1 - vert : vert; if (!fn[y][x] && idx < cw.length * 8) { m[y][x] = bit(cw[idx >>> 3], 7 - (idx & 7)); idx++; } } }\n  const mask = n => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { let inv2; switch (n) { case 0: inv2 = (x + y) % 2 === 0; break; case 1: inv2 = y % 2 === 0; break; case 2: inv2 = x % 3 === 0; break; case 3: inv2 = (x + y) % 3 === 0; break; case 4: inv2 = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break; case 5: inv2 = x * y % 2 + x * y % 3 === 0; break; case 6: inv2 = (x * y % 2 + x * y % 3) % 2 === 0; break; default: inv2 = ((x + y) % 2 + x * y % 3) % 2 === 0; } if (!fn[y][x] && inv2) m[y][x] = !m[y][x]; } };\n  const penalty = () => {\n    let r = 0;\n    const line = get => { let run = 1, hist = 0; for (let i = 0; i < size; i++) { const c = get(i); if (i > 0 && c === get(i - 1)) run++; else { if (run >= 5) r += run - 2; run = 1; } hist = ((hist << 1) | (c ? 1 : 0)) & 0x7FF; if (i >= 10 && (hist === 0x5D0 || hist === 0x05D)) r += 40; } if (run >= 5) r += run - 2; };\n    for (let y = 0; y < size; y++) line(i => m[y][i]);\n    for (let x = 0; x < size; x++) line(i => m[i][x]);\n    for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) { const c = m[y][x]; if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) r += 3; }\n    let dark = 0; for (const row of m) for (const c of row) if (c) dark++;\n    r += (Math.ceil(Math.abs(dark * 20 - size * size * 10) / (size * size)) - 1) * 10;\n    return r;\n  };\n  let best = 0, bestP = Infinity;\n  for (let n = 0; n < 8; n++) { mask(n); fmt(n); const p = penalty(); if (p < bestP) { bestP = p; best = n; } mask(n); }\n  mask(best); fmt(best);\n  return m;\n}\nfunction qrSvg(text, px = 220) {\n  const m = qrMatrix(text), n = m.length, q = 3, t = n + q * 2;\n  let d = \"\"; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m[y][x]) d += `M${x + q} ${y + q}h1v1h-1z`;\n  return `<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 ${t} ${t}\" width=\"${px}\" height=\"${px}\" shape-rendering=\"crispEdges\" role=\"img\" aria-label=\"QR\"><rect width=\"${t}\" height=\"${t}\" fill=\"#fff\"/><path d=\"${d}\" fill=\"#0b0a26\"/></svg>`;\n}\n\n/* ------------------------------------------------------------------ formatting */\nconst fmtUsd = v => !Number.isFinite(v) ? \"—\" : \"$\" + v.toLocaleString(\"en-US\", { minimumFractionDigits: 2, maximumFractionDigits: v < 1 && v > 0 ? 4 : 2 });\nconst trimNum = s => s.includes(\".\") ? s.replace(/0+$/, \"\").replace(/\\.$/, \"\") : s;\nfunction fmtRaw(raw, dec, maxFrac = 6) { // BigInt raw -> readable string (no float rounding)\n  raw = BigInt(raw); const neg = raw < 0n; if (neg) raw = -raw;\n  const s = raw.toString().padStart(dec + 1, \"0\"), whole = s.slice(0, s.length - dec) || \"0\", frac = dec ? s.slice(-dec) : \"\";\n  const w = whole.replace(/\\B(?=(\\d{3})+(?!\\d))/g, \",\");\n  return (neg ? \"-\" : \"\") + trimNum(dec ? w + \".\" + frac.slice(0, maxFrac) : w);\n}\nfunction parseAmt(str, dec) { // decimal string -> BigInt raw, or null\n  str = String(str).trim().replace(/,/g, \".\"); if (!/^\\d*\\.?\\d*$/.test(str) || str === \"\" || str === \".\") return null;\n  const [w, f = \"\"] = str.split(\".\"); if (f.length > dec) return null;\n  return BigInt(w || \"0\") * 10n ** BigInt(dec) + BigInt((f + \"0\".repeat(dec)).slice(0, dec) || \"0\");\n}\nconst short = (a, n = 4) => a ? a.slice(0, n) + \"…\" + a.slice(-n) : \"\";\nconst groups = a => a.match(/.{1,4}/g).join(\" \");\nconst ago = t => { if (!t) return \"\"; const s = Math.max(1, Math.floor(Date.now() / 1000 - t)); if (s < 60) return s + \"چ\"; if (s < 3600) return Math.floor(s / 60) + \"خولەک\"; if (s < 86400) return Math.floor(s / 3600) + \"کات\"; return Math.floor(s / 86400) + \"ڕۆژ\"; };\n\n/* ------------------------------------------------------------------ network */\nlet rpcFirst = 0;\nasync function rpc(method, params) {\n  let err;\n  for (let k = 0; k < RPCS.length; k++) {\n    const i = (rpcFirst + k) % RPCS.length;\n    try {\n      const r = await fetch(RPCS[i], { method: \"POST\", headers: { \"Content-Type\": \"application/json\" }, body: JSON.stringify({ jsonrpc: \"2.0\", id: 1, method, params }), signal: AbortSignal.timeout(9000) });\n      if (!r.ok) throw new Error(\"HTTP \" + r.status);\n      const j = await r.json(); if (j.error) throw new Error(j.error.message || \"RPC error\");\n      rpcFirst = i; return j.result;\n    } catch (e) { err = e; }\n  }\n  throw err;\n}\nasync function getJ(url) { const r = await fetch(url, { signal: AbortSignal.timeout(9000), cache: \"no-store\" }); if (!r.ok) throw new Error(\"HTTP \" + r.status); return r.json(); }\nconst lsGet = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch (e) { return d; } };\nconst lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } };\n\n/* ------------------------------------------------------------------ state */\nconst W = { addr: \"\", mode: \"\", sol: 0n, solPrice: NaN, tokens: [], activity: [], loading: false, view: \"assets\", at: 0, error: \"\" };\nlet META = lsGet(\"wl_meta\", {}); // mint -> {n,s,i,p,t}\nlet BOOK = lsGet(\"wl_book\", []);   // [{name,addr}]\nconst phantom = () => { const p = window.phantom?.solana || window.solana; return p && p.isPhantom ? p : null; };\n\nasync function loadMeta(mints) {\n  const need = mints.filter(m => !META[m] || Date.now() - META[m].t > 6 * 3600 * 1000);\n  for (let i = 0; i < need.length; i += 50) {\n    const chunk = need.slice(i, i + 50);\n    try {\n      const arr = await getJ(\"https://lite-api.jup.ag/tokens/v2/search?query=\" + chunk.map(encodeURIComponent).join(\",\"));\n      for (const t of Array.isArray(arr) ? arr : []) if (t && chunk.includes(t.id)) META[t.id] = { n: String(t.name || \"\"), s: String(t.symbol || \"\"), i: /^https:\\/\\//.test(t.icon || \"\") ? t.icon : \"\", p: Number(t.usdPrice) || 0, t: Date.now() };\n    } catch (e) { }\n    try { // price fallback / refresh\n      const pr = await getJ(\"https://lite-api.jup.ag/price/v3?ids=\" + chunk.map(encodeURIComponent).join(\",\"));\n      for (const m of chunk) { const p = Number(pr?.[m]?.usdPrice); if (p > 0) META[m] = { ...(META[m] || { n: \"\", s: \"\", i: \"\" }), p, t: Date.now() }; }\n    } catch (e) { }\n    for (const m of chunk) if (!META[m]) META[m] = { n: \"\", s: \"\", i: \"\", p: 0, t: Date.now() - 5 * 3600 * 1000 };\n  }\n  lsSet(\"wl_meta\", META);\n}\n\nasync function refresh(quiet) {\n  if (!W.addr || W.loading) return;\n  W.loading = true; if (!quiet) paint();\n  const addr = W.addr;\n  try {\n    const pa = { encoding: \"jsonParsed\", commitment: \"confirmed\" };\n    const [bal, t1, t2, sp] = await Promise.allSettled([\n      rpc(\"getBalance\", [addr, { commitment: \"confirmed\" }]),\n      rpc(\"getTokenAccountsByOwner\", [addr, { programId: TOKEN_PROG }, pa]),\n      rpc(\"getTokenAccountsByOwner\", [addr, { programId: TOKEN22 }, pa]),\n      getJ(\"https://lite-api.jup.ag/price/v3?ids=\" + SOL)\n    ]);\n    if (addr !== W.addr) return;\n    if (bal.status === \"fulfilled\") W.sol = BigInt(bal.value.value);\n    else if (!W.at) throw bal.reason;\n    if (sp.status === \"fulfilled\" && Number(sp.value?.[SOL]?.usdPrice) > 0) W.solPrice = Number(sp.value[SOL].usdPrice);\n    const byMint = new Map();\n    for (const [res, prog] of [[t1, TOKEN_PROG], [t2, TOKEN22]]) {\n      if (res.status !== \"fulfilled\") continue;\n      for (const a of res.value.value || []) {\n        const info = a.account?.data?.parsed?.info; if (!info) continue;\n        const amt = BigInt(info.tokenAmount?.amount || \"0\"); if (amt <= 0n) continue;\n        const cur = byMint.get(info.mint) || { mint: info.mint, prog, dec: Number(info.tokenAmount.decimals), total: 0n, acct: \"\", acctAmt: 0n };\n        cur.total += amt; if (amt > cur.acctAmt) { cur.acctAmt = amt; cur.acct = a.pubkey; }\n        byMint.set(info.mint, cur);\n      }\n    }\n    W.tokens = [...byMint.values()];\n    await loadMeta(W.tokens.map(t => t.mint));\n    W.at = Date.now(); W.error = \"\";\n  } catch (e) { W.error = \"نەتوانرا داتای والێت بخوێندرێتەوە: \" + (e.message || e); }\n  finally { W.loading = false; paint(); }\n  loadActivity();\n}\nasync function loadActivity() {\n  const addr = W.addr; if (!addr) return;\n  try {\n    const sigs = await rpc(\"getSignaturesForAddress\", [addr, { limit: 12 }]);\n    if (addr !== W.addr) return;\n    const old = new Map(W.activity.map(x => [x.sig, x.d]));\n    W.activity = sigs.map(s => ({ sig: s.signature, time: s.blockTime, err: !!s.err, d: old.get(s.signature) || null }));\n    paintActivity();\n    const txs = await Promise.allSettled(W.activity.slice(0, 8).map(a => a.d ? Promise.resolve(null) : rpc(\"getTransaction\", [a.sig, { encoding: \"jsonParsed\", maxSupportedTransactionVersion: 0, commitment: \"confirmed\" }])));\n    if (addr !== W.addr) return;\n    const mints = new Set();\n    txs.forEach((r, i) => {\n      if (r.status !== \"fulfilled\" || !r.value) return;\n      const t = r.value, keys = t.transaction.message.accountKeys.map(k => k.pubkey || k), ix = keys.indexOf(addr);\n      const solD = ix >= 0 ? BigInt(t.meta.postBalances[ix]) - BigInt(t.meta.preBalances[ix]) : 0n;\n      const tk = new Map();\n      for (const [list, sgn] of [[t.meta.preTokenBalances, -1n], [t.meta.postTokenBalances, 1n]]) for (const b of list || []) if (b.owner === addr) { const c = tk.get(b.mint) || { d: 0n, dec: b.uiTokenAmount.decimals }; c.d += sgn * BigInt(b.uiTokenAmount.amount); tk.set(b.mint, c); }\n      const tokD = [...tk.entries()].filter(([, v]) => v.d !== 0n).map(([mint, v]) => { mints.add(mint); return { mint, d: v.d, dec: v.dec }; });\n      W.activity[i].d = { solD, tokD, fee: BigInt(t.meta.fee || 0) };\n    });\n    if (mints.size) await loadMeta([...mints]);\n    paintActivity();\n  } catch (e) { paintActivity(e.message); }\n}\nconst tokInfo = t => { const m = META[t.mint] || {}; return { name: m.n || short(t.mint, 5), sym: m.s || short(t.mint, 3), icon: m.i || \"\", price: m.p || 0 }; };\nfunction totalUsd() {\n  let v = Number(W.sol) / 1e9 * (Number.isFinite(W.solPrice) ? W.solPrice : 0);\n  for (const t of W.tokens) v += Number(fmtRaw(t.total, t.dec, 18).replace(/,/g, \"\")) * (META[t.mint]?.p || 0);\n  return v;\n}\n\n/* ------------------------------------------------------------------ UI: styles + skeleton */\nconst CSS = `\n#wl{grid-column:1/-1;display:grid;gap:10px;font-family:inherit;color:#f4f2ff}\nbody:not([data-tab=\"wal\"]) [data-t=\"wal\"]{display:none!important}\nbody[data-tab=\"wal\"] .wrap>*:not([data-t=\"wal\"]):not(header){display:none!important}\nnav.bar>div.wl5{grid-template-columns:repeat(5,1fr)!important}\nnav.bar>div.wl5 button{font-size:11px}\n.wlc{background:linear-gradient(180deg,#0a0c34,#040b26);border:1.5px solid #4a2ba8;border-radius:18px;padding:14px;box-shadow:0 0 14px rgba(88,40,200,.4),inset 0 0 22px rgba(70,30,190,.3);min-width:0}\n.wl-hero{background:linear-gradient(155deg,#4c1db8 0%,#24106f 48%,#06194a 100%);border-color:#7c5cff;position:relative;overflow:hidden}\n.wl-hero::after{content:\"\";position:absolute;inset:-40% -20% auto auto;width:240px;height:240px;background:radial-gradient(circle,rgba(20,241,149,.22),transparent 65%);pointer-events:none}\n.wl-top{display:flex;align-items:center;justify-content:space-between;gap:8px;direction:ltr}\n.wl-net{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:800;padding:4px 10px;border-radius:99px;background:rgba(0,0,0,.28);border:1px solid rgba(255,255,255,.14)}\n.wl-net i{width:8px;height:8px;border-radius:50%;background:#14f195;box-shadow:0 0 8px #14f195}\n.wl-chip{display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:700;padding:5px 10px;border-radius:99px;background:rgba(0,0,0,.28);border:1px solid rgba(255,255,255,.14);color:#e9e4ff;cursor:pointer;direction:ltr}\n.wl-bal{margin:14px 0 2px;text-align:center}\n.wl-bal b{display:block;font-size:34px;font-weight:900;letter-spacing:.3px;direction:ltr}\n.wl-bal span{font-size:14px;color:#cfc7ff;direction:ltr;display:inline-block}\n.wl-acts{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:14px}\n.wl-act{display:flex;flex-direction:column;align-items:center;gap:6px;background:rgba(0,0,0,.26);border:1px solid rgba(255,255,255,.14);border-radius:14px;padding:10px 2px;color:#fff;font:inherit;font-size:13px;font-weight:800;cursor:pointer}\n.wl-act svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}\n.wl-act:disabled{opacity:.4;cursor:not-allowed}\n.wl-act.pri{background:linear-gradient(135deg,#7c5cff,#3b82f6);border-color:#a78bfa}\n.wl-act.pri2{background:linear-gradient(135deg,#0fb872,#14f195);color:#032b1a;border-color:#5dffbf}\n.wl-seg{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;padding:5px;border-radius:14px;background:#0b0a2e;border:1px solid #3b2299}\n.wl-seg button{font:inherit;font-size:14px;font-weight:800;color:#b3afe0;background:none;border:0;border-radius:10px;padding:9px 4px;cursor:pointer}\n.wl-seg button[aria-pressed=\"true\"]{background:#2b1fa3;color:#fff}\n.wl-row{display:flex;align-items:center;gap:12px;padding:11px 2px;border-bottom:1px solid rgba(124,92,255,.22);cursor:pointer;min-width:0}\n.wl-row:last-child{border:0}\n.wl-ic{width:42px;height:42px;border-radius:50%;flex:none;background:#1a1260;display:grid;place-items:center;font-weight:900;font-size:16px;overflow:hidden;border:1px solid #46349f}\n.wl-ic img{width:100%;height:100%;object-fit:cover}\n.wl-m{flex:1;min-width:0}\n.wl-m b{display:block;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.wl-m small{display:block;font-size:12px;color:#b3afe0}\n.wl-r{text-align:end;direction:ltr;flex:none}\n.wl-r b{display:block;font-size:15px}\n.wl-r small{font-size:12px;color:#b3afe0}\n.wl-up{color:#4ade80}.wl-dn{color:#fb7185}\n.wl-empty{padding:22px 8px;text-align:center;color:#b3afe0;font-size:14px;line-height:1.8}\n.wl-note{font-size:12.5px;color:#b3afe0;line-height:1.7}\n.wl-warn{font-size:13px;line-height:1.7;padding:9px 11px;border-radius:12px;background:rgba(251,191,36,.12);border:1px solid rgba(251,191,36,.5);color:#fde68a}\n.wl-bad{font-size:13px;line-height:1.7;padding:9px 11px;border-radius:12px;background:rgba(244,63,94,.14);border:1px solid rgba(244,63,94,.55);color:#fecdd3}\n.wl-ok{font-size:13px;line-height:1.7;padding:9px 11px;border-radius:12px;background:rgba(34,197,94,.14);border:1px solid rgba(34,197,94,.5);color:#bbf7d0}\n.wl-in{width:100%;height:50px;border-radius:12px;border:1.5px solid #3b2299;background:#020a1e;color:#f4f2ff;font:inherit;font-size:16px;padding:0 12px;direction:ltr;outline:0}\n.wl-in:focus{border-color:#7c5cff}\n.wl-btn{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:52px;border-radius:14px;border:0;font:inherit;font-size:16px;font-weight:900;color:#fff;cursor:pointer;background:linear-gradient(90deg,#1260e2,#7c5cff)}\n.wl-btn.green{background:linear-gradient(90deg,#02b862,#14f195);color:#032b1a}\n.wl-btn.ghost{background:#252058;border:1px solid #4a2ba8;font-weight:800}\n.wl-btn:disabled{opacity:.45;cursor:not-allowed}\n.wl-mini{height:40px;padding:0 14px;border-radius:10px;border:1px solid #4a2ba8;background:#252058;color:#fff;font:inherit;font-size:13px;font-weight:800;cursor:pointer}\n.wl-ov{position:fixed;inset:0;z-index:60;background:rgba(2,0,20,.72);-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);display:flex;align-items:flex-end;justify-content:center}\n.wl-sheet{width:100%;max-width:560px;max-height:92vh;overflow:auto;background:linear-gradient(180deg,#120a45,#070b2a);border:1.5px solid #5b3fd0;border-bottom:0;border-radius:24px 24px 0 0;padding:16px 16px calc(20px + env(safe-area-inset-bottom));color:#f4f2ff;font-family:inherit;box-shadow:0 -10px 40px rgba(88,40,200,.5);animation:wlup .22s ease-out}\n@keyframes wlup{from{transform:translateY(40px);opacity:0}}\n.wl-sh{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}\n.wl-sh h3{font-size:18px;font-weight:900}\n.wl-x{width:38px;height:38px;border-radius:50%;border:1px solid #4a2ba8;background:#252058;color:#fff;font-size:18px;cursor:pointer}\n.wl-lab{display:flex;justify-content:space-between;align-items:center;font-size:13px;color:#b3afe0;margin:12px 0 6px;font-weight:700}\n.wl-lab button{background:none;border:0;color:#93c5fd;font:inherit;font-weight:800;cursor:pointer}\n.wl-qr{display:grid;place-items:center;margin:6px 0 10px}\n.wl-qr svg{border-radius:16px;border:6px solid #fff;background:#fff;max-width:100%;height:auto}\n.wl-addr{font-size:15px;font-weight:800;letter-spacing:.4px;direction:ltr;text-align:center;line-height:1.7;word-break:break-all;padding:10px;border-radius:12px;background:#020a1e;border:1px solid #3b2299}\n.wl-kv{display:flex;justify-content:space-between;gap:10px;padding:9px 0;border-bottom:1px solid rgba(124,92,255,.2);font-size:14px}\n.wl-kv:last-child{border:0}\n.wl-kv span{color:#b3afe0}.wl-kv b{direction:ltr;text-align:end;overflow-wrap:anywhere}\n.wl-speed{display:grid;grid-template-columns:1fr 1fr;gap:8px}\n.wl-speed button{font:inherit;font-size:13.5px;font-weight:800;padding:10px 6px;border-radius:12px;border:1.5px solid #3b2299;background:#0b0a2e;color:#b3afe0;cursor:pointer}\n.wl-speed button[aria-pressed=\"true\"]{border-color:#7c5cff;background:#2b1fa3;color:#fff}\n.wl-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}\n.wl-chips button{font:inherit;font-size:12.5px;font-weight:700;padding:6px 10px;border-radius:99px;border:1px solid #4a2ba8;background:#1a1460;color:#e9e4ff;cursor:pointer;direction:ltr}\n.wl-spin{width:56px;height:56px;border-radius:50%;border:5px solid rgba(124,92,255,.25);border-top-color:#14f195;animation:wlsp 1s linear infinite;margin:14px auto}\n@keyframes wlsp{to{transform:rotate(360deg)}}\n.wl-big{font-size:46px;text-align:center;margin:8px 0}\n.wl-toast{position:fixed;left:50%;bottom:calc(110px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:80;background:#14f195;color:#032b1a;font-weight:900;font-size:14px;padding:10px 18px;border-radius:99px;box-shadow:0 6px 24px rgba(0,0,0,.5);animation:wlup .2s}\n.wl-toast.err{background:#fb7185;color:#fff}\n`;\nconst IC = {\n  send: '<svg viewBox=\"0 0 24 24\"><path d=\"M5 19L19 5\"/><path d=\"M8 5h11v11\"/></svg>',\n  recv: '<svg viewBox=\"0 0 24 24\"><path d=\"M19 5L5 19\"/><path d=\"M16 19H5V8\"/></svg>',\n  sync: '<svg viewBox=\"0 0 24 24\"><path d=\"M20 11a8 8 0 0 0-14-4.5L4 9\"/><path d=\"M4 4v5h5\"/><path d=\"M4 13a8 8 0 0 0 14 4.5L20 15\"/><path d=\"M20 20v-5h-5\"/></svg>',\n  out: '<svg viewBox=\"0 0 24 24\"><path d=\"M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4\"/><path d=\"M16 17l5-5-5-5\"/><path d=\"M21 12H9\"/></svg>',\n  plug: '<svg viewBox=\"0 0 24 24\"><path d=\"M9 2v6M15 2v6\"/><path d=\"M6 8h12v4a6 6 0 0 1-12 0z\"/><path d=\"M12 18v4\"/></svg>',\n  copy: '<svg viewBox=\"0 0 24 24\" width=\"16\" height=\"16\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"9\" y=\"9\" width=\"11\" height=\"11\" rx=\"2\"/><path d=\"M5 15V6a2 2 0 0 1 2-2h9\"/></svg>',\n  wallet: '<svg class=\"ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M3 7a2 2 0 0 1 2-2h12v4\"/><path d=\"M3 7v11a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1H5a2 2 0 0 1-2-2z\"/><circle cx=\"16.5\" cy=\"14.5\" r=\"1.2\"/></svg>'\n};\nlet root, sheetEl;\nfunction ensureUI() {\n  if (root) return true;\n  const wrap = $(\"main.wrap\") || $(\".wrap\");\n  const bar = $(\"nav.bar > div\");\n  if (!wrap) return false;\n  const st = document.createElement(\"style\"); st.textContent = CSS; document.head.appendChild(st);\n  root = document.createElement(\"section\"); root.id = \"wl\"; root.setAttribute(\"data-t\", \"wal\");\n  const z = parseFloat(getComputedStyle(wrap).zoom) || 1; if (z !== 1) root.style.zoom = String(1 / z);\n  wrap.appendChild(root);\n  if (bar) {\n    bar.classList.add(\"wl5\");\n    const b = document.createElement(\"button\"); b.setAttribute(\"role\", \"tab\"); b.dataset.go = \"wal\"; b.setAttribute(\"aria-selected\", \"false\"); b.innerHTML = IC.wallet + \"والێت\";\n    b.onclick = () => { if (typeof window.goTab === \"function\") window.goTab(\"wal\"); else { document.body.dataset.tab = \"wal\"; window.scrollTo(0, 0); } bar.querySelectorAll(\"button\").forEach(x => x.setAttribute(\"aria-selected\", x === b)); lsSet(\"ssb_tab_w\", 1); refresh(true); };\n    bar.appendChild(b);\n  }\n  root.addEventListener(\"click\", onRoot);\n  root.addEventListener(\"input\", e => { if (e.target.id === \"wlWatch\") { /* noop */ } });\n  return true;\n}\nfunction toast(msg, err) { const t = document.createElement(\"div\"); t.className = \"wl-toast\" + (err ? \" err\" : \"\"); t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), 2200); }\nasync function copyText(s) { try { await navigator.clipboard.writeText(s); } catch (e) { const ta = document.createElement(\"textarea\"); ta.value = s; document.body.appendChild(ta); ta.select(); try { document.execCommand(\"copy\"); } catch (_) { } ta.remove(); } toast(\"لەبەرگیرایەوە ✓\"); }\n\n/* ------------------------------------------------------------------ main panel */\nfunction paint() {\n  if (!root) return;\n  if (!W.addr) {\n    const hasP = !!phantom();\n    root.innerHTML = `<div class=\"wlc wl-hero\"><div class=\"wl-top\"><span class=\"wl-net\"><i></i>Solana Mainnet</span><span></span></div>\n      <div class=\"wl-bal\" style=\"margin-top:22px\"><b style=\"font-size:26px\">والێتی ڕاستەقینە</b><span>ناردن، وەرگرتن و بەڕێوەبردنی دراوەکانت</span></div>\n      <div style=\"margin-top:18px\">${hasP ? `<button class=\"wl-btn\" data-a=\"connect\">${IC.plug.replace(\"<svg\", '<svg width=\"22\" height=\"22\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"')} بەستنەوەی Phantom</button>`\n        : `<div class=\"wl-warn\">Phantom لەم براوزەرەدا نەدۆزرایەوە. ئەم لاپەڕەیە لە براوزەری ناو ئەپی Phantom (🌐) بکەرەوە:</div><a class=\"wl-btn\" style=\"margin-top:10px;text-decoration:none\" href=\"https://phantom.app/ul/browse/${encodeURIComponent(location.href)}?ref=${encodeURIComponent(location.origin)}\">کردنەوە لە Phantom</a>`}</div></div>\n      <div class=\"wlc\"><div class=\"wl-lab\" style=\"margin-top:0\"><span>تەنها بینین (بێ واژۆ)</span></div>\n        <input id=\"wlWatch\" class=\"wl-in\" placeholder=\"Public address ...\" autocomplete=\"off\" autocapitalize=\"off\" spellcheck=\"false\" value=\"${esc(lsGet(\"wl_watch\", \"\"))}\">\n        <button class=\"wl-btn ghost\" style=\"margin-top:8px\" data-a=\"watch\">بینینی باڵانس</button>\n        <p class=\"wl-note\" style=\"margin-top:10px\">🔒 کلیلی تایبەتی و Seed Phrase هەرگیز لەم لاپەڕەیەدا نانووسرێن و هیچ شوێنێک نانێردرێن. هەموو ناردنێک تەنها لە ناو Phantom واژۆ دەکرێت.</p></div>`;\n    return;\n  }\n  const can = W.mode === \"phantom\", usd = totalUsd(), solUi = fmtRaw(W.sol, 9, 5);\n  root.innerHTML = `<div class=\"wlc wl-hero\"><div class=\"wl-top\"><span class=\"wl-net\"><i></i>Solana Mainnet${W.mode === \"watch\" ? \" · بینین\" : \"\"}</span><span class=\"wl-chip\" data-a=\"copyaddr\">${IC.copy}${esc(short(W.addr, 5))}</span></div>\n      <div class=\"wl-bal\"><b>${W.at ? fmtUsd(usd) : \"…\"}</b><span>${ltr(solUi + \" SOL\")}${Number.isFinite(W.solPrice) ? \" · \" + ltr(\"1 SOL = \" + fmtUsd(W.solPrice)) : \"\"}</span></div>\n      <div class=\"wl-acts\">\n        <button class=\"wl-act pri\" data-a=\"send\" ${can ? \"\" : \"disabled\"}>${IC.send}ناردن</button>\n        <button class=\"wl-act pri2\" data-a=\"recv\">${IC.recv}وەرگرتن</button>\n        <button class=\"wl-act\" data-a=\"refresh\">${W.loading ? '<span class=\"wl-spin\" style=\"width:22px;height:22px;border-width:3px;margin:1px\"></span>' : IC.sync}نوێکردنەوە</button>\n        <button class=\"wl-act\" data-a=\"logout\">${IC.out}دەرچوون</button></div></div>\n    ${W.error ? `<div class=\"wl-bad\">${esc(W.error)}</div>` : \"\"}\n    <div class=\"wl-seg\" role=\"tablist\"><button data-v=\"assets\" aria-pressed=\"${W.view === \"assets\"}\">دراوەکان</button><button data-v=\"activity\" aria-pressed=\"${W.view === \"activity\"}\">چالاکی</button><button data-v=\"book\" aria-pressed=\"${W.view === \"book\"}\">ناونیشانەکان</button></div>\n    <div class=\"wlc\" id=\"wlBody\"></div>`;\n  paintBody();\n}\nfunction paintBody() {\n  const el = $(\"#wlBody\"); if (!el) return;\n  if (W.view === \"assets\") {\n    const rows = [`<div class=\"wl-row\" data-send=\"SOL\"><div class=\"wl-ic\" style=\"background:linear-gradient(135deg,#9945ff,#14f195)\">◎</div><div class=\"wl-m\"><b>Solana</b><small>SOL</small></div><div class=\"wl-r\"><b>${esc(fmtRaw(W.sol, 9, 5))}</b><small>${fmtUsd(Number(W.sol) / 1e9 * (Number.isFinite(W.solPrice) ? W.solPrice : NaN))}</small></div></div>`];\n    for (const t of W.tokens.slice().sort((a, b) => (META[b.mint]?.p || 0) * Number(b.total) / 10 ** b.dec - (META[a.mint]?.p || 0) * Number(a.total) / 10 ** a.dec)) {\n      const i = tokInfo(t), ui = Number(fmtRaw(t.total, t.dec, 18).replace(/,/g, \"\"));\n      rows.push(`<div class=\"wl-row\" data-send=\"${esc(t.mint)}\"><div class=\"wl-ic\">${i.icon ? `<img alt=\"\" referrerpolicy=\"no-referrer\" src=\"${esc(i.icon)}\">` : esc((i.sym || \"?\")[0])}</div><div class=\"wl-m\"><b>${esc(i.name)}</b><small>${esc(i.sym)}${t.prog === TOKEN22 ? \" · Token-2022\" : \"\"}</small></div><div class=\"wl-r\"><b>${esc(fmtRaw(t.total, t.dec, 4))}</b><small>${i.price ? fmtUsd(ui * i.price) : \"—\"}</small></div></div>`);\n    }\n    el.innerHTML = rows.join(\"\") + (W.tokens.length ? \"\" : `<div class=\"wl-empty\">هیچ تۆکنێک نییە. دەتوانیت SOL یان هەر تۆکنێکی Solana وەربگریت.</div>`);\n  } else if (W.view === \"activity\") { paintActivity(); }\n  else {\n    el.innerHTML = `<div class=\"wl-lab\" style=\"margin-top:0\"><span>پاشەکەوتکردنی ناونیشانێکی نوێ</span></div>\n      <input id=\"wlBN\" class=\"wl-in\" style=\"direction:rtl\" placeholder=\"ناو (بۆ نموونە: هاوڕێ)\" maxlength=\"24\"><input id=\"wlBA\" class=\"wl-in\" style=\"margin-top:8px\" placeholder=\"Public address ...\" autocomplete=\"off\" autocapitalize=\"off\" spellcheck=\"false\">\n      <button class=\"wl-btn ghost\" style=\"margin-top:8px\" data-a=\"bookadd\">زیادکردن</button><div style=\"margin-top:10px\">${BOOK.length ? BOOK.map((b, i) => `<div class=\"wl-row\" style=\"cursor:default\"><div class=\"wl-ic\">${esc((b.name || \"?\")[0])}</div><div class=\"wl-m\"><b>${esc(b.name)}</b><small dir=\"ltr\">${esc(short(b.addr, 6))}</small></div><button class=\"wl-mini\" data-bsend=\"${i}\" ${W.mode === \"phantom\" ? \"\" : \"disabled\"}>ناردن</button><button class=\"wl-mini\" data-bdel=\"${i}\" style=\"margin-inline-start:6px\">✕</button></div>`).join(\"\") : `<div class=\"wl-empty\">هیچ ناونیشانێک پاشەکەوت نەکراوە.</div>`}</div>`;\n  }\n}\nfunction paintActivity(err) {\n  if (W.view !== \"activity\") return;\n  const el = $(\"#wlBody\"); if (!el) return;\n  if (!W.activity.length) { el.innerHTML = `<div class=\"wl-empty\">${err ? \"چالاکی نەخوێندرایەوە: \" + esc(err) : \"هێشتا هیچ مامەڵەیەک نییە، یان دەخوێندرێتەوە…\"}</div>`; return; }\n  el.innerHTML = W.activity.map(a => {\n    let main = \"مامەڵە\", cls = \"\", sub = \"\";\n    const d = a.d;\n    if (d) {\n      const t = d.tokD[0];\n      if (t) { const i = tokInfo({ mint: t.mint }); const pos = t.d > 0n; main = (pos ? \"+\" : \"−\") + fmtRaw(pos ? t.d : -t.d, t.dec, 4) + \" \" + i.sym; cls = pos ? \"wl-up\" : \"wl-dn\"; sub = pos ? \"وەرگیرا\" : \"نێردرا\"; }\n      else { const net = d.solD + (d.solD < 0n ? d.fee : 0n); if (net !== 0n || d.solD !== 0n) { const pos = d.solD > 0n; main = (pos ? \"+\" : \"−\") + fmtRaw(pos ? d.solD : -d.solD, 9, 5) + \" SOL\"; cls = pos ? \"wl-up\" : \"wl-dn\"; sub = pos ? \"وەرگیرا\" : \"نێردرا\"; } }\n    }\n    return `<a class=\"wl-row\" style=\"text-decoration:none;color:inherit\" target=\"_blank\" rel=\"noopener noreferrer\" href=\"https://solscan.io/tx/${encodeURIComponent(a.sig)}\"><div class=\"wl-ic\">${a.err ? \"✕\" : (cls === \"wl-up\" ? \"↙\" : cls === \"wl-dn\" ? \"↗\" : \"⇄\")}</div><div class=\"wl-m\"><b class=\"${cls}\" dir=\"ltr\" style=\"text-align:start\">${esc(main)}</b><small>${esc(a.err ? \"شکستی هێنا\" : sub || \"پشتڕاستکراوە\")} · ${esc(ago(a.time))}</small></div><div class=\"wl-r\"><small>${esc(short(a.sig, 4))}</small></div></a>`;\n  }).join(\"\");\n}\n\n/* ------------------------------------------------------------------ sheets */\nfunction openSheet(html) {\n  closeSheet();\n  sheetEl = document.createElement(\"div\"); sheetEl.className = \"wl-ov\";\n  sheetEl.innerHTML = `<div class=\"wl-sheet\" role=\"dialog\" aria-modal=\"true\" dir=\"rtl\">${html}</div>`;\n  sheetEl.addEventListener(\"click\", e => { if (e.target === sheetEl) closeSheet(); });\n  document.body.appendChild(sheetEl); return sheetEl.firstChild;\n}\nfunction closeSheet() { if (sheetEl) { sheetEl.remove(); sheetEl = null; } }\nconst head = t => `<div class=\"wl-sh\"><h3>${t}</h3><button class=\"wl-x\" data-sa=\"close\" aria-label=\"داخستن\">✕</button></div>`;\n\nfunction openReceive() {\n  let amount = \"\";\n  const sh = openSheet(\"\");\n  const draw = () => {\n    let uri = W.addr; const a = amount && Number(amount) > 0 ? amount : \"\";\n    if (a) uri = \"solana:\" + W.addr + \"?amount=\" + encodeURIComponent(a);\n    let svg; try { svg = qrSvg(uri, 230); } catch (e) { svg = \"\"; }\n    sh.innerHTML = head(\"وەرگرتن\") + `<div class=\"wl-qr\">${svg}</div>\n      <div class=\"wl-addr\">${esc(groups(W.addr))}</div>\n      <div class=\"wl-acts\" style=\"grid-template-columns:1fr 1fr;margin-top:10px\"><button class=\"wl-btn\" data-sa=\"copy\">${IC.copy} لەبەرگرتنەوە</button><button class=\"wl-btn ghost\" data-sa=\"share\">هاوبەشکردن</button></div>\n      <div class=\"wl-lab\"><span>بڕی داواکراو (ئیختیاری، SOL)</span></div>\n      <input id=\"wlRA\" class=\"wl-in\" inputmode=\"decimal\" placeholder=\"0.00\" value=\"${esc(amount)}\">\n      <p class=\"wl-note\" style=\"margin-top:10px\">${a ? \"QR ی داواکاری پارەدان (Solana Pay) دروست کرا.\" : \"ئەم QR ناونیشانی والێتەکەتە.\"} تەنها <b>Solana</b> و تۆکنەکانی SPL بنێرە بۆ ئەم ناونیشانە؛ ناردنی دراوی تر لە شەبەکەیەکی دیکەوە دەبێتە هۆی لەدەستدانی.</p>`;\n    const inp = $(\"#wlRA\", sh); inp.oninput = () => { amount = inp.value.replace(\",\", \".\"); clearTimeout(draw.t); draw.t = setTimeout(() => { draw(); const n = $(\"#wlRA\", sh); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 450); };\n  };\n  draw();\n  sh.onclick = async e => {\n    const a = e.target.closest(\"[data-sa]\")?.dataset.sa; if (!a) return;\n    if (a === \"close\") closeSheet();\n    if (a === \"copy\") copyText(W.addr);\n    if (a === \"share\") { try { await navigator.share({ title: \"Solana address\", text: W.addr }); } catch (er) { copyText(W.addr); } }\n  };\n}\n\n/* ---- send flow ---- */\nconst S = { asset: \"SOL\", to: \"\", amt: \"\", fast: false, step: 1, info: null, ack: false };\nconst assetList = () => [{ id: \"SOL\", sym: \"SOL\", name: \"Solana\", dec: 9, max: W.sol, prog: SYS, icon: \"\" }, ...W.tokens.map(t => { const i = tokInfo(t); return { id: t.mint, sym: i.sym, name: i.name, dec: t.dec, max: t.acctAmt, prog: t.prog, icon: i.icon, tok: t }; })];\nconst curAsset = () => assetList().find(a => a.id === S.asset) || assetList()[0];\nfunction feeEstimate(asset, newAta) {\n  const limit = asset.id === \"SOL\" ? 5000 : (newAta ? 120000 : 60000), price = S.fast ? 100000n : 0n;\n  const prio = price * BigInt(limit) / 1000000n;\n  return { limit, price, lamports: BASE_FEE + prio, rent: newAta ? 2039280n : 0n };\n}\nfunction openSend(assetId, to) {\n  if (W.mode !== \"phantom\") { toast(\"بۆ ناردن Phantom ببەستەوە\", true); return; }\n  Object.assign(S, { asset: assetId || \"SOL\", to: to || \"\", amt: \"\", fast: false, step: 1, info: null, ack: false });\n  const sh = openSheet(\"\"); renderSend(sh);\n  sh.onclick = e => onSend(e, sh);\n}\nfunction renderSend(sh) {\n  const a = curAsset(), usdP = a.id === \"SOL\" ? W.solPrice : (META[a.id]?.p || 0);\n  if (S.step === 1) {\n    const opts = assetList().map(x => `<option value=\"${esc(x.id)}\" ${x.id === a.id ? \"selected\" : \"\"}>${esc(x.sym)} — ${esc(fmtRaw(x.max, x.dec, 4))}</option>`).join(\"\");\n    const recent = BOOK.slice(0, 4).map((b, i) => `<button data-sa=\"pick\" data-i=\"${i}\">${esc(b.name)}</button>`).join(\"\");\n    const amtN = Number(S.amt.replace(\",\", \".\")); const usdTxt = usdP && amtN > 0 ? \"≈ \" + fmtUsd(amtN * usdP) : \"\";\n    sh.innerHTML = head(\"ناردن\") + `<div class=\"wl-lab\" style=\"margin-top:0\"><span>دراو</span><span dir=\"ltr\">بەردەست: ${esc(fmtRaw(a.max, a.dec, 6))} ${esc(a.sym)}</span></div>\n      <select id=\"wlAsset\" class=\"wl-in\" style=\"direction:ltr\">${opts}</select>\n      <div class=\"wl-lab\"><span>ناونیشانی وەرگر</span><button data-sa=\"paste\">پەیست</button></div>\n      <input id=\"wlTo\" class=\"wl-in\" placeholder=\"Solana address\" autocomplete=\"off\" autocapitalize=\"off\" spellcheck=\"false\" value=\"${esc(S.to)}\">\n      ${recent ? `<div class=\"wl-chips\">${recent}</div>` : \"\"}\n      <div class=\"wl-lab\"><span>بڕ</span><button data-sa=\"max\">زۆرترین</button></div>\n      <input id=\"wlAmt\" class=\"wl-in\" inputmode=\"decimal\" placeholder=\"0.00\" value=\"${esc(S.amt)}\">\n      <div class=\"wl-note\" id=\"wlUsd\" style=\"margin-top:6px;direction:ltr;text-align:start\">${esc(usdTxt)}</div>\n      <div class=\"wl-lab\"><span>خێرایی مامەڵە</span></div>\n      <div class=\"wl-speed\"><button data-sa=\"speed0\" aria-pressed=\"${!S.fast}\">ئاسایی<br><small>${ltr(\"~0.000005 SOL\")}</small></button><button data-sa=\"speed1\" aria-pressed=\"${S.fast}\">خێرا ⚡<br><small>${ltr(\"~0.000015 SOL\")}</small></button></div>\n      <div id=\"wlErr\" style=\"margin-top:12px\"></div>\n      <button class=\"wl-btn\" style=\"margin-top:12px\" data-sa=\"review\">پێداچوونەوە</button>`;\n    const sync = () => { S.to = $(\"#wlTo\", sh).value.trim(); S.amt = $(\"#wlAmt\", sh).value.replace(\",\", \".\"); const n = Number(S.amt); $(\"#wlUsd\", sh).textContent = usdP && n > 0 ? \"≈ \" + fmtUsd(n * usdP) : \"\"; };\n    $(\"#wlTo\", sh).oninput = sync; $(\"#wlAmt\", sh).oninput = sync;\n    $(\"#wlAsset\", sh).onchange = e => { S.asset = e.target.value; S.amt = \"\"; renderSend(sh); };\n  } else if (S.step === 2) {\n    const i = S.info;\n    sh.innerHTML = head(\"دووپاتکردنەوە\") + `<div class=\"wl-big\">${a.id === \"SOL\" ? \"◎\" : \"🪙\"}</div>\n      <div style=\"text-align:center;font-size:30px;font-weight:900;direction:ltr\">${esc(fmtRaw(i.raw, a.dec, 9))} ${esc(a.sym)}</div>\n      <div class=\"wl-note\" style=\"text-align:center;direction:ltr\">${usdP ? \"≈ \" + fmtUsd(Number(fmtRaw(i.raw, a.dec, 18).replace(/,/g, \"\")) * usdP) : \"\"}</div>\n      <div style=\"margin-top:12px\"><div class=\"wl-lab\" style=\"margin-top:0\"><span>بۆ ناونیشانی:</span>${i.known ? `<span style=\"color:#4ade80\">✓ ${esc(i.known)}</span>` : `<span style=\"color:#fbbf24\">ناونیشانی نوێ</span>`}</div>\n      <div class=\"wl-addr\">${groups(S.to).split(\" \").map((g, k, arr) => (k === 0 || k === arr.length - 1) ? `<span style=\"color:#14f195\">${esc(g)}</span>` : esc(g)).join(\" \")}</div></div>\n      <div style=\"margin-top:12px\"><div class=\"wl-kv\"><span>تۆڕ</span><b>Solana Mainnet</b></div><div class=\"wl-kv\"><span>کرێی تۆڕ</span><b>${esc(fmtRaw(i.fee.lamports, 9, 9))} SOL</b></div>${i.fee.rent ? `<div class=\"wl-kv\"><span>کرێی دروستکردنی هەژماری تۆکن (یەکجار)</span><b>${esc(fmtRaw(i.fee.rent, 9, 6))} SOL</b></div>` : \"\"}</div>\n      ${i.warns.map(w => `<div class=\"wl-warn\" style=\"margin-top:10px\">${w}</div>`).join(\"\")}\n      ${i.danger.length ? `<div class=\"wl-bad\" style=\"margin-top:10px\">${i.danger.join(\"<br>\")}</div><label style=\"display:flex;gap:8px;align-items:flex-start;margin-top:10px;font-size:13px;color:#fecdd3\"><input type=\"checkbox\" id=\"wlAck\" style=\"width:20px;height:20px;margin-top:2px;accent-color:#f43f5e\"><span>مەترسییەکە دەزانم و دەمەوێت بەردەوام بم.</span></label>` : \"\"}\n      <p class=\"wl-note\" style=\"margin-top:10px\">ناونیشانەکە بە وردی بپشکنە؛ مامەڵەکانی بلۆکچەین ناگەڕێنرێنەوە.</p>\n      <div class=\"wl-acts\" style=\"grid-template-columns:1fr 2fr;margin-top:12px\"><button class=\"wl-btn ghost\" data-sa=\"back\">گەڕانەوە</button><button class=\"wl-btn green\" id=\"wlGo\" data-sa=\"confirm\" ${i.danger.length ? \"disabled\" : \"\"}>واژۆ لە Phantom</button></div>`;\n    const ack = $(\"#wlAck\", sh); if (ack) ack.onchange = () => { $(\"#wlGo\", sh).disabled = !ack.checked; };\n  } else if (S.step === 3) {\n    sh.innerHTML = head(\"ناردن\") + `<div class=\"wl-spin\"></div><div style=\"text-align:center;font-weight:800\" id=\"wlSt\">${esc(S.status || \"لە Phantom واژۆ بکە…\")}</div>`;\n  } else {\n    const ok = S.done?.ok;\n    sh.innerHTML = head(ok ? \"ناردن سەرکەوتوو بوو\" : \"ناردن سەرکەوتوو نەبوو\") + `<div class=\"wl-big\">${ok ? \"✅\" : \"❌\"}</div><div style=\"text-align:center;font-size:15px;line-height:1.8\">${esc(S.done?.msg || \"\")}</div>\n      ${S.done?.sig ? `<a class=\"wl-btn ghost\" style=\"margin-top:14px;text-decoration:none\" target=\"_blank\" rel=\"noopener noreferrer\" href=\"https://solscan.io/tx/${encodeURIComponent(S.done.sig)}\">بینین لە Solscan</a>` : \"\"}\n      ${ok && S.to && !BOOK.some(b => b.addr === S.to) ? `<button class=\"wl-btn ghost\" style=\"margin-top:8px\" data-sa=\"savecontact\">پاشەکەوتکردنی ناونیشان</button>` : \"\"}\n      <button class=\"wl-btn\" style=\"margin-top:8px\" data-sa=\"close\">تەواو</button>`;\n  }\n}\nasync function onSend(e, sh) {\n  const a = e.target.closest(\"[data-sa]\")?.dataset.sa; if (!a) return;\n  const err = m => { const el = $(\"#wlErr\", sh); if (el) el.innerHTML = m ? `<div class=\"wl-bad\">${m}</div>` : \"\"; };\n  if (a === \"close\") return closeSheet();\n  if (a === \"paste\") { try { const t = (await navigator.clipboard.readText()).trim(); $(\"#wlTo\", sh).value = t; S.to = t; } catch (er) { toast(\"پەیستکردن ڕێگەپێنەدراوە؛ بە دەست بیکە\", true); } return; }\n  if (a === \"pick\") { const b = BOOK[Number(e.target.closest(\"[data-i]\").dataset.i)]; if (b) { S.to = b.addr; renderSend(sh); } return; }\n  if (a === \"speed0\" || a === \"speed1\") { S.to = $(\"#wlTo\", sh).value.trim(); S.amt = $(\"#wlAmt\", sh).value; S.fast = a === \"speed1\"; return renderSend(sh); }\n  if (a === \"max\") {\n    const as = curAsset(); S.to = $(\"#wlTo\", sh).value.trim();\n    let m = as.max; if (as.id === \"SOL\") { const fee = feeEstimate(as, false).lamports; m = m > fee ? m - fee : 0n; }\n    S.amt = fmtRaw(m, as.dec, as.dec).replace(/,/g, \"\"); return renderSend(sh);\n  }\n  if (a === \"back\") { S.step = 1; return renderSend(sh); }\n  if (a === \"savecontact\") { const name = (prompt(\"ناوی ئەم ناونیشانە:\") || \"\").trim().slice(0, 24); if (name) { BOOK.unshift({ name, addr: S.to }); lsSet(\"wl_book\", BOOK); toast(\"پاشەکەوت کرا ✓\"); closeSheet(); paintBody(); } return; }\n  if (a === \"review\") {\n    S.to = $(\"#wlTo\", sh).value.trim(); S.amt = $(\"#wlAmt\", sh).value.replace(\",\", \".\");\n    const as = curAsset(); err(\"\");\n    if (!isAddr(S.to)) return err(\"ناونیشانی وەرگر دروست نییە.\");\n    const raw = parseAmt(S.amt, as.dec); if (raw === null || raw <= 0n) return err(\"بڕەکە دروست نییە (زۆرترین \" + as.dec + \" ژمارە دوای فاریزە).\");\n    if (raw > as.max) return err(\"باڵانس بەس نییە.\");\n    const btn = e.target.closest(\"button\"); btn.disabled = true; btn.textContent = \"دەپشکنرێت…\";\n    try { S.info = await analyze(as, raw); S.info.raw = raw; S.step = 2; renderSend(sh); }\n    catch (ex) { btn.disabled = false; btn.textContent = \"پێداچوونەوە\"; err(esc(ex.message || String(ex))); }\n    return;\n  }\n  if (a === \"confirm\") {\n    S.step = 3; S.status = \"ئامادەکردنی مامەڵە…\"; renderSend(sh);\n    try { const sig = await execute(curAsset(), S.info, st => { S.status = st; const el = $(\"#wlSt\", sh); if (el) el.textContent = st; }); S.done = { ok: true, sig, msg: \"مامەڵەکە لەسەر تۆڕ پشتڕاستکرایەوە.\" }; toast(\"ناردن سەرکەوتوو بوو ✓\"); setTimeout(() => refresh(true), 1500); }\n    catch (ex) { S.done = { ok: false, msg: /reject|denied|cancel/i.test(String(ex.message)) ? \"تۆ مامەڵەکەت لە Phantom ڕەتکردەوە.\" : String(ex.message || ex), sig: ex.sig }; }\n    S.step = 4; renderSend(sh);\n  }\n}\n/* validation + transaction plan */\nasync function analyze(as, raw) {\n  const to = S.to, warns = [], danger = [];\n  const known = (BOOK.find(b => b.addr === to) || {}).name || \"\";\n  if (to === W.addr) warns.push(\"ئەمە ناونیشانی خودی والێتەکەتە.\");\n  const bad = new Set([SYS, TOKEN_PROG, TOKEN22, ATA_PROG, SOL, CB_PROG]);\n  if (bad.has(to) || to === S.asset) throw new Error(\"ئەم ناونیشانە پرۆگرام یان Mint ـە، نەک والێت. ناردن ڕاگیرا.\");\n  const info = await rpc(\"getAccountInfo\", [to, { encoding: \"base64\", commitment: \"confirmed\" }]);\n  const acc = info?.value; const plan = { to, newRecipient: !acc, ata: \"\", srcAta: \"\", needAta: false };\n  if (acc?.executable) throw new Error(\"ئەم ناونیشانە پرۆگرامێکی جێبەجێکراوە؛ ناردن ڕاگیرا.\");\n  if (as.id === \"SOL\") {\n    if (!acc && raw < RENT_MIN_SYS) throw new Error(\"ئەم ناونیشانە هەژماری نوێیە؛ کەمترین بڕ بۆ ناردن \" + fmtRaw(RENT_MIN_SYS, 9, 6) + \" SOL ـە.\");\n    if (acc && acc.owner !== SYS) danger.push(\"⚠️ ئەم هەژمارە لە لایەن پرۆگرامێکەوە کۆنترۆڵ دەکرێت (نەک والێتی ئاسایی). ناردنی SOL بۆی ڕەنگە هەرگیز نەگەڕێتەوە.\");\n    if (!acc) warns.push(\"ئەم ناونیشانە هێشتا چالاک نەکراوە؛ بە ناردنی ئەم بڕە چالاک دەبێت.\");\n    const fee = feeEstimate(as, false); if (raw + fee.lamports > W.sol) throw new Error(\"باڵانس بۆ بڕ + کرێی تۆڕ بەس نییە. دوگمەی «زۆرترین» بەکاربهێنە.\");\n    return { plan, warns, danger, known, fee };\n  }\n  if (acc && acc.owner === TOKEN_PROG || acc && acc.owner === TOKEN22) danger.push(\"⚠️ ئەم ناونیشانە خۆی هەژماری تۆکنە، نەک والێتی خاوەن. ناونیشانی والێتی وەرگر بنووسە.\");\n  if (as.prog === TOKEN22) {\n    const mi = await rpc(\"getAccountInfo\", [as.id, { encoding: \"jsonParsed\", commitment: \"confirmed\" }]);\n    const ext = (mi?.value?.data?.parsed?.info?.extensions || []).map(x => x.extension);\n    const blocked = ext.filter(x => [\"transferFeeConfig\", \"transferHook\", \"nonTransferable\", \"confidentialTransferMint\", \"permanentDelegate\"].includes(x));\n    if (blocked.some(x => [\"transferFeeConfig\", \"transferHook\", \"nonTransferable\"].includes(x))) throw new Error(\"ئەم تۆکنە (Token-2022) ڕێکخستنی تایبەتی هەیە (\" + blocked.join(\", \") + \") و لێرە پشتگیری ناکرێت. لە Phantom بنێرە.\");\n  }\n  plan.srcAta = as.tok.acct; plan.ata = await deriveAta(to, as.id, as.prog);\n  const dst = await rpc(\"getAccountInfo\", [plan.ata, { encoding: \"base64\", commitment: \"confirmed\" }]);\n  plan.needAta = !dst?.value;\n  if (plan.needAta) warns.push(\"وەرگر هەژماری ئەم تۆکنەی نییە؛ بۆی دروست دەکرێت و کرێیەکەی (~0.002 SOL) لە تۆ دەبڕدرێت.\");\n  const fee = feeEstimate(as, plan.needAta);\n  if (W.sol < fee.lamports + fee.rent) throw new Error(\"SOL ی پێویست بۆ کرێی تۆڕ بەس نییە (\" + fmtRaw(fee.lamports + fee.rent, 9, 6) + \" SOL).\");\n  return { plan, warns, danger, known, fee };\n}\nasync function execute(as, info, say) {\n  const p = phantom(); if (!p) throw new Error(\"Phantom نەبەستراوە\");\n  const cur = p.publicKey?.toString(); if (cur && cur !== W.addr) throw new Error(\"والێتی Phantom گۆڕاوە؛ لاپەڕەکە نوێ بکەرەوە.\");\n  const bh = await rpc(\"getLatestBlockhash\", [{ commitment: \"confirmed\" }]);\n  const ixs = []; const f = info.fee;\n  if (S.fast) { ixs.push(ixCuLimit(f.limit), ixCuPrice(Number(f.price))); }\n  if (as.id === \"SOL\") ixs.push(ixTransfer(W.addr, info.plan.to, info.raw));\n  else {\n    if (info.plan.needAta) ixs.push(ixCreateAta(W.addr, info.plan.ata, info.plan.to, as.id, as.prog));\n    ixs.push(ixTransferChecked(info.plan.srcAta, as.id, info.plan.ata, W.addr, info.raw, as.dec, as.prog));\n  }\n  const tx = serializeTx(buildMessage(W.addr, bh.value.blockhash, ixs));\n  say(\"لە Phantom واژۆ بکە…\");\n  const res = await p.request({ method: \"signAndSendTransaction\", params: { message: enc58(tx) } });\n  const sig = res?.signature || res; if (!sig || typeof sig !== \"string\") throw new Error(\"واژۆ وەرنەگیرا\");\n  say(\"ناردرا؛ چاوەڕێی پشتڕاستکردنەوە…\");\n  const t0 = Date.now();\n  while (Date.now() - t0 < 75000) {\n    await new Promise(r => setTimeout(r, 1500));\n    try {\n      const st = (await rpc(\"getSignatureStatuses\", [[sig], { searchTransactionHistory: true }]))?.value?.[0];\n      if (st?.err) { const er = new Error(\"مامەڵەکە لەسەر تۆڕ شکستی هێنا: \" + JSON.stringify(st.err)); er.sig = sig; throw er; }\n      if (st && (st.confirmationStatus === \"confirmed\" || st.confirmationStatus === \"finalized\")) return sig;\n    } catch (e) { if (e.sig) throw e; }\n  }\n  const er = new Error(\"هێشتا پشتڕاست نەکراوەتەوە؛ لە Solscan بیپشکنە.\"); er.sig = sig; throw er;\n}\n\n/* ------------------------------------------------------------------ events + connection */\nasync function connect() {\n  const p = phantom(); if (!p) return paint();\n  try { const r = await p.connect(); setAccount(r.publicKey.toString(), \"phantom\"); }\n  catch (e) { toast(\"بەستنەوە سەرکەوتوو نەبوو: \" + (e?.message || e), true); }\n}\nfunction setAccount(addr, mode) {\n  W.addr = addr || \"\"; W.mode = addr ? mode : \"\"; W.sol = 0n; W.tokens = []; W.activity = []; W.at = 0; W.error = \"\";\n  if (addr) lsSet(\"wl_pref\", mode); else lsSet(\"wl_pref\", \"\");\n  paint(); if (addr) refresh();\n}\nfunction onRoot(e) {\n  const t = e.target;\n  const act = t.closest(\"[data-a]\")?.dataset.a, v = t.closest(\"[data-v]\")?.dataset.v, sendRow = t.closest(\"[data-send]\"), bs = t.closest(\"[data-bsend]\"), bd = t.closest(\"[data-bdel]\");\n  if (v) { W.view = v; paint(); if (v === \"activity\") loadActivity(); return; }\n  if (bs) { const b = BOOK[Number(bs.dataset.bsend)]; if (b) openSend(\"SOL\", b.addr); return; }\n  if (bd) { BOOK.splice(Number(bd.dataset.bdel), 1); lsSet(\"wl_book\", BOOK); paintBody(); return; }\n  if (sendRow && W.mode === \"phantom\") return openSend(sendRow.dataset.send);\n  if (!act) return;\n  if (act === \"connect\") connect();\n  if (act === \"watch\") { const a = ($(\"#wlWatch\")?.value || \"\").trim(); if (!isAddr(a)) return toast(\"ناونیشانەکە دروست نییە\", true); lsSet(\"wl_watch\", a); setAccount(a, \"watch\"); }\n  if (act === \"copyaddr\") copyText(W.addr);\n  if (act === \"recv\") openReceive();\n  if (act === \"send\") openSend(\"SOL\");\n  if (act === \"refresh\") refresh();\n  if (act === \"logout\") { const p = phantom(); if (W.mode === \"phantom\" && p) p.disconnect().catch(() => { }); lsSet(\"wl_pref\", \"\"); setAccount(\"\", \"\"); }\n  if (act === \"bookadd\") {\n    const n = ($(\"#wlBN\")?.value || \"\").trim().slice(0, 24), a = ($(\"#wlBA\")?.value || \"\").trim();\n    if (!n || !isAddr(a)) return toast(\"ناو و ناونیشانی دروست پێویستە\", true);\n    BOOK.unshift({ name: n, addr: a }); lsSet(\"wl_book\", BOOK); paintBody(); toast(\"زیاد کرا ✓\");\n  }\n}\nfunction init() {\n  if (!ensureUI()) return setTimeout(init, 300);\n  paint();\n  const p = phantom();\n  if (p) { p.on?.(\"accountChanged\", k => { if (W.mode === \"phantom\") setAccount(k ? k.toString() : \"\", k ? \"phantom\" : \"\"); }); }\n  if (p && lsGet(\"wl_pref\", \"\") === \"phantom\") p.connect({ onlyIfTrusted: true }).then(r => setAccount(r.publicKey.toString(), \"phantom\")).catch(() => paint());\n  else { const w = lsGet(\"wl_watch\", \"\"); if (w && isAddr(w) && lsGet(\"wl_pref\", \"\") === \"watch\") setAccount(w, \"watch\"); }\n  if (document.body.dataset.tab === \"wal\" || lsGet(\"ssb_tab_w\", 0) && localStorage.getItem(\"ssb_tab\") === \"wal\") {\n    if (typeof window.goTab === \"function\") window.goTab(\"wal\"); else document.body.dataset.tab = \"wal\";\n    $('nav.bar button[data-go=\"wal\"]')?.setAttribute(\"aria-selected\", \"true\");\n  }\n  setInterval(() => { if (W.addr && document.body.dataset.tab === \"wal\" && !document.hidden && !sheetEl) refresh(true); }, 20000);\n}\nwindow.SSBWallet = { state: W, qrMatrix, deriveAta, buildMessage, serializeTx, onCurve, refresh };\nif (document.readyState === \"loading\") document.addEventListener(\"DOMContentLoaded\", init); else init();\n})();\n</script>\n<script src=\"/bot-wallet.js\"></script>\n</body>\n</html>";

const DEFAULT_STATE = {
  balance: 100,
  trades: [],
  autoEnabled: false,
  paused: false,
  scannedMints: [],
  deferredMints: [],
  pendingMints: [],
  lastRunAt: null,
  lastMessage: "بۆتی سێرڤەر ئامادەیە؛ کڕینی خۆکار ناچالاکە.",
  lastScanReport: [],
  // Bumped by /api/reset-paper so the cron run can detect a reset made while it was running.
  resetEpoch: 0,
  lastResetMode: "",
  lastResetAt: null,
  updatedAt: null
};
const RISKY_EXTENSIONS = new Set([6, 9, 12, 14, 26]);
// Keep only the provider that has recently succeeded from this Worker.
 // The two public endpoints below repeatedly returned HTTP 403 in production.
// Solana Vibe Station repeatedly returned HTTP 429; use the confirmed Alchemy provider only.
const RPCS = [];
let rpcNextAt = 0;
let rpcStartIndex = 0;
const rpcCooldowns = new Map();
let alchemyUnauthorized = false;
let rpcDiagnostics = { successes: [], errors: [] };
// Per-isolate DexScreener cache and single-flight requests prevent duplicate calls.
const dexMemoryCache = new Map();
const dexInFlight = new Map();
let dexCooldownUntil = 0;
// Exchange-style chart timeframes: [GeckoTerminal unit, aggregate].
const OHLCV_FRAMES = { "1m": ["minute", 1], "5m": ["minute", 5], "15m": ["minute", 15], "1h": ["hour", 1], "4h": ["hour", 4], "1d": ["day", 1] };
const ohlcvCache = new Map();

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}
function cleanState(value) {
  const s = value && typeof value === "object" ? value : {};
  return {
    ...DEFAULT_STATE,
    ...s,
    balance: Number.isFinite(Number(s.balance)) && Number(s.balance) >= 0 ? Number(s.balance) : 100,
    trades: Array.isArray(s.trades) ? s.trades.slice(-500) : [],
    autoEnabled: s.autoEnabled === true,
    paused: s.paused === true,
    scannedMints: Array.isArray(s.scannedMints) ? s.scannedMints.slice(-1000) : [],
    deferredMints: Array.isArray(s.deferredMints) ? s.deferredMints.slice(-1000) : [],
    pendingMints: Array.isArray(s.pendingMints) ? [...new Set(s.pendingMints.filter(m => typeof m === "string"))].slice(0, 20) : [],
    lastScanReport: Array.isArray(s.lastScanReport) ? s.lastScanReport.slice(-20) : [],
    lastScanData: s.lastScanData && typeof s.lastScanData === "object" ? s.lastScanData : null
  };
}
async function readState(env) {
  return cleanState(await env.BOT_STATE.get("bot_state", { type: "json", cacheTtl: 30 }));
}
async function saveState(env, state) {
  state.updatedAt = new Date().toISOString();
  await env.BOT_STATE.put("bot_state", JSON.stringify(state));
}
async function authorized(request, env) {
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer ([0-9a-f-]{36})$/i);
  if (!match || !env?.BOT_STATE) return false;
  const token = match[1];
  const session = await env.BOT_STATE.get("session:" + token, "json");
  if (!session || !Number.isFinite(Number(session.expiresAt)) || Number(session.expiresAt) <= Date.now()) {
    if (session) await env.BOT_STATE.delete("session:" + token);
    return false;
  }
  return true;
}
async function rpc(method, params, env) {
  const errors = [];
  const endpoints = [];
  const alchemyConfig = String(env?.ALCHEMY_API_KEY || "").trim();
  if (alchemyConfig && !alchemyUnauthorized) {
    const alchemyUrl = /^https:\/\//i.test(alchemyConfig)
      ? alchemyConfig.replace(/\/+$/, "")
      : "https://solana-mainnet.g.alchemy.com/v2/" + alchemyConfig;
    let validAlchemyUrl = false;
    try {
      const parsed = new URL(alchemyUrl);
      validAlchemyUrl = parsed.protocol === "https:" &&
        parsed.hostname === "solana-mainnet.g.alchemy.com" &&
        parsed.pathname.startsWith("/v2/");
    } catch {}
    if (validAlchemyUrl) {
      endpoints.push({ url: alchemyUrl, label: "Alchemy Solana RPC" });
    } else {
      errors.push("Alchemy configuration invalid: use the Solana Mainnet API key or its HTTPS endpoint");
    }
  }
  for (const fallback of RPCS) {
    endpoints.push({
      url: fallback,
      label: fallback.includes("solanavibestation")
        ? "Solana Vibe Station"
        : new URL(fallback).hostname
    });
  }

  if (!endpoints.length) throw new Error("No Solana RPC providers configured");
  // Round-robin the first provider; skip temporarily blocked providers and
  // continue to the next one without repeatedly hitting the same 403/429 host.
  const startAt = rpcStartIndex % endpoints.length;
  rpcStartIndex = (rpcStartIndex + 1) % endpoints.length;
  const ordered = endpoints.slice(startAt).concat(endpoints.slice(0, startAt));
  let attempted = 0;
  for (const endpoint of ordered) {
    const cooldownUntil = rpcCooldowns.get(endpoint.label) || 0;
    if (cooldownUntil > Date.now()) {
      errors.push(endpoint.label + ": temporarily cooling down (" +
        Math.ceil((cooldownUntil - Date.now()) / 1000) + "s)");
      continue;
    }
    attempted++;
    try {
      const response = await fetch(endpoint.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(4000)
      });
      if (!response.ok) {
        const status = response.status;
        let cooldownMs = 0;
        if (status === 401 && endpoint.label === "Alchemy Solana RPC") {
          alchemyUnauthorized = true;
          cooldownMs = 10 * 60 * 1000;
        } else if (status === 403) {
          cooldownMs = 5 * 60 * 1000;
        } else if (status === 429) {
          const retry = Number(response.headers.get("Retry-After") || 0);
          cooldownMs = Math.min(10 * 60 * 1000,
            Math.max(30 * 1000, Number.isFinite(retry) && retry > 0 ? retry * 1000 : 60 * 1000));
        } else if (status >= 500) {
          cooldownMs = 15 * 1000;
        }
        if (cooldownMs) rpcCooldowns.set(endpoint.label, Date.now() + cooldownMs);
        throw new Error("HTTP " + status);
      }
      const data = await response.json();
      if (data.error) throw new Error(data.error.message || "RPC error");
      rpcCooldowns.delete(endpoint.label);
      rpcDiagnostics.successes.push(endpoint.label);
      return data.result;
    } catch (error) {
      const message = String(error?.message || error);
      if (/timeout|abort/i.test(message)) {
        rpcCooldowns.set(endpoint.label, Date.now() + 10 * 1000);
      }
      errors.push(endpoint.label + ": " + message);
      rpcDiagnostics.errors.push(endpoint.label + ": " + message);
    }
  }
  if (!attempted) {
    throw new Error("هەموو سێرڤەرەکانی RPC کاتی پشوویانە؛ دوای چەند چرکەیەک دووبارە هەوڵ بدە.");
  }
  throw new Error("Solana RPC providers failed — " + errors.join(" | "));
}

async function rpcBatch(calls, env) {
  // Use independent JSON-RPC requests concurrently (not a batch payload).
  // Each call rotates providers independently and fails over on 403/429/timeouts.
  return Promise.all(calls.map(call => rpc(call.method, call.params, env)));
}

async function getJson(url) {
  const host = new URL(url).hostname;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(12000) });
    } catch (error) {
      lastError = new Error(host + " network error: " + String(error?.message || error));
      if (attempt < 2) {
        await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)));
        continue;
      }
      throw lastError;
    }
    if (response.ok) return response.json();
    const status = response.status;
    lastError = new Error(host + " HTTP " + status);
    if (status !== 429 && status < 500) throw lastError;
    if (attempt < 2) {
      const retryHeader = response.headers.get("Retry-After");
      let retryAfterMs = 0;
      if (retryHeader) {
        const seconds = Number(retryHeader);
        retryAfterMs = Number.isFinite(seconds) && seconds > 0
          ? seconds * 1000
          : Math.max(0, Date.parse(retryHeader) - Date.now());
      }
      // Respect long provider cooldowns instead of retrying early and extending the rate limit.
      if (status === 429 && retryAfterMs > 10000) {
        throw new Error(host + " HTTP 429 (provider asks to retry after " + Math.ceil(retryAfterMs / 1000) + "s)");
      }
      const delay = retryAfterMs > 0 ? retryAfterMs : 1500 * (attempt + 1);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  throw lastError || new Error(host + " request failed");
}

// Single-attempt JSON GET with custom headers (used for the Jupiter sell quote).
async function getJsonWithHeaders(url, headers) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.json();
}

async function readProviderCooldown(env, name) {
  try {
    const item = await env?.BOT_STATE?.get("provider_cooldown:" + name, "json");
    return Number(item?.until || 0);
  } catch {
    return 0;
  }
}
async function writeProviderCooldown(env, name, until) {
  const ttl = Math.max(60, Math.ceil((until - Date.now()) / 1000));
  try {
    await env?.BOT_STATE?.put("provider_cooldown:" + name, JSON.stringify({ until }), {
      expirationTtl: ttl
    });
  } catch (error) {
    console.warn("Could not persist provider cooldown", name, String(error?.message || error));
  }
}
async function readDexCache(url, env, useKv = true) {
  const memory = dexMemoryCache.get(url) || null;
  if (memory) return memory;
  if (!useKv) return null;
  try {
    const key = "provider_cache:dex:" + await hashText(url);
    const stored = await env?.BOT_STATE?.get(key, "json");
    if (stored?.data && Number.isFinite(Number(stored.savedAt))) {
      dexMemoryCache.set(url, stored);
      return stored;
    }
  } catch (error) {
    console.warn("DexScreener cache read failed", String(error?.message || error));
  }
  return null;
}
async function getDexJson(url, env, ttlSeconds = 30) {
  // Reuse fresh isolate/KV results, share in-flight requests, and honor
  // provider-wide cooldowns across separate Cloudflare Worker isolates.
  const now = Date.now();
  const useKv = ttlSeconds >= 30;
  const cached = await readDexCache(url, env, useKv);
  if (cached && now - cached.savedAt < ttlSeconds * 1000) return cached.data;
  const storedCooldown = useKv ? await readProviderCooldown(env, "dexscreener") : 0;
  dexCooldownUntil = Math.max(dexCooldownUntil, storedCooldown);
  if (dexCooldownUntil > now) {
    if (cached?.data) return cached.data;
    throw new Error("DexScreener cooldown active; retry in " +
      Math.ceil((dexCooldownUntil - now) / 1000) + "s");
  }
  const inFlight = dexInFlight.get(url);
  if (inFlight) return inFlight;
  const request = (async () => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (response.status === 429) {
        const retryHeader = response.headers.get("Retry-After");
        const seconds = Number(retryHeader);
        const retryAfterMs = Number.isFinite(seconds) && seconds > 0
          ? seconds * 1000
          : Math.max(0, Date.parse(retryHeader || "") - Date.now());
        const cooldownMs = Math.min(15 * 60 * 1000, Math.max(60 * 1000, retryAfterMs));
        dexCooldownUntil = Date.now() + cooldownMs;
        await writeProviderCooldown(env, "dexscreener", dexCooldownUntil);
        if (cached?.data) return cached.data;
        throw new Error("api.dexscreener.com HTTP 429; cooldown " + Math.ceil(cooldownMs / 1000) + "s");
      }
      if (!response.ok) throw new Error("api.dexscreener.com HTTP " + response.status);
      const data = await response.json();
      const cacheEntry = { savedAt: Date.now(), data };
      dexMemoryCache.set(url, cacheEntry);
      while (dexMemoryCache.size > 100) dexMemoryCache.delete(dexMemoryCache.keys().next().value);
      if (useKv) try {
        await env?.BOT_STATE?.put("provider_cache:dex:" + await hashText(url),
          JSON.stringify(cacheEntry), { expirationTtl: 300 });
      } catch (error) {
        console.warn("DexScreener cache write failed", String(error?.message || error));
      }
      if (storedCooldown > 0) await env?.BOT_STATE?.delete("provider_cooldown:dexscreener").catch(() => {});
      dexCooldownUntil = 0;
      return data;
    } finally {
      dexInFlight.delete(url);
    }
  })();
  dexInFlight.set(url, request);
  return request;
}

let geckoDiscoveryCache = { savedAt: 0, data: null };
let jupiterDiscoveryCache = { savedAt: 0, data: null };
// Short-lived per-isolate cache for Jupiter token market fallback.
const jupiterMarketCache = new Map();
let jupiterNextAt = 0;

async function getLatestSolanaProfiles(env) {
  const errors = [];
  const sources = [];

  // Query independent discovery feeds together. A healthy DexScreener response
  // must not hide newer pools or recent tokens available from other providers.
  const [dexResult, geckoResult, jupiterResult] = await Promise.allSettled([
    (async () => {
      const profiles = await getDexJson(
        "https://api.dexscreener.com/token-profiles/latest/v1", env, 60
      );
      if (!Array.isArray(profiles)) throw new Error("invalid profile response");
      return profiles.filter(item => item?.chainId === "solana" && item?.tokenAddress)
        .map(item => ({
          chainId: "solana",
          tokenAddress: String(item.tokenAddress),
          description: item.description || item.header || item.url || "Solana token",
          url: item.url || null
        }));
    })(),
    (async () => {
      const cached = geckoDiscoveryCache;
      if (cached.data && Date.now() - cached.savedAt < 60 * 1000) return cached.data;
      const stored = await env?.BOT_STATE?.get("provider_cache:gecko_discovery", "json");
      if (stored?.data && Date.now() - Number(stored.savedAt || 0) < 5 * 60 * 1000) {
        geckoDiscoveryCache = stored;
        return stored.data;
      }
      const geckoCooldown = await readProviderCooldown(env, "geckoterminal");
      if (geckoCooldown > Date.now()) {
        if (stored?.data) return stored.data;
        throw new Error("HTTP 429 cooldown; retry in " + Math.ceil((geckoCooldown - Date.now()) / 1000) + "s");
      }
      const response = await fetch(
        "https://api.geckoterminal.com/api/v2/networks/solana/new_pools?include=base_token,quote_token",
        {
          headers: { "Accept": "application/json;version=20230302" },
          signal: AbortSignal.timeout(12000)
        }
      );
      if (response.status === 429) {
        // GeckoTerminal can keep rate-limiting after a normal cooldown.
        // Increase only this provider's backoff gradually, up to six hours.
        const cooldownKey = "provider_cooldown:geckoterminal";
        const previous = await env?.BOT_STATE?.get(cooldownKey, "json").catch(() => null);
        const failures = Math.max(0, Number(previous?.failures) || 0) + 1;
        const cooldownMs = Math.min(6 * 60 * 60 * 1000,
          30 * 60 * 1000 * Math.pow(2, Math.min(failures - 1, 4)));
        const until = Date.now() + cooldownMs;
        const ttl = Math.max(60, Math.ceil(cooldownMs / 1000));
        await env?.BOT_STATE?.put(cooldownKey, JSON.stringify({ until, failures }), {
          expirationTtl: ttl
        });
        throw new Error("HTTP 429; cooldown " + Math.ceil(cooldownMs / 1000) + "s");
      }
      if (!response.ok) throw new Error("HTTP " + response.status);
      const payload = await response.json();
      const included = new Map((payload.included || []).map(item => [item.id, item]));
      const profiles = (payload.data || []).map(pool => {
        const tokenId = pool.relationships?.base_token?.data?.id;
        const token = tokenId ? included.get(tokenId) : null;
        const attrs = token?.attributes || {};
        const mint = String(attrs.address || (tokenId || "").replace(/^solana_/, ""));
        if (!mint) return null;
        return {
          chainId: "solana",
          tokenAddress: mint,
          description: [attrs.name, attrs.symbol].filter(Boolean).join(" ") || "New Solana pool",
          url: "https://www.geckoterminal.com/solana/pools/" + encodeURIComponent(pool.attributes?.address || "")
        };
      }).filter(item => item && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(item.tokenAddress));
      const unique = [...new Map(profiles.map(item => [item.tokenAddress, item])).values()];
      if (!unique.length) throw new Error("returned no usable Solana tokens");
      geckoDiscoveryCache = { savedAt: Date.now(), data: unique };
      await env?.BOT_STATE?.put("provider_cache:gecko_discovery",
        JSON.stringify(geckoDiscoveryCache), { expirationTtl: 300 }).catch(() => {});
      await env?.BOT_STATE?.delete("provider_cooldown:geckoterminal").catch(() => {});
      return unique;
    })(),
    (async () => {
      const cached = jupiterDiscoveryCache;
      if (cached.data && Date.now() - cached.savedAt < 60 * 1000) return cached.data;
      const response = await fetch("https://api.jup.ag/tokens/v2/recent", {
        headers: { "Accept": "application/json" },
        signal: AbortSignal.timeout(12000)
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const payload = await response.json();
      const rows = Array.isArray(payload) ? payload : (payload.tokens || payload.data || []);
      const profiles = rows.map(token => {
        const mint = String(token.id || token.address || token.mint || "");
        if (!mint) return null;
        return {
          chainId: "solana",
          tokenAddress: mint,
          description: [token.name, token.symbol].filter(Boolean).join(" ") || "Recent Solana token",
          url: "https://jup.ag/tokens/" + encodeURIComponent(mint)
        };
      }).filter(item => item && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(item.tokenAddress));
      const unique = [...new Map(profiles.map(item => [item.tokenAddress, item])).values()];
      if (!unique.length) throw new Error("returned no usable Solana tokens");
      jupiterDiscoveryCache = { savedAt: Date.now(), data: unique };
      return unique;
    })()
  ]);

  for (const [name, result] of [
    ["DexScreener", dexResult],
    ["GeckoTerminal", geckoResult],
    ["Jupiter", jupiterResult]
  ]) {
    if (result.status === "fulfilled") {
      if (result.value.length) sources.push(result.value);
      else errors.push(name + ": no Solana candidates");
    } else {
      errors.push(name + ": " + String(result.reason?.message || result.reason));
    }
  }

  if (!sources.length) {
    throw new Error("نەتوانرا کۆینی نوێ بدۆزرێتەوە: " + errors.join("; "));
  }

  const sourceDiagnostics = [
    { name: "DexScreener", candidates: dexResult.status === "fulfilled" ? dexResult.value.length : 0, ok: dexResult.status === "fulfilled" },
    { name: "GeckoTerminal", candidates: geckoResult.status === "fulfilled" ? geckoResult.value.length : 0, ok: geckoResult.status === "fulfilled" },
    { name: "Jupiter", candidates: jupiterResult.status === "fulfilled" ? jupiterResult.value.length : 0, ok: jupiterResult.status === "fulfilled" }
  ];
  // Round-robin the feeds so one provider cannot occupy the entire queue.
  const merged = [];
  const seen = new Set();
  const maxLength = Math.max(...sources.map(source => source.length));
  for (let index = 0; index < maxLength; index++) {
    for (const source of sources) {
      const item = source[index];
      const mint = String(item?.tokenAddress || "");
      if (!mint || seen.has(mint)) continue;
      seen.add(mint);
      merged.push(item);
    }
  }
  merged.discoveryDiagnostics = { sources: sourceDiagnostics, errors, totalCandidates: merged.length };
  return merged;
}
function mintDetails(account) {
  const value = account?.value;
  if (!value) throw new Error("Mint account unavailable");
  let mintAuthority = null, freezeAuthority = null, extensions = [];
  const parsed = value.data?.parsed?.info;
  if (parsed) {
    // Null means the authority was explicitly revoked. Missing or malformed
    // fields remain unknown and must never be treated as safe.
    mintAuthority = parsed.mintAuthority === null ? false :
      typeof parsed.mintAuthority === "string" ? true : null;
    freezeAuthority = parsed.freezeAuthority === null ? false :
      typeof parsed.freezeAuthority === "string" ? true : null;
  }
  const raw = value.data;
  if (Array.isArray(raw) && typeof raw[0] === "string") {
    const bytes = Uint8Array.from(atob(raw[0]), c => c.charCodeAt(0));
    if (bytes.length >= 82) {
      const u32 = i => (bytes[i] | (bytes[i+1] << 8) | (bytes[i+2] << 16) | (bytes[i+3] << 24)) >>> 0;
      const ma = u32(0), fa = u32(46);
      if (ma <= 1 && fa <= 1) {
        mintAuthority = ma === 1;
        freezeAuthority = fa === 1;
      }
    }
    if (bytes.length >= 166) {
      let offset = 166;
      while (offset + 4 <= bytes.length) {
        const type = bytes[offset] | (bytes[offset+1] << 8);
        const length = bytes[offset+2] | (bytes[offset+3] << 8);
        if (type === 0 && length === 0) break;
        if (offset + 4 + length > bytes.length) break;
        extensions.push(type);
        offset += 4 + length;
      }
    }
  }
  return { mintAuthority, freezeAuthority, extensions, owner: value.owner };
}
async function getJupiterMarketForMint(mint, env) {
  const cached = jupiterMarketCache.get(mint);
  if (cached && Date.now() - cached.savedAt < 60 * 1000) return cached.market;
  const waitMs = Math.max(0, jupiterNextAt - Date.now());
  jupiterNextAt = Date.now() + 2100;
  if (waitMs) await new Promise(resolve => setTimeout(resolve, waitMs));
  const headers = { "Accept": "application/json" };
  if (env?.JUPITER_API_KEY) headers["x-api-key"] = String(env.JUPITER_API_KEY).trim();
  const response = await fetch(
    "https://api.jup.ag/tokens/v2/search?query=" + encodeURIComponent(mint),
    { headers, signal: AbortSignal.timeout(12000) }
  );
  if (!response.ok) throw new Error("Jupiter Token API HTTP " + response.status);
  const payload = await response.json();
  const token = (Array.isArray(payload) ? payload : []).find(item => item?.id === mint);
  if (!token) throw new Error("Jupiter returned no exact match for this mint");
  const stats = token.stats24h || {};
  const volume24h = Number(stats.buyVolume || 0) + Number(stats.sellVolume || 0);
  const market = {
    chainId: "solana",
    dexId: "jupiter-token-api",
    url: "https://jup.ag/tokens/" + encodeURIComponent(mint),
    baseToken: { address: mint, name: token.name || "Unknown token", symbol: token.symbol || "" },
    imageUrl: token.icon || token.logoURI || null,
    quoteToken: { address: "", name: "USD", symbol: "USD" },
    priceUsd: Number(token.usdPrice || 0) > 0 ? String(token.usdPrice) : null,
    priceChange: { h24: Number(stats.priceChange || 0) },
    volume: { h24: volume24h },
    liquidity: { usd: Number(token.liquidity || 0) },
    txns: { h24: { buys: Number(stats.numBuys || 0), sells: Number(stats.numSells || 0) } },
    mcap: Number(token.mcap || 0),
    fdv: Number(token.fdv || 0),
    isVerified: token.isVerified === true,
    organicScore: Number(token.organicScore || 0),
    audit: token.audit || null
  };
  jupiterMarketCache.set(mint, { savedAt: Date.now(), market });
  while (jupiterMarketCache.size > 100) {
    jupiterMarketCache.delete(jupiterMarketCache.keys().next().value);
  }
  return market;
}

async function enrichIncompleteMarketWithJupiter(mint, market, env) {
  const currentPrice = Number(market?.priceUsd || 0);
  const currentVolume = Number(market?.volume?.h24 || 0);
  const currentBuys = Number(market?.txns?.h24?.buys || 0);
  const currentSells = Number(market?.txns?.h24?.sells || 0);
  const existingImage = market?.imageUrl || market?.info?.imageUrl || null;
  const existingName = String(market?.baseToken?.name || "").trim();
  const existingSymbol = String(market?.baseToken?.symbol || "").trim();
  const hasIdentity = existingName && existingName.toLowerCase() !== "unknown token" && existingSymbol;
  const hasCoreMarket = currentPrice > 0 &&
    (currentVolume > 0 || currentBuys + currentSells === 0);
  // Require exact-mint identity (name, symbol and logo) before skipping Jupiter.
  // This prevents a quote-side token's name/logo being shown for the scanned mint.
  if (hasCoreMarket && hasIdentity && existingImage) return market;
  const jupiter = await getJupiterMarketForMint(mint, env);
  return {
    ...market,
    baseToken: {
      ...(market?.baseToken || {}),
      address: mint,
      name: hasIdentity ? market.baseToken.name : (jupiter.baseToken?.name || "Unknown token"),
      symbol: existingSymbol || jupiter.baseToken?.symbol || ""
    },
    priceUsd: currentPrice > 0 ? market.priceUsd : jupiter.priceUsd,
    priceChange: market.priceChange || jupiter.priceChange,
    volume: { h24: currentVolume > 0 ? currentVolume : jupiter.volume.h24 },
    liquidity: { usd: Number(market?.liquidity?.usd || 0) > 0 ? market.liquidity.usd : jupiter.liquidity.usd },
    txns: { h24: {
      buys: currentBuys > 0 ? currentBuys : jupiter.txns.h24.buys,
      sells: currentSells > 0 ? currentSells : jupiter.txns.h24.sells
    } },
    jupiterAudit: jupiter.audit,
    jupiterOrganicScore: jupiter.organicScore,
    jupiterVerified: jupiter.isVerified,
    imageUrl: existingImage || jupiter.imageUrl || null
  };
}

async function getMarketForMint(mint, env) {
  let dexError = null;
  try {
    const dex = await getDexJson(
      "https://api.dexscreener.com/latest/dex/tokens/" + encodeURIComponent(mint), env, 90
    );
    // DexScreener priceUsd and info.imageUrl describe the BASE token.
    // Never select a pair where the requested mint is only the quote token,
    // otherwise the UI can display the wrong coin name, symbol or logo.
    const market = (dex.pairs || []).filter(p => p.chainId === "solana" &&
      p.baseToken?.address === mint)
      .sort((a,b) => Number(b.liquidity?.usd || 0) - Number(a.liquidity?.usd || 0))[0];
    if (market) return await enrichIncompleteMarketWithJupiter(mint, market, env);
    dexError = new Error("DexScreener returned no Solana market pair");
  } catch (error) {
    dexError = error;
  }

  // Independent market-data fallback for tokens when DexScreener is throttled.
  try {
    const geckoCooldown = await readProviderCooldown(env, "geckoterminal");
    if (geckoCooldown > Date.now()) {
      throw new Error("GeckoTerminal cooldown active; retry in " +
        Math.ceil((geckoCooldown - Date.now()) / 1000) + "s");
    }
    const response = await fetch(
      "https://api.geckoterminal.com/api/v2/networks/solana/tokens/" +
        encodeURIComponent(mint) + "/pools?include=base_token,quote_token",
      {
        headers: { "Accept": "application/json;version=20230302" },
        signal: AbortSignal.timeout(12000)
      }
    );
    if (response.status === 429) {
      const until = Date.now() + 30 * 60 * 1000;
      await writeProviderCooldown(env, "geckoterminal", until);
      throw new Error("GeckoTerminal HTTP 429; cooldown 1800s");
    }
    if (!response.ok) throw new Error("GeckoTerminal HTTP " + response.status);
    const payload = await response.json();
    const included = new Map((payload.included || []).map(item => [item.id, item]));
    const pools = (payload.data || []).map(pool => {
      const attrs = pool.attributes || {};
      const baseId = pool.relationships?.base_token?.data?.id;
      const quoteId = pool.relationships?.quote_token?.data?.id;
      const base = included.get(baseId)?.attributes || {};
      const quote = included.get(quoteId)?.attributes || {};
      const isBase = String(base.address || baseId?.replace(/^solana_/, "")) === mint;
      if (!isBase) return null;
      const tx = attrs.transactions?.h24 || {};
      const buys = Number(tx.buys || tx.buys_count || 0);
      const sells = Number(tx.sells || tx.sells_count || 0);
      return {
        chainId: "solana",
        dexId: "geckoterminal",
        url: "https://www.geckoterminal.com/solana/pools/" + encodeURIComponent(attrs.address || ""),
        pairAddress: attrs.address || null,
        baseToken: { address: mint, name: base.name || "Unknown token", symbol: base.symbol || "" },
        imageUrl: base.image_url || base.imageUrl || null,
        quoteToken: { address: quote.address || "", name: quote.name || "", symbol: quote.symbol || "" },
        priceUsd: attrs.base_token_price_usd || attrs.token_price_usd || null,
        priceChange: { h24: Number(attrs.price_change_percentage?.h24 || 0) },
        volume: { h24: Number(attrs.volume_usd?.h24 || 0) },
        liquidity: { usd: Number(attrs.reserve_in_usd || 0) },
        txns: { h24: { buys, sells } }
      };
    }).filter(Boolean).sort((a,b) => Number(b.liquidity?.usd || 0) - Number(a.liquidity?.usd || 0));
    if (!pools.length) throw new Error("No GeckoTerminal pool found for this mint");
    return await enrichIncompleteMarketWithJupiter(mint, pools[0], env);
  } catch (geckoError) {
    // Third independent source: Jupiter Token API.
    try {
      return await getJupiterMarketForMint(mint, env);
    } catch (jupiterError) {
      throw new Error("DexScreener: " + String(dexError?.message || dexError) +
        "; GeckoTerminal: " + String(geckoError?.message || geckoError) +
        "; Jupiter: " + String(jupiterError?.message || jupiterError));
    }
  }
}

async function inspectMint(mint, env, profile) {
  const LAX = profile === "paper" && PAPER_PROFILE === "balanced";
  const market = await getMarketForMint(mint, env);

  // RugCheck is an independent safety signal: its outage must not abort
  // the scan. RPC holder/mint data is still mandatory and fails closed.
  const [rugResult, rugSummaryResult, rpcResult] = await Promise.allSettled([
    getJson("https://api.rugcheck.xyz/v1/tokens/" + encodeURIComponent(mint) + "/report"),
    getJson("https://api.rugcheck.xyz/v1/tokens/" + encodeURIComponent(mint) + "/report/summary"),
    rpcBatch([
      { method: "getAccountInfo", params: [mint, { encoding: "base64", commitment: "confirmed" }] },
      { method: "getTokenLargestAccounts", params: [mint, { commitment: "confirmed" }] },
      { method: "getTokenSupply", params: [mint, { commitment: "confirmed" }] }
    ], env)
  ]);
  const fullRug = rugResult.status === "fulfilled" ? rugResult.value : null;
  const rugSummary = rugSummaryResult.status === "fulfilled" ? rugSummaryResult.value : null;
  const rug = fullRug ? {
    ...fullRug,
    score: fullRug.score ?? rugSummary?.score,
    risks: Array.isArray(fullRug.risks) ? fullRug.risks : rugSummary?.risks,
    lpLockedPct: rugSummary?.lpLockedPct
  } : (rugSummary ? rugSummary : null);
  if (rugResult.status === "rejected" || rugSummaryResult.status === "rejected") {
    console.warn("RugCheck unavailable; token remains ineligible for paper buy", {
      mint,
      error: [
        rugResult.status === "rejected" ? "full report: " + String(rugResult.reason?.message || rugResult.reason) : "",
        rugSummaryResult.status === "rejected" ? "summary: " + String(rugSummaryResult.reason?.message || rugSummaryResult.reason) : ""
      ].filter(Boolean).join("; ")
    });
  }
  if (rpcResult.status !== "fulfilled") {
    throw rpcResult.reason instanceof Error ? rpcResult.reason : new Error(String(rpcResult.reason || "Solana RPC inspection failed"));
  }
  const rpcResults = rpcResult.value;
  const [account, largest, supply] = rpcResults;
  const details = mintDetails(account);
  const supplyAmount = Number(supply?.value?.amount || 0);
  const largestAccounts = (largest?.value || []).slice(0, 20);
  if (!largestAccounts.length || !supplyAmount) throw new Error("Holder data unavailable");
  // getTokenLargestAccounts returns only the 20 largest token accounts, not a
  // complete wallet-holder list. Aggregate these accounts by wallet owner and
  // conservatively assign ALL unobserved supply to the largest wallet / top 10.
  const accountDetails = await rpc(
    "getMultipleAccounts",
    [largestAccounts.map(account => account.address), { encoding: "jsonParsed", commitment: "confirmed" }],
    env
  );
  if (!Array.isArray(accountDetails?.value) || accountDetails.value.length !== largestAccounts.length) {
    throw new Error("Incomplete holder account details");
  }
  const ownerBalances = new Map();
  let sampledAmount = 0;
  for (let i = 0; i < largestAccounts.length; i++) {
    const account = accountDetails.value[i];
    const info = account?.data?.parsed?.info;
    const owner = info?.owner;
    const rawAmount = info?.tokenAmount?.amount;
    const amount = Number(rawAmount);
    if (!owner || rawAmount == null || !Number.isFinite(amount) || amount < 0) {
      throw new Error("Holder owner or token balance is missing; concentration check is inconclusive");
    }
    sampledAmount += amount;
    ownerBalances.set(owner, (ownerBalances.get(owner) || 0) + amount);
  }
  if (!ownerBalances.size || sampledAmount > supplyAmount * 1.001) {
    throw new Error("Holder sample does not match token supply");
  }
  const ownerPercentages = [...ownerBalances.values()]
    .map(amount => amount / supplyAmount * 100)
    .sort((a, b) => b - a);
  const holderCoveragePct = Math.min(100, sampledAmount / supplyAmount * 100);
  const unobservedPct = Math.max(0, 100 - holderCoveragePct);
  const largestObservedPct = ownerPercentages[0] || 0;
  const topTenObservedPct = ownerPercentages.slice(0, 10).reduce((a, b) => a + b, 0);
  // Upper bounds prevent unobserved accounts from making concentration look safer.
  const largestPct = Math.min(100, largestObservedPct + unobservedPct);
  const topTenPct = Math.min(100, topTenObservedPct + unobservedPct);
  const liquidity = Number(market.liquidity?.usd || 0);
  const volume = Number(market.volume?.h24 || 0);
  const sells = Number(market.txns?.h24?.sells || 0);
  const reasons = [];
  if (liquidity < (LAX ? 5000 : 10000)) reasons.push("Liquidity below $" + (LAX ? "5,000" : "10,000"));
  if (volume < (LAX ? 500 : 1000)) reasons.push("24h volume below $" + (LAX ? "500" : "1,000"));
  if (sells <= 0) reasons.push("No 24h sells");
  if (sells > Number(market.txns?.h24?.buys || 0) * 3) reasons.push("24h sells exceed 3x buys");
  if (details.mintAuthority !== false || details.freezeAuthority !== false) reasons.push("Mint/Freeze authority not confirmed inactive");
  if (largestPct > (LAX ? 40 : 30)) reasons.push("Conservative largest-holder upper bound above 30% (includes all unobserved supply)");
  if (topTenPct > (LAX ? 70 : 50)) reasons.push("Conservative top-10-holder upper bound above 50% (includes all unobserved supply)");
  if (!rug || rug.score == null || Number(rug.score) > (LAX ? 5000 : 2500)) reasons.push("RugCheck unavailable or score above " + (LAX ? 5000 : 2500));

  // Additional fail-closed checks from RugCheck's structured report.
  // Missing LP-lock data is unknown, never treated as locked/safe.
  const lpLockedPct = Number(rug?.lpLockedPct);
  if (LAX) {
    // balanced paper profile: LP lock is informational only
  } else if (!Number.isFinite(lpLockedPct)) {
    reasons.push("LP lock status unavailable");
  } else if (lpLockedPct < 80) {
    reasons.push("Less than 80% of liquidity is locked (" + lpLockedPct.toFixed(2) + "%)");
  }

  const rugRisks = Array.isArray(rug?.risks) ? rug.risks : [];
  const severeRugRisks = rugRisks.filter(item =>
    ["danger", "critical"].includes(String(item?.level || "").toLowerCase()) &&
    !(LAX && /holder|liquidity|\blp\b|supply|creator|single|top\s*\d|concentrat|ownership|insider|low\s*amount/i.test(String(item?.name || "") + " " + String(item?.description || "")))
  );
  for (const risk of severeRugRisks) {
    const label = String(risk?.name || risk?.description || "Unspecified severe RugCheck risk");
    reasons.push("RugCheck severe risk: " + label.slice(0, 120));
  }

  const riskText = rugRisks.map(item =>
    String(item?.name || "") + " " + String(item?.description || "")
  ).join(" ");
  // FIX: single backslashes (\s) so multi-word warnings are really detected.
  if (/honeypot|high\s*tax|transfer\s*tax|blacklist|transfer\s*hook|permanent\s*delegate|rug\s*pull|fake\s*token/i.test(riskText)) {
    reasons.push("RugCheck detected a honeypot, transfer restriction, or token-control warning");
  }
  if (!LAX && rug?.tokenMeta?.mutable === true) {
    reasons.push("Token metadata is mutable");
  }

  if (details.extensions.some(type => RISKY_EXTENSIONS.has(type))) reasons.push("Risky Token-2022 extension detected");
  const price = Number(market.priceUsd || 0);
  if (!(price > 0)) reasons.push("Price unavailable");

  // Smarter entry filters (momentum / chasing / thin liquidity).
  const ageMin = market.pairCreatedAt ? (Date.now() - Number(market.pairCreatedAt)) / 60000 : NaN;
  const minAge = LAX ? 15 : MIN_AGE_MIN;
  if (Number.isFinite(ageMin) && ageMin < minAge) {
    reasons.push("Pair younger than " + minAge + " min (too early)");
  }
  const h1chg = Number(market.priceChange?.h1);
  if (Number.isFinite(h1chg) && market.priceChange?.h1 != null) {
    if (h1chg > MAX_H1_PUMP_PCT) reasons.push("Already pumped +" + h1chg.toFixed(0) + "% in 1h (chasing)");
    if (h1chg < MIN_H1_PCT) reasons.push("Falling " + h1chg.toFixed(0) + "% in 1h (falling knife)");
  }
  const h24chg = Number(market.priceChange?.h24);
  if (Number.isFinite(h24chg) && market.priceChange?.h24 != null && h24chg > MAX_H24_PUMP_PCT) {
    reasons.push("Already pumped +" + h24chg.toFixed(0) + "% in 24h (chasing)");
  }
  const b1 = Number(market.txns?.h1?.buys), s1 = Number(market.txns?.h1?.sells);
  if (market.txns?.h1 && Number.isFinite(b1) && Number.isFinite(s1) && b1 + s1 >= 20 && b1 < s1 * MIN_H1_BUY_SELL) {
    reasons.push("Negative 1h momentum (sells exceed buys)");
  }
  const mcapUsd = Number(market.marketCap || market.fdv || 0);
  if (mcapUsd > 0 && liquidity / mcapUsd < MIN_LIQ_TO_MCAP) {
    reasons.push("Liquidity under " + Math.round(MIN_LIQ_TO_MCAP * 100) + "% of market cap (thin pool)");
  }

  // Honeypot / heavy-tax check: ask Jupiter what a $5 SELL of this token would
  // return in USDC. No route, or a return far below $5, means we do not buy.
  // Fails closed. Only runs when everything else passed (saves API calls).
  if (price > 0 && reasons.length === 0) {
    try {
      const decimals = Number(supply?.value?.decimals);
      const rawIn = Math.floor((5 / price) * Math.pow(10, decimals));
      if (!Number.isFinite(decimals) || !Number.isFinite(rawIn) || rawIn <= 0) throw new Error("bad amount");
      const quoteHeaders = { "Accept": "application/json" };
      if (env?.JUPITER_API_KEY) quoteHeaders["x-api-key"] = String(env.JUPITER_API_KEY).trim();
      const quoteBase = env?.JUPITER_API_KEY
        ? "https://api.jup.ag/swap/v1"
        : "https://lite-api.jup.ag/swap/v1"; // same keyless endpoint the dashboard already uses
      const quote = await getJsonWithHeaders(
        quoteBase + "/quote?inputMint=" + encodeURIComponent(mint) +
        "&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=" +
        String(BigInt(rawIn)) + "&slippageBps=300",
        quoteHeaders
      );
      const outUsd = Number(quote?.outAmount) / 1e6;
      if (!(outUsd >= 5 * MIN_SELL_RETURN)) {
        reasons.push("Sell quote returns under " + Math.round(MIN_SELL_RETURN * 100) + "% of $5 (possible honeypot or heavy tax)");
      }
    } catch (e) {
      reasons.push("Sell route check failed: " + String(e?.message || e).slice(0, 80));
    }
  }
  return {
    ok: reasons.length === 0, reasons, price, market, rugScore: rug?.score,
    largestPct, largestObservedPct, topTenPct, topTenObservedPct,
    holderCoveragePct, unobservedPct, top: ownerPercentages.slice(0, 5),
    mintAuthority: details.mintAuthority, freezeAuthority: details.freezeAuthority,
    holderAccountsChecked: ownerBalances.size, holderTokenAccountsChecked: largestAccounts.length
  };
}
function entryFeatures(r) {
  const m = r?.market || {};
  const num = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };
  return {
    liq: num(m.liquidity?.usd), vol24: num(m.volume?.h24),
    ageMin: m.pairCreatedAt ? Math.round((Date.now() - Number(m.pairCreatedAt)) / 60000) : null,
    h1: m.priceChange?.h1 != null ? num(m.priceChange.h1) : null,
    buys1h: m.txns?.h1 ? num(m.txns.h1.buys) : null, sells1h: m.txns?.h1 ? num(m.txns.h1.sells) : null,
    rug: num(r?.rugScore), top1: num(r?.largestPct) != null ? Math.round(r.largestPct) : null,
    top10: num(r?.topTenPct) != null ? Math.round(r.topTenPct) : null
  };
}
async function refreshTrades(state, env) {
  const open = state.trades.filter(t => !t.sold);
  if (!open.length) return 0;
  const addresses = [...new Set(open.map(t => t.mint).filter(Boolean))].slice(0, 30);
  const best = new Map();
  let dexFailure = null;
  try {
    const data = await getDexJson("https://api.dexscreener.com/latest/dex/tokens/" + addresses.map(encodeURIComponent).join(","), env, 5);
    for (const pair of (data.pairs || []).filter(p => p.chainId === "solana")) {
      const mint = pair.baseToken?.address;
      if (!mint) continue;
      if (!best.has(mint) || Number(pair.liquidity?.usd || 0) > Number(best.get(mint).liquidity?.usd || 0)) best.set(mint, pair);
    }
  } catch (error) {
    dexFailure = error;
  }

  // If DexScreener is throttled, use Jupiter's exact-mint token lookup rather
  // than leaving all open paper positions with stale prices. Requests are
  // paced by getJupiterMarketForMint and cached per mint.
  let fallbackSuccesses = 0;
  if (dexFailure) {
    for (const trade of open) {
      try {
        const market = await getJupiterMarketForMint(trade.mint, env);
        if (Number(market?.priceUsd) > 0) {
          best.set(trade.mint, market);
          fallbackSuccesses++;
        }
      } catch (error) {
        console.warn("Jupiter price fallback failed", trade.mint, String(error?.message || error));
      }
    }
    if (!fallbackSuccesses) {
      throw new Error("DexScreener price refresh failed (" + String(dexFailure?.message || dexFailure) +
        "); Jupiter fallback returned no usable prices");
    }
  }

  let sold = 0;
  const closeTrade = (trade, sellPrice, reason) => {
    const saleValue = Number((Number(trade.tokens) * sellPrice).toFixed(2));
    state.balance = Number((state.balance + saleValue).toFixed(2));
    Object.assign(trade, {
      sold: true, sellPrice, saleValue, sellReason: reason,
      soldAt: new Date().toISOString()
    });
    sold++;
  };
  for (const trade of open) {
    const price = Number(best.get(trade.mint)?.priceUsd || 0);
    if (!(price > 0)) {
      // No price at all for a long time: the pool was most likely rugged or
      // delisted. Write the position off instead of showing it as open forever.
      // Only applies when the price source itself worked (no provider outage).
      if (!dexFailure) {
        const lastSeen = Date.parse(trade.lastPriceAt || trade.boughtAt || "") || 0;
        if (lastSeen && Date.now() - lastSeen > NO_PRICE_WRITEOFF_MS) {
          closeTrade(trade, 0, "no-price-writeoff");
        }
      }
      continue;
    }
    trade.currentPrice = price;
    trade.lastPriceAt = new Date().toISOString();
    const buy = Number(trade.buyPrice);
    trade.peakPrice = Math.max(Number(trade.peakPrice || buy), price);
    const gain = (price / buy - 1) * 100;
    const peakGain = (trade.peakPrice / buy - 1) * 100;
    const fromPeak = (1 - price / trade.peakPrice) * 100;
    let reason = "";
    if (gain >= TAKE_PROFIT_PCT) reason = "take-profit";
    else if (gain <= -STOP_LOSS_PCT) reason = "stop-loss";
    else if (peakGain >= TRAIL_START_PCT && fromPeak >= TRAIL_DROP_PCT) reason = "trailing-stop";
    else if (Date.now() - (Date.parse(trade.boughtAt) || Date.now()) > MAX_HOLD_MS) reason = "time-stop";
    if (reason) closeTrade(trade, price * (1 - SLIPPAGE_PCT / 100), reason);
  }
  if (fallbackSuccesses) state.lastPriceProvider = "Jupiter fallback (" + fallbackSuccesses + "/" + open.length + ")";
  else state.lastPriceProvider = "DexScreener";
  return sold;
}
async function autoBuy(state, env) {
  if (!state.autoEnabled || state.paused || state.balance < 5 || state.trades.filter(t => !t.sold).length >= 10) return "Auto-buy inactive, paused, or limit reached.";
  const profiles = await getLatestSolanaProfiles(env);
  const discoveryDiagnostics = profiles.discoveryDiagnostics || { sources: [], errors: ["Discovery diagnostics unavailable"], totalCandidates: profiles.length };
  state.lastDiscoveryDiagnostics = discoveryDiagnostics;
  const seen = new Set();
  const tokens = Array.isArray(profiles) ? profiles.filter(t => {
    const mint = String(t?.tokenAddress || "");
    if (t?.chainId !== "solana" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) || seen.has(mint)) return false;
    seen.add(mint);
    return true;
  }) : [];
  let checked = 0, bought = 0, skippedExisting = 0, newlyQueued = 0;
  const report = discoveryDiagnostics.sources.map(source => ({
    status: source.ok ? "discovery-source" : "discovery-error",
    mint: source.name,
    reasons: [source.ok ? ("Candidates received: " + source.candidates) : "Source request failed"]
  }));
  for (const error of discoveryDiagnostics.errors) {
    const name = String(error).split(":")[0];
    const row = report.find(item => item.status === "discovery-error" && item.mint === name);
    if (row) row.reasons = [String(error)];
    else report.push({ status: "discovery-error", mint: name || "Discovery", reasons: [String(error)] });
  }
  const scanned = new Set(state.scannedMints);
  const traded = new Set(state.trades.map(t => t.mint));
  // Keep a bounded FIFO backlog; accept at most ten new candidates per cycle.
  state.pendingMints = [...new Set(state.pendingMints)].slice(0, 20);
  const queued = new Set(state.pendingMints);
  for (const token of tokens) {
    const mint = token.tokenAddress;
    if (newlyQueued >= 10 || state.pendingMints.length >= 20) break;
    if (!scanned.has(mint) && !traded.has(mint) && !queued.has(mint)) {
      state.pendingMints.push(mint);
      queued.add(mint);
      newlyQueued++;
    }
  }
  // Inspect several candidates IN PARALLEL each cycle (default 4; set the
  // MAX_INSPECT variable to 2 on the Workers Free plan: 50 subrequests/run).
  const maxInspect = Math.max(1, Math.min(8, Number(env?.MAX_INSPECT) || 4));
  const batch = [];
  let queueChecksRemaining = state.pendingMints.length;
  while (batch.length < maxInspect && queueChecksRemaining-- > 0 && state.pendingMints.length) {
    const mint = state.pendingMints.shift();
    if (scanned.has(mint) || traded.has(mint)) { skippedExisting++; continue; }
    const deferred = state.deferredMints.find(item => item.mint === mint);
    if (deferred && Number(deferred.retryAt) > Date.now()) {
      state.pendingMints.push(mint);
      continue;
    }
    state.deferredMints = state.deferredMints.filter(item => item.mint !== mint);
    batch.push(mint);
  }
  checked = batch.length;
  const settled = await Promise.allSettled(batch.map(mint => inspectMint(mint, env, "paper")));
  for (let i = 0; i < batch.length; i++) {
    const mint = batch[i];
    const outcome = settled[i];
    if (outcome.status === "rejected") {
      const message = String(outcome.reason?.message || "داتای پشکنین بەردەست نییە");
      // Keep temporary market/RPC failures in the persistent queue for retry.
      state.deferredMints.push({ mint, retryAt: Date.now() + 5 * 60 * 1000 });
      state.pendingMints.push(mint);
      if (message === "No Solana market pair") {
        report.push({ mint, status: "deferred", reasons: ["بازاڕی Solana هێشتا نەدۆزراوەتەوە؛ دوای ٥ خولەک دووبارە پشکنین دەکرێت"] });
      } else {
        report.push({ mint, status: "blocked-error", reasons: [message, "دوای ٥ خولەک دووبارە پشکنین دەکرێت"] });
      }
      // Unknown or unavailable data always means no simulated purchase.
      continue;
    }
    const result = outcome.value;
    if (result.ok && (state.balance < 5 || state.trades.filter(t => !t.sold).length >= 10)) {
      // Passed, but no room for another position: keep it queued, do not mark scanned.
      state.pendingMints.push(mint);
      report.push({ mint, status: "deferred", reasons: ["پشکنین تێپەڕی؛ چاوەڕێی شوێنی پۆزیشنی بەتاڵ"] });
      continue;
    }
    // A token rejected ONLY for being too young is retried later, not discarded.
    if (!result.ok && result.reasons.length === 1 && /^Pair younger than/.test(result.reasons[0])) {
      state.deferredMints.push({ mint, retryAt: Date.now() + 10 * 60 * 1000 });
      state.pendingMints.push(mint);
      report.push({ mint, status: "deferred", reasons: ["هێشتا زۆر نوێیە؛ دوای ١٠ خولەک دووبارە دەپشکنرێت"] });
      continue;
    }
    // Only mark a mint as scanned after a complete inspection.
    state.scannedMints.push(mint);
    scanned.add(mint);
    if (!result.ok) {
      report.push({ mint, status: "rejected", reasons: result.reasons });
      continue;
    }
    state.balance = Number((state.balance - 5).toFixed(2));
    const fillPrice = result.price * (1 + SLIPPAGE_PCT / 100); // simulated slippage on buy
    state.trades.push({
      mint, name: result.market?.baseToken?.name || "Unknown token",
      symbol: result.market?.baseToken?.symbol || "",
      imageUrl: result.market?.imageUrl || result.market?.info?.imageUrl || null,
      amount: 5, buyPrice: fillPrice, quotedPrice: result.price, currentPrice: result.price,
      peakPrice: fillPrice, lastPriceAt: new Date().toISOString(),
      tokens: 5 / fillPrice, sold: false, boughtAt: new Date().toISOString(),
      mode: "paper", riskChecks: "passed", entry: entryFeatures(result)
    });
    traded.add(mint);
    bought++;
    report.push({ mint, status: "bought-paper", reasons: ["هەموو پشکنینەکانی تێپەڕاند"] });
  }
  state.scannedMints = state.scannedMints.slice(-1000);
  state.deferredMints = [...new Map(state.deferredMints.map(item => [item.mint, item])).values()].slice(-1000);
  state.pendingMints = [...new Set(state.pendingMints)].slice(0, 20);
  state.lastScanReport = report.slice(0, 20);
  const sourceSummary = discoveryDiagnostics.sources.map(source =>
    source.name + ": " + (source.ok ? source.candidates + " candidates" : "FAILED")
  ).join(", ");
  const sourceErrors = discoveryDiagnostics.errors.length ? " Source errors: " + discoveryDiagnostics.errors.join(" | ") + "." : "";
  const blocked = report.filter(x => x.status === "rejected" || x.status === "blocked-error").length;
  const deferred = report.filter(x => x.status === "deferred").length;
  const noNewTokens = checked === 0
    ? " No unscanned candidates were processed; " + skippedExisting + " already-seen tokens skipped."
    : "";
  return "Discovery sources: " + sourceSummary + ". Total merged candidates: " + discoveryDiagnostics.totalCandidates + ". Checked " + checked + " new tokens (max 2 per 5-minute cycle; up to 10 candidates are processed across five cycles); paper buys: " + bought + ". " + blocked + " blocked; " + deferred + " waiting for retry; " + state.pendingMints.length + " candidates queued; source details and scan reasons saved in report." + sourceErrors + noNewTokens;
}


function base32Encode(bytes) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0, out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(input) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0; const out = [];
  for (const char of String(input || "").toUpperCase().replace(/=|\s/g, "")) {
    const n = alphabet.indexOf(char);
    if (n < 0) throw new Error("Invalid authenticator secret");
    value = (value << 5) | n; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}
async function totpCode(secret, time = Date.now()) {
  const key = await crypto.subtle.importKey("raw", base32Decode(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const counter = Math.floor(time / 30000);
  const msg = new Uint8Array(8);
  let n = counter;
  for (let i = 7; i >= 0; i--) { msg[i] = n & 255; n = Math.floor(n / 256); }
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const offset = mac[mac.length - 1] & 15;
  const binary = ((mac[offset] & 127) << 24) | ((mac[offset + 1] & 255) << 16) | ((mac[offset + 2] & 255) << 8) | (mac[offset + 3] & 255);
  return String(binary % 1000000).padStart(6, "0");
}
async function verifyTotp(secret, code) {
  if (!/^\d{6}$/.test(String(code || ""))) return false;
  for (const drift of [-30000, 0, 30000]) {
    if (await totpCode(secret, Date.now() + drift) === String(code)) return true;
  }
  return false;
}
async function hashText(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value)));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}
async function readProfile(env) {
  return await env.BOT_STATE.get("admin_profile", "json") || {
    email: "", phone: "", emailVerified: false, phoneVerified: false,
    totpEnabled: false, totpSecret: null, backupHash: null
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
        
    if (url.pathname === "/health" && request.method === "GET") {
      return json({ ok: true, build: BUILD_ID, frontend: "premium-dashboard-v2", asset: "index.html" });
    }
    if (url.pathname === "/login-diagnostics" && request.method === "GET") {
      const result = {
        worker: true,
        passwordSecretConfigured: typeof env.BOT_LOGIN_PASSWORD === "string" && env.BOT_LOGIN_PASSWORD.length > 0,
        kvBindingConfigured: !!env.BOT_STATE,
        kvRead: false,
        kvWrite: false,
        kvDelete: false
      };
      if (env.BOT_STATE) {
        const key = "login_diagnostic:" + crypto.randomUUID();
        let stage = "read";
        try {
          await env.BOT_STATE.get(key);
          result.kvRead = true;
          stage = "write";
          await env.BOT_STATE.put(key, "ok", { expirationTtl: 60 });
          result.kvWrite = true;
          stage = "delete";
          await env.BOT_STATE.delete(key);
          result.kvDelete = true;
        } catch (error) {
          const message = String(error?.message || error || "Unknown KV error");
          console.error("Login diagnostics KV error", { stage, name: String(error?.name || "Error"), message });
          result.kvErrorStage = stage;
          result.kvErrorName = String(error?.name || "Error").slice(0, 80);
          result.kvErrorMessage = message.slice(0, 240);
        }
      }
      return json(result);
    }
    if (url.pathname === "/asset-check" && request.method === "GET") {
      try {
        const assetUrl = new URL("/index.html", request.url);
        const asset = await env.ASSETS.fetch(new Request(assetUrl, { method: "GET" }));
        const html = await asset.clone().text();
        return json({ ok: asset.ok, status: asset.status, contentType: asset.headers.get("Content-Type"), bytes: new TextEncoder().encode(html).length, hasDashboardTitle: html.includes("پشکنەری زیرەکی کۆینی سولانا"), hasPremiumDesign: html.includes("SOLANA SMART BOT · FINAL PREMIUM DASHBOARD V2"), hasFinalPurpleGlass: html.includes('id="SB_FINAL_PURPLE_GLASS"'), hasOldClaudeSkin: html.includes("SB_CLAUDE_SKIN"), hasLegacyPremiumSection: html.includes("FINAL PREMIUM DASHBOARD V2"), styleTags: [...html.matchAll(/<style\b[^>]*>/gi)].map(match => match[0]), hasLoginPanel: html.includes("serverLogin") });
      } catch (error) {
        return json({ ok: false, error: String(error?.message || error) }, 500);
      }
    }
    if (url.pathname === "/dashboard-test" && request.method === "GET") {
      const assetUrl = new URL("/index.html", request.url);
      const asset = await env.ASSETS.fetch(new Request(assetUrl, { method: "GET" }));
      if (!asset.ok) return new Response("Dashboard asset unavailable", { status: 502 });
      let html = await asset.text();
      const probe = `<div id="sb-page-probe" style="position:fixed;z-index:2147483647;left:8px;right:8px;bottom:8px;padding:12px;border:2px solid #27e7d3;border-radius:12px;background:#07152b;color:#fff;font:12px/1.45 system-ui;direction:ltr;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere">DASHBOARD TEST: checking page and API…</div><script>(function(){var p=document.getElementById("sb-page-probe");var lines=[];function add(s){lines.push(s);p.textContent=lines.join("\\n");}function info(){var w=document.querySelector(".wrap"),h=document.querySelector("header"),l=document.getElementById("serverLogin"),f=document.getElementById("loginForm"),scan=document.getElementById("scan"),disc=document.getElementById("disc");var cs=function(x){if(!x)return "missing";var s=getComputedStyle(x),r=x.getBoundingClientRect();return "display="+s.display+", visibility="+s.visibility+", rect="+Math.round(r.width)+"x"+Math.round(r.height)};add("DASHBOARD TEST: HTML loaded");add("Wrap: "+cs(w));add("Header: "+cs(h));add("Login overlay: "+cs(l));add("Login form: "+cs(f));add("Scan button: "+cs(scan)+", handler="+(scan&&typeof scan.onclick));add("Discover button: "+cs(disc)+", handler="+(disc&&typeof disc.onclick));add("Body text length: "+((document.body.innerText||"").length));}window.addEventListener("error",function(e){add("JAVASCRIPT ERROR: "+e.message+" @ "+e.lineno+":"+e.colno)});window.addEventListener("unhandledrejection",function(e){add("PROMISE ERROR: "+String(e.reason&&e.reason.message||e.reason))});setTimeout(async function(){info();for(var path of ["/api/state","/api/discover"]){try{var controller=new AbortController();var timer=setTimeout(function(){controller.abort()},12000);var res=await fetch(path,{cache:"no-store",signal:controller.signal});clearTimeout(timer);var data=await res.json().catch(function(){return {}});add(path+": HTTP "+res.status+" "+(path==="/api/state"?"balance="+data.balance+", trades="+(Array.isArray(data.trades)?data.trades.length:"?"):"tokens="+(Array.isArray(data.tokens)?data.tokens.length:"?")+(data.error?", error="+data.error:"")));}catch(e){add(path+": FAILED "+String(e.message||e));}}},1200);})();</script>`;
      html = html.replace(/<body[^>]*>/i, match => match + probe);
      return new Response(html, {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0" }
      });
    }
    if (url.pathname === "/screen-test" && request.method === "GET") {
      return new Response("<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Screen Test</title><style>html,body{margin:0;min-height:100%;background:#10152b;color:#fff;font:18px system-ui}main{margin:24px auto;padding:24px;max-width:520px;border:2px solid #27e7d3;border-radius:18px;background:linear-gradient(135deg,#24104d,#063b43);text-align:center}h1{color:#27e7d3}p{line-height:1.6}</style></head><body><main><h1>SCREEN TEST OK</h1><p>If you can read this, your browser can display a page from this Worker.</p><p>HTTP route: /screen-test</p></main></body></html>", {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }
      });
    }
    if (url.pathname === "/api/login" && request.method === "POST") {
      try {
        const { password } = await request.json();
        const expected = env.BOT_LOGIN_PASSWORD;
        const ip = request.headers.get("CF-Connecting-IP") || "unknown";
        const loginKey = "login_fail:" + ip;
        const failures = await env.BOT_STATE.get(loginKey, "json") || { count: 0 };
        if (Number(failures.count || 0) >= 5) {
          return json({ error: "زۆر هەوڵی چوونەژوورەوە دراوە؛ ١٥ خولەک چاوەڕێ بکە." }, 429);
        }
        if (!expected || typeof password !== "string" || password !== expected) {
          await env.BOT_STATE.put(loginKey, JSON.stringify({
            count: Number(failures.count || 0) + 1
          }), { expirationTtl: 900 });
          return json({ error: "وشەی نهێنی هەڵەیە" }, 401);
        }
        await env.BOT_STATE.delete(loginKey);
        const profile = await readProfile(env);
        if (profile.totpEnabled && profile.totpSecret) {
          const challengeId = crypto.randomUUID();
          await env.BOT_STATE.put("mfa_challenge:" + challengeId, JSON.stringify({ createdAt: Date.now(), attempts: 0 }), { expirationTtl: 300 });
          return json({ ok: true, mfaRequired: true, challengeId });
        }
        const token = crypto.randomUUID();
        const expiresAt = Date.now() + SESSION_MS;
        await env.BOT_STATE.put("session:" + token, JSON.stringify({ expiresAt }), { expirationTtl: Math.ceil(SESSION_MS / 1000) });
        return json({ ok: true, token });
      } catch (error) { console.error("Login handler error", String(error?.message || error)); return json({ error: "داواکاری هەڵەیە" }, 400); }
    }
    if (url.pathname === "/api/login/totp" && request.method === "POST") {
      try {
        const { challengeId, code } = await request.json();
        if (typeof challengeId !== "string" || typeof code !== "string") return json({ error: "کۆدی پشتڕاستکردنەوە نادروستە" }, 400);
        const key = "mfa_challenge:" + challengeId;
        const challenge = await env.BOT_STATE.get(key, "json");
        if (!challenge || Date.now() - Number(challenge.createdAt || 0) > 300000) return json({ error: "کاتی چوونەژوورەوە تەواو بوو؛ دووبارە هەوڵ بدە" }, 401);
        if (Number(challenge.attempts || 0) >= 5) { await env.BOT_STATE.delete(key); return json({ error: "هەوڵەکان تەواو بوون؛ دووبارە بچۆ ژوورەوە" }, 429); }
        const profile = await readProfile(env);
        let valid = profile.totpEnabled && profile.totpSecret && await verifyTotp(profile.totpSecret, code);
        if (!valid && profile.backupHash) {
          const submittedHash = await hashText(String(code).trim().toUpperCase());
          if (submittedHash === profile.backupHash) {
            valid = true;
            profile.backupHash = null;
            await env.BOT_STATE.put("admin_profile", JSON.stringify(profile));
          }
        }
        if (!valid) {
          challenge.attempts = Number(challenge.attempts || 0) + 1;
          await env.BOT_STATE.put(key, JSON.stringify(challenge), { expirationTtl: 300 });
          return json({ error: "کۆدی Authenticator هەڵەیە" }, 401);
        }
        await env.BOT_STATE.delete(key);
        const token = crypto.randomUUID();
        const expiresAt = Date.now() + SESSION_MS;
        await env.BOT_STATE.put("session:" + token, JSON.stringify({ expiresAt }), { expirationTtl: Math.ceil(SESSION_MS / 1000) });
        return json({ ok: true, token });
      } catch { return json({ error: "نەتوانرا کۆدی پشتڕاستکردنەوە بپشکنرێت" }, 400); }
    }
    if (url.pathname === "/api/logout" && request.method === "POST") {
      const header = request.headers.get("Authorization") || "";
      const match = header.match(/^Bearer ([0-9a-f-]{36})$/i);
      if (match && env?.BOT_STATE) await env.BOT_STATE.delete("session:" + match[1]);
      return json({ ok: true });
    }
    if (url.pathname.startsWith("/api/")) {
      if (!(await authorized(request, env))) return json({ error: "Unauthorized" }, 401);
      const authHeader = request.headers.get("Authorization") || "";
      const sessionMatch = authHeader.match(/^Bearer ([0-9a-f-]{36})$/i);
      const sessionId = sessionMatch ? sessionMatch[1] : null;
      if (url.pathname === "/api/design-settings" && request.method === "GET") {
        const defaults = { theme: "purple", mode: "dark", density: "comfortable", scale: "normal", layout: "grid", accent: "#8b5cf6", background: "aurora", font: "noto", radius: 18, visible: { scan: true, token: true, market: true, security: true, holders: true, selling: true, botStats: true, trades: true, reports: true, notice: true } };
        const saved = await env.BOT_STATE.get("owner_design_settings", "json");
        return json({ ok: true, settings: { ...defaults, ...(saved && typeof saved === "object" ? saved : {}), visible: { ...defaults.visible, ...(saved?.visible && typeof saved.visible === "object" ? saved.visible : {}) } } });
      }
      if (url.pathname === "/api/design-settings" && request.method === "POST") {
        try {
          const body = await request.json();
          const defaults = { theme: "purple", mode: "dark", density: "comfortable", scale: "normal", layout: "grid", accent: "#8b5cf6", background: "aurora", font: "noto", radius: 18, visible: { scan: true, token: true, market: true, security: true, holders: true, selling: true, botStats: true, trades: true, reports: true, notice: true } };
          const allowed = { theme: ["purple", "blue", "green", "rose"], mode: ["dark", "light"], density: ["compact", "comfortable", "spacious"], scale: ["small", "normal", "large"], layout: ["grid", "single", "wide"], background: ["aurora", "midnight", "slate", "black"], font: ["noto", "system", "arial", "serif"] };
          const panelKeys = ["header", "scan", "token", "market", "security", "holders", "selling", "botStats", "trades", "reports", "notice"];
          const settings = {};
          for (const [key, values] of Object.entries(allowed)) settings[key] = values.includes(body[key]) ? body[key] : defaults[key];
          settings.accent = /^#[0-9a-f]{6}$/i.test(String(body.accent || "")) ? String(body.accent) : defaults.accent;
          settings.radius = Number.isFinite(Number(body.radius)) ? Math.max(4, Math.min(30, Number(body.radius))) : defaults.radius;
          settings.visible = {};
          for (const key of Object.keys(defaults.visible)) settings.visible[key] = body.visible && body.visible[key] === false ? false : true;
          if (body.geometry && typeof body.geometry === "object" && !Array.isArray(body.geometry)) {
            settings.geometry = {};
            for (const key of panelKeys) {
              const g = body.geometry[key];
              if (!g || typeof g !== "object" || Array.isArray(g)) continue;
              const clamp = (value, min, max, fallback) => {
                const n = Number(value);
                return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
              };
              settings.geometry[key] = {
                x: clamp(g.x, 0, 95, 0),
                y: clamp(g.y, key === "header" ? 0 : 48, 1320, key === "header" ? 0 : 48),
                w: clamp(g.w, 18, 100, 40),
                h: clamp(g.h, 55, 500, 120)
              };
            }
          }
          settings.updatedAt = new Date().toISOString();
          await env.BOT_STATE.put("owner_design_settings", JSON.stringify(settings));
          return json({ ok: true, settings });
        } catch (error) {
          console.error("Design settings save failed", String(error?.message || error));
          return json({ error: "پاشەکەوتکردنی ڕێکخستنەکانی دیزاین سەرکەوتوو نەبوو" }, 400);
        }
      }
      if (url.pathname === "/api/profile" && request.method === "GET") {
        const profile = await readProfile(env);
        return json({
          ok: true,
          profile: {
            email: String(profile.email || ""),
            phone: String(profile.phone || ""),
            emailVerified: profile.emailVerified === true,
            phoneVerified: profile.phoneVerified === true,
            totpEnabled: profile.totpEnabled === true
          }
        });
      }
      if (url.pathname === "/api/profile" && request.method === "POST") {
        try {
          const body = await request.json();
          const email = String(body.email || "").trim().toLowerCase();
          const phone = String(body.phone || "").trim();
          if (email.length > 254 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
            return json({ error: "ناونیشانی Gmail دروست نییە" }, 400);
          }
          if (phone.length > 20 || (phone && !/^\+[1-9]\d{7,14}$/.test(phone))) {
            return json({ error: "ژمارەی مۆبایل بە شێوەی نێودەوڵەتی بنووسە؛ نموونە +9647xxxxxxxxx" }, 400);
          }
          const profile = await readProfile(env);
          profile.emailVerified = email === String(profile.email || "").toLowerCase() && profile.emailVerified === true;
          profile.phoneVerified = phone === String(profile.phone || "") && profile.phoneVerified === true;
          profile.email = email;
          profile.phone = phone;
          await env.BOT_STATE.put("admin_profile", JSON.stringify(profile));
          return json({ ok: true, profile: {
            email: profile.email, phone: profile.phone,
            emailVerified: profile.emailVerified, phoneVerified: profile.phoneVerified,
            totpEnabled: profile.totpEnabled === true
          }});
        } catch { return json({ error: "زانیارییەکانی پرۆفایل پاشەکەوت نەکران" }, 400); }
      }
      if (url.pathname === "/api/verify/email/send" && request.method === "POST") {
        try {
          const profile = await readProfile(env);
          const email = String(profile.email || "").trim().toLowerCase();
          if (!email) return json({ error: "سەرەتا Gmail لە پرۆفایل پاشەکەوت بکە" }, 400);
          if (profile.emailVerified) return json({ error: "Gmail پێشتر پشتڕاست کراوەتەوە" }, 409);
          if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) return json({ error: "خزمەتگوزاری ئیمەیڵ ئامادە نییە؛ RESEND_API_KEY و RESEND_FROM_EMAIL لە Cloudflare زیاد بکە" }, 503);
          const rateKey = "verify_rate:email:" + sessionId;
          if (await env.BOT_STATE.get(rateKey)) return json({ error: "تکایە پێش ناردنی کۆدی نوێ ٦٠ چرکە چاوەڕێ بکە" }, 429);
          const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
          const response = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
            body: JSON.stringify({
              from: env.RESEND_FROM_EMAIL, to: [email],
              subject: "Solana Smart Bot - Email verification",
              text: "Your verification code is " + code + ". It expires in 10 minutes. If you did not request this, ignore this email."
            })
          });
          if (!response.ok) {
            const detail = await response.text();
            console.error("Email provider error", response.status, detail.slice(0, 300));
            return json({ error: "ناردنی ئیمەیڵ سەرکەوتوو نەبوو؛ دڵنیابە ناونیشانی نێرەر لە Resend پشتڕاست کراوەتەوە" }, 502);
          }
          await env.BOT_STATE.put("verify_code:email:" + sessionId, JSON.stringify({ hash: await hashText(code), target: email, createdAt: Date.now(), attempts: 0 }), { expirationTtl: 600 });
          await env.BOT_STATE.put(rateKey, "1", { expirationTtl: 60 });
          return json({ ok: true });
        } catch (error) { console.error("Email verification send failed", String(error?.message || error)); return json({ error: "ناردنی کۆدی Gmail سەرکەوتوو نەبوو" }, 502); }
      }
      if (url.pathname === "/api/verify/email/confirm" && request.method === "POST") {
        try {
          const body = await request.json();
          const key = "verify_code:email:" + sessionId;
          const pending = await env.BOT_STATE.get(key, "json");
          const profile = await readProfile(env);
          if (!pending || pending.target !== String(profile.email || "").toLowerCase() || Date.now() - Number(pending.createdAt || 0) > 600000) return json({ error: "کۆدەکە بەسەرچووە؛ دووبارە داوای کۆد بکە" }, 410);
          if (!/^\d{6}$/.test(String(body.code || "")) || await hashText(String(body.code).trim()) !== pending.hash) {
            pending.attempts = Number(pending.attempts || 0) + 1;
            if (pending.attempts >= 5) await env.BOT_STATE.delete(key);
            else await env.BOT_STATE.put(key, JSON.stringify(pending), { expirationTtl: 600 });
            return json({ error: pending.attempts >= 5 ? "هەوڵەکان تەواو بوون؛ کۆدی نوێ داوا بکە" : "کۆدی Gmail هەڵەیە" }, 401);
          }
          profile.emailVerified = true;
          await env.BOT_STATE.put("admin_profile", JSON.stringify(profile));
          await env.BOT_STATE.delete(key);
          return json({ ok: true });
        } catch { return json({ error: "پشتڕاستکردنەوەی Gmail سەرکەوتوو نەبوو" }, 400); }
      }
      if (url.pathname === "/api/verify/phone/send" && request.method === "POST") {
        try {
          const profile = await readProfile(env);
          const phone = String(profile.phone || "").trim();
          if (!phone) return json({ error: "سەرەتا ژمارەی مۆبایل لە پرۆفایل پاشەکەوت بکە" }, 400);
          if (profile.phoneVerified) return json({ error: "ژمارەی مۆبایل پێشتر پشتڕاست کراوەتەوە" }, 409);
          if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || !env.TWILIO_FROM_NUMBER) return json({ error: "خزمەتگوزاری SMS ئامادە نییە؛ سێ Secret ـی Twilio لە Cloudflare زیاد بکە" }, 503);
          const rateKey = "verify_rate:phone:" + sessionId;
          if (await env.BOT_STATE.get(rateKey)) return json({ error: "تکایە پێش ناردنی کۆدی نوێ ٦٠ چرکە چاوەڕێ بکە" }, 429);
          const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
          const form = new URLSearchParams({ To: phone, From: env.TWILIO_FROM_NUMBER, Body: "Solana Smart Bot verification code: " + code + ". Expires in 10 minutes." });
          const credentials = btoa(env.TWILIO_ACCOUNT_SID + ":" + env.TWILIO_AUTH_TOKEN);
          const response = await fetch("https://api.twilio.com/2010-04-01/Accounts/" + encodeURIComponent(env.TWILIO_ACCOUNT_SID) + "/Messages.json", {
            method: "POST", headers: { "Authorization": "Basic " + credentials, "Content-Type": "application/x-www-form-urlencoded" }, body: form.toString()
          });
          if (!response.ok) {
            const detail = await response.text();
            console.error("SMS provider error", response.status, detail.slice(0, 300));
            return json({ error: "ناردنی SMS سەرکەوتوو نەبوو؛ هەژمار و ژمارەی نێرەری Twilio بپشکنە" }, 502);
          }
          await env.BOT_STATE.put("verify_code:phone:" + sessionId, JSON.stringify({ hash: await hashText(code), target: phone, createdAt: Date.now(), attempts: 0 }), { expirationTtl: 600 });
          await env.BOT_STATE.put(rateKey, "1", { expirationTtl: 60 });
          return json({ ok: true });
        } catch (error) { console.error("SMS verification send failed", String(error?.message || error)); return json({ error: "ناردنی کۆدی SMS سەرکەوتوو نەبوو" }, 502); }
      }
      if (url.pathname === "/api/verify/phone/confirm" && request.method === "POST") {
        try {
          const body = await request.json();
          const key = "verify_code:phone:" + sessionId;
          const pending = await env.BOT_STATE.get(key, "json");
          const profile = await readProfile(env);
          if (!pending || pending.target !== String(profile.phone || "") || Date.now() - Number(pending.createdAt || 0) > 600000) return json({ error: "کۆدەکە بەسەرچووە؛ دووبارە داوای کۆد بکە" }, 410);
          if (!/^\d{6}$/.test(String(body.code || "")) || await hashText(String(body.code).trim()) !== pending.hash) {
            pending.attempts = Number(pending.attempts || 0) + 1;
            if (pending.attempts >= 5) await env.BOT_STATE.delete(key);
            else await env.BOT_STATE.put(key, JSON.stringify(pending), { expirationTtl: 600 });
            return json({ error: pending.attempts >= 5 ? "هەوڵەکان تەواو بوون؛ کۆدی نوێ داوا بکە" : "کۆدی SMS هەڵەیە" }, 401);
          }
          profile.phoneVerified = true;
          await env.BOT_STATE.put("admin_profile", JSON.stringify(profile));
          await env.BOT_STATE.delete(key);
          return json({ ok: true });
        } catch { return json({ error: "پشتڕاستکردنەوەی ژمارەی مۆبایل سەرکەوتوو نەبوو" }, 400); }
      }
      if (url.pathname === "/api/totp/setup" && request.method === "POST") {
        try {
          const profile = await readProfile(env);
          if (profile.totpEnabled) return json({ error: "Google Authenticator پێشتر چالاکە" }, 409);
          const bytes = crypto.getRandomValues(new Uint8Array(20));
          const secret = base32Encode(bytes);
          await env.BOT_STATE.put("totp_pending:" + sessionId, JSON.stringify({ secret, createdAt: Date.now() }), { expirationTtl: 300 });
          const account = encodeURIComponent(profile.email || "owner");
          const issuer = encodeURIComponent("Solana Smart Bot");
          const uri = "otpauth://totp/" + issuer + ":" + account +
            "?secret=" + secret + "&issuer=" + issuer + "&algorithm=SHA1&digits=6&period=30";
          return json({ ok: true, secret, uri, expiresIn: 300 });
        } catch { return json({ error: "نەیتوانی کلیلی Authenticator دروست بکات" }, 500); }
      }
      if (url.pathname === "/api/totp/verify" && request.method === "POST") {
        try {
          const body = await request.json();
          const pendingKey = "totp_pending:" + sessionId;
          const pending = await env.BOT_STATE.get(pendingKey, "json");
          if (!pending || Date.now() - Number(pending.createdAt || 0) > 300000) {
            return json({ error: "کاتی دامەزراندن تەواو بوو؛ دووبارە دەست پێبکە" }, 410);
          }
          if (!(await verifyTotp(pending.secret, String(body.code || "").trim()))) {
            return json({ error: "کۆدی Google Authenticator هەڵەیە" }, 401);
          }
          const profile = await readProfile(env);
          profile.totpSecret = pending.secret;
          profile.totpEnabled = true;
          await env.BOT_STATE.put("admin_profile", JSON.stringify(profile));
          await env.BOT_STATE.delete(pendingKey);
          return json({ ok: true, totpEnabled: true });
        } catch { return json({ error: "چالاککردنی Authenticator سەرکەوتوو نەبوو" }, 400); }
      }
      if (url.pathname === "/api/totp/disable" && request.method === "POST") {
        try {
          const body = await request.json();
          const profile = await readProfile(env);
          if (!profile.totpEnabled || !profile.totpSecret ||
              !(await verifyTotp(profile.totpSecret, String(body.code || "").trim()))) {
            return json({ error: "کۆدی ئێستای Authenticator هەڵەیە" }, 401);
          }
          profile.totpEnabled = false;
          profile.totpSecret = null;
          profile.backupHash = null;
          await env.BOT_STATE.put("admin_profile", JSON.stringify(profile));
          return json({ ok: true, totpEnabled: false });
        } catch { return json({ error: "ناچالاککردنی Authenticator سەرکەوتوو نەبوو" }, 400); }
      }
      // ===== SAFE-ONLY DISCOVERY: only coins that pass every safety check are returned =====
      if (url.pathname === "/api/discover" && request.method === "GET") {
        try {
          const profiles = await getLatestSolanaProfiles(env);
          const diagnostics = profiles.discoveryDiagnostics || { sources: [], errors: [], totalCandidates: profiles.length };
          const MAX_NEW_CHECKS = 3;
          const SAFE_TTL = 30 * 60 * 1000, REJECT_TTL = 60 * 60 * 1000, ERROR_TTL = 5 * 60 * 1000;
          const now = Date.now();
          let cache = await env.BOT_STATE.get("safe_discover_cache", "json");
          if (!cache || typeof cache !== "object") cache = {};
          for (const [m, e] of Object.entries(cache)) {
            if (!e) { delete cache[m]; continue; }
            const ttl = e.err ? ERROR_TTL : (e.ok ? SAFE_TTL : REJECT_TTL);
            if (now - Number(e.at || 0) > ttl) delete cache[m];
          }
          const seen = new Set();
          const candidates = [];
          for (const item of (Array.isArray(profiles) ? profiles : [])) {
            const mint = String(item?.tokenAddress || "");
            if (item?.chainId !== "solana" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) || seen.has(mint)) continue;
            seen.add(mint);
            candidates.push(mint);
          }
          let checkedNow = 0, waiting = 0;
          for (const mint of candidates) {
            if (cache[mint]) continue;
            if (checkedNow >= MAX_NEW_CHECKS) { waiting++; continue; }
            checkedNow++;
            try {
              const r = await inspectMint(mint, env);
              const mk = r.market || {};
              cache[mint] = {
                at: Date.now(), ok: r.ok === true,
                reasons: r.ok ? [] : (r.reasons || []).slice(0, 3),
                name: mk.baseToken?.name || "Unknown token",
                symbol: mk.baseToken?.symbol || "",
                price: r.price,
                liq: Number(mk.liquidity?.usd || 0),
                vol: Number(mk.volume?.h24 || 0),
                url: mk.url || ("https://dexscreener.com/solana/" + mint)
              };
            } catch (e) {
              cache[mint] = { at: Date.now(), ok: false, err: true };
            }
          }
          cache = Object.fromEntries(
            Object.entries(cache).sort((a, b) => Number(b[1].at) - Number(a[1].at)).slice(0, 150)
          );
          await env.BOT_STATE.put("safe_discover_cache", JSON.stringify(cache), { expirationTtl: 7200 });
          const safeEntries = Object.entries(cache).filter(([, e]) => e.ok === true)
            .sort((a, b) => Number(b[1].liq) - Number(a[1].liq)).slice(0, 10);
          const tokens = safeEntries.map(([mint, e]) => ({
            mint,
            name: (e.name || "Unknown token") + (e.symbol ? " (" + e.symbol + ")" : ""),
            url: e.url, price: e.price, liquidity: e.liq, volume24h: e.vol, safe: true
          }));
          const rejectedCount = candidates.filter(m => cache[m] && !cache[m].ok && !cache[m].err).length;
          const errorCount = candidates.filter(m => cache[m]?.err).length;
          const message = tokens.length
            ? "تەنها ئەو کۆینانە نیشان دراون کە هەموو پشکنینەکانی ئاسایشیان تێپەڕاندووە."
            : "هیچ کۆینێکی سەلامەت نەدۆزرایەوە؛ " + rejectedCount + " ڕەتکرایەوە، " + waiting + " چاوەڕێی پشکنینن. دووبارە دوگمەکە دابگرە.";
          return json({ ok: true, tokens, diagnostics, filter: { checkedNow, rejected: rejectedCount, errors: errorCount, waiting }, message });
        } catch (error) {
          return json({ error: "نەتوانرا کۆینی نوێ بدۆزرێتەوە: " + String(error?.message || error) }, 503);
        }
      }
      // ===== Original unfiltered discovery (kept as a backup) =====
      if (url.pathname === "/api/discover-raw" && request.method === "GET") {
        try {
          const profiles = await getLatestSolanaProfiles(env);
          const state = await readState(env);
          const excluded = new Set([
            ...state.scannedMints,
            ...state.pendingMints,
            ...state.trades.map(trade => trade.mint)
          ]);
          const seen = new Set();
          const diagnostics = profiles.discoveryDiagnostics || { sources: [], errors: [], totalCandidates: profiles.length };
          const tokens = (Array.isArray(profiles) ? profiles : []).filter(item => {
            const mint = String(item?.tokenAddress || "");
            if (item?.chainId !== "solana" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) || seen.has(mint) || excluded.has(mint)) return false;
            seen.add(mint); return true;
          }).slice(0, 10).map(item => ({ mint: item.tokenAddress, name: item.description || "Solana token", url: item.url || null }));
          return json({ ok: true, tokens, diagnostics });
        } catch (error) {
          return json({ error: "نەتوانرا کۆینی نوێ بدۆزرێتەوە: " + String(error?.message || error) }, 503);
        }
      }
      if (url.pathname === "/api/scan" && request.method === "POST") {
        try {
          const body = await request.json();
          const mint = String(body.mint || "").trim();
          if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return json({ error: "ئادرەسی کۆین دروست نییە" }, 400);
          const result = await inspectMint(mint, env);
          const market = result.market;
          const tx = market.txns?.h24 || {};
          const data = {
            tokenAddress: mint, ok: result.ok, reasons: result.reasons,
            name: market.baseToken?.name || "Unknown token",
            tick: market.baseToken?.symbol || "", price: result.price,
            chg: Number(market.priceChange?.h24 || 0), holders: null,
            holderAccountsChecked: result.holderAccountsChecked,
            buys: Number(tx.buys || 0), sells: Number(tx.sells || 0),
            vol: Number(market.volume?.h24 || 0), liq: Number(market.liquidity?.usd || 0),
            top: result.top, mint: result.mintAuthority, freeze: result.freezeAuthority,
            largestPct: result.largestPct, largestObservedPct: result.largestObservedPct,
            topTenPct: result.topTenPct, topTenObservedPct: result.topTenObservedPct,
            holderCoveragePct: result.holderCoveragePct, unobservedPct: result.unobservedPct,
            holderTokenAccountsChecked: result.holderTokenAccountsChecked,
            rugScore: result.rugScore, pairAddress: market.pairAddress || null,
            dexUrl: market.url || null, imageUrl: market.imageUrl || market.info?.imageUrl || null
          };
          const state = await readState(env);
          state.lastScanReport = [{ mint, status: result.ok ? "passed" : "rejected", reasons: result.reasons, scannedAt: new Date().toISOString() }, ...state.lastScanReport].slice(0, 20);
          // Persist the most recent complete scan so the four dashboard metrics survive refreshes.
          state.lastScanData = data;
          await saveState(env, state);
          return json({ ok: true, data });
        } catch (error) {
          return json({ error: "پشکنینی کۆین سەرکەوتوو نەبوو: " + String(error?.message || error) }, 503);
        }
      }
      if (url.pathname === "/api/market-prices" && request.method === "POST") {
        try {
          const state = await readState(env);
          const open = state.trades.filter(t => !t.sold);
          if (!open.length) return json({ ok: true, prices: {} });
          const addresses = [...new Set(open.map(t => t.mint).filter(Boolean))].slice(0, 30);
          const data = await getDexJson(
            "https://api.dexscreener.com/latest/dex/tokens/" + addresses.map(encodeURIComponent).join(","),
            env, 5
          );
          const best = new Map();
          for (const pair of (data.pairs || []).filter(p => p.chainId === "solana")) {
            const mint = pair.baseToken?.address;
            if (!mint) continue;
            if (!best.has(mint) || Number(pair.liquidity?.usd || 0) > Number(best.get(mint).liquidity?.usd || 0)) best.set(mint, pair);
          }
          const prices = {};
          for (const trade of open) {
            const price = Number(best.get(trade.mint)?.priceUsd || 0);
            if (price > 0) prices[trade.mint] = price;
          }
          // Display-only prices: never change balance or close trades from a browser poll.
          return json({ ok: true, prices });
        } catch (error) {
          return json({ error: "Market price lookup failed: " + String(error?.message || error) }, 503);
        }
      }
      // ===== Live price (polled every few seconds by the dashboard / chart) =====
      if (url.pathname === "/api/live" && request.method === "GET") {
        try {
          const mint = String(url.searchParams.get("mint") || "").trim();
          if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return json({ error: "ئادرەسی کۆین دروست نییە" }, 400);
          const dex = await getDexJson("https://api.dexscreener.com/latest/dex/tokens/" + encodeURIComponent(mint), env, 4);
          const pair = (dex.pairs || []).filter(p => p.chainId === "solana" && p.baseToken?.address === mint)
            .sort((a, b) => Number(b.liquidity?.usd || 0) - Number(a.liquidity?.usd || 0))[0];
          if (!pair) return json({ error: "بازاڕی ئەم کۆینە نەدۆزرایەوە" }, 404);
          return json({
            ok: true, mint, ts: Date.now(), pairAddress: pair.pairAddress || null,
            price: Number(pair.priceUsd || 0),
            change: {
              m5: Number(pair.priceChange?.m5 || 0), h1: Number(pair.priceChange?.h1 || 0),
              h6: Number(pair.priceChange?.h6 || 0), h24: Number(pair.priceChange?.h24 || 0)
            },
            volume: { h1: Number(pair.volume?.h1 || 0), h24: Number(pair.volume?.h24 || 0) },
            liquidity: Number(pair.liquidity?.usd || 0),
            txns: { h1: pair.txns?.h1 || null, h24: pair.txns?.h24 || null }
          });
        } catch (error) {
          return json({ error: "Live price lookup failed: " + String(error?.message || error) }, 503);
        }
      }
      // ===== OHLCV candles for the exchange-style chart =====
      if (url.pathname === "/api/ohlcv" && request.method === "GET") {
        try {
          const mint = String(url.searchParams.get("mint") || "").trim();
          const tf = String(url.searchParams.get("tf") || "5m");
          const frame = OHLCV_FRAMES[tf];
          if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return json({ error: "ئادرەسی کۆین دروست نییە" }, 400);
          if (!frame) return json({ error: "ماوەی چارت دروست نییە" }, 400);
          const cacheKey = mint + "|" + tf;
          const hit = ohlcvCache.get(cacheKey);
          if (hit && Date.now() - hit.at < (tf === "1m" ? 10000 : 30000)) return json(hit.body);
          let pool = String(url.searchParams.get("pool") || "").trim();
          if (pool && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pool)) pool = "";
          if (!pool) {
            const dex = await getDexJson("https://api.dexscreener.com/latest/dex/tokens/" + encodeURIComponent(mint), env, 30);
            const pair = (dex.pairs || []).filter(p => p.chainId === "solana" && p.baseToken?.address === mint)
              .sort((a, b) => Number(b.liquidity?.usd || 0) - Number(a.liquidity?.usd || 0))[0];
            pool = String(pair?.pairAddress || "");
            if (!pool) return json({ error: "پۆڵی بازاڕ نەدۆزرایەوە" }, 404);
          }
          const cooldown = await readProviderCooldown(env, "gecko_ohlcv");
          if (cooldown > Date.now()) {
            if (hit) return json(hit.body);
            return json({ error: "چارت کاتی پشوویە؛ دوای چەند چرکەیەک دووبارە هەوڵ بدە" }, 429);
          }
          const response = await fetch(
            "https://api.geckoterminal.com/api/v2/networks/solana/pools/" + encodeURIComponent(pool) +
              "/ohlcv/" + frame[0] + "?aggregate=" + frame[1] + "&limit=200&currency=usd",
            { headers: { "Accept": "application/json;version=20230302" }, signal: AbortSignal.timeout(8000) }
          );
          if (response.status === 429) {
            await writeProviderCooldown(env, "gecko_ohlcv", Date.now() + 60 * 1000);
            if (hit) return json(hit.body);
            return json({ error: "GeckoTerminal HTTP 429" }, 429);
          }
          if (!response.ok) throw new Error("GeckoTerminal HTTP " + response.status);
          const payload = await response.json();
          const list = payload?.data?.attributes?.ohlcv_list;
          if (!Array.isArray(list)) throw new Error("no candle data");
          const candles = list.map(r => ({
            time: Number(r[0]), open: Number(r[1]), high: Number(r[2]),
            low: Number(r[3]), close: Number(r[4]), volume: Number(r[5])
          })).filter(c => [c.time, c.open, c.high, c.low, c.close].every(Number.isFinite))
            .sort((a, b) => a.time - b.time);
          const body = { ok: true, mint, pool, tf, candles };
          ohlcvCache.set(cacheKey, { at: Date.now(), body });
          while (ohlcvCache.size > 60) ohlcvCache.delete(ohlcvCache.keys().next().value);
          return json(body);
        } catch (error) {
          return json({ error: "Chart data failed: " + String(error?.message || error) }, 503);
        }
      }
      // Summary of closed paper trades: shows which exit rule makes or loses money.
      if (url.pathname === "/api/analysis" && request.method === "GET") {
        const st = await readState(env);
        const closed = st.trades.filter(t => t.sold && t.entry);
        const defs = {
          liq: ["Liquidity $", [[0, 5000, "<5K"], [5000, 10000, "5-10K"], [10000, 25000, "10-25K"], [25000, 100000, "25-100K"], [100000, 1e15, ">100K"]]],
          vol24: ["Volume 24h $", [[0, 1000, "<1K"], [1000, 10000, "1-10K"], [10000, 100000, "10-100K"], [100000, 1e15, ">100K"]]],
          ageMin: ["Pair age", [[0, 30, "<30m"], [30, 120, "30m-2h"], [120, 1440, "2-24h"], [1440, 1e15, ">24h"]]],
          h1: ["1h change %", [[-1e9, 0, "<0%"], [0, 20, "0-20%"], [20, 100, "20-100%"], [100, 1e9, ">100%"]]],
          top1: ["Largest holder %", [[0, 10, "<10%"], [10, 20, "10-20%"], [20, 30, "20-30%"], [30, 1e9, ">30%"]]],
          top10: ["Top-10 holders %", [[0, 30, "<30%"], [30, 50, "30-50%"], [50, 70, "50-70%"], [70, 1e9, ">70%"]]],
          rug: ["RugCheck score", [[0, 500, "<500"], [500, 2500, "500-2500"], [2500, 1e9, ">2500"]]]
        };
        const features = {};
        for (const [key, [title, bins]] of Object.entries(defs)) {
          const rows = bins.map(([lo, hi, label]) => ({ label, n: 0, wins: 0, pnl: 0 }));
          for (const t of closed) {
            const v = t.entry[key];
            if (v == null || !Number.isFinite(Number(v))) continue;
            const i = bins.findIndex(([lo, hi]) => Number(v) >= lo && Number(v) < hi);
            if (i < 0) continue;
            const p = Number(t.saleValue || 0) - Number(t.amount || 5);
            rows[i].n++; rows[i].pnl += p; if (p > 0) rows[i].wins++;
          }
          features[key] = {
            title,
            rows: rows.filter(r => r.n > 0).map(r => ({
              label: r.label, n: r.n, winRatePct: Number((r.wins / r.n * 100).toFixed(0)),
              pnl: Number(r.pnl.toFixed(2)), avg: Number((r.pnl / r.n).toFixed(2))
            }))
          };
        }
        return json({ ok: true, closed: closed.length, totalClosed: st.trades.filter(t => t.sold).length, features });
      }
      if (url.pathname === "/api/stats" && request.method === "GET") {
        const st = await readState(env);
        const closed = st.trades.filter(t => t.sold);
        const byReason = {};
        let wins = 0, pnl = 0;
        for (const t of closed) {
          const p = Number(t.saleValue || 0) - Number(t.amount || 5);
          pnl += p; if (p > 0) wins++;
          const k = t.sellReason || "legacy";
          const r = byReason[k] || (byReason[k] = { n: 0, pnl: 0 });
          r.n++; r.pnl = Number((r.pnl + p).toFixed(2));
        }
        return json({
          ok: true, closed: closed.length, open: st.trades.length - closed.length,
          winRatePct: closed.length ? Number((wins / closed.length * 100).toFixed(1)) : null,
          totalPnlUsd: Number(pnl.toFixed(2)),
          avgPnlUsd: closed.length ? Number((pnl / closed.length).toFixed(3)) : null,
          byReason
        });
      }
      if (url.pathname === "/api/state" && request.method === "GET") return json(await readState(env));
      // State mutations are limited to validated paper-buy and automation routes.
      if (url.pathname === "/api/paper-buy" && request.method === "POST") {
        try {
          const body = await request.json();
          const mint = String(body.mint || "").trim();
          if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return json({ error: "ئادرەسی کۆین دروست نییە" }, 400);
          const state = await readState(env);
          if (state.balance < 5) return json({ error: "باڵانسی دیمۆ بۆ کڕینی $5 بەس نییە" }, 409);
          if (state.trades.filter(t => !t.sold).length >= 10) return json({ error: "زۆرترین ژمارەی پۆزیشنی کراوە ١٠ دانەیە" }, 409);
          if (state.trades.some(t => t.mint === mint)) return json({ error: "ئەم کۆینە پێشتر لە تاقیکردنەوەدا کڕدراوە" }, 409);
          const result = await inspectMint(mint, env);
          if (!result.ok) return json({ error: "کڕینی دیمۆ ڕێگەپێنەدرا؛ پشکنینی سەلامەتی تێنەپەڕاند: " + result.reasons.join("؛ "), reasons: result.reasons }, 409);
          state.balance = Number((state.balance - 5).toFixed(2));
          const fillPrice = result.price * (1 + SLIPPAGE_PCT / 100); // simulated slippage on buy
          const trade = {
            mint, name: result.market?.baseToken?.name || "Unknown token",
            symbol: result.market?.baseToken?.symbol || "",
            imageUrl: result.market?.imageUrl || result.market?.info?.imageUrl || null,
            amount: 5, buyPrice: fillPrice, quotedPrice: result.price, currentPrice: result.price,
            peakPrice: fillPrice, lastPriceAt: new Date().toISOString(),
            tokens: 5 / fillPrice, sold: false, boughtAt: new Date().toISOString(),
            mode: "paper", riskChecks: "passed", entry: entryFeatures(result)
          };
          state.trades.push(trade);
          await saveState(env, state);
          return json({ ok: true, trade, state });
        } catch (error) {
          return json({ error: "کڕینی دیمۆ سەرکەوتوو نەبوو: " + String(error?.message || error) }, 503);
        }
      }
      // Reset the PAPER bot only (never touches the real bot).
      //   mode "history" (default): delete closed trades, keep open positions and balance.
      //   mode "all": delete every trade, scan history, and put the balance back to $100.
      // Also reachable as /api/clear-closed-trades (old name, history mode).
      if ((url.pathname === "/api/reset-paper" || url.pathname === "/api/clear-closed-trades") && request.method === "POST") {
        try {
          let mode = "history";
          if (url.pathname === "/api/reset-paper") {
            const body = await request.json().catch(() => ({}));
            if (body && body.mode === "all") mode = "all";
          }
          const state = await readState(env);
          const before = state.trades.length;
          if (mode === "all") {
            state.trades = [];
            state.balance = 100;
            state.scannedMints = [];
            state.deferredMints = [];
            state.pendingMints = [];
            state.lastScanReport = [];
            state.lastScanData = null;
          } else {
            state.trades = state.trades.filter(trade => !trade.sold);
          }
          const removed = before - state.trades.length;
          state.resetEpoch = Number(state.resetEpoch || 0) + 1;
          state.lastResetMode = mode;
          state.lastResetAt = new Date().toISOString();
          await saveState(env, state);
          return json({ ok: true, mode, removed, balance: state.balance, state });
        } catch {
          return json({ error: "نەتوانرا مێژووی بۆتی خەیاڵی ڕیسێت بکرێت" }, 500);
        }
      }
      if (url.pathname === "/api/automation" && request.method === "POST") {
        try {
          const body = await request.json();
          const state = await readState(env);
          if (typeof body.enabled === "boolean") state.autoEnabled = body.enabled;
          if (typeof body.paused === "boolean") state.paused = body.paused;
          await saveState(env, state);
          return json({ ok: true, state });
        } catch { return json({ error: "Invalid settings" }, 400); }
      }
      return json({ error: "Not found" }, 404);
    }
    const assetUrl = new URL(request.url);
    const isDashboardHtml = assetUrl.pathname === "/" || assetUrl.pathname === "/index.html";
    if (assetUrl.pathname === "/") assetUrl.pathname = "/index.html";
    if (isDashboardHtml) {
      return new Response(DASHBOARD_HTML, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          "Pragma": "no-cache",
          "X-Solana-Smart-Bot-Build": BUILD_ID
        }
      });
    }

    // Fetch the dashboard as a clean GET and rebuild its HTML response.
    // This avoids forwarding browser navigation headers or stale encoding/length
    // metadata from the incoming request to the static-assets binding.
    const assetRequest = new Request(assetUrl, { method: "GET" });
    const assetResponse = await env.ASSETS.fetch(assetRequest);
    if (isDashboardHtml && assetResponse.ok) {
      const html = await assetResponse.text();
      return new Response(html, {
        status: assetResponse.status,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          "Pragma": "no-cache",
          "X-Solana-Smart-Bot-Build": BUILD_ID
        }
      });
    }

    const assetHeaders = new Headers(assetResponse.headers);
    assetHeaders.set("X-Solana-Smart-Bot-Build", BUILD_ID);
    return new Response(assetResponse.body, {
      status: assetResponse.status,
      statusText: assetResponse.statusText,
      headers: assetHeaders
    });
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil((async () => {
      const startedAt = Date.now();
      rpcDiagnostics = { successes: [], errors: [] };
      const state = await readState(env);
      let loadedEpoch = Number(state.resetEpoch || 0);
      const epochAtStart = loadedEpoch;
      // The run lasts ~50s. Before EVERY save, pull in what the owner did meanwhile
      // (stop/start toggles, manual paper buys, history resets) so the cron never
      // overwrites it with its stale copy of the state.
      const mergeLatest = async () => {
        const latest = await readState(env);
        state.autoEnabled = latest.autoEnabled;
        state.paused = latest.paused;
        if (Number(latest.resetEpoch || 0) !== loadedEpoch) {
          loadedEpoch = Number(latest.resetEpoch || 0);
          state.resetEpoch = latest.resetEpoch;
          state.lastResetMode = latest.lastResetMode;
          state.lastResetAt = latest.lastResetAt;
          if (latest.lastResetMode === "all") {
            state.trades = latest.trades;
            state.balance = latest.balance;
            state.scannedMints = latest.scannedMints;
            state.deferredMints = latest.deferredMints;
            state.pendingMints = latest.pendingMints;
            state.lastScanReport = [];
            state.lastScanData = null;
            return;
          }
          const resetAt = Date.parse(latest.lastResetAt || "") || 0;
          state.trades = state.trades.filter(t => !(t.sold && (Date.parse(t.soldAt || "") || 0) <= resetAt));
        }
        const have = new Set(state.trades.map(t => t.mint + "|" + t.boughtAt));
        let added = 0;
        for (const trade of latest.trades) {
          if (!trade.sold && !have.has(trade.mint + "|" + trade.boughtAt)) {
            state.trades.push(trade);
            added++;
          }
        }
        if (added) state.balance = Number((state.balance - 5 * added).toFixed(2));
      };
      // Only meaningful changes are persisted (KV writes are limited); prices are
      // served live by /api/live and /api/market-prices.
      const signature = s => JSON.stringify([
        s.balance, s.trades.length, s.trades.filter(t => t.sold).length,
        s.scannedMints.length, s.pendingMints.length, s.deferredMints.length,
        s.autoEnabled, s.paused
      ]);
      const before = signature(state);
      let sold = 0;
      let refreshWarning = "";
      let buyMessage = "";
      let buyWarning = "";
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
      const priceTick = async () => {
        try {
          sold += await refreshTrades(state, env);
          refreshWarning = "";
        } catch (error) {
          refreshWarning = String(error?.message || error);
          console.error("Trade refresh warning", { error: refreshWarning });
        }
      };

      // A temporary price-refresh failure must not prevent discovery and paper buys.
      await priceTick();
      try {
        buyMessage = await autoBuy(state, env);
      } catch (error) {
        buyWarning = String(error?.message || error);
        console.error("Auto-buy warning", { error: buyWarning, durationMs: Date.now() - startedAt });
      }

      // Save fresh paper buys right away (not only at the end of the ~50 s run) so live-worker.js can
      // mirror them as real buys within seconds instead of at the end of the run.
      if (state.trades.some(t => !t.sold && Date.parse(t.boughtAt) >= startedAt - 5000)) {
        try { await mergeLatest(); await saveState(env, state); }
        catch (error) { console.warn("early state save failed", String(error?.message || error)); }
      }

      // Fast take-profit / stop-loss checks: one cron run (every minute) re-checks
      // open positions every ~10 seconds. Stops before the next cron run starts so
      // two runs never overlap.
      const TICK_MS = 10000, MAX_RUN_MS = 48000;
      while (Date.now() - startedAt + TICK_MS < MAX_RUN_MS && state.trades.some(t => !t.sold)) {
        await sleep(TICK_MS);
        await priceTick();
      }

      state.lastRunAt = new Date().toISOString();
      const warnings = [
        refreshWarning ? "Price refresh warning: " + refreshWarning : "",
        buyWarning ? "Auto-buy warning: " + buyWarning : ""
      ].filter(Boolean);
      const rpcSummary = rpcDiagnostics.successes.length
        ? " RPC responded: " + [...new Set(rpcDiagnostics.successes)].join(", ") + "."
        : " No successful RPC response was confirmed in this cycle.";
      const rpcErrors = rpcDiagnostics.errors.length
        ? " RPC errors: " + [...new Set(rpcDiagnostics.errors)].join(" | ") + "."
        : "";
      state.lastMessage = (warnings.length
        ? "Server cycle completed with warning. Sold: " + sold + ". " +
          (buyMessage || "Auto-buy not completed.") + " " + warnings.join(" | ")
        : "Server cycle complete. Sold: " + sold + ". " + buyMessage) + rpcSummary + rpcErrors;

      const lastSave = state.updatedAt ? Date.parse(state.updatedAt) : 0;
      await mergeLatest();
      const changed = signature(state) !== before || Number(state.resetEpoch || 0) !== epochAtStart;
      if (changed || Date.now() - lastSave > 5 * 60 * 1000) {
        await saveState(env, state);
      }

      console.info("Server cycle finished", {
        sold,
        message: buyMessage,
        warnings,
        rpcResponded: [...new Set(rpcDiagnostics.successes)],
        rpcErrors: [...new Set(rpcDiagnostics.errors)],
        openTrades: state.trades.filter(t => !t.sold).length,
        scannedMints: state.scannedMints.length,
        durationMs: Date.now() - startedAt
      });
    })());
  }
};
