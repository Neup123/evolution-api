import { createMockApi } from './api';
import { mountReplyBoard } from './board';
import { createMockResultsApi, defaultStatuses } from './results-api';
import { mountStatistics } from './statistics';

const root = document.getElementById('board');
if (!root) throw new Error('Missing reply board root');
const results = createMockResultsApi([...defaultStatuses, {id:'confirmed',name:'Confirmed appointment',color:'#087f8c',countsAsSuccess:true}]);
mountReplyBoard(root, createMockApi(), results);
const stats = document.createElement('main');
stats.hidden = true;
const nav = document.createElement('nav');
nav.className = 'campaign-preview-nav';
nav.setAttribute('aria-label','Campaign department');
const replies = document.createElement('button');
replies.textContent = 'Replies';
const statistics = document.createElement('button');
statistics.textContent = 'Statistics';
nav.append(replies, statistics);
root.before(nav);
root.after(stats);
let unmountStats: (()=>void)|undefined;
function showStats(show: boolean) {
  root!.hidden = show;
  stats.hidden = !show;
  replies.setAttribute('aria-pressed',String(!show));
  statistics.setAttribute('aria-pressed',String(show));
  unmountStats?.();
  unmountStats = undefined;
  if(show) unmountStats = mountStatistics(stats,results,[{id:'demo-1',name:'Winter event'},{id:'demo-2',name:'Community update'}]);
}
replies.onclick=()=>showStats(false);
statistics.onclick=()=>showStats(true);
showStats(false);
