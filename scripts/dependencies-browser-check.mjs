import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { browserFixture } from './browser-fixture.mjs';
import { scenario3a } from './dependency-fixtures.mjs';

// The eight PRs and relationships on the supplied artboard. No GitHub calls.
const repo = 'orbit-demo/web';
const items = [
  [248,'alex',null,'Add the shared session API','APPROVED'],
  [251,'maya',248,'Build the sign-in flow on the session API','REVIEW_REQUIRED'],
  [252,'noah',251,'Keep form data when a session expires','NONE'],
  [253,'zoe',251,'Add keyboard navigation to the sign-in dialog','CHANGES_REQUESTED'],
  [254,'riley',248,'Record session events in the audit log','REVIEW_REQUIRED'],
  [255,'alex',248,'Benchmark session handling in CI','APPROVED'],
  [246,'sam',null,'Document local development and troubleshooting','APPROVED'],
  [256,'alex',240,'Update preview deployment scripts','NONE'],
].map(([number,author,parent,title,review]) => ({...scenario3a[0], repo, branchRepository:repo, id:String(number),number,author,title,review,
  changedFiles:number === 248 ? 8 : number === 246 ? 2 : 4, checks:[252,256].includes(number) ? 'PENDING' : number === 253 ? 'FAILURE' : 'SUCCESS',
  updatedAt:new Date(Date.now() - ({248:60,251:35,252:12,253:40,254:60,255:1440,246:10080,256:180}[number])*60000).toISOString(),
  commentCount:6, reviewThreadCounts:{total:({248:2,251:3,252:4,253:5,254:2,255:3,246:4,256:5}[number]),unresolved:({248:0,251:1,252:2,253:2,254:0,255:1,246:2,256:2}[number]),resolved:1},
  branch:`feature-${number}`,baseBranch:parent ? `feature-${parent}` : 'main',status:number === 256 ? 'DRAFT' : 'OPEN',
  url:`https://github.com/${repo}/pull/${number}`, ...(number === 256 && {dependencyParent:{number:240,id:'240',status:'MERGED'}}) }));
const pulls = data => ({viewer:'viewer',items:data,total:data.length,pageInfo:{hasNextPage:false}});
const row = (page,n) => page.locator(`.dependency-node:has([data-pr-id="${n}"])`);

test('artboard: reciprocal jumps, focus, highlight, group collapse, depth-first rails, themes and narrow viewport', async t => {
  const data = items.map(pr => ({...pr, reviewers:[{name:'lee',state:'APPROVED'},{name:'kim',state:'REQUESTED'}]}));
  const list = async () => ({...pulls(data), viewer:'alex'});
  list.reviewCounts = async ids => ({items:items.filter(p=>ids.includes(p.id))});
  const {page,origin,errors} = await browserFixture(t,{list});
  await page.setViewportSize({width:1280,height:1560}); await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
  await page.goto(origin+'/?group=author');
  const root=row(page,248), child=row(page,251), jump= root.getByRole('button',{name:/#251 by maya.*Jump/}); await jump.waitFor();
  assert.equal(await root.locator('.dependency-chip').count(),2);
  // Artboard baseline, also enforced in CI without the designer's ZIP.
  assert.deepEqual(await jump.evaluate(el => {
    const s = getComputedStyle(el), title = el.closest('li').querySelector('.pr-title').getBoundingClientRect();
    return [s.height, s.paddingInline, s.borderRadius, s.gap, Math.round(el.getBoundingClientRect().left-title.left)];
  }), ['24px','8px','6px','4px',0]);
  assert.equal(await row(page,255).locator('.dependency-chip').count(),0);
  assert.equal(await row(page,246).locator('.dependency-dot').count(),0);
  // A stack must not suppress metadata, disable age tint, or move real reviewer
  // rings to a second grid row, either on a stack member or an unrelated PR.
  for (const width of [1280,1600]) {
    await page.setViewportSize({width,height:1560});
    for (const n of [248,246]) {
      const r = row(page,n);
      for (const sel of ['.diff-counts','.reviewers .reviewer','.updated-time']) assert.ok(await r.locator(sel).first().isVisible());
      assert.notEqual(await r.locator('.updated-time').evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
      assert.notEqual(await r.locator('.age-content').evaluate(el=>getComputedStyle(el).filter),'none');
      const positions = await r.evaluate(el=>['.pr-identity','.diff-counts','.reviewers'].map(s=>Math.round(el.querySelector(s).getBoundingClientRect().y+el.querySelector(s).getBoundingClientRect().height/2)));
      assert.ok(Math.max(...positions)-Math.min(...positions)<=1, positions.join(','));
    }
    assert.ok(await root.locator('.reviewers .reviewer-manage').isVisible());
    for (const label of ['Diff','Reviewers']) assert.ok(await page.locator('.pr-column-header').getByText(label,{exact:true}).isVisible());
  }
  await page.setViewportSize({width:1280,height:1560});
  await root.hover(); assert.equal(await page.locator('.stack-lit').count(),6);
  await row(page,246).hover(); assert.equal(await page.locator('.stack-lit').count(),0);
  await child.locator('xpath=ancestor::details/summary').click();
  await jump.focus(); await jump.press('Enter');
  assert.equal(await child.locator('.pr-title').evaluate(el => el === document.activeElement),true);
  assert.equal(await child.evaluate(el=>el.classList.contains('stack-flash')),true);
  assert.equal(await row(page,256).getByRole('link',{name:/#240 was merged/}).getAttribute('href'),`https://github.com/${repo}/pull/240`);
  if (process.env.GH_PULL_STACK_MOCK) {
    const mock=await page.context().newPage(); await mock.route('https://**',r=>r.abort());
    await mock.goto(pathToFileURL(process.env.GH_PULL_STACK_MOCK).href);
    const expected=mock.locator('#row-248 button').first(); await expected.waitFor();
    await Promise.all([page,mock].map(p=>p.evaluate(()=>document.fonts.ready)));
    const metrics=el=>{const s=getComputedStyle(el);return [s.height,s.paddingInline,s.borderRadius,s.fontSize,s.gap,s.backgroundColor,s.borderTopColor]};
    assert.deepEqual(await jump.evaluate(metrics),await expected.evaluate(metrics));
    // Compare the stack-specific rail, not unrelated dashboard metadata columns.
    const geometry = (el, dot) => {
      const r = el.querySelector(dot).getBoundingClientRect(), box = el.getBoundingClientRect();
      return [r.width, r.height, Math.round(r.x - box.x), Math.round(r.y + r.height / 2 - box.y - box.height / 2)];
    };
    assert.deepEqual(await root.evaluate(geometry,'.dependency-dot'),await mock.locator('#row-248').evaluate(geometry,'div[aria-hidden] span:last-child'));
    const referenceGroup = mock.locator('section').first();
    await referenceGroup.screenshot({path:'/tmp/gh-pull-stack-reference.png'});
    await row(page,246).hover(); await root.locator('xpath=ancestor::details').screenshot({path:'/tmp/gh-pull-stack-actual.png'});
    await mock.close();
  }
  await page.selectOption('#group','repo');
  assert.deepEqual(await page.locator('[data-pr-id]').evaluateAll(es=>es.map(e=>+e.dataset.prId)),[248,251,252,253,254,255,256,246]);
  assert.equal(await page.locator('button.dependency-chip').count(),0);
  assert.equal(await row(page,252).locator('.dependency-dot').evaluate(el=>el.offsetLeft),40);
  for(const theme of ['dark','light']) {
    await page.emulateMedia({colorScheme:theme});
    assert.deepEqual((await new AxeBuilder({page}).include('.pr-list').analyze()).violations,[]);
    for(const width of [1280,390,320]) { await page.setViewportSize({width,height:1000}); assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true); }
  }
  assert.deepEqual(errors,[]);
});

test('hover, keyboard focus and jump flash tint the rail and content on both row parities', async t => {
  const extra = {...items[1], id:'260', number:260, branch:'feature-260', baseBranch:'feature-255'};
  const {page,origin} = await browserFixture(t,{list:async()=>pulls([...items,extra])});
  await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
  await page.goto(origin+'/?group=author');
  const odd = row(page,248), even = row(page,255);
  await even.waitFor();
  assert.ok(await even.evaluate(el=>el.matches(':nth-child(even)')));
  // Inspect the actual paint layers, not the class used to request a highlight.
  const colors = r => r.evaluate(el => {
    const base = getComputedStyle(el).backgroundColor;
    return ['.dependency-gutter','.pr-row'].map(selector => {
      const color = getComputedStyle(el.querySelector(selector)).backgroundColor;
      return color === 'rgba(0, 0, 0, 0)' ? base : color;
    });
  });
  const both = () => Promise.all([colors(odd),colors(even)]);
  const idle = await both();
  assert.notEqual(idle[0][1], idle[1][1], 'alternating stripes before interaction');
  const lit = 'rgb(18, 26, 38)', expected = [[lit,lit],[lit,lit]];
  await odd.hover(); assert.deepEqual(await both(),expected);
  await row(page,246).hover(); assert.deepEqual(await both(),idle);
  await even.locator('.pr-title').focus(); assert.deepEqual(await both(),expected);
  for (const [child, target, number] of [[251, odd, 248], [260, even, 255]]) {
    await row(page,child).getByRole('button',{name:new RegExp(`Stacked on #${number} `)}).press('Enter');
    assert.deepEqual(await colors(target),Array(2).fill('rgba(68, 147, 248, 0.22)'));
  }
});

test('merging a loaded parent updates its child immediately and refreshes without restoring stale metadata', async t => {
  const parent = { ...scenario3a[0], canMerge: true, mergeMethod: 'SQUASH', mergeMethods: ['SQUASH'], headOid: 'a'.repeat(40) };
  const child = { ...scenario3a[1], dependencyParent: { id: parent.id, number: parent.number, status: 'OPEN' } };
  let reads = 0, merged = false, release;
  const held = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  const { page, origin, errors } = await browserFixture(t, {
    list: async () => {
      reads++;
      if (merged) await held;
      return { viewer: 'alice', total: 2, items: [parent, child], pageInfo: { hasNextPage: false } };
    },
    merge: async () => { merged = true; return { id: parent.id, status: 'MERGED', canMerge: false, updatedAt: new Date().toISOString() }; },
  });
  await page.goto(origin);
  await page.locator('.merge-action').click();
  await page.waitForFunction(() => document.querySelector('.dependency-chip')?.textContent === '↑ #495 · merged');
  assert.equal(await page.locator('.stack-open-circle').count(), 1);
  assert.equal(await page.locator('.pr-row').count(), 1);
  const before = reads;
  await page.waitForFunction(() => document.querySelector('#refresh').disabled);
  release();
  await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
  assert.ok(reads >= 2 && reads >= before, 'merge triggers a list refresh');
  assert.equal(await page.locator('.dependency-chip').textContent(), '↑ #495 · merged');
  assert.equal(await page.locator('.pr-row').count(), 1);
  assert.deepEqual(errors, []);
});

test('more than two cross-group children retain their names in the overflow hint', async t => {
  const extra = {...items[1], id:'260', number:260, branch:'feature-260', author:'pat'};
  const {page,origin} = await browserFixture(t,{list:async()=>pulls([...items.map(pr => pr.number === 248 ? {...pr,checks:'FAILURE'} : pr),extra])});
  await page.goto(origin+'/?group=author');
  const overflow = row(page,248).getByText('+1 more');
  await overflow.waitFor();
  assert.equal(await row(page,248).locator('button.dependency-chip').count(),2);
  assert.equal(await overflow.getAttribute('data-tooltip'),'#260 · pat');
  assert.equal(await row(page,248).locator('.dependency-dot.failed').count(),1,'failed CI takes precedence over approval');
});

test('missing-base lookup never blocks the page and distinguishes filtered, absent and unresolved',async t=>{
  const data=items.filter(p=>p.number!==251); let release;
  const held=new Promise(r=>{release=r});t.after(()=>release());
  const list=async()=>pulls(data); list.dependencyParents=async prs=>{await held;return prs.map(p=>({...p,...(p.number===252 && {dependencyParent:{id:'251',number:251,author:'maya',status:'OPEN'}}),...(p.number===253 && {baseHasNoPull:true})}));};
  const {page,origin}=await browserFixture(t,{list});await page.goto(origin+'/?group=author');
  const chip=row(page,252).locator('.stack-missing'); await chip.waitFor();
  assert.equal(await chip.getAttribute('href'),`https://github.com/${repo}/compare/feature-251`);
  release();await row(page,252).getByRole('link',{name:/#251 by maya is filtered out/}).waitFor();
  await row(page,253).locator('.stack-missing').waitFor({state:'detached'});
  assert.equal(await page.locator('.pr-row').count(),7);
});
